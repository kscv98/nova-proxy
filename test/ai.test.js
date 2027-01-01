import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAi } from "../ai.js";
import { loadSettings } from "../security.js";
import { createStore } from "../store.js";

const KEY = "test-key-that-is-long-enough";
const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const good = [{ type: "response.created" }, { type: "response.output_text.delta", delta: "Hé" }, { type: "response.output_text.delta", delta: "llo" }, { type: "response.completed" }].map(event).join("");
// A pretend OpenAI. Cuts the answer in pieces of 7 bytes, in the middle of letters too.
function fakeOpenAi(state = {}) {
	state.calls = [];
	return async (url, { headers, body, signal } = {}) => {
		state.calls.push({ url, headers, body: body && JSON.parse(body) });
		if (state.down) throw new TypeError("fetch failed");
		if (headers.Authorization !== `Bearer ${KEY}`) return Response.json({ error: { code: "invalid_api_key" } }, { status: 401 });
		if (!body) return Response.json({ id: "m" });
		if (state.error) return Response.json({ error: { code: state.error } }, { status: 429 });
		const bytes = Buffer.from(state.answer ?? good);
		return new Response(new ReadableStream({ async pull(c) { for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.subarray(i, i + 7)); if (state.hang) await new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason))); c.close(); } }));
	};
}
async function make({ env = {}, state = {}, store = createStore(), now } = {}) {
	const ai = createAi({ settings: loadSettings({ ACCESS_CODES: "a:alice-code-123", ...env }), store, fetch: fakeOpenAi(state), log: () => {}, ...(now && { now }) });
	if (!store.ai.key) await ai.setKey(KEY);
	return { ai, store, state };
}
const hi = [{ role: "user", content: "hi" }];
async function read({ answer }) { const parts = []; for await (const part of answer) parts.push(part); return parts; }
const textOf = (parts) => parts.map((p) => p.text ?? "").join("");

test("an answer comes through in pieces and counts as one message", async () => {
	const { ai, state } = await make({ env: { AI_DAILY_MESSAGES: "2" } });
	const parts = await read(ai.ask("ann", hi));
	assert.equal(textOf(parts), "Héllo");
	assert.deepEqual(parts.at(-1), { done: true, cut: false, left: 1 });
	const { body } = state.calls.at(-1);
	assert.equal(body.store, false);
	assert.ok(!JSON.stringify(body).includes("ann"));
	await read(ai.ask("ann", hi));
	assert.equal(ai.ask("ann", hi).reason, "yours");
	assert.equal(ai.ask("bob", hi).status, 200);
});

test("the shared limit holds, and a new day starts over", async () => {
	let time = Date.UTC(2027, 0, 1, 12);
	const { ai } = await make({ env: { AI_TOTAL_DAILY_MESSAGES: "1" }, now: () => time });
	await read(ai.ask("__proto__", hi));
	assert.equal(ai.ask("bob", hi).reason, "everyone");
	time += 24 * 60 * 60 * 1000;
	assert.equal(ai.ask("bob", hi).status, 200);
});

test("only a key that works replaces the old one, and it's never shown", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "nova-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const { ai, state } = await make({ store: createStore(dir) });
	assert.equal((await ai.setKey("another-key-that-is-long")).status, 422);
	assert.equal((await ai.setKey("short")).status, 400);
	assert.equal((await ai.setKey("has a\nnew line in the middle")).status, 400);
	state.down = true;
	assert.equal((await ai.setKey(KEY + "2")).status, 422);
	assert.equal(createStore(dir).ai.key, KEY);
	assert.ok(!JSON.stringify(ai.status()).includes(KEY));
	assert.equal(ai.status().keyEnd, KEY.slice(-4));
	ai.removeKey();
	assert.equal(createStore(dir).ai.key, null);
	assert.equal(ai.ask("ann", hi).reason, "off");
});

test("a failed answer costs nothing and tells the admin why", async () => {
	const { ai, state } = await make({ env: { AI_DAILY_MESSAGES: "5" } });
	state.error = "credit_balance_exhausted";
	assert.ok((await read(ai.ask("ann", hi))).at(-1).error);
	assert.match(ai.status().problem, /credit/);
	assert.equal(ai.forPerson("ann").left, 5);
	state.error = null;
	await read(ai.ask("ann", hi));
	assert.equal(ai.status().problem, null);
	state.answer = event({ type: "response.output_text.delta", delta: "half" });
	assert.ok((await read(ai.ask("ann", hi))).at(-1).error);
	assert.equal(ai.forPerson("ann").left, 3);
});

test("one answer at a time, and stopping frees the place", async () => {
	const { ai } = await make({ state: { hang: true, answer: event({ type: "response.output_text.delta", delta: "…" }) } });
	const stop = new AbortController();
	const { answer } = ai.ask("ann", hi, stop.signal);
	await answer.next();
	assert.equal((await answer.next()).value.text, "…");
	assert.equal(ai.ask("ann", hi).reason, "busy");
	stop.abort();
	assert.equal((await answer.next()).done, true);
	assert.equal(ai.ask("ann", hi).status, 200);
});

test("strange chats are refused and long ones lose their oldest messages", async () => {
	const { ai, state } = await make();
	const long = "x".repeat(7000);
	for (const bad of [null, [], "hi", [{ role: "system", content: "x" }], [{ role: "user", content: " " }], [{ role: "assistant", content: "x" }], [{ role: "user", content: "x".repeat(8001) }]]) assert.equal(ai.ask("ann", bad).status, 400);
	await read(ai.ask("ann", [...Array(5)].flatMap(() => [{ role: "user", content: long }, { role: "assistant", content: long }]).concat(hi)));
	const { input } = state.calls.at(-1).body;
	assert.deepEqual(input.map((m) => m.role), ["user", "assistant", "user"]);
});
