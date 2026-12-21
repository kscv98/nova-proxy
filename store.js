// Nova Proxy - saved data
//
// Two small JSON files in DATA_DIR (./data unless set):
//   keys.json     keys made on the admin page, everyone's key type, and .env
//                 codes removed there
//   history.json  the last HISTORY_LIMIT events
// Keys are saved as SHA-256 hashes. They are long and random, so a copy of the
// file doesn't let anyone work a key out.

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
	const { keys, removed, types = {} } = read("keys.json", { keys: [], removed: [] });
	if (!Array.isArray(keys) || !Array.isArray(removed) || typeof types !== "object" || Array.isArray(types)) {
		throw new Error("keys.json is damaged.");
	}

	let history = [];
	try {
		history = read("history.json", []);
		if (!Array.isArray(history)) history = [];
	} catch {
		console.warn("history.json is damaged, starting a new history.");
	}

	let timer = null;
	function flush() {
		clearTimeout(timer);
		timer = null;
		write("history.json", history);
	}

	return {
		keys, // [{ name, hash, addedAt }]
		removed, // hashes of .env codes removed on the admin page
		types, // name -> "member"; anyone not listed is "normal"
		saveKeys: () => write("keys.json", { keys, removed, types }),
		get history() { return history; },
		record(event) {
			history.push(event);
			if (history.length > HISTORY_LIMIT) history = history.slice(-HISTORY_LIMIT);
			// Wait a moment, so a burst of events is one write.
			timer ??= setTimeout(() => {
				try { flush(); } catch (err) { console.error("Can't save the history:", err.message); }
			}, SAVE_DELAY_MS).unref();
		},
		flush,
	};
}
