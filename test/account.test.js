import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuard, loadSettings } from "../security.js";
import { createStore } from "../store.js";

const make = (store, env = {}) => createGuard(loadSettings({ ACCESS_CODES: "alice:alice-code-123,free:free-code-1234", SESSION_SECRET: "s", ...env }), { log: () => {}, store });
const request = (cookie) => ({ url: "/", headers: { host: "nova.test", ...(cookie && { cookie: cookie.split(";")[0] }) }, socket: { remoteAddress: "203.0.113.5" } });

test("every account has its own id and key, which survive a restart and a new code", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const guard = make(createStore(dir));
	guard.setFree(true);
	const all = [guard.accountFor(request(guard.sessionCookie("alice", true))), guard.accountFor(request(guard.sessionCookie("free", true))), guard.accountFor(request())];
	assert.equal(new Set(all.flatMap(({ id, key }) => [id, key])).size, 6);
	for (const { key } of all) assert.match(key, /^[0-9a-f]{64}$/);
	const later = make(createStore(dir), { ACCESS_CODES: "alice:another-code-123", SESSION_SECRET: "other" });
	assert.deepEqual(later.accountFor(request(later.sessionCookie("alice", true))), all[0]);
});

test("keys survive a restart even if the free version was never used", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const [first, second] = [0, 1].map(() => { const guard = make(createStore(dir)); return guard.accountFor(request(guard.sessionCookie("alice", true))); });
	assert.deepEqual(first, second);
});

test("nobody gets a key without signing in, and neither does a blocked person", () => {
	const guard = make(createStore());
	assert.equal(guard.accountFor(request()), null);
	assert.equal(guard.accountFor(request("nova_session=alice.99999999999999.forged")), null);
	const cookie = guard.sessionCookie("alice", true);
	guard.setBlocked("alice", true);
	guard.setFree(true);
	assert.equal(guard.accountFor(request(cookie)), null);
});

test("saved data is personal unless it's listed as the browser's", () => {
	const source = readFileSync(new URL("../public/account.js", import.meta.url), "utf8");
	const isPersonal = new Function("BroadcastChannel", `${source}; return isPersonal;`)(class { addEventListener() {} });
	for (const key of ["nova:bookmarks", "nova:history", "nova:pins", "nova:groups", "nova:downloads", "nova:settings", "nova:theme", "nova:wisp", "nova:game:x", "nova:something-new"]) assert.ok(isPersonal(key), key);
	for (const key of ["nova:owner", "nova:termsAccepted", "nova:tour", "example.com@token"]) assert.ok(!isPersonal(key), key);
});
