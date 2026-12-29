import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botSecret, requestKey } from "../bot/keys.js";
import { createGuard, loadSettings } from "../security.js";
import { createStore } from "../store.js";

const TOKEN = "discord-token-for-tests";
const ENV = { ADMIN_KEY: "a-long-admin-key-for-tests", ACCESS_CODES: "Alice:alice-code-123", SESSION_SECRET: "s", DISCORD_TOKEN: TOKEN, DISCORD_KEY_CHANNEL_ID: "1" };
const make = (store = createStore(), env = {}) => createGuard(loadSettings({ ...ENV, ...env }), { log: () => {}, store });
const request = (headers = {}) => ({ headers, socket: { remoteAddress: "203.0.113.5" } });
const bearer = (token) => request({ authorization: `Bearer ${token}` });
const sam = { id: "100000000000000001", username: "sam.b_1" };

test("one key per Discord account, even with a new username or after a restart", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const guard = make(createStore(dir));
	const { status, name, key } = guard.claimKey(sam);
	assert.deepEqual([status, name], [201, "sam-b_1"]);
	assert.equal(guard.signIn(request(), key).name, "sam-b_1");
	const person = guard.overview().people.find((p) => p.name === name);
	assert.deepEqual([person.type, person.source], ["normal", "discord"]);

	const later = make(createStore(dir));
	for (const username of ["sam.b_1", "renamed"]) assert.equal(later.claimKey({ id: sam.id, username }).reason, "already-made");
	assert.equal(later.signIn(request(), key).name, "sam-b_1");
});

test("a removed key stays gone until the admin allows another", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const guard = make(createStore(dir));
	const { name, key } = guard.claimKey(sam);
	assert.equal(guard.allowClaim(sam.id).status, 404); // they still have a key
	assert.deepEqual(guard.overview().removedClaims, []);
	guard.removeKey(name);
	assert.equal(guard.signIn(request(), key).status, 401);

	const later = make(createStore(dir));
	assert.equal(later.claimKey(sam).reason, "already-made");
	assert.deepEqual(later.overview().removedClaims, [{ id: sam.id, name }]);
	assert.equal(later.allowClaim(sam.id).status, 200);
	assert.equal(later.claimKey(sam).status, 201);
	assert.equal(later.claimKey(sam).status, 409);
});

test("nobody can take over or double up on an existing key", () => {
	const guard = make();
	assert.equal(guard.claimKey({ id: "100000000000000002", username: "alice" }).reason, "name-taken");
	assert.equal(guard.claimKey({ id: "100000000000000003", username: "constructor" }).status, 201);
	assert.equal(guard.claimKey({ id: "100000000000000004", username: "__proto__" }).status, 201);
	assert.ok(guard.overview().people.every((p) => p.type === "normal" && p.memberUntil === null));
	for (const bad of [undefined, {}, { id: "__proto__", username: "x" }, { id: 5, username: "x" }, { id: sam.id, username: "a b" }, { id: sam.id, username: "" }]) {
		assert.equal(guard.claimKey(bad).status, 400);
	}
	assert.equal(guard.claimKey(sam).status, 201); // a refused try doesn't use up their one key
});

test("only the bot may ask, and the bot isn't an admin", () => {
	const guard = make();
	assert.ok(guard.isBot(bearer(botSecret(TOKEN))));
	assert.ok(!guard.isAdmin(bearer(botSecret(TOKEN))));
	for (const req of [request(), bearer(""), bearer("null"), bearer(TOKEN), bearer(ENV.ADMIN_KEY), bearer(botSecret("other"))]) assert.ok(!guard.isBot(req));
	const off = make(createStore(), { DISCORD_KEY_CHANNEL_ID: "" });
	for (const token of ["", "null", botSecret(TOKEN)]) assert.ok(!off.isBot(bearer(token)));
});

test("the bot's answers", async () => {
	const answer = (status, body) => requestKey({ novaUrl: "http://nova.test", token: TOKEN, user: sam, fetchFn: async () => ({ status, json: async () => body }) });
	const made = await answer(201, { key: "abc-_123", name: "sam-b_1" });
	assert.match(made, /`abc-_123`/);
	assert.match(made, /sam-b\\_1/); // or Discord would turn _1_ into italics
	assert.match(await answer(409, { reason: "already-made" }), /one per person/);
	assert.match(await answer(409, { reason: "name-taken" }), /already a key with your username/);
	assert.match(await answer(401, {}), /restart Nova/);
	assert.match(await requestKey({ novaUrl: "http://nova.test", token: TOKEN, user: sam, fetchFn: async () => { throw new Error("offline"); } }), /isn't answering/);
});
