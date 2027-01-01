// Nova Proxy - saved data
//
// Small JSON files in DATA_DIR (./data unless set):
//   keys.json     keys made on the admin page, everyone's key type, and .env
//                 codes removed there
//   history.json  the last HISTORY_LIMIT events
//   free.json     whether the free version is on, and what each free visitor used today
//   bugs.json     bug reports
//   look.json     how the admin page looks
//   ai.json       the OpenAI key, and how many AI messages each person sent today.
//                 The key has to be readable to be used, so never share this file.
//   chat.json     the chat's last messages, people's chat names and who is muted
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
	// "secret" turns network addresses into ids, so no address is ever saved. It also makes
	// the keys that lock away people's data in their browsers, so it must never change.
	const free = { enabled: false, secret: randomBytes(32).toString("hex"), day: "", bytes: {} };
	let secretSaved = false;
	try {
		const saved = read("free.json", {});
		if (typeof saved.enabled === "boolean") free.enabled = saved.enabled;
		if (/^[0-9a-f]{64}$/.test(saved.secret)) { free.secret = saved.secret; secretSaved = true; }
		if (typeof saved.day === "string" && saved.bytes && typeof saved.bytes === "object") Object.assign(free, { day: saved.day, bytes: saved.bytes });
	} catch {
		console.warn("free.json is damaged, so the free version is off.");
	}

	if (!secretSaved) write("free.json", free);

	let bugs = [];
	try {
		bugs = read("bugs.json", []);
		if (!Array.isArray(bugs)) bugs = [];
	} catch {
		console.warn("bugs.json is damaged, starting a new list.");
	}

	let look = null; // the normal look
	try {
		look = read("look.json", null);
	} catch {
		console.warn("look.json is damaged, so the admin page has its normal look.");
	}

	const ai = { key: null, day: "", counts: {} };
	try {
		const saved = read("ai.json", {});
		if (typeof saved.key === "string") ai.key = saved.key;
		if (typeof saved.day === "string" && saved.counts && typeof saved.counts === "object") Object.assign(ai, { day: saved.day, counts: saved.counts });
	} catch {
		console.warn("ai.json is damaged, so Nova AI needs its key again.");
	}

	const chat = { on: true, rev: 0, goneFrom: 0, messages: [], gone: [], names: new Map(), muted: new Map() };
	try {
		const { names, muted, ...saved } = read("chat.json", { names: [], muted: [] });
		const maps = { names: new Map(names), muted: new Map(muted) };
		if (Object.keys(saved).length) {
			if (typeof saved.on !== "boolean" || ![saved.rev, saved.goneFrom].every(Number.isSafeInteger) || !Array.isArray(saved.gone)) throw new Error();
			if (!saved.messages.every((m) => Number.isSafeInteger(m.id) && typeof m.text === "string" && Array.isArray(m.reports))) throw new Error();
		}
		Object.assign(chat, saved, maps);
	} catch {
		// Off, because who was muted is lost too.
		chat.on = false;
		console.warn("chat.json is damaged, so the chat starts empty and is off.");
	}

	let timer = null;
	let chatChanged = false;
	const saveChat = () => { chatChanged = false; write("chat.json", { ...chat, names: [...chat.names], muted: [...chat.muted] }); };
	let aiChanged = false;
	const saveAi = () => { aiChanged = false; write("ai.json", ai); };
	let freeChanged = false;
	const saveFree = () => { freeChanged = false; write("free.json", free); };
	function flush() {
		clearTimeout(timer);
		timer = null;
		write("history.json", history);
		if (freeChanged) saveFree();
		if (aiChanged) saveAi();
		if (chatChanged) saveChat();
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
		types, // name -> "member" or "elite"; anyone not listed is "normal"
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
		ai,
		saveAi,
		saveAiSoon() { aiChanged = true; saveSoon(); },
		chat, // see chat.js
		saveChat,
		saveChatSoon() { chatChanged = true; saveSoon(); },
		bugs, // [{ id, at, who, text, page }]
		saveBugs: () => write("bugs.json", bugs),
		get look() { return look; },
		saveLook(wanted) { write("look.json", wanted); look = wanted; },
		flush,
	};
}
