// Nova Proxy - saved data
//
// Small JSON files in DATA_DIR (./data unless set):
//   keys.json     keys made on the admin page, everyone's key type, and .env
//                 codes removed there
//   history.json  the last HISTORY_LIMIT events
//   free.json     whether the free version is on, and what each free visitor used today
//   bugs.json     bug reports
// Keys are saved as SHA-256 hashes. They are long and random, so a copy of the
// file doesn't let anyone work a key out.

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HISTORY_LIMIT = 1000;
const SAVE_DELAY_MS = 2000;

// dir = null keeps everything in memory (used by the tests).
export function createStore(dir = null) {
	if (dir) mkdirSync(dir, { recursive: true, mode: 0o700 });

	function read(file, fallback) {
		if (!dir || !existsSync(join(dir, file))) return fallback;
		return JSON.parse(readFileSync(join(dir, file), "utf8"));
	}

	// Write a new file, then swap it in, so a crash halfway can't leave half a file.
	function write(file, data) {
		if (!dir) return;
		const path = join(dir, file);
		writeFileSync(path + ".tmp", JSON.stringify(data, null, "\t"), { mode: 0o600 });
		renameSync(path + ".tmp", path);
	}

	// A damaged keys.json stops the server: guessing could let a removed key back in.
	// Files from before key types have no "types": everyone in them is normal.
	const { keys, removed, types: savedTypes = {}, memberUntil: savedUntil = {}, claims = {}, blocked: savedBlocked = [] } = read("keys.json", { keys: [], removed: [] });
	if (!Array.isArray(keys) || !Array.isArray(removed) || typeof savedTypes !== "object" || Array.isArray(savedTypes)) {
		throw new Error("keys.json is damaged.");
	}
	// Something that isn't a date would never run out.
	if (!savedUntil || typeof savedUntil !== "object" || !Object.values(savedUntil).every(Number.isFinite)) throw new Error("keys.json is damaged.");
	if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error("keys.json is damaged.");
	if (!Array.isArray(savedBlocked)) throw new Error("keys.json is damaged.");
	const blocked = new Set(savedBlocked);
	// No built-in properties: people pick their own names, and one could be "constructor".
	const types = Object.assign(Object.create(null), savedTypes);
	const memberUntil = Object.assign(Object.create(null), savedUntil);

	let history = [];
	try {
		history = read("history.json", []);
		if (!Array.isArray(history)) history = [];
	} catch {
		console.warn("history.json is damaged, starting a new history.");
	}

	// Damaged means off: strangers get in only if the admin really switched it on.
	// "secret" turns network addresses into ids, so no address is ever saved.
	const free = { enabled: false, secret: randomBytes(32).toString("hex"), day: "", bytes: {} };
	try {
		const saved = read("free.json", {});
		if (typeof saved.enabled === "boolean") free.enabled = saved.enabled;
		if (/^[0-9a-f]{64}$/.test(saved.secret)) free.secret = saved.secret;
		if (typeof saved.day === "string" && saved.bytes && typeof saved.bytes === "object") Object.assign(free, { day: saved.day, bytes: saved.bytes });
	} catch {
		console.warn("free.json is damaged, so the free version is off.");
	}

	let bugs = [];
	try {
		bugs = read("bugs.json", []);
		if (!Array.isArray(bugs)) bugs = [];
	} catch {
		console.warn("bugs.json is damaged, starting a new list.");
	}

	let timer = null;
	let freeChanged = false;
	const saveFree = () => { freeChanged = false; write("free.json", free); };
	function flush() {
		clearTimeout(timer);
		timer = null;
		write("history.json", history);
		if (freeChanged) saveFree();
	}
	// Wait a moment, so a burst of changes is one write.
	const saveSoon = () => {
		timer ??= setTimeout(() => {
			try { flush(); } catch (err) { console.error("Can't save to the data folder:", err.message); }
		}, SAVE_DELAY_MS).unref();
	};

	return {
		keys, // [{ name, hash, addedAt, discordId }], discordId only if made in Discord
		removed, // hashes of .env codes removed on the admin page
		types, // name -> "member"; anyone not listed is "normal"
		memberUntil, // name -> when membership ends (ms); members not listed keep it forever
		claims, // Discord user id -> { name, at }: who made their one key, kept after it's removed
		blocked, // names whose key exists but may not be used
		saveKeys: () => write("keys.json", { keys, removed, types, memberUntil, claims, blocked: [...blocked] }),
		get history() { return history; },
		record(event) {
			history.push(event);
			if (history.length > HISTORY_LIMIT) history = history.slice(-HISTORY_LIMIT);
			saveSoon();
		},
		free,
		saveFree,
		saveFreeSoon() { freeChanged = true; saveSoon(); },
		bugs, // [{ id, at, who, text, page }]
		saveBugs: () => write("bugs.json", bugs),
		flush,
	};
}
