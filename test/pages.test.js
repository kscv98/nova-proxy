import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { SECURITY_HEADERS } from "../security.js";

const read = (name) => readFileSync(new URL("../public/" + name, import.meta.url), "utf8");

test("every shortcut is used once and every menu item exists", () => {
	const actions = [...read("shortcuts.js").matchAll(/\{ id: "([\w-]+)".*?keys: "([^"]*)"/g)].map(([, id, keys]) => ({ id, keys }));
	assert.ok(actions.length > 20);
	const keys = actions.map((action) => action.keys).filter(Boolean);
	assert.equal(new Set(keys).size, keys.length);
	const menu = /const MENU = \[([\s\S]*?)\];/.exec(read("menu.js"))[1];
	for (const [, id] of menu.matchAll(/"([\w-]+)"/g)) assert.ok(actions.some((action) => action.id === id), id);
});

test("everything the pages look up exists in index.html", () => {
	const html = read("index.html");
	for (const file of ["bookmarks.js", "suggest.js", "sound.js", "backup.js", "wisp.js", "page-menu.js", "address.js", "devices.js", "chat.js", "profile.js", "tour.js", "pages.js", "history.js", "shortcuts.js", "menu.js", "reader.js", "devtools.js"]) {
		for (const [, id] of read(file).matchAll(/\$\("([\w-]+)"\)/g)) assert.match(html, new RegExp(`id="${id}"`), `${file}: ${id}`);
	}
});

test("the app can be installed, and its icons exist", () => {
	const { icons, start_url, display } = JSON.parse(read("manifest.webmanifest"));
	assert.equal(start_url, "/");
	assert.equal(display, "standalone");
	for (const { src } of icons) assert.ok(existsSync(new URL("../public" + src, import.meta.url)), src);
});

test("screenshots are allowed for Nova, but no site can use the camera or microphone", () => {
	const policy = SECURITY_HEADERS["Permissions-Policy"];
	assert.match(policy, /display-capture=\(self\)/);
	assert.match(policy, /camera=\(\)/);
	assert.match(policy, /microphone=\(\)/);
});
