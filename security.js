// Nova Proxy - security
//
// Everything that decides WHO may use the tunnel and HOW MUCH lives here.
// server.js decides WHERE the tunnel may go (ports, DNS filter, LAN block).
//
// The page itself is public; the thing worth guarding is the Wisp WebSocket,
// because that is what opens connections from this machine's IP address.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { botSecret } from "./bot/keys.js";
import { createStore } from "./store.js";

const COOKIE = "nova_session";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_CODE_LENGTH = 10;
const MIN_ADMIN_KEY_LENGTH = 16;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const PING_EVERY_MS = 15 * 1000;
const PINGS_KEPT = 120; // per person: 30 minutes
// Normal keys get the basic allowance. Members get more data and tabs, elite members
// the same with even more data. Both can have an end date.
export const KEY_TYPES = ["normal", "member", "elite"];
const isMember = (type) => type === "member" || type === "elite";
const MAX_MEMBER_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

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
		// Lets the Discord bot make keys, once a channel for that is set.
		botSecret: env.DISCORD_TOKEN && env.DISCORD_KEY_CHANNEL_ID ? botSecret(env.DISCORD_TOKEN) : null,
		// Without SESSION_SECRET, restarting the server signs everyone out.
		secret: env.SESSION_SECRET || randomBytes(32).toString("hex"),
		realIpHeader: (env.REAL_IP_HEADER || "").toLowerCase(),
		maxSocketsPerUser: positiveInt(env, "MAX_SOCKETS_PER_USER", 8),
		maxSockets: positiveInt(env, "MAX_SOCKETS", 100),
		dailyBytes: positiveInt(env, "DAILY_MB_PER_USER", 5000) * 1024 * 1024,
		memberDailyBytes: positiveInt(env, "MEMBER_DAILY_MB", 10000) * 1024 * 1024,
		eliteDailyBytes: positiveInt(env, "ELITE_DAILY_MB", 15000) * 1024 * 1024,
		// Nova AI. Its key is set on the admin page, not here.
		ai: {
			model: env.AI_MODEL || "gpt-6-luna",
			baseUrl: (env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
			dailyEach: positiveInt(env, "AI_DAILY_MESSAGES", 100),
			dailyTotal: positiveInt(env, "AI_TOTAL_DAILY_MESSAGES", 500),
		},
		// The free version (switched on from the admin page) needs no key.
		freeDailyBytes: positiveInt(env, "FREE_DAILY_MB", 1000) * 1024 * 1024, // each
		freeTotalBytes: positiveInt(env, "FREE_TOTAL_DAILY_MB", 20000) * 1024 * 1024, // all together
		freeMaxSockets: positiveInt(env, "FREE_MAX_SOCKETS", 40), // all together
		freeMaxSocketsPerUser: positiveInt(env, "FREE_MAX_SOCKETS_PER_USER", 4),
		freeTunnels: positiveInt(env, "FREE_TUNNELS_PER_MIN", 100),
		freeSites: positiveInt(env, "FREE_SITES_PER_MIN", 2000),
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

// The first half of an IPv6 address: "2001:db8::1" -> "2001:db8:0:0".
export function ipv6Block(ip) {
	const [head, tail] = ip.split("%")[0].split("::");
	const start = head ? head.split(":") : [];
	const end = tail ? tail.split(":") : [];
	const gap = tail === undefined ? 0 : 8 - start.length - end.length - (ip.includes(".") ? 1 : 0);
	return [...start, ...Array(Math.max(0, gap)).fill("0"), ...end].slice(0, 4)
		.map((part) => part.toLowerCase().replace(/^0+(?=.)/, "")).join(":");
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------
export function createGuard(settings, { now = Date.now, log = console.log, store = createStore() } = {}) {
	const record = (type, details) => store.record({ at: now(), type, ...details });

	// Everyone who may sign in: name -> { hash, source, addedAt }.
	const keys = new Map();
	for (const { name, hash, addedAt, discordId } of store.keys) keys.set(name, { hash, addedAt, source: discordId ? "discord" : "panel" });
	for (const [name, code] of settings.codes) {
		const hash = hashOf(code);
		if (store.removed.includes(hash)) continue; // removed on the admin page
		if (keys.has(name)) log(`[security] "${name}" is in both .env and the admin page. Using the one from .env.`);
		keys.set(name, { hash, addedAt: null, source: "env" });
	}

	// --- safety net: pause everyone but the admin ---
	// Only activity from people with a key counts. If strangers' requests counted,
	// anyone could pause Nova on purpose just by spamming it. Free visitors are
	// strangers too, so they have their own limits, which pause only them.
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
	const noteSiteConnection = (user = "") => isFree(user)
		? noteFreeActivity(freeSitesLastMinute, settings.freeSites, "site connections")
		: noteActivity(sitesLastMinute, settings.lockdownSites, "site connections");

	// --- free version: no key, a small allowance per network address ---
	// Counting by address on the server means clearing the browser doesn't reset it.
	// People on the same Wi-Fi share an address, so they share the allowance too.
	const freeTunnelsLastMinute = perMinute();
	const freeSitesLastMinute = perMinute();
	let freePausedUntil = 0;
	const isFree = (user) => user.startsWith("free:"); // key names can't contain ":"

	function freeId(req) {
		let ip = clientIp(req).replace(/^::ffff:(?=\d+\.)/i, "");
		// One home gets a whole block of IPv6 addresses (a /64), so count the block.
		if (isIP(ip) === 6) ip = ipv6Block(ip);
		return "free:" + createHmac("sha256", store.free.secret).update(ip).digest("hex").slice(0, 16);
	}

	// For keeping people who share a browser apart, see public/account.js. The key opens
	// that account's saved data. It goes by name, so replacing someone's key loses nothing.
	function accountFor(req) {
		const name = settings.openAccess ? null : sessionName(req);
		if (!name && !settings.openAccess && (!store.free.enabled || isBlocked(req))) return null;
		const who = name ? "key:" + name : settings.openAccess ? "open" : "free";
		const derive = (use) => createHmac("sha256", store.free.secret).update(`account:${use}:${who}`).digest("hex");
		return { id: derive("id").slice(0, 32), key: derive("key") };
	}

	// Who is asking: a key's name, a free visitor, or null for nobody.
	function userOf(req) {
		if (settings.openAccess) return `ip:${clientIp(req)}`;
		if (isBlocked(req)) return null; // not a free visitor instead
		return sessionName(req) ?? (store.free.enabled ? freeId(req) : null);
	}

	const freeBytesToday = () => [...bytesToday()].reduce((sum, [user, bytes]) => sum + (isFree(user) ? bytes : 0), 0);
	const freeSocketsOpen = () => [...open].reduce((sum, [user, count]) => sum + (isFree(user) ? count : 0), 0);

	function disconnectFree() {
		for (const connection of [...connections]) if (isFree(connection.user)) connection.socket.destroy();
	}

	function noteFreeActivity(counter, limit, what) {
		if (counter.add() <= limit || freePausedUntil > now()) return;
		freePausedUntil = now() + settings.lockdownMinutes * MINUTE_MS;
		freeTunnelsLastMinute.clear();
		freeSitesLastMinute.clear();
		disconnectFree();
		log(`[security] paused the free version for ${settings.lockdownMinutes} min: over ${limit} ${what} in a minute`);
		record("free-paused", { minutes: settings.lockdownMinutes, reason: `over ${limit} ${what} in a minute` });
	}

	function setFree(on) {
		if (typeof on !== "boolean") return { status: 400 };
		if (on === store.free.enabled) return { status: 200 };
		store.free.enabled = on;
		if (!on) disconnectFree();
		freePausedUntil = 0;
		record("free-switched", { on, by: "admin" });
		log(`[security] free version switched ${on ? "on" : "off"} by the admin`);
		store.saveFree();
		return { status: 200 };
	}

	// For the sign-in screen.
	const freeOffer = () => (store.free.enabled && !settings.openAccess ? { dailyBytes: settings.freeDailyBytes } : null);

	// Visitors without a key (OPEN_ACCESS) are normal.
	// The end date is checked on every use instead of with a timer, so it still
	// works after a restart or if the computer was asleep when it passed.
	const memberEnded = (name) => store.memberUntil[name] <= now(); // false when there's no end date
	const typeOf = (name) => isFree(name) ? "free"
		: isMember(store.types[name]) && keys.has(name) && !memberEnded(name) ? store.types[name] : "normal";
	const limitFor = (name) => ({ free: settings.freeDailyBytes, member: settings.memberDailyBytes, elite: settings.eliteDailyBytes, normal: settings.dailyBytes })[typeOf(name)];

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

	function cookieName(req) {
		const [name, expiry, signature, extra] = (readCookie(req.headers.cookie, COOKIE) ?? "").split(".");
		if (!signature || extra !== undefined || !keys.has(name)) return null;
		if (!safeEqual(signature, sign(name, expiry))) return null;
		return Number(expiry) > now() ? name : null;
	}
	// A blocked person's cookie stays valid, so unblocking lets them straight back in.
	const isBlocked = (req) => store.blocked.has(cookieName(req));
	const sessionName = (req) => (isBlocked(req) ? null : cookieName(req));

	function sessionCookie(name, secure) {
		const expiry = now() + SESSION_MS;
		// HttpOnly: page scripts can't read it. That matters more than usual here,
		// because every proxied site runs on OUR origin.
		return `${COOKIE}=${name}.${expiry}.${sign(name, expiry)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure ? "; Secure" : ""}`;
	}

	// Returns a cookie that replaces the session with nothing.
	function signOut(req) {
		const name = cookieName(req);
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
		if (store.blocked.has(match)) return { status: 403, blocked: true };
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

	// How long someone is a member: a number of days from now, or null for forever.
	const validDays = (days) => days === null || (Number.isInteger(days) && days >= 1 && days <= MAX_MEMBER_DAYS);
	const saveType = (name, type, until) => {
		if (isMember(type)) store.types[name] = type;
		else delete store.types[name];
		if (isMember(type) && until) store.memberUntil[name] = until;
		else delete store.memberUntil[name];
	};

	// Puts memberships that ran out in the history. They already stopped working.
	function tidyMembers() {
		const ended = Object.keys(store.memberUntil).filter(memberEnded);
		if (!ended.length) return;
		for (const name of ended) {
			record("member-ended", { name, keyType: store.types[name], until: store.memberUntil[name] });
			saveType(name, "normal");
		}
		try { store.saveKeys(); } catch (err) { log(`[security] can't save ended memberships: ${err.message}`); }
	}

	// Returns the new key. This is the only time it can be seen.
	function addKey(name, type = "normal", days = null, discordId = null) {
		if (typeof name !== "string" || !/^[\w-]{1,32}$/.test(name)) return { status: 400 };
		if (!KEY_TYPES.includes(type) || !validDays(days)) return { status: 400 };
		if (keys.has(name)) return { status: 409 };
		const key = randomBytes(12).toString("base64url");
		const entry = { name, hash: hashOf(key), addedAt: now(), ...(discordId && { discordId }) };
		const until = isMember(type) && days ? now() + days * DAY_MS : null;
		store.keys.push(entry);
		saveType(name, type, until);
		if (discordId) store.claims[discordId] = { name, at: now() };
		try {
			store.saveKeys();
		} catch (err) {
			store.keys.pop();
			if (discordId) delete store.claims[discordId];
			saveType(name, "normal");
			throw err;
		}
		keys.set(name, { hash: entry.hash, addedAt: entry.addedAt, source: discordId ? "discord" : "panel" });
		record("key-added", { name, keyType: type, ...(until && { until }), ...(discordId && { discord: true }) });
		return { status: 201, key };
	}

	// --- keys people make themselves in Discord ---
	// One per Discord account, counted by its id: a username can be changed. Removing
	// the key doesn't give them another go, or removing someone would do nothing.
	const isBot = (req) => Boolean(settings.botSecret) && safeEqual((req.headers.authorization ?? "").replace(/^Bearer /, ""), settings.botSecret);

	function claimKey({ id, username } = {}) {
		if (typeof id !== "string" || !/^\d{5,25}$/.test(id) || typeof username !== "string") return { status: 400 };
		const own = store.keys.find((entry) => entry.discordId === id);
		if (own && store.blocked.has(own.name)) return { status: 409, reason: "blocked" };
		if (Object.hasOwn(store.claims, id)) return { status: 409, reason: "already-made" };
		const name = username.replaceAll(".", "-"); // Discord allows dots, key names don't
		// Not "alex-2": a key called alex may well be theirs already, made by the admin.
		if ([...keys.keys()].some((other) => other.toLowerCase() === name.toLowerCase())) return { status: 409, reason: "name-taken" };
		return { ...addKey(name, "normal", null, id), name };
	}

	// People who made a key that was removed since.
	const removedClaims = () => Object.entries(store.claims)
		.filter(([id]) => !store.keys.some((entry) => entry.discordId === id))
		.map(([id, { name }]) => ({ id, name }));

	function allowClaim(id) {
		const claim = removedClaims().find((entry) => entry.id === id);
		if (!claim) return { status: 404 };
		const before = store.claims[id];
		delete store.claims[id];
		try {
			store.saveKeys();
		} catch (err) {
			store.claims[id] = before;
			throw err;
		}
		record("claim-allowed", { name: claim.name });
		return { status: 200 };
	}

	// Takes effect at once for data. Tabs appear or go the next time they open Nova.
	// A new length counts from now and replaces the old end date.
	function setKeyType(name, type, days = null) {
		if (!keys.has(name)) return { status: 404 };
		if (!KEY_TYPES.includes(type) || !validDays(days)) return { status: 400 };
		tidyMembers();
		const until = isMember(type) && days ? now() + days * DAY_MS : null;
		const before = { type: typeOf(name), until: store.memberUntil[name] ?? null };
		if (before.type === type && before.until === until) return { status: 200 };
		saveType(name, type, until);
		try {
			store.saveKeys();
		} catch (err) {
			saveType(name, before.type, before.until);
			throw err;
		}
		record("key-type", { name, keyType: type, ...(until && { until }) });
		return { status: 200 };
	}

	// Blocking keeps the key, its type and its end date, and can be undone.
	function setBlocked(name, on) {
		if (typeof on !== "boolean") return { status: 400 };
		if (!keys.has(name)) return { status: 404 };
		if (store.blocked.has(name) === on) return { status: 200 };
		if (on) {
			// Cut them off first, so a failed save can't leave them connected.
			store.blocked.add(name);
			for (const connection of [...connections]) if (connection.user === name) connection.socket.destroy();
		} else {
			store.blocked.delete(name);
		}
		record(on ? "key-blocked" : "key-unblocked", { name });
		store.saveKeys();
		return { status: 200 };
	}

	// A new code for the same person. Everything else about them stays, and their saved
	// data too: account.js on the page goes by name.
	function resetKey(name) {
		const old = keys.get(name);
		if (!old) return { status: 404 };
		const key = randomBytes(12).toString("base64url");
		const index = store.keys.findIndex((entry) => entry.name === name);
		const before = store.keys[index];
		const entry = { ...before, name, hash: hashOf(key), addedAt: old.addedAt ?? now() };
		if (before) store.keys[index] = entry;
		else store.keys.push(entry);
		// .env still lists the old code, so remember not to accept it after a restart.
		const forget = old.source === "env" && !store.removed.includes(old.hash);
		if (forget) store.removed.push(old.hash);
		try {
			store.saveKeys();
		} catch (err) {
			// The old code goes on working, or they'd have a new one that dies at the next restart.
			if (before) store.keys[index] = before;
			else store.keys.pop();
			if (forget) store.removed.pop();
			throw err;
		}
		// The code is part of what cookies are signed with, so this logs them out everywhere.
		keys.set(name, { hash: entry.hash, addedAt: entry.addedAt, source: entry.discordId ? "discord" : "panel" });
		for (const connection of [...connections]) if (connection.user === name) connection.socket.destroy();
		record("key-reset", { name });
		return { status: 200, key };
	}

	// How the admin page looks. Saved here rather than in the browser, so it's the same on
	// every computer and no proxied site can change it. The page puts colors into its CSS,
	// so only real colors get through.
	const SECTIONS = ["safety", "free", "bugs", "keys", "history", "ai", "chat"];
	const COLOR_NAMES = ["accent", "accent2", "bg", "panel"];
	// A section that's newer than the saved look goes at the bottom.
	const currentLook = () => store.look && { ...store.look, order: [...store.look.order, ...SECTIONS.filter((name) => !store.look.order.includes(name))] };
	function setLook(look) {
		if (!look || typeof look !== "object") return { status: 400 };
		const { title = "", compact = false, colors = null, order = SECTIONS, hidden = [] } = look;
		const sections = (list) => Array.isArray(list) && new Set(list).size === list.length && list.every((name) => SECTIONS.includes(name));
		if (typeof title !== "string" || title.length > 40 || typeof compact !== "boolean") return { status: 400 };
		if (!sections(order) || order.length !== SECTIONS.length || !sections(hidden)) return { status: 400 };
		if (colors !== null && !COLOR_NAMES.every((name) => /^#[0-9a-f]{6}$/i.test(colors?.[name]))) return { status: 400 };
		store.saveLook({ title: title.trim(), compact, order, hidden, colors: colors && Object.fromEntries(COLOR_NAMES.map((name) => [name, colors[name]])) });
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
		store.blocked.delete(name);
		saveType(name, "normal"); // a new key with this name starts as normal
		// .env still lists this code, so remember not to accept it after a restart.
		if (key.source === "env" && !store.removed.includes(key.hash)) store.removed.push(key.hash);
		record("key-removed", { name });
		store.saveKeys();
		return { status: 200 };
	}

	// --- bug reports ---
	const BUGS_KEPT = 200;
	const FREE_BUGS_KEPT = 100; // strangers can't fill the whole list
	const BUGS_PER_HOUR = 5;
	const bugTimes = new Map(); // user -> times of their recent reports

	function addBug(req, { text, page = "" } = {}) {
		const user = userOf(req);
		if (!user) return { status: 401 };
		if (typeof text !== "string" || typeof page !== "string") return { status: 400 };
		text = text.trim();
		if (!text || text.length > 2000 || page.length > 500) return { status: 400 };

		const hourAgo = now() - 60 * MINUTE_MS;
		for (const [key, times] of bugTimes) if (times.at(-1) <= hourAgo) bugTimes.delete(key);
		const recent = (bugTimes.get(user) ?? []).filter((time) => time > hourAgo);
		if (recent.length >= BUGS_PER_HOUR) return { status: 429 };
		const fromFree = store.bugs.filter((bug) => bug.who.startsWith("free:")).length;
		if (store.bugs.length >= BUGS_KEPT || (isFree(user) && fromFree >= FREE_BUGS_KEPT)) return { status: 507 };

		store.bugs.push({ id: randomBytes(8).toString("hex"), at: now(), who: user, text, page });
		try {
			store.saveBugs();
		} catch (err) {
			store.bugs.pop();
			throw err;
		}
		bugTimes.set(user, [...recent, now()]);
		return { status: 201 };
	}

	function removeBug(id) {
		const index = store.bugs.findIndex((bug) => bug.id === id);
		if (index < 0) return { status: 404 };
		store.bugs.splice(index, 1);
		store.saveBugs();
		return { status: 200 };
	}

	function overview(req) {
		tidyMembers();
		// Visitors without a key: OPEN_ACCESS. Free ones are summed up below instead.
		const names = new Set([...keys.keys(), ...[...open.keys()].filter((name) => !isFree(name))]);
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
			free: {
				enabled: store.free.enabled,
				pausedUntil: freePausedUntil > now() ? freePausedUntil : null,
				online: [...open.keys()].filter(isFree).length,
				peopleToday: [...bytesToday().keys()].filter(isFree).length,
				bytesToday: freeBytesToday(),
				dailyLimit: settings.freeDailyBytes,
				totalLimit: settings.freeTotalBytes,
				// Behind Cloudflare without REAL_IP_HEADER, everyone looks like one visitor.
				sharedAddress: Boolean(req && !settings.realIpHeader && req.headers["cf-connecting-ip"]),
			},
			look: currentLook(),
			bugs: store.bugs.toReversed(),
			removedClaims: removedClaims(),
			people: [...names].map((name) => ({
				name,
				type: typeOf(name),
				blocked: store.blocked.has(name),
				memberUntil: store.memberUntil[name] ?? null,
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
	// Free visitors' numbers survive a restart. Everyone else's start again.
	let usage = { day: store.free.day, bytes: new Map(Object.entries(store.free.bytes)) };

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

		const user = userOf(req);
		if (!user) return { status: 401 };
		if (lockdownState()) return { status: 503 };
		if (openTotal >= settings.maxSockets) return { status: 503 };
		if (isFree(user)) {
			if (freePausedUntil > now()) return { status: 503 };
			if (freeSocketsOpen() >= settings.freeMaxSockets || freeBytesToday() >= settings.freeTotalBytes) return { status: 503 };
			if ((open.get(user) ?? 0) >= settings.freeMaxSocketsPerUser) return { status: 429 };
		}
		if ((open.get(user) ?? 0) >= settings.maxSocketsPerUser) return { status: 429 };
		if ((bytesToday().get(user) ?? 0) >= limitFor(user)) return { status: 429 };
		return { user };
	}

	// How much of today's data a signed-in person has used, for the person
	// themselves. Days start at midnight UTC, the same as the limit.
	function usageFor(req) {
		const user = userOf(req);
		if (!user) return null;
		const day = new Date(now());
		tidyMembers();
		return {
			type: typeOf(user),
			...(store.memberUntil[user] && { memberUntil: store.memberUntil[user] }),
			paused: lockdownState()?.until ?? (isFree(user) && freePausedUntil > now() ? freePausedUntil : null),
			// Free visitors used up what they share.
			...(isFree(user) && freeBytesToday() >= settings.freeTotalBytes && { full: true }),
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
		// Free visitors stay out of the history, or strangers could push everything else out.
		const free = isFree(user);
		if (!free) record("connected", { name: user });
		open.set(user, (open.get(user) ?? 0) + 1);
		openTotal++;
		// After it's on the list, so a pause this starts also disconnects it.
		if (free) noteFreeActivity(freeTunnelsLastMinute, settings.freeTunnels, "tunnels");
		else noteActivity(tunnelsLastMinute, settings.lockdownTunnels, "tunnels");

		const count = () => {
			const total = socket.bytesRead + socket.bytesWritten;
			const bytes = bytesToday();
			bytes.set(user, (bytes.get(user) ?? 0) + total - counted);
			counted = total;
			if (free) {
				store.free.day = usage.day;
				store.free.bytes = Object.fromEntries([...bytes].filter(([name]) => isFree(name)));
				store.saveFreeSoon();
			}
			const full = free && freeBytesToday() >= settings.freeTotalBytes;
			if ((full || bytes.get(user) >= limitFor(user)) && !socket.destroyed) {
				log(`[security] ${user} reached the daily data limit${full ? " shared by all free visitors" : ""}`);
				if (!free) record("daily-limit", { name: user });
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
			if (!free) record("disconnected", {
				name: user,
				seconds: Math.round((now() - startedAt) / 1000),
				bytes: counted,
				ping: ping.count ? Math.round(ping.total / ping.count) : null,
			});
			log(`[tunnel] ${user} disconnected after ${Math.round((now() - startedAt) / 1000)}s, ${(counted / 1048576).toFixed(1)} MB`);
		});
	}

	return { sessionName, isBlocked, setBlocked, sessionCookie, signIn, signOut, checkUpgrade, usageFor, track, setKeyType, noteSiteConnection, startLockdown, endLockdown, lockdownState, setLockdownAuto, watchPing, isAdmin, isBot, claimKey, allowClaim, endAdmin, addKey, removeKey, resetKey, setLook, overview, setFree, freeOffer, accountFor, addBug, removeBug };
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
	// camera would allow all of them. Switch these off completely. Screen capture is
	// for Nova's screenshots; the browser asks the person every single time.
	"Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), display-capture=(self)",
};
