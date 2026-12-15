// Nova Proxy - security
//
// Everything that decides WHO may use the tunnel and HOW MUCH lives here.
// server.js decides WHERE the tunnel may go (ports, DNS filter, LAN block).
//
// The page itself is public; the thing worth guarding is the Wisp WebSocket,
// because that is what opens connections from this machine's IP address.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const COOKIE = "nova_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_CODE_LENGTH = 10;

// ---------------------------------------------------------------------------
// Settings (environment variables, see .env.example)
// ---------------------------------------------------------------------------
function positiveInt(env, name, fallback) {
	if (!env[name]) return fallback;
	const value = Number(env[name]);
	if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number above 0.`);
	return value;
}

// "alice:some-long-code,bob:another-code" -> Map { alice => code, bob => code }
// One code per person means you can cut off one person without changing it for
// everybody, and the log can say who was connected.
function parseCodes(text = "") {
	const codes = new Map();
	for (const entry of text.split(",").map((s) => s.trim()).filter(Boolean)) {
		const colon = entry.indexOf(":");
		const name = entry.slice(0, colon).trim();
		const code = entry.slice(colon + 1).trim();
		if (colon < 1 || !/^[\w-]+$/.test(name)) throw new Error("ACCESS_CODES must look like name:code,name:code");
		if (codes.has(name)) throw new Error(`ACCESS_CODES lists "${name}" twice.`);
		if (code.length < MIN_CODE_LENGTH) throw new Error(`The code for "${name}" needs at least ${MIN_CODE_LENGTH} characters.`);
		codes.set(name, code);
	}
	return codes;
}

export function loadSettings(env = process.env) {
	const openAccess = env.OPEN_ACCESS === "true";
	const codes = parseCodes(env.ACCESS_CODES);
	let temporaryCode = null;

	// Fail closed: forgetting to configure codes must not create an open proxy.
	if (!openAccess && codes.size === 0) {
		temporaryCode = randomBytes(9).toString("base64url");
		codes.set("temporary", temporaryCode);
	}

	return {
		openAccess,
		codes,
		temporaryCode,
		// Without SESSION_SECRET, restarting the server signs everyone out.
		secret: env.SESSION_SECRET || randomBytes(32).toString("hex"),
		realIpHeader: (env.REAL_IP_HEADER || "").toLowerCase(),
		maxSocketsPerUser: positiveInt(env, "MAX_SOCKETS_PER_USER", 8),
		maxSockets: positiveInt(env, "MAX_SOCKETS", 100),
		dailyBytes: positiveInt(env, "DAILY_MB_PER_USER", 5000) * 1024 * 1024,
	};
}

// "bad.com" blocks bad.com and every subdomain, but not notbad.com.
// The optional trailing dot matters: "bad.com." is the same site to DNS.
export function parseBlockedSites(text = "") {
	return text
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => new RegExp(`(^|\\.)${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.?$`, "i"));
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const sha256 = (text) => createHash("sha256").update(text).digest();

// === stops at the first wrong character, so its timing leaks how much of a
// guess was right. Comparing fixed-size hashes in constant time doesn't.
const safeEqual = (a, b) => timingSafeEqual(sha256(a), sha256(b));

function readCookie(header = "", name) {
	for (const part of header.split(";")) {
		const [key, ...value] = part.trim().split("=");
		if (key === name) return value.join("=");
	}
	return null;
}

function isLoopback(ip = "") {
	return ip === "::1" || ip.replace("::ffff:", "").startsWith("127.");
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------
export function createGuard(settings, { now = Date.now, log = console.log } = {}) {
	// Anyone can send a fake "X-Real-IP" header, so it only counts when you've
	// said which header your own reverse proxy sets AND the request came from
	// this machine (where that reverse proxy runs).
	function clientIp(req) {
		const direct = req.socket.remoteAddress ?? "unknown";
		const claimed = settings.realIpHeader && req.headers[settings.realIpHeader];
		return isLoopback(direct) && isIP(claimed || "") ? claimed : direct;
	}

	// --- sessions: a signed cookie "name.expiry.signature" ---
	// The person's code is part of what gets signed, so deleting or changing a
	// code in ACCESS_CODES also kills that person's existing cookies.
	const sign = (name, expiry) =>
		createHmac("sha256", settings.secret).update(`${name}.${expiry}.${settings.codes.get(name)}`).digest("base64url");

	function sessionName(req) {
		const [name, expiry, signature, extra] = (readCookie(req.headers.cookie, COOKIE) ?? "").split(".");
		if (!signature || extra !== undefined || !settings.codes.has(name)) return null;
		if (!safeEqual(signature, sign(name, expiry))) return null;
		return Number(expiry) > now() ? name : null;
	}

	function sessionCookie(name, secure) {
		const expiry = now() + SESSION_MS;
		// HttpOnly: page scripts can't read it. That matters more than usual here,
		// because every proxied site runs on OUR origin.
		return `${COOKIE}=${name}.${expiry}.${sign(name, expiry)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}`;
	}

	// --- sign-in, with a limit on wrong guesses per IP ---
	const GUESSES = 5;
	const GUESS_WINDOW_MS = 15 * 60 * 1000;
	const failures = new Map(); // ip -> { count, resetAt }

	function signIn(req, code) {
		const ip = clientIp(req);
		for (const [key, entry] of failures) if (entry.resetAt <= now()) failures.delete(key);

		const entry = failures.get(ip) ?? { count: 0, resetAt: now() + GUESS_WINDOW_MS };
		if (entry.count >= GUESSES) return { status: 429 };

		let match = null;
		if (typeof code === "string") {
			for (const [name, real] of settings.codes) if (safeEqual(code.trim(), real)) match = name;
		}
		if (!match) {
			entry.count++;
			failures.set(ip, entry);
			log(`[security] wrong access code from ${ip} (${entry.count}/${GUESSES})`);
			return { status: 401 };
		}
		failures.delete(ip);
		log(`[security] ${match} signed in`);
		return { status: 200, name: match };
	}

	// --- tunnel limits ---
	const open = new Map(); // user -> number of open sockets
	let openTotal = 0;
	let usage = { day: "", bytes: new Map() };

	function bytesToday() {
		const day = new Date(now()).toISOString().slice(0, 10);
		if (usage.day !== day) usage = { day, bytes: new Map() };
		return usage.bytes;
	}

	// Returns { user } when a WebSocket upgrade is allowed, or { status } if not.
	function checkUpgrade(req) {
		// Exactly /wisp/ and nothing else: wisp-js treats longer paths such as
		// /wisp/example.com:443 as a second protocol that skips stream limits.
		if (req.url !== "/wisp/") return { status: 404 };

		// WebSockets ignore the same-origin policy, so another website could
		// otherwise open our tunnel from a visitor's browser.
		let originHost = null;
		try { originHost = new URL(req.headers.origin).host; } catch {}
		if (!originHost || originHost !== req.headers.host) return { status: 403 };

		const name = settings.openAccess ? null : sessionName(req);
		if (!settings.openAccess && !name) return { status: 401 };

		const user = name ?? `ip:${clientIp(req)}`;
		if (openTotal >= settings.maxSockets) return { status: 503 };
		if ((open.get(user) ?? 0) >= settings.maxSocketsPerUser) return { status: 429 };
		if ((bytesToday().get(user) ?? 0) >= settings.dailyBytes) return { status: 429 };
		return { user };
	}

	// Count a socket and its traffic, and cut it off at the daily limit.
	function track(user, socket) {
		const startedAt = now();
		let counted = 0;
		open.set(user, (open.get(user) ?? 0) + 1);
		openTotal++;

		const count = () => {
			const total = socket.bytesRead + socket.bytesWritten;
			const bytes = bytesToday();
			bytes.set(user, (bytes.get(user) ?? 0) + total - counted);
			counted = total;
			if (bytes.get(user) >= settings.dailyBytes && !socket.destroyed) {
				log(`[security] ${user} reached the daily data limit`);
				socket.destroy();
			}
		};
		const timer = setInterval(count, 2000);
		timer.unref();

		socket.once("close", () => {
			clearInterval(timer);
			count();
			openTotal--;
			const left = open.get(user) - 1;
			if (left) open.set(user, left);
			else open.delete(user);
			// Who, how long, how much. Deliberately not which sites.
			log(`[tunnel] ${user} disconnected after ${Math.round((now() - startedAt) / 1000)}s, ${(counted / 1048576).toFixed(1)} MB`);
		});
	}

	return { sessionName, sessionCookie, signIn, checkUpgrade, track };
}

// ---------------------------------------------------------------------------
// Response headers for our own files
// ---------------------------------------------------------------------------
export const SECURITY_HEADERS = {
	// Other sites can't put Nova in a frame and trick people into clicking it.
	"Content-Security-Policy": "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "same-origin",
	// Every proxied site shares our origin, so allowing one site to use the
	// camera would allow all of them. Switch these off completely.
	"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), display-capture=()",
};
