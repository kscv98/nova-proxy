import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGuard, ipv6Block, loadSettings } from "../security.js";
import { createStore } from "../store.js";

const MB = 1024 * 1024;
const make = (store = createStore(), env = {}, deps = {}) =>
	createGuard(loadSettings({ ACCESS_CODES: "alice:alice-code-123", SESSION_SECRET: "s", ...env }), { log: () => {}, store, ...deps });
const request = (ip = "203.0.113.5", headers = {}) => ({ url: "/wisp/", headers: { origin: "https://nova.test", host: "nova.test", ...headers }, socket: { remoteAddress: ip } });
const alice = (guard) => request("203.0.113.5", { cookie: guard.sessionCookie("alice", true).split(";")[0] });
const fakeSocket = (bytes = 0) => Object.assign(new EventEmitter(), { bytesRead: bytes, bytesWritten: 0, destroy() { this.destroyed = true; this.emit("close"); } });
const use = (guard, ip, bytes) => {
	const socket = fakeSocket(bytes);
	guard.track(guard.checkUpgrade(request(ip)).user, socket);
	socket.destroy();
};

test("the free version is off until the admin switches it on, and stays as set", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const guard = make(createStore(dir));
	assert.equal(guard.checkUpgrade(request()).status, 401);
	assert.equal(guard.freeOffer(), null);
	assert.equal(guard.setFree("yes").status, 400);
	guard.setFree(true);
	assert.match(guard.checkUpgrade(request()).user, /^free:[0-9a-f]{16}$/);
	assert.equal(guard.checkUpgrade(alice(guard)).user, "alice");
	assert.ok(make(createStore(dir)).freeOffer());
});

test("a free allowance belongs to the network address and survives a restart", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const store = createStore(dir);
	const guard = make(store);
	guard.setFree(true);
	assert.equal(guard.usageFor(request()).limit, 1000 * MB);
	use(guard, "203.0.113.5", 1000 * MB);
	assert.equal(guard.checkUpgrade(request()).status, 429);
	assert.ok(guard.checkUpgrade(request("203.0.113.6")).user);
	store.flush();
	const after = make(createStore(dir));
	assert.equal(after.checkUpgrade(request()).status, 429);
	assert.doesNotMatch(readFileSync(join(dir, "free.json"), "utf8"), /203\.0\.113/); // no addresses saved
});

test("the allowance comes back the next day", () => {
	let time = Date.UTC(2026, 0, 1, 12);
	const guard = make(createStore(), {}, { now: () => time });
	guard.setFree(true);
	use(guard, "203.0.113.5", 1000 * MB);
	time += 24 * 60 * 60 * 1000;
	assert.ok(guard.checkUpgrade(request()).user);
});

test("changing the last part of an IPv6 address doesn't give a new allowance", () => {
	assert.equal(ipv6Block("2001:db8::1"), "2001:db8:0:0");
	assert.equal(ipv6Block("2001:0DB8:1:2:3:4:5:6"), "2001:db8:1:2");
	assert.equal(ipv6Block("::1"), "0:0:0:0");
	const guard = make();
	guard.setFree(true);
	const user = (ip) => guard.checkUpgrade(request(ip)).user;
	assert.equal(user("2001:db8:1:2::1"), user("2001:db8:1:2:ffff::9"));
	assert.notEqual(user("2001:db8:1:2::1"), user("2001:db8:1:3::1"));
	assert.equal(user("::ffff:203.0.113.5"), user("203.0.113.5"));
});

test("free visitors can't use up what people with a key need", () => {
	const guard = make(createStore(), { FREE_MAX_SOCKETS: "3", FREE_MAX_SOCKETS_PER_USER: "2", FREE_TOTAL_DAILY_MB: "10" });
	guard.setFree(true);
	const open = (ip) => { const socket = fakeSocket(); guard.track(guard.checkUpgrade(request(ip)).user, socket); return socket; };
	const sockets = [open("203.0.113.1"), open("203.0.113.1")];
	assert.equal(guard.checkUpgrade(request("203.0.113.1")).status, 429);
	sockets.push(open("203.0.113.2"));
	assert.equal(guard.checkUpgrade(request("203.0.113.3")).status, 503);
	assert.equal(guard.checkUpgrade(alice(guard)).user, "alice");
	sockets.forEach((socket) => socket.destroy());
	use(guard, "203.0.113.4", 10 * MB);
	assert.equal(guard.checkUpgrade(request("203.0.113.5")).status, 503);
	assert.ok(guard.usageFor(request()).full);
	assert.equal(guard.checkUpgrade(alice(guard)).user, "alice");
});

test("a flood of free visitors pauses only the free version", () => {
	const guard = make(createStore(), { FREE_TUNNELS_PER_MIN: "3", FREE_MAX_SOCKETS_PER_USER: "8" });
	guard.setFree(true);
	const person = fakeSocket();
	guard.track("alice", person);
	const sockets = Array.from({ length: 4 }, () => fakeSocket());
	for (const socket of sockets) guard.track(guard.checkUpgrade(request()).user, socket);
	assert.ok(sockets.every((socket) => socket.destroyed));
	assert.equal(guard.checkUpgrade(request()).status, 503);
	assert.equal(guard.lockdownState(), null);
	assert.ok(!person.destroyed);
	assert.equal(guard.checkUpgrade(alice(guard)).user, "alice");
	person.destroy();
});

test("switching the free version off disconnects free visitors only, and they leave no history", () => {
	const store = createStore();
	const guard = make(store);
	guard.setFree(true);
	const free = fakeSocket(), person = fakeSocket();
	guard.track(guard.checkUpgrade(request()).user, free);
	guard.track("alice", person);
	guard.setFree(false);
	assert.ok(free.destroyed && !person.destroyed);
	assert.ok(!store.history.some((event) => event.name?.startsWith("free:")));
	assert.ok(!guard.overview().people.some(({ name }) => name.startsWith("free:")));
	person.destroy();
});

test("bug reports need access, have limits, and can be removed", () => {
	const guard = make();
	const report = { text: "  Xbox is blank  ", page: "https://play.xbox.com/" };
	assert.equal(guard.addBug(request(), report).status, 401);
	for (const bad of [undefined, {}, { text: "   " }, { text: 5 }, { text: "x".repeat(2001) }, { text: "x", page: {} }]) assert.equal(guard.addBug(alice(guard), bad).status, 400);
	for (let i = 0; i < 5; i++) assert.equal(guard.addBug(alice(guard), report).status, 201);
	assert.equal(guard.addBug(alice(guard), report).status, 429);
	const [bug] = guard.overview().bugs;
	assert.deepEqual([bug.who, bug.text, bug.page], ["alice", "Xbox is blank", "https://play.xbox.com/"]);
	assert.equal(guard.removeBug(bug.id).status, 200);
	assert.equal(guard.removeBug(bug.id).status, 404);
	assert.equal(guard.overview().bugs.length, 4);
});

test("free visitors can't fill the whole bug list", () => {
	const guard = make();
	guard.setFree(true);
	for (let i = 0; i < 100; i++) assert.equal(guard.addBug(request(`203.0.113.${i}`), { text: "spam" }).status, 201);
	assert.equal(guard.addBug(request("198.51.100.1"), { text: "spam" }).status, 507);
	assert.equal(guard.addBug(alice(guard), { text: "real" }).status, 201);
});
