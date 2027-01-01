import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMailboxes } from "../devices.js";

const id = (n) => String(n).padStart(32, "0");
const setup = () => { let time = 1e12; const box = createMailboxes({ now: () => time }); return { ...box, wait: (ms) => { time += ms; } }; };

test("a page goes to the chosen device once", () => {
	const { checkIn, send } = setup();
	checkIn("alice", { id: id(1), name: "Laptop" });
	assert.deepEqual(checkIn("alice", { id: id(2), name: "Phone" }).devices.map((d) => d.name), ["Laptop"]);
	assert.equal(send("alice", { from: id(1), to: id(2), url: "https://a.test/", title: "A\n" }).status, 200);
	assert.deepEqual(checkIn("alice", { id: id(1) }).waiting, []);
	const [page] = checkIn("alice", { id: id(2), name: "Phone" }).waiting;
	assert.equal(page.url + page.title + page.from.length, "https://a.test/A6");
	assert.deepEqual(checkIn("alice", { id: id(2) }).waiting, []);
});

test("nobody can see or reach another key's devices", () => {
	const { checkIn, send } = setup();
	checkIn("alice", { id: id(1) });
	assert.deepEqual(checkIn("bob", { id: id(2) }).devices, []);
	assert.equal(send("bob", { from: id(2), to: id(1), url: "https://a.test/" }).status, 404);
	assert.deepEqual(checkIn("bob", { id: id(1) }).waiting, []);
});

test("only web addresses, and never more than the limits", () => {
	const { checkIn, send, wait } = setup();
	for (let n = 0; n < 15; n++) { checkIn("alice", { id: id(n) }); wait(1000); }
	assert.equal(checkIn("alice", { id: id(14) }).devices.length, 9);
	for (const url of ["javascript:alert(1)", "data:text/html,x", "", null, "https://a.test/" + "x".repeat(2000)]) assert.equal(send("alice", { from: id(14), to: id(13), url }).status, 400);
	const sent = Array.from({ length: 12 }, () => send("alice", { from: id(14), to: id(13), url: "https://a.test/" }).status);
	assert.equal(sent.filter((status) => status === 200).length, 10);
	assert.equal(checkIn("alice", { id: "../etc" }).status, 400);
	assert.equal(checkIn("alice").status, 400);
	wait(8 * 864e5);
	assert.deepEqual(checkIn("alice", { id: id(1) }).devices, []);
});

test("QR codes have the right size, and long addresses are refused", () => {
	const makeQr = new Function(readFileSync(new URL("../public/qr.js", import.meta.url), "utf8") + "; return makeQr;")();
	assert.equal(makeQr("https://a.test/").length, 21);
	assert.equal(makeQr("x".repeat(1273)).length, 117);
	assert.equal(makeQr("x".repeat(1274)), null);
});
