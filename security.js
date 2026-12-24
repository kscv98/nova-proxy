// Nova Proxy - security
//
// Everything that decides WHO may use the tunnel and HOW MUCH lives here.
// server.js decides WHERE the tunnel may go (ports, DNS filter, LAN block).
//
// The page itself is public; the thing worth guarding is the Wisp WebSocket,
// because that is what opens connections from this machine's IP address.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { createStore } from "./store.js";

const COOKIE = "nova_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_CODE_LENGTH = 10;
const MIN_ADMIN_KEY_LENGTH = 16;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const PING_EVERY_MS = 15 * 1000;
const PINGS_KEPT = 120; // per person: 30 minutes
// Normal keys get the basic allowance. Members get more data and tabs.
export const KEY_TYPES = ["normal", "member"];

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
	const adminKey = env.ADMIN_KEY || null;
	let temporaryCode = null;

	if (adminKey && adminKey.length < MIN_ADMIN_KEY_LENGTH) throw new Error(`ADMIN_KEY needs at least ${MIN_ADMIN_KEY_LENGTH} characters.`);
	if (adminKey && [...codes.values()].includes(adminKey)) throw new Error("ADMIN_KEY can't also be an access code.");

	// Fail closed: forgetting to configure codes must not create an open proxy.
	// With an admin key you can make keys yourself, so no temporary one is needed.
	if (!openAccess && !adminKey && codes.size === 0) {
		temporaryCode = randomBytes(9).toString("base64url");
		codes.set("temporary", temporaryCode);
	}

	return {
		openAccess,
		codes,
		temporaryCode,
		adminKey,
		// Without SESSION_SECRET, restarting the server signs everyone out.
		secret: env.SESSION_SECRET || randomBytes(32).toString("hex"),
		realIpHeader: (env.REAL_IP_HEADER || "").toLowerCase(),
		maxSocketsPerUser: positiveInt(env, "MAX_SOCKETS_PER_USER", 8),
		maxSockets: positiveInt(env, "MAX_SOCKETS", 100),
		dailyBytes: positiveInt(env, "DAILY_MB_PER_USER", 5000) * 1024 * 1024,
		memberDailyBytes: positiveInt(env, "MEMBER_DAILY_MB", 10000) * 1024 * 1024,
		// Safety net: too much activity in a minute pauses Nova for everyone but the admin.
		lockdownAuto: env.LOCKDOWN_AUTO !== "false",
		lockdownTunnels: positiveInt(env, "LOCKDOWN_TUNNELS_PER_MIN", 300),
		lockdownSites: positiveInt(env, "LOCKDOWN_SITES_PER_MIN", 6000),
		lockdownMinutes: positiveInt(env, "LOCKDOWN_MINUTES", 10),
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
const hashOf = (text) => sha256(text).toString("hex");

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
export function createGuard(settings, { now = Date.now, log = console.log, store = createStore() } = {}) {
	const record = (type, details) => store.record({ at: now(), type, ...details });

	// Everyone who may sign in: name -> { hash, source, addedAt }.
	const keys = new Map();
	for (const { name, hash, addedAt } of store.keys) keys.set(name, { hash, addedAt, source: "panel" });
	for (const [name, code] of settings.codes) {
		const hash = hashOf(code);
		if (store.removed.includes(hash)) continue; // removed on the admin page
		if (keys.has(name)) log(`[security] "${name}" is in both .env and the admin page. Using the one from .env.`);
		keys.set(name, { hash, addedAt: null, source: "env" });
	}

	// --- safety net: pause everyone but the admin ---
	// Only signed-in activity counts. If strangers' requests counted, anyone
	// could pause Nova on purpose just by spamming it.
	const MINUTE_MS = 60 * 1000;
	function perMinute() {
		const times = [];
		const prune = () => { while (times.length && times[0] <= now() - MINUTE_MS) times.shift(); };
		return {
			add() { times.push(now()); prune(); return times.length; },
			count() { prune(); return times.length; },
			clear() { times.length = 0; },
		};
	}
	const tunnelsLastMinute = perMinute();
	const sitesLastMinute = perMinute();
	let lockdown = null; // { startedAt, until, reason, by }
	// The admin can switch the automatic pause off. That lasts until a restart,
	// so a forgotten switch can't leave Nova unprotected for good.
	let autoLockdown = settings.lockdownAuto;

	function setLockdownAuto(on) {
		if (typeof on !== "boolean") return { status: 400 };
		if (on === autoLockdown) return { status: 200 };
		autoLockdown = on;
		tunnelsLastMinute.clear();
		sitesLastMinute.clear();
		log(`[security] automatic pause switched ${on ? "on" : "off"} by the admin`);
		record("safety-net", { on, by: "admin" });
		return { status: 200 };
	}

	function lockdownState() {
		if (lockdown && lockdown.until <= now()) {
			lockdown = null;
			log("[security] pause ended");
			record("lockdown-ended", { reason: "time" });
		}
		return lockdown;
	}

	function startLockdown({ minutes = settings.lockdownMinutes, reason, by }) {
		lockdown = { startedAt: now(), until: now() + minutes * MINUTE_MS, reason, by };
		tunnelsLastMinute.clear();
		sitesLastMinute.clear();
		// Only people browsing have tunnels. The admin page doesn't use one.
		for (const connection of connections) connection.socket.destroy();
		log(`[security] paused everyone for ${minutes} min: ${reason}`);
		record("lockdown-started", { reason, by, minutes });
		return lockdown;
	}

	function endLockdown() {
		if (!lockdownState()) return false;
		lockdown = null;
		log("[security] pause ended by the admin");
		record("lockdown-ended", { reason: "admin" });
		return true;
	}

	function noteActivity(counter, limit, what) {
		const count = counter.add(); // counted even when off, for the admin page
		if (!autoLockdown || lockdownState()) return;
		if (count > limit) startLockdown({ reason: `over ${limit} ${what} in a minute`, by: "auto" });
	}
	// Called for every connection a tunnel opens to a website. Not told which.
	const noteSiteConnection = () => noteActivity(sitesLastMinute, settings.lockdownSites, "site connections");

	// Visitors without a key (OPEN_ACCESS) are normal.
	const typeOf = (name) => (store.types[name] === "member" && keys.has(name) ? "member" : "normal");
	const limitFor = (name) => (typeOf(name) === "member" ? settings.memberDailyBytes : settings.dailyBytes);

	// Anyone can send a fake "X-Real-IP" header, so it only counts when you've
	// said which header your own reverse proxy sets AND the request came from
	// this machine (where that reverse proxy runs).
	function clientIp(req) {
		const direct = req.socket.remoteAddress ?? "unknown";
		const claimed = settings.realIpHeader && req.headers[settings.realIpHeader];
		return isLoopback(direct) && isIP(claimed || "") ? claimed : direct;
	}

	// --- sessions: a signed cookie "name.expiry.signature" ---
	// The person's code is part of what gets signed, so removing or changing a
	// key also kills that person's existing cookies.
	const sign = (name, expiry) =>
		createHmac("sha256", settings.secret).update(`${name}.${expiry}.${keys.get(name).hash}`).digest("base64url");

	function sessionName(req) {
		const [name, expiry, signature, extra] = (readCookie(req.headers.cookie, COOKIE) ?? "").split(".");
		if (!signature || extra !== undefined || !keys.has(name)) return null;
		if (!safeEqual(signature, sign(name, expiry))) return null;
		return Number(expiry) > now() ? name : null;
	}

	function sessionCookie(name, secure) {
		const expiry = now() + SESSION_MS;
		// HttpOnly: page scripts can't read it. That matters more than usual here,
		// because every proxied site runs on OUR origin.
		return `${COOKIE}=${name}.${expiry}.${sign(name, expiry)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}`;
	}

	// Returns a cookie that replaces the session with nothing.
	function signOut(req) {
		const name = sessionName(req);
		if (name) {
			log(`[security] ${name} signed out`);
			record("signed-out", { name });
		}
		return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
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
			if (settings.adminKey && safeEqual(code.trim(), settings.adminKey)) {
				failures.delete(ip);
				log("[security] admin signed in");
				record("admin-signed-in", { ip });
				return { status: 200, adminToken: startAdmin() };
			}
			const hash = hashOf(code.trim());
			for (const [name, key] of keys) if (safeEqual(hash, key.hash)) match = name;
		}
		if (!match) {
			entry.count++;
			failures.set(ip, entry);
			log(`[security] wrong access code from ${ip} (${entry.count}/${GUESSES})`);
			record("wrong-key", { ip });
			return { status: 401 };
		}
		failures.delete(ip);
		if (lockdownState()) return { status: 503, paused: true }; // their key is fine, just not now
		log(`[security] ${match} signed in`);
		record("signed-in", { name: match });
		return { status: 200, name: match };
	}

	// --- admin ---
	// The admin's session is NOT a cookie. Browsers attach cookies to every
	// request from our origin, and proxied sites run on our origin, so one that
	// broke out of Scramjet could use an admin cookie. The admin page keeps this
	// token in its own memory and sends it in a header instead.
	const admins = new Map(); // hash of token -> expiry

	function startAdmin() {
		for (const [hash, expiry] of admins) if (expiry <= now()) admins.delete(hash);
		const token = randomBytes(32).toString("base64url");
		admins.set(hashOf(token), now() + ADMIN_SESSION_MS);
		return token;
	}

	const adminHash = (req) => hashOf((req.headers.authorization ?? "").replace(/^Bearer /, ""));
	const isAdmin = (req) => (admins.get(adminHash(req)) ?? 0) > now();
	const endAdmin = (req) => admins.delete(adminHash(req));

	// Returns the new key. This is the only time it can be seen.
	function addKey(name, type = "normal") {
		if (typeof name !== "string" || !/^[\w-]{1,32}$/.test(name)) return { status: 400 };
		if (!KEY_TYPES.includes(type)) return { status: 400 };
		if (keys.has(name)) return { status: 409 };
		const key = randomBytes(12).toString("base64url");
		const entry = { name, hash: hashOf(key), addedAt: now() };
		store.keys.push(entry);
		if (type === "member") store.types[name] = type;
		try {
			store.saveKeys();
		} catch (err) {
			store.keys.pop();
			delete store.types[name];
			throw err;
		}
		keys.set(name, { hash: entry.hash, addedAt: entry.addedAt, source: "panel" });
		record("key-added", { name, keyType: type });
		return { status: 201, key };
	}

	// Takes effect at once for data. Tabs appear or go the next time they open Nova.
	function setKeyType(name, type) {
		if (!keys.has(name)) return { status: 404 };
		if (!KEY_TYPES.includes(type)) return { status: 400 };
		if (typeOf(name) === type) return { status: 200 };
		const before = store.types[name];
		if (type === "member") store.types[name] = type;
		else delete store.types[name];
		try {
			store.saveKeys();
		} catch (err) {
			if (before) store.types[name] = before;
			else delete store.types[name];
			throw err;
		}
		record("key-type", { name, keyType: type });
		return { status: 200 };
	}

	function removeKey(name) {
		const key = keys.get(name);
		if (!key) return { status: 404 };
		// Cut them off first, so a failed save can't leave them connected.
		keys.delete(name);
		pings.delete(name);
		for (const connection of connections) if (connection.user === name) connection.socket.destroy();

		const index = store.keys.findIndex((entry) => entry.name === name);
		if (index >= 0) store.keys.splice(index, 1);
		delete store.types[name]; // a new key with this name starts as normal
		// .env still lists this code, so remember not to accept it after a restart.
		if (key.source === "env" && !store.removed.includes(key.hash)) store.removed.push(key.hash);
		record("key-removed", { name });
		store.saveKeys();
		return { status: 200 };
	}

	function overview() {
		const names = new Set([...keys.keys(), ...open.keys()]); // visitors without a key: OPEN_ACCESS
		return {
			now: now(),
			lockdown: lockdownState(),
			safety: {
				auto: autoLockdown,
				autoFromSettings: settings.lockdownAuto,
				tunnels: { lastMinute: tunnelsLastMinute.count(), limit: settings.lockdownTunnels },
				sites: { lastMinute: sitesLastMinute.count(), limit: settings.lockdownSites },
				minutes: settings.lockdownMinutes,
			},
			people: [...names].map((name) => ({
				name,
				type: typeOf(name),
				dailyLimit: limitFor(name),
				source: keys.get(name)?.source ?? null,
				addedAt: keys.get(name)?.addedAt ?? null,
				connections: open.get(name) ?? 0,
				bytesToday: bytesToday().get(name) ?? 0,
				lastSeen: store.history.findLast((e) => e.name === name && /^(dis)?connected$/.test(e.type))?.at ?? null,
				pings: pings.get(name) ?? [],
			})),
			history: store.history.slice(-200).reverse(),
		};
	}

	// --- ping: how long a message to the person's browser and back takes ---
	const pings = new Map(); // user -> [{ at, ms }], ms is null when no answer came
	function watchPing(user, ws, socket) {
		let waiting = null; // { id, at }
		let id = 0;
		const save = (ms) => {
			if (!keys.has(user) && !open.has(user)) return; // just removed
			const list = pings.get(user) ?? [];
			list.push({ at: now(), ms });
			pings.set(user, list.slice(-PINGS_KEPT));
			const stats = socketPings.get(socket);
			if (stats && ms !== null) { stats.total += ms; stats.count++; }
		};
		const ping = () => {
			if (ws.readyState !== ws.OPEN) return;
			if (waiting) save(null);
			waiting = { id: `nova${++id}`, at: performance.now() };
			ws.ping(waiting.id);
		};
		ws.on("pong", (data) => {
			if (!waiting || String(data) !== waiting.id) return; // wisp-js sends its own pings too
			save(Math.round(performance.now() - waiting.at));
			waiting = null;
		});
		const timer = setInterval(ping, PING_EVERY_MS);
		timer.unref();
		ws.once("close", () => clearInterval(timer));
		ping();
	}

	// --- tunnel limits ---
	const connections = new Set(); // { user, socket }
	const socketPings = new WeakMap(); // socket -> { total, count }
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
		if (lockdownState()) return { status: 503 };

		const user = name ?? `ip:${clientIp(req)}`;
		if (openTotal >= settings.maxSockets) return { status: 503 };
		if ((open.get(user) ?? 0) >= settings.maxSocketsPerUser) return { status: 429 };
		if ((bytesToday().get(user) ?? 0) >= limitFor(user)) return { status: 429 };
		return { user };
	}

	// How much of today's data a signed-in person has used, for the person
	// themselves. Days start at midnight UTC, the same as the limit.
	function usageFor(req) {
		const name = settings.openAccess ? null : sessionName(req);
		if (!settings.openAccess && !name) return null;
		const user = name ?? `ip:${clientIp(req)}`;
		const day = new Date(now());
		return {
			type: typeOf(user),
			paused: lockdownState()?.until ?? null,
			used: bytesToday().get(user) ?? 0,
			limit: limitFor(user),
			resetsAt: Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1),
		};
	}

	// Count a socket and its traffic, and cut it off at the daily limit.
	function track(user, socket) {
		const startedAt = now();
		let counted = 0;
		const connection = { user, socket };
		const ping = { total: 0, count: 0 };
		connections.add(connection);
		socketPings.set(socket, ping);
		record("connected", { name: user });
		open.set(user, (open.get(user) ?? 0) + 1);
		openTotal++;
		// After it's on the list, so a pause this starts also disconnects it.
		noteActivity(tunnelsLastMinute, settings.lockdownTunnels, "tunnels");

		const count = () => {
			const total = socket.bytesRead + socket.bytesWritten;
			const bytes = bytesToday();
			bytes.set(user, (bytes.get(user) ?? 0) + total - counted);
			counted = total;
			if (bytes.get(user) >= limitFor(user) && !socket.destroyed) {
				log(`[security] ${user} reached the daily data limit`);
				record("daily-limit", { name: user });
				socket.destroy();
			}
		};
		const timer = setInterval(count, 2000);
		timer.unref();

		socket.once("close", () => {
			clearInterval(timer);
			count();
			connections.delete(connection);
			openTotal--;
			const left = open.get(user) - 1;
			if (left) open.set(user, left);
			else open.delete(user);
			if (!left && !keys.has(user)) pings.delete(user);
			// Who, how long, how much. Deliberately not which sites.
			record("disconnected", {
				name: user,
				seconds: Math.round((now() - startedAt) / 1000),
				bytes: counted,
				ping: ping.count ? Math.round(ping.total / ping.count) : null,
			});
			log(`[tunnel] ${user} disconnected after ${Math.round((now() - startedAt) / 1000)}s, ${(counted / 1048576).toFixed(1)} MB`);
		});
	}

	return { sessionName, sessionCookie, signIn, signOut, checkUpgrade, usageFor, track, setKeyType, noteSiteConnection, startLockdown, endLockdown, lockdownState, setLockdownAuto, watchPing, isAdmin, endAdmin, addKey, removeKey, overview };
}

// ---------------------------------------------------------------------------
// Response headers for our own files
// ---------------------------------------------------------------------------
export const ADMIN_PAGE_POLICY = "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// Games are other people's code. "sandbox" gives this page a throwaway origin, so a
// game can't read Nova's storage or use your session, even if someone opens the page
// directly. The rest lets it talk to the games CDN and nobody else (no ads or trackers).
const GAMES_CDN = "https://cdn.jsdelivr.net";
export const PLAY_PAGE_POLICY = [
	"sandbox allow-scripts allow-pointer-lock",
	"default-src 'none'",
	`script-src 'self' ${GAMES_CDN} 'unsafe-inline' 'unsafe-eval'`,
	`style-src ${GAMES_CDN} 'unsafe-inline'`,
	`img-src ${GAMES_CDN} data: blob:`,
	`media-src ${GAMES_CDN} data: blob:`,
	`font-src ${GAMES_CDN} data:`,
	`connect-src ${GAMES_CDN} data: blob:`,
	"worker-src blob:",
	`base-uri ${GAMES_CDN}`,
	"form-action 'none'",
	"frame-ancestors 'self'",
].join("; ");

export const SECURITY_HEADERS = {
	// Other sites can't put Nova in a frame and trick people into clicking it.
	"Content-Security-Policy": "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "same-origin",
	// Every proxied site shares our origin, so allowing one site to use the
	// camera would allow all of them. Switch these off completely.
	"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), display-capture=()",
};
