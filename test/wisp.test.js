import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../public/wisp.js", import.meta.url), "utf8");
const load = (protocol) => new Function("location", "$", "addEventListener", `${source}; return wispAddress;`)(
	{ protocol, host: "nova.test" }, () => ({ addEventListener() {} }), () => {});
const secure = load("https:"), plain = load("http:");

test("Wisp addresses are completed the way people type them", () => {
	assert.equal(secure("example.com/wisp"), "wss://example.com/wisp/");
	assert.equal(secure("https://example.com/wisp/"), "wss://example.com/wisp/");
	assert.equal(secure("wss://example.com"), "wss://example.com/");
	assert.equal(secure("ws://localhost:6001/"), "ws://localhost:6001/");
	assert.equal(plain("ws://example.com/wisp/"), "ws://example.com/wisp/");
});

test("addresses that can't work are refused", () => {
	for (const typed of ["not an address", "ftp://example.com/", "javascript:alert(1)", "wss://me:secret@example.com/", "ws://example.com/"]) assert.throws(() => secure(typed), typed);
});

test("a shared settings file can't change the server", () => {
	assert.doesNotMatch(readFileSync(new URL("../public/backup.js", import.meta.url), "utf8"), /nova:wisp/);
});
