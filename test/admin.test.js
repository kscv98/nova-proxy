import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuard, loadSettings } from "../security.js";
import { createStore } from "../store.js";

const ADMIN_KEY = "a-long-admin-key-for-tests";
const ENV = { ADMIN_KEY, ACCESS_CODES: "alice:alice-code-123", SESSION_SECRET: "s" };
const make = (store = createStore(), deps = {}, env = {}) => createGuard(loadSettings({ ...ENV, ...env }), { log: () => {}, store, ...deps });
const request = (headers = {}) => ({ url: "/wisp/", headers: { origin: "https://nova.test", host: "nova.test", ...headers }, socket: { remoteAddress: "203.0.113.5" } });
const bearer = (token) => request({ authorization: `Bearer ${token}` });
const withCookie = (guard, name) => request({ cookie: guard.sessionCookie(name, true).split(";")[0] });
const fakeSocket = () => Object.assign(new EventEmitter(), { bytesRead: 0, bytesWritten: 0, destroy() { this.destroyed = true; this.emit("close"); } });
const tempDir = (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
};

test("only the admin key opens the admin page", () => {
	const guard = make();
	const { adminToken, name } = guard.signIn(request(), ADMIN_KEY);
	assert.equal(name, undefined);
	assert.ok(guard.isAdmin(bearer(adminToken)));
	assert.equal(guard.signIn(request(), "alice-code-123").adminToken, undefined);
	for (const req of [request(), bearer(""), bearer("undefined"), bearer(ADMIN_KEY), withCookie(guard, "alice")]) assert.ok(!guard.isAdmin(req));
	guard.endAdmin(bearer(adminToken));
	assert.ok(!guard.isAdmin(bearer(adminToken)));
});

test("admin sessions expire, and no ADMIN_KEY means no admin", () => {
	let time = 1_000_000;
	const guard = make(createStore(), { now: () => time });
	const { adminToken } = guard.signIn(request(), ADMIN_KEY);
	time += 8 * 60 * 60 * 1000;
	assert.ok(!guard.isAdmin(bearer(adminToken)));
	const off = make(createStore(), {}, { ADMIN_KEY: "" });
	assert.equal(off.signIn(request(), "").status, 401);
});

test("weak or reused admin keys stop the server", () => {
	assert.throws(() => loadSettings({ ADMIN_KEY: "short" }));
	assert.throws(() => loadSettings({ ADMIN_KEY, ACCESS_CODES: `alice:${ADMIN_KEY}` }));
});

test("wrong admin guesses count towards the lockout", () => {
	const guard = make();
	for (let i = 0; i < 5; i++) guard.signIn(request(), "not-the-admin-key");
	assert.equal(guard.signIn(request(), ADMIN_KEY).status, 429);
});

test("an added key works, also after a restart, and is never saved as text", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	const { status, key } = guard.addKey("carol");
	assert.equal(status, 201);
	assert.equal(guard.signIn(request(), key).name, "carol");
	assert.equal(make(createStore(dir)).signIn(request(), key).name, "carol");
	for (const file of readdirSync(dir)) assert.ok(!readFileSync(join(dir, file), "utf8").includes(key));
});

test("bad and taken names are refused", () => {
	const guard = make();
	for (const name of ["", "a b", "a.b", "<b>", "x".repeat(33), null, ["a"]]) assert.equal(guard.addKey(name).status, 400);
	assert.equal(guard.addKey("alice").status, 409);
});

test("removing a key disconnects that person, and nobody else, for good", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	const { key } = guard.addKey("carol");
	const [alice, carol] = [fakeSocket(), fakeSocket()];
	guard.track("alice", alice);
	guard.track("carol", carol);
	const cookie = withCookie(guard, "carol");

	assert.equal(guard.removeKey("carol").status, 200);
	assert.ok(carol.destroyed && !alice.destroyed);
	assert.equal(guard.checkUpgrade(cookie).status, 401);
	assert.equal(guard.signIn(request(), key).status, 401);
	assert.equal(make(createStore(dir)).signIn(request(), key).status, 401);

	// A new key with the same name doesn't revive the old cookie.
	guard.addKey("carol");
	assert.equal(guard.checkUpgrade(cookie).status, 401);
	alice.destroy();
});

test("a code from .env stays removed after a restart, until it's changed", (t) => {
	const dir = tempDir(t);
	make(createStore(dir)).removeKey("alice");
	assert.equal(make(createStore(dir)).signIn(request(), "alice-code-123").status, 401);
	assert.equal(make(createStore(dir), {}, { ACCESS_CODES: "alice:alice-new-code" }).signIn(request(), "alice-new-code").name, "alice");
});

test("a damaged keys file stops the server, a damaged history doesn't", (t) => {
	const dir = tempDir(t);
	t.mock.method(console, "warn", () => {});
	writeFileSync(join(dir, "history.json"), "{oops");
	assert.deepEqual(createStore(dir).history, []);
	writeFileSync(join(dir, "keys.json"), "{oops");
	assert.throws(() => createStore(dir));
});

test("ping is measured, and unanswered pings are kept as missed", (t) => {
	t.mock.timers.enable({ apis: ["setInterval"] });
	const guard = make();
	const socket = fakeSocket();
	const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1, sent: [], ping(id) { this.sent.push(id); } });
	guard.track("alice", socket);
	guard.watchPing("alice", ws, socket);
	ws.emit("pong", Buffer.from("")); // wisp-js's own ping
	ws.emit("pong", Buffer.from(ws.sent[0]));
	ws.emit("pong", Buffer.from(ws.sent[0])); // a repeat doesn't count
	t.mock.timers.tick(15_000); // second ping, never answered
	t.mock.timers.tick(15_000);
	const pings = guard.overview().people[0].pings;
	assert.equal(pings.length, 2);
	assert.equal(typeof pings[0].ms, "number");
	assert.equal(pings[1].ms, null);
	ws.emit("close");
	socket.destroy();
	assert.equal(typeof guard.overview().history[0].ping, "number");
});

test("the overview never contains keys or hashes", () => {
	const guard = make();
	const { key } = guard.addKey("carol");
	const text = JSON.stringify(guard.overview());
	for (const secret of [key, "alice-code-123", ADMIN_KEY, "hash"]) assert.ok(!text.includes(secret));
});

test("members get more data, and the type survives a restart", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir), {}, { DAILY_MB_PER_USER: "1", MEMBER_DAILY_MB: "3" });
	const { key } = guard.addKey("dana", "member");
	assert.equal(guard.signIn(request(), key).name, "dana");
	const usage = (g, name) => g.usageFor(withCookie(g, name));
	assert.deepEqual([usage(guard, "dana").type, usage(guard, "dana").limit], ["member", 3 * 1024 * 1024]);
	assert.deepEqual([usage(guard, "alice").type, usage(guard, "alice").limit], ["normal", 1024 * 1024]);

	// 2 MB is over the normal limit but not the member one.
	const socket = fakeSocket();
	guard.track("dana", socket);
	socket.bytesRead = 2 * 1024 * 1024;
	socket.emit("close");
	assert.ok(guard.checkUpgrade(withCookie(guard, "dana")).user);
	assert.equal(make(createStore(dir), {}, { MEMBER_DAILY_MB: "3" }).overview().people.find((p) => p.name === "dana").type, "member");
});

test("key types can be changed, also for .env codes, and bad types are refused", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	assert.equal(guard.addKey("erin", "admin").status, 400);
	assert.equal(guard.addKey("erin", "boss").status, 400);
	assert.equal(guard.setKeyType("alice", "member").status, 200);
	assert.equal(guard.usageFor(withCookie(guard, "alice")).type, "member");
	assert.equal(make(createStore(dir)).usageFor(withCookie(guard, "alice")).type, "member");
	assert.equal(guard.setKeyType("alice", "admin").status, 400);
	assert.equal(guard.setKeyType("nobody", "member").status, 404);
	assert.equal(guard.setKeyType("alice", "normal").status, 200);
	assert.equal(make(createStore(dir)).usageFor(withCookie(guard, "alice")).type, "normal");
	// Changing the type doesn't sign them out.
	assert.ok(guard.checkUpgrade(withCookie(guard, "alice")).user);
});

test("a removed member's name comes back as a normal key", () => {
	const guard = make();
	guard.addKey("fay", "member");
	guard.removeKey("fay");
	guard.addKey("fay");
	assert.equal(guard.usageFor(withCookie(guard, "fay")).type, "normal");
});

test("old keys.json files without types still load", (t) => {
	const dir = tempDir(t);
	writeFileSync(join(dir, "keys.json"), JSON.stringify({ keys: [], removed: [] }));
	assert.equal(make(createStore(dir)).usageFor(withCookie(make(createStore(dir)), "alice")).type, "normal");
	writeFileSync(join(dir, "keys.json"), JSON.stringify({ keys: [], removed: [], types: [] }));
	assert.throws(() => createStore(dir), /damaged/);
});

test("too many site connections pauses everyone but the admin, then it ends", () => {
	let time = 1_000_000;
	const guard = make(createStore(), { now: () => time }, { LOCKDOWN_SITES_PER_MIN: "5", LOCKDOWN_MINUTES: "10" });
	const socket = fakeSocket();
	guard.track("alice", socket);
	for (let i = 0; i < 5; i++) guard.noteSiteConnection();
	assert.equal(guard.lockdownState(), null); // 5 is allowed, more isn't
	guard.noteSiteConnection();
	assert.equal(guard.lockdownState().by, "auto");
	assert.ok(socket.destroyed, "people browsing are disconnected");

	const cookie = withCookie(guard, "alice");
	assert.equal(guard.checkUpgrade(cookie).status, 503);
	assert.equal(guard.signIn(request(), "alice-code-123").status, 503);
	assert.ok(guard.isAdmin(bearer(guard.signIn(request(), ADMIN_KEY).adminToken)), "the admin still gets in");
	assert.ok(guard.usageFor(cookie).paused);

	time += 10 * 60 * 1000;
	assert.equal(guard.lockdownState(), null);
	assert.ok(guard.checkUpgrade(cookie).user, "the same cookie works again afterwards");
	assert.equal(guard.signIn(request(), "alice-code-123").status, 200);
	assert.deepEqual(guard.overview().history.slice(0, 2).map((e) => e.type), ["signed-in", "lockdown-ended"]);
});

test("activity spread over more than a minute doesn't pause anything", () => {
	let time = 1_000_000;
	const guard = make(createStore(), { now: () => time }, { LOCKDOWN_SITES_PER_MIN: "5" });
	for (let i = 0; i < 20; i++) { guard.noteSiteConnection(); time += 15_000; }
	assert.equal(guard.lockdownState(), null);
});

test("opening too many tunnels pauses too, including the tunnel that tipped it", () => {
	const guard = make(createStore(), {}, { LOCKDOWN_TUNNELS_PER_MIN: "2" });
	const sockets = [fakeSocket(), fakeSocket(), fakeSocket()];
	sockets.forEach((socket) => guard.track("alice", socket));
	assert.ok(guard.lockdownState());
	assert.ok(sockets.every((socket) => socket.destroyed));
});

test("strangers can't trigger the pause, and it can be switched off", () => {
	const guard = make(createStore(), {}, { LOCKDOWN_TUNNELS_PER_MIN: "1" });
	for (let i = 0; i < 50; i++) guard.signIn(request({}), "wrong-guess-here"); // locked out, but no pause
	for (let i = 0; i < 50; i++) guard.checkUpgrade(request());
	assert.equal(guard.lockdownState(), null);

	const off = make(createStore(), {}, { LOCKDOWN_AUTO: "false", LOCKDOWN_SITES_PER_MIN: "1" });
	for (let i = 0; i < 10; i++) off.noteSiteConnection();
	assert.equal(off.lockdownState(), null);
	assert.ok(off.startLockdown({ minutes: 1, reason: "test", by: "admin" }), "the button still works when automatic is off");
});

test("the admin can pause and end the pause by hand", () => {
	const guard = make();
	assert.equal(guard.endLockdown(), false);
	guard.startLockdown({ minutes: 5, reason: "started by the admin", by: "admin" });
	assert.equal(guard.overview().lockdown.by, "admin");
	assert.equal(guard.checkUpgrade(withCookie(guard, "alice")).status, 503);
	assert.equal(guard.endLockdown(), true);
	assert.ok(guard.checkUpgrade(withCookie(guard, "alice")).user);
});

test("the admin can switch the automatic pause off and on again", () => {
	const guard = make(createStore(), {}, { LOCKDOWN_SITES_PER_MIN: "2" });
	assert.equal(guard.setLockdownAuto("off").status, 400);
	assert.equal(guard.setLockdownAuto(false).status, 200);
	for (let i = 0; i < 10; i++) guard.noteSiteConnection();
	assert.equal(guard.lockdownState(), null);
	assert.deepEqual([guard.overview().safety.auto, guard.overview().safety.autoFromSettings], [false, true]);
	assert.equal(guard.overview().history[0].type, "safety-net");

	// Turning it back on starts counting afresh, so earlier activity can't trip it.
	guard.setLockdownAuto(true);
	guard.noteSiteConnection();
	guard.noteSiteConnection();
	assert.equal(guard.lockdownState(), null);
	guard.noteSiteConnection();
	assert.ok(guard.lockdownState());
	// A restart goes back to what .env says.
	assert.equal(make(createStore()).overview().safety.auto, true);
});

test("a membership with an end date turns normal by itself", (t) => {
	const dir = tempDir(t);
	let time = Date.UTC(2030, 0, 1);
	const DAY = 24 * 60 * 60 * 1000;
	const deps = { now: () => time };
	const guard = make(createStore(dir), deps);
	assert.equal(guard.addKey("gus", "member", 14).status, 201);
	assert.equal(guard.addKey("hal", "member").status, 201); // forever
	const type = (g, name) => g.overview().people.find((p) => p.name === name).type;
	const cookieType = (g) => g.usageFor(withCookie(g, "alice"));

	time += 14 * DAY - 1;
	assert.equal(type(guard, "gus"), "member");
	assert.equal(guard.setKeyType("alice", "member", 2).status, 200);
	assert.equal(cookieType(guard).memberUntil, time + 2 * DAY);
	time += 1;
	// Ran out while Nova was off.
	const later = make(createStore(dir), deps);
	assert.equal(type(later, "gus"), "normal");
	assert.equal(later.overview().history.filter((e) => e.type === "member-ended").length, 1);

	// Changing the length counts from now; no length means forever.
	later.setKeyType("alice", "member", 30);
	assert.equal(cookieType(later).memberUntil, time + 30 * DAY);
	later.setKeyType("alice", "member");
	time += 3000 * DAY;
	assert.equal(cookieType(later).type, "member");
	assert.equal(type(later, "hal"), "member");

	// Made normal, then a member again: the old end date is gone.
	later.setKeyType("gus", "member", 1);
	later.setKeyType("gus", "normal");
	later.setKeyType("gus", "member");
	time += 5 * DAY;
	assert.equal(type(later, "gus"), "member");
});

test("bad membership lengths are refused", () => {
	const guard = make();
	for (const days of [0, -1, 1.5, "14", 3651, NaN, {}]) {
		assert.equal(guard.addKey("ivy", "member", days).status, 400);
		assert.equal(guard.setKeyType("alice", "member", days).status, 400);
	}
	assert.equal(guard.usageFor(withCookie(guard, "alice")).type, "normal");
});

test("a blocked key can't be used until it's unblocked, even after a restart", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	guard.setKeyType("alice", "member", 14);
	guard.setFree(true); // being blocked doesn't make someone a free visitor
	const cookie = withCookie(guard, "alice");
	const socket = fakeSocket();
	guard.track("alice", socket);

	assert.equal(guard.setBlocked("alice", true).status, 200);
	assert.ok(socket.destroyed);
	for (const g of [guard, make(createStore(dir))]) {
		assert.equal(g.checkUpgrade(cookie).status, 401);
		assert.equal(g.usageFor(cookie), null);
		assert.equal(g.sessionName(cookie), null);
		assert.ok(g.isBlocked(cookie));
		assert.deepEqual(g.signIn(request(), "alice-code-123"), { status: 403, blocked: true });
	}
	assert.equal(guard.signIn(request(), "wrong-code-123").blocked, undefined); // only with the right key

	assert.equal(guard.setBlocked("alice", false).status, 200);
	assert.equal(guard.checkUpgrade(cookie).user, "alice");
	assert.equal(guard.usageFor(cookie).type, "member");
	assert.equal(guard.setBlocked("nobody", true).status, 404);
	assert.equal(guard.setBlocked("alice", "yes").status, 400);

	// A new key with a removed person's name isn't blocked.
	guard.addKey("jo");
	guard.setBlocked("jo", true);
	guard.removeKey("jo");
	assert.equal(guard.signIn(request(), guard.addKey("jo").key).status, 200);
});

test("resetting a key swaps only the code, and survives a restart", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	const { key: old } = guard.addKey("carol", "member", 30);
	const until = guard.overview(request()).people.find((p) => p.name === "carol").memberUntil;
	const [alice, carol] = [fakeSocket(), fakeSocket()];
	guard.track("alice", alice);
	guard.track("carol", carol);
	const cookie = withCookie(guard, "carol");
	const account = guard.accountFor(cookie);

	const { status, key } = guard.resetKey("carol");
	assert.equal(status, 200);
	assert.notEqual(key, old);
	assert.ok(carol.destroyed && !alice.destroyed);
	assert.equal(guard.checkUpgrade(cookie).status, 401);
	for (const now of [guard, make(createStore(dir))]) {
		assert.equal(now.signIn(request(), old).status, 401);
		assert.equal(now.signIn(request(), key).name, "carol");
		const person = now.overview(request()).people.find((p) => p.name === "carol");
		assert.deepEqual([person.type, person.memberUntil], ["member", until]);
		assert.deepEqual(now.accountFor(withCookie(now, "carol")), account);
	}
	assert.equal(guard.resetKey("nobody").status, 404);
	alice.destroy();
});

test("resetting works for .env codes, blocked people and Discord keys", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	const { key } = guard.resetKey("alice");
	guard.claimKey({ id: "123456789", username: "dana" });
	guard.setBlocked("dana", true);
	const dana = guard.resetKey("dana").key;
	const later = make(createStore(dir));
	assert.equal(later.signIn(request(), "alice-code-123").status, 401);
	assert.equal(later.signIn(request(), key).name, "alice");
	assert.equal(later.signIn(request(), dana).status, 403);
	assert.equal(later.claimKey({ id: "123456789", username: "dana2" }).status, 409);
	assert.equal(later.overview(request()).people.find((p) => p.name === "dana").source, "discord");
	assert.equal(later.resetKey("alice").status, 200); // again, now that it isn't from .env
	assert.equal(make(createStore(dir)).signIn(request(), key).status, 401);
});

test("if a reset can't be saved, the old key goes on working", () => {
	const store = createStore();
	const guard = make(store);
	const { key } = guard.addKey("carol");
	store.saveKeys = () => { throw new Error("disk full"); };
	assert.throws(() => guard.resetKey("carol"));
	assert.throws(() => guard.resetKey("alice"));
	assert.equal(guard.signIn(request(), key).name, "carol");
	assert.equal(guard.signIn(request(), "alice-code-123").name, "alice");
	assert.equal(store.removed.length, 0);
});

test("the admin page's look is checked and saved", (t) => {
	const dir = tempDir(t);
	const guard = make(createStore(dir));
	const colors = { accent: "#ff0000", accent2: "#00ff00", bg: "#000000", panel: "#111111" };
	const order = ["keys", "safety", "free", "bugs", "history", "ai", "chat"];
	for (const bad of [null, "x", { title: "x".repeat(41) }, { colors: { ...colors, bg: "red;}" } }, { order: ["keys"] }, { order: [...order.slice(1), "x"] }, { hidden: ["keys", "keys"] }, { compact: 1 }]) assert.equal(guard.setLook(bad).status, 400);
	assert.equal(guard.setLook({ title: " HQ ", colors: { ...colors, extra: 1 }, order, hidden: ["free"], compact: true }).status, 200);
	assert.deepEqual(make(createStore(dir)).overview(request()).look, { title: "HQ", compact: true, order, hidden: ["free"], colors });
});

test("elite members get 15 GB, and can have an end date", (t) => {
	const dir = tempDir(t);
	let time = Date.now();
	const deps = { now: () => time };
	const guard = make(createStore(dir), deps);
	assert.equal(guard.addKey("erin", "elite", 7).status, 201);
	assert.equal(guard.setKeyType("alice", "elite").status, 200);
	const later = make(createStore(dir), deps);
	const person = (name) => later.overview(request()).people.find((p) => p.name === name);
	const MB = 1024 * 1024;
	assert.deepEqual([person("erin").type, person("erin").dailyLimit], ["elite", 15000 * MB]);
	assert.equal(later.usageFor(withCookie(later, "alice")).type, "elite");
	time += 8 * 24 * 60 * 60 * 1000;
	assert.deepEqual([person("erin").type, person("erin").dailyLimit], ["normal", 5000 * MB]);
	assert.equal(later.overview(request()).history.find((e) => e.type === "member-ended").keyType, "elite");
	assert.equal(person("alice").type, "elite"); // forever
	assert.equal(later.setKeyType("alice", "member", 3).status, 200);
	assert.deepEqual([person("alice").type, person("alice").dailyLimit], ["member", 10000 * MB]);
});
