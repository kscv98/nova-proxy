// Nova Proxy - Nova AI
//
// Passes elite members' chats on to OpenAI and streams the answers back. It happens here
// and not in the browser because of the API key: whoever has it can spend the owner's
// money, so it never leaves this computer except to go to OpenAI. No chat is saved or
// logged here, only how many messages each person sent today.

import { createHmac } from "node:crypto";

const KEY_FORMAT = /^[\x21-\x7e]{20,300}$/;
const MAX_MESSAGE = 8000; // characters
const MAX_CHAT = 24000; // characters sent along so the AI remembers; older messages drop off
const MAX_MESSAGES = 40;
const MAX_ANSWER_TOKENS = 4000; // with what it uses for thinking
const PING_EVERY_MS = 60 * 1000;
const PING_TIMEOUT_MS = 10 * 1000;
const ANSWER_TIMEOUT_MS = 120 * 1000;

const NO_ANSWER = "OpenAI can't be reached";
// OpenAI's error codes, in words for the admin.
function explain(status, code = "", model) {
	if (status === 401) return "OpenAI doesn't accept this key. It's wrong or was deleted";
	if (/credit|insufficient_quota/.test(code)) return "The OpenAI account is out of credit";
	if (/spend_limit/.test(code)) return "The OpenAI account reached its spending limit";
	if (status === 403) return `This key isn't allowed to use ${model}`;
	if (status === 404) return `This key can't use a model called ${model}`;
	if (status === 429) return "OpenAI says too many requests at once";
	return `OpenAI answered with error ${status}`;
}

export function createAi({ settings, store, now = Date.now, fetch = globalThis.fetch, log = console.log }) {
	const { model, baseUrl, dailyEach, dailyTotal } = settings.ai;
	const busy = new Map(); // name -> the question being answered: one at a time each
	let ping = null; // { at, ms, problem } from the last check
	let chatProblem = null; // from the last chat; a check can't tell that the credit ran out
	let checking = null;

	const today = () => new Date(now()).toISOString().slice(0, 10);
	function counts() {
		if (store.ai.day !== today()) Object.assign(store.ai, { day: today(), counts: {} });
		return store.ai.counts;
	}
	const mine = (name) => Object.hasOwn(counts(), name) ? counts()[name] : 0;
	const total = () => Object.values(counts()).reduce((sum, count) => sum + count, 0);
	function count(name, by) {
		// Not a plain assignment: a key can be called "__proto__".
		Object.defineProperty(counts(), name, { value: Math.max(0, mine(name) + by), enumerable: true, configurable: true, writable: true });
		store.saveAiSoon();
	}

	const errorCode = async (res) => {
		try { const { error } = await res.json(); return `${error?.code ?? ""} ${error?.type ?? ""}`; } catch { return ""; }
	};

	// Asking about the model costs nothing and also tells whether the key works.
	async function tryKey(key) {
		const start = performance.now();
		try {
			const res = await fetch(`${baseUrl}/models/${encodeURIComponent(model)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(PING_TIMEOUT_MS) });
			const ms = Math.round(performance.now() - start);
			return { at: now(), ms, status: res.status, problem: res.ok ? null : explain(res.status, await errorCode(res), model) };
		} catch {
			return { at: now(), ms: null, status: 0, problem: NO_ANSWER };
		}
	}

	function check() {
		const { key } = store.ai;
		if (!key) return Promise.resolve();
		checking ??= tryKey(key).then((result) => { if (store.ai.key === key) ping = result; }).finally(() => { checking = null; });
		return checking;
	}

	// For the admin page. Never the key itself, only its end, to tell two keys apart.
	function status() {
		if (store.ai.key && (!ping || now() - ping.at > PING_EVERY_MS)) void check(); // shown the next time
		return {
			hasKey: Boolean(store.ai.key),
			keyEnd: store.ai.key ? store.ai.key.slice(-4) : null,
			model,
			ping: ping && { at: ping.at, ms: ping.ms },
			problem: ping?.problem ?? chatProblem,
			today: total(),
			limit: dailyTotal,
			each: dailyEach,
		};
	}

	// Only a key OpenAI accepts replaces the old one, so a typo can't break a working AI.
	async function setKey(value) {
		const key = typeof value === "string" ? value.trim() : "";
		if (!KEY_FORMAT.test(key)) return { status: 400, problem: "That doesn't look like an API key" };
		const result = await tryKey(key);
		if (result.problem) return { status: 422, problem: result.problem };
		saveKey(key);
		ping = result;
		return { status: 200 };
	}
	function saveKey(key) {
		const before = store.ai.key;
		store.ai.key = key;
		try {
			store.saveAi();
		} catch (err) {
			store.ai.key = before;
			throw err;
		}
		ping = chatProblem = null;
		store.record({ at: now(), type: "ai-key", on: Boolean(key), by: "admin" });
	}
	const removeKey = () => { if (store.ai.key) saveKey(null); return { status: 200 }; };

	// For the person themselves.
	const forPerson = (name) => ({ ready: Boolean(store.ai.key), left: Math.max(0, Math.min(dailyEach - mine(name), dailyTotal - total())) });

	// The newest messages that fit, starting with one from the person.
	function readChat(messages) {
		if (!Array.isArray(messages) || !messages.length || messages.length > 200) return null;
		if (!messages.every((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())) return null;
		const last = messages.at(-1);
		if (last.role !== "user" || last.content.length > MAX_MESSAGE) return null;
		const chat = [];
		let room = MAX_CHAT;
		for (const { role, content } of messages.slice(-MAX_MESSAGES).reverse()) {
			room -= content.length;
			if (room < 0) break;
			chat.unshift({ role, content });
		}
		while (chat[0].role !== "user") chat.shift();
		return chat;
	}

	// Gives { status, reason } or { status: 200, answer }. answer gives objects:
	// { text } many times, then { done, left, cut } or { error, left }.
	function ask(name, messages, signal) {
		const chat = readChat(messages);
		if (!chat) return { status: 400, reason: "bad" };
		if (!store.ai.key) return { status: 503, reason: "off" };
		if (busy.has(name)) return { status: 429, reason: "busy" };
		if (mine(name) >= dailyEach) return { status: 429, reason: "yours" };
		if (total() >= dailyTotal) return { status: 429, reason: "everyone" };
		const turn = {};
		busy.set(name, turn);
		const done = () => { if (busy.get(name) === turn) busy.delete(name); };
		signal?.addEventListener("abort", done); // they may leave before the answer even starts
		count(name, 1);
		return { status: 200, answer: answer(name, chat, done, AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)].filter(Boolean))) };
	}

	async function* answer(name, chat, done, signal) {
		const { key } = store.ai;
		const day = store.ai.day;
		let started = false;
		// It costs a message only if there was an answer.
		const giveBack = () => { if (!started && store.ai.day === day) count(name, -1); };
		const fail = (problem) => {
			if (store.ai.key === key) chatProblem = problem;
			log(`[ai] ${problem}`); // never what was asked
			giveBack();
			return { error: "Nova AI can't answer right now. Try again in a bit.", left: forPerson(name).left };
		};
		try {
			yield { started: true }; // sent straight away, so nothing in between gives up waiting
			const res = await fetch(`${baseUrl}/responses`, {
				method: "POST",
				headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
				body: JSON.stringify({
					model,
					stream: true,
					store: false, // ask OpenAI not to keep the chat
					instructions: `You are Nova AI, the assistant inside Nova, a browser that runs in a web page. Today is ${today()}. Be friendly and clear, and as short as the question allows. You can use Markdown, but not LaTeX. You can't open web pages or see what the person is browsing.`,
					input: chat,
					max_output_tokens: MAX_ANSWER_TOKENS,
					// OpenAI wants to tell people apart when someone breaks its rules. Not their name.
					safety_identifier: createHmac("sha256", store.free.secret).update(`ai:${name}`).digest("hex"),
					...(/^(gpt-[5-9]|o\d)/.test(model) && { reasoning: { effort: "low" } }),
				}),
				signal,
			});
			if (!res.ok) return yield fail(explain(res.status, await errorCode(res), model));
			for await (const event of readEvents(res.body)) {
				if ((event.type === "response.output_text.delta" || event.type === "response.refusal.delta") && event.delta) {
					started = true;
					yield { text: event.delta };
				} else if (event.type === "response.completed" || event.type === "response.incomplete") {
					chatProblem = null;
					giveBack();
					return yield { done: true, cut: event.type === "response.incomplete", left: forPerson(name).left };
				} else if (event.type === "response.failed" || event.type === "error") {
					const { code } = event.response?.error ?? event.error ?? event;
					return yield fail(explain(500, code ?? "", model));
				}
			}
			yield fail("OpenAI stopped in the middle of an answer");
		} catch {
			// Stopped by the person: nobody is listening any more. It still counts, or stopping
			// each answer just before it starts would be a way around the limit.
			if (!signal.aborted || signal.reason?.name === "TimeoutError") yield fail(signal.aborted ? "OpenAI took too long to answer" : NO_ANSWER);
		} finally {
			done();
		}
	}

	return { status, check, setKey, removeKey, forPerson, ask };
}

// Server-sent events: blocks of "data: {…}" lines with an empty line between them.
async function* readEvents(body) {
	const decoder = new TextDecoder();
	let text = "";
	for await (const chunk of body) {
		text = (text + decoder.decode(chunk, { stream: true })).replaceAll("\r\n", "\n");
		const blocks = text.split("\n\n");
		text = blocks.pop();
		for (const block of blocks) {
			const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5)).join("\n").trim();
			if (data && data !== "[DONE]") yield JSON.parse(data);
		}
	}
}
