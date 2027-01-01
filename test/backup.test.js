import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

// backup.js runs in the page, so give it the few things it uses from there.
const store = new Map();
const context = vm.createContext({
	console, URL, structuredClone, Intl,
	$: () => ({ addEventListener() {} }),
	isWebAddress: (url) => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } },
	readSaved: (key, fallback) => store.get(key) ?? fallback,
	readTheme: () => ({ image: "" }), readSettings: () => ({ history: true }), readProfile: (profile) => profile,
	GROUP_COLORS: ["#111111", "#222222"], MAX_BOOKMARKS: 60, MAX_VISITS: 1000, MAX_DOWNLOADS: 200, MAX_TABS: 10,
});
vm.runInContext(readFileSync(new URL("../public/backup.js", import.meta.url), "utf8"), context);
const run = (name, ...args) => JSON.parse(JSON.stringify(vm.runInContext(name, context)(...args)));
const file = (data, extra) => JSON.stringify({ app: "Nova", format: 1, data, ...extra });

test("other files and newer exports are refused", () => {
	for (const text of ["hello", "null", "[]", "{}", file(null), file({}), file({ "nova:bookmarks": [] }), JSON.stringify({ app: "Other", format: 1, data: {} })]) {
		assert.throws(() => run("readBackup", text));
	}
	assert.throws(() => run("readBackup", file({ "nova:theme": {} }, { format: 2 })), /newer/);
});

test("only things Nova knows are imported, and only if they're safe", () => {
	const data = run("readBackup", file({
		"nova:bookmarks": [{ url: "https://a.test/", title: "A", icon: "data:image/png;base64,AAAA", folder: "School", extra: 1 }, { url: "javascript:alert(1)", title: "Bad" }, null, { url: "https://b.test/", title: { x: 1 }, icon: "https://spy.test/x.png" }],
		"nova:history": [{ url: "https://a.test/", title: "A", at: 5 }, { url: "https://a.test/", at: "yesterday" }],
		"nova:groups": [{ name: "School", color: "red;} body{", tabs: [{ address: "https://a.test/" }] }, { name: "Empty", tabs: [] }],
		"nova:downloads": [{ name: "x", url: "javascript:alert(1)", at: 1 }],
		"nova:termsAccepted": { version: "x" }, "github.com@token": "secret",
	}));
	assert.deepEqual(data, {
		"nova:bookmarks": [{ url: "https://a.test/", title: "A", folder: "School", icon: "data:image/png;base64,AAAA" }, { url: "https://b.test/", title: "" }],
		"nova:history": [{ url: "https://a.test/", title: "A", at: 5 }],
		"nova:groups": [{ name: "School", color: "#111111", collapsed: false, tabs: [{ address: "https://a.test/", title: "" }] }],
		"nova:downloads": [{ name: "x", url: "", size: null, from: "", at: 1 }],
	});
});

test("adding keeps what's here without doubles; replacing doesn't", () => {
	store.set("nova:bookmarks", [{ url: "https://a.test/", title: "Mine" }]);
	store.set("nova:history", [{ url: "https://a.test/", title: "", at: 5 }]);
	const file = { "nova:bookmarks": [{ url: "https://a.test/", title: "Theirs" }, { url: "https://b.test/", title: "B" }], "nova:history": [{ url: "https://b.test/", title: "", at: 9 }, { url: "https://a.test/", title: "", at: 5 }] };
	const added = run("combine", file, true);
	assert.deepEqual(added["nova:bookmarks"].map(({ title }) => title), ["Mine", "B"]);
	assert.deepEqual(added["nova:history"].map(({ at }) => at), [9, 5]);
	assert.deepEqual(run("combine", file, false), file);
});
