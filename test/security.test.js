import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createGuard, loadSettings, parseBlockedSites } from "../security.js";

const CODES = "alice:alice-code-123,bob:bob-code-4567";
const quiet = { log: () => {} };

function request({ cookie, origin = "https://nova.test", host = "nova.test", url = "/wisp/", ip = "203.0.113.5", ...headers } = {}) {
	return { url, headers: { cookie, origin, host, ...headers }, socket: { remoteAddress: ip } };
}
const make = (env = {}, deps = {}) => createGuard(loadSettings({ ACCESS_CODES: CODES, SESSION_SECRET: "s", ...env }), { ...quiet, ...deps });
const cookieFor = (guard, name) => guard.sessionCookie(name, true).split(";")[0];

test("no codes configured means locked, not open", () => {
	const settings = loadSettings({});
	assert.ok(settings.temporaryCode);
	assert.equal(createGuard(settings, quiet).checkUpgrade(request()).status, 401);
});

test("bad settings stop the server instead of weakening it", () => {
	assert.throws(() => loadSettings({ ACCESS_CODES: "alice:short" }));
	assert.throws(() => loadSettings({ ACCESS_CODES: "no-name-here" }));
	assert.throws(() => loadSettings({ DAILY_MB_PER_USER: "lots" }));
});

test("the right code gives a session that opens the tunnel", () => {
	const guard = make();
	assert.equal(guard.signIn(request(), "alice-code-123").name, "alice");
	assert.equal(guard.checkUpgrade(request({ cookie: cookieFor(guard, "alice") })).user, "alice");
});

test("forged, edited and expired cookies are refused", () => {
	let time = 1_000_000;
	const guard = make({}, { now: () => time });
	const good = cookieFor(guard, "alice");
	assert.equal(guard.checkUpgrade(request({ cookie: good.replace("alice", "bob") })).status, 401);
	assert.equal(guard.checkUpgrade(request({ cookie: good + "x" })).status, 401);
	assert.equal(guard.checkUpgrade(request({ cookie: "nova_session=alice.99999999999999.x" })).status, 401);
	time += 8 * 24 * 60 * 60 * 1000;
	assert.equal(guard.checkUpgrade(request({ cookie: good })).status, 401);
});

test("removing or changing a code signs that person out, and nobody else", () => {
	const before = make();
	const after = make({ ACCESS_CODES: "alice:a-brand-new-code,bob:bob-code-4567" });
	assert.equal(after.checkUpgrade(request({ cookie: cookieFor(before, "alice") })).status, 401);
	assert.equal(after.checkUpgrade(request({ cookie: cookieFor(before, "bob") })).user, "bob");
});

test("five wrong codes lock an IP out, even from the right code", () => {
	let time = 0;
	const guard = make({}, { now: () => time });
	for (let i = 0; i < 5; i++) assert.equal(guard.signIn(request(), "nope").status, 401);
	assert.equal(guard.signIn(request(), "alice-code-123").status, 429);
	assert.equal(guard.signIn(request({ ip: "203.0.113.6" }), "alice-code-123").status, 200);
	time += 15 * 60 * 1000;
	assert.equal(guard.signIn(request(), "alice-code-123").status, 200);
});

test("faking the IP header doesn't dodge the lockout", () => {
	const guard = make({ REAL_IP_HEADER: "x-real-ip" });
	for (let i = 0; i < 5; i++) guard.signIn(request({ "x-real-ip": `198.51.100.${i}` }), "nope");
	assert.equal(guard.signIn(request({ "x-real-ip": "198.51.100.99" }), "nope").status, 429);
	// ...but a header from our own reverse proxy on this machine is believed.
	for (let i = 0; i < 5; i++) guard.signIn(request({ ip: "127.0.0.1", "x-real-ip": "198.51.100.1" }), "nope");
	assert.equal(guard.signIn(request({ ip: "127.0.0.1", "x-real-ip": "198.51.100.2" }), "nope").status, 401);
});

test("other websites and other paths can't reach the tunnel", () => {
	const guard = make();
	const cookie = cookieFor(guard, "alice");
	assert.equal(guard.checkUpgrade(request({ cookie, origin: "https://evil.test" })).status, 403);
	assert.equal(guard.checkUpgrade(request({ cookie, origin: "null" })).status, 403);
	assert.equal(guard.checkUpgrade(request({ cookie, url: "/wisp/example.com:443" })).status, 404);
});

test("socket and daily data limits", () => {
	let time = Date.UTC(2026, 0, 1);
	const guard = make({ MAX_SOCKETS_PER_USER: "2", DAILY_MB_PER_USER: "1" }, { now: () => time });
	const req = request({ cookie: cookieFor(guard, "alice") });
	const sockets = [0, 1].map(() => Object.assign(new EventEmitter(), { bytesRead: 0, bytesWritten: 0, destroy() {} }));
	sockets.forEach((s) => guard.track("alice", s));
	assert.equal(guard.checkUpgrade(req).status, 429);
	sockets[0].emit("close");
	assert.equal(guard.checkUpgrade(req).user, "alice");
	sockets[1].bytesWritten = 2 * 1024 * 1024;
	sockets[1].emit("close");
	assert.equal(guard.checkUpgrade(req).status, 429);
	time += 24 * 60 * 60 * 1000;
	assert.equal(guard.checkUpgrade(req).user, "alice");
});

test("people see only their own data use, and when it resets", () => {
	let time = Date.UTC(2026, 0, 1, 18);
	const guard = make({ DAILY_MB_PER_USER: "10" }, { now: () => time });
	const socket = Object.assign(new EventEmitter(), { bytesRead: 3 * 1024 * 1024, bytesWritten: 0, destroy() {} });
	guard.track("alice", socket);
	socket.emit("close");
	const alice = guard.usageFor(request({ cookie: cookieFor(guard, "alice") }));
	assert.deepEqual(alice, { type: "normal", paused: null, used: 3 * 1024 * 1024, limit: 10 * 1024 * 1024, resetsAt: Date.UTC(2026, 0, 2) });
	assert.equal(guard.usageFor(request({ cookie: cookieFor(guard, "bob") })).used, 0);
	assert.equal(guard.usageFor(request()), null);
	time = Date.UTC(2026, 0, 2, 1);
	assert.equal(guard.usageFor(request({ cookie: cookieFor(guard, "alice") })).used, 0);
});

test("blocked sites cover subdomains but not lookalikes", () => {
	const blocked = (host) => parseBlockedSites("bad.com").some((r) => r.test(host));
	for (const host of ["bad.com", "www.bad.com", "BAD.com", "bad.com."]) assert.ok(blocked(host), host);
	for (const host of ["notbad.com", "bad.com.evil.net", "badxcom"]) assert.ok(!blocked(host), host);
});

test("signing out empties the cookie and is noted once", () => {
	const guard = make();
	const cookie = guard.signOut(request({ cookie: cookieFor(guard, "alice") }));
	assert.match(cookie, /^nova_session=;.*Path=\/;.*Max-Age=0/);
	assert.equal(guard.checkUpgrade(request({ cookie: cookie.split(";")[0] })).status, 401);
	guard.signOut(request()); // nobody signed in
	assert.deepEqual(guard.overview().history.map((e) => [e.type, e.name]), [["signed-out", "alice"]]);
	// The key itself still works.
	assert.equal(guard.signIn(request(), "alice-code-123").status, 200);
});
