import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanName, cleanText, createChat } from "../chat.js";
import { createStore } from "../store.js";

function make(store = createStore()) {
	const clock = { time: Date.UTC(2027, 0, 1) };
	const chat = createChat({ store, now: () => clock.time });
	for (const [who, name] of [["real-ann", "Ann"], ["real-bob", "Bob"], ["c", "Cy"], ["d", "Di"]]) chat.join(who, name);
	return { chat, clock, store };
}
const texts = (answer) => answer.messages.map(({ text }) => text);

test("messages reach others, without saying whose key it is", () => {
	const { chat } = make();
	assert.equal(chat.send("real-ann", "hi").status, 201);
	const first = chat.read("real-bob", 0);
	assert.deepEqual(texts(first), ["hi"]);
	assert.ok(!JSON.stringify(first).includes("real-"));
	assert.notEqual(first.messages[0].by, first.me.by);
	assert.equal(chat.read("real-ann", 0).me.by, first.messages[0].by);
	chat.send("real-bob", "hello");
	assert.deepEqual(texts(chat.read("real-bob", first.rev)), ["hello"]); // only what's new
	assert.equal(chat.read("real-bob", 9999).fresh, true); // the server lost its data
});

test("only your own messages can be taken back, and others hear about it", () => {
	const { chat } = make();
	const { id } = chat.send("real-ann", "oops");
	const { rev } = chat.read("real-bob", 0);
	assert.equal(chat.takeBack("real-bob", id).status, 404);
	assert.equal(chat.takeBack("real-ann", id).status, 200);
	assert.deepEqual(chat.read("real-bob", rev).gone, [id]);
});

test("names: one each, and nobody can pretend to be the owner or someone else", () => {
	const { chat } = make();
	for (const name of ["Owner", "nova", "N o v a", "Admin1", "The Real Owner", "ann", "A.n.n"]) assert.equal(chat.join("e", name).reason, "taken", name);
	for (const name of ["", "x", "x".repeat(21), "<b>", "аnn", "An\u202en", null, {}]) assert.ok(chat.join("e", name).status >= 400, String(name));
	assert.equal(cleanName("  Zoë   B "), "Zoë B");
	assert.equal(cleanName("محمد"), "محمد");
	assert.equal(chat.send("e", "hi").reason, "no-name");
	assert.equal(chat.join("real-ann", "Annie").status, 200);
	assert.equal(chat.join("real-ann", "Annabel").reason, "renamed");
});

test("text that's empty, too long or meant to break the page is refused or cleaned", () => {
	for (const text of ["", " \n ", "\u200b\u202e", "x".repeat(501), "a\n".repeat(11) + "a", null, 5, ["a"]]) assert.equal(cleanText(text), null);
	assert.equal(cleanText("a\u202eb\n\n\n\nc"), "ab\n\nc");
	assert.equal(cleanText("e" + "\u0301".repeat(50)).length, 4);
	assert.equal(cleanText("👩‍🚀"), "👩‍🚀");
});

test("too many messages or the same one again are refused", () => {
	const { chat, clock } = make();
	assert.equal(chat.send("c", "a").status, 201);
	assert.equal(chat.send("c", "a").reason, "repeat");
	for (const text of ["b", "c", "d", "e"]) assert.equal(chat.send("c", text).status, 201);
	assert.equal(chat.send("c", "f").reason, "slow");
	assert.equal(chat.send("d", "f").status, 201);
	clock.time += 10_000;
	assert.equal(chat.send("c", "f").status, 201);
});

test("three people's reports hide a message until the admin keeps it", () => {
	const { chat } = make();
	const { id } = chat.send("real-ann", "hm");
	chat.report("real-bob", id); chat.report("real-bob", id); chat.report("c", id);
	assert.equal(chat.report("real-ann", id).status, 404);
	const { rev, messages } = chat.read("d", 0);
	assert.equal(messages.length, 1);
	chat.report("d", id);
	assert.deepEqual(chat.read("d", rev).gone, [id]);
	assert.deepEqual(texts(chat.read("d", 0)), []);
	assert.equal(chat.newest("d").last, 0);
	assert.deepEqual(chat.overview().messages.map(({ who, reports, hidden }) => [who, reports, hidden]), [["real-ann", 3, true]]);
	const after = chat.read("d", 0).rev;
	chat.keep(id);
	assert.deepEqual(texts(chat.read("d", after)), ["hm"]);
	for (const who of ["real-bob", "c", "d"]) chat.report(who, id);
	assert.equal(chat.read("d", 0).messages.length, 1);
});

test("muting stops writing but not reading, ends by itself, and survives a restart", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { chat, clock, store } = make(createStore(dir));
	chat.send("real-ann", "before");
	assert.equal(chat.mute("real-ann", 10).status, 200);
	for (const minutes of [-1, 1.5, "5", undefined]) assert.equal(chat.mute("c", minutes).status, 400);
	store.flush();
	const again = createChat({ store: createStore(dir), now: () => clock.time });
	assert.equal(again.send("real-ann", "x").reason, "muted");
	assert.equal(again.join("real-ann", "Other").reason, "muted");
	assert.deepEqual(texts(again.read("real-ann", 0)), ["before"]);
	assert.equal(again.read("real-ann", 0).me.muted, true);
	clock.time += 10 * 60_000;
	assert.equal(again.send("real-ann", "back").status, 201);
	again.mute("real-ann", null);
	clock.time += 400 * 24 * 3600_000;
	assert.equal(again.send("real-ann", "y").reason, "muted");
	again.mute("real-ann", 0);
	assert.equal(again.send("real-ann", "y").status, 201);
});

test("the owner's messages are marked, and switching off stops everything", () => {
	const { chat } = make();
	assert.equal(chat.say("welcome").status, 201);
	assert.deepEqual(chat.read("c", 0).messages.map(({ name, owner, by }) => [name, owner, by]), [["Owner", true, undefined]]);
	chat.setOn(false);
	for (const answer of [chat.read("c", 0), chat.send("c", "hi"), chat.join("c", "New")]) assert.equal(answer.reason, "off");
	assert.equal(chat.newest("c"), null);
});

test("removing a key clears its name and messages, for whoever gets that key name next", () => {
	const { chat } = make();
	chat.send("real-ann", "secret");
	chat.mute("real-ann", null);
	chat.forget("real-ann");
	const answer = chat.read("real-ann", 0);
	assert.deepEqual([answer.me.name, answer.me.muted, answer.messages.length], [null, false, 0]);
});

test("old messages go, and only the last 200 stay", () => {
	const { chat, clock } = make();
	for (let i = 0; i < 205; i++) { clock.time += 60_000; chat.send("c", `m${i}`); }
	assert.equal(chat.read("d", 0).messages.length, 200);
	clock.time += 8 * 24 * 3600_000;
	assert.equal(chat.read("d", 0).messages.length, 0);
});

test("a damaged file starts an empty chat that's off, because mutes are lost", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	writeFileSync(join(dir, "chat.json"), "{");
	const store = createStore(dir);
	assert.equal(store.chat.on, false);
	assert.equal(store.chat.messages.length, 0);
});
