// Nova Proxy - the chat for everyone with a key
//
// People pick a chat name, because the name on a key can be someone's real name. Only the
// admin page sees which key wrote what; everyone else gets a code that stands for it.
// Browsers ask for news every few seconds instead of keeping a connection open, which
// works through every tunnel. "rev" goes up with every change, so they only get what's new.

import { createHmac } from "node:crypto";

const KEPT = 200; // messages
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 500;
const MAX_LINES = 10;
const FLOOD = 5; // messages
const FLOOD_MS = 10 * 1000;
const REPEAT_MS = 30 * 1000;
const RENAME_MS = 10 * 60 * 1000;
const HERE_MS = 15 * 1000;
const HIDE_AT = 3; // reports from different people hide a message until the admin looks
const MAX_MUTE_MINUTES = 365 * 24 * 60;

// Names that would make someone look like they run Nova.
const RESERVED = /^(the|real|nova|official)*(admins?|administrator|owner|mods?|moderator|staff|nova|novaai|system|support)+\d*$/;

const INVISIBLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export function cleanName(value) {
	if (typeof value !== "string" || value.length > 100) return null;
	const name = value.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
	if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]{1,19}$/u.test(name) || /\p{M}{3}/u.test(name)) return null;
	// Latin mixed with another alphabet is how "аlex" gets to look like "alex".
	if (/\p{Script=Latin}/u.test(name) && /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(name)) return null;
	return name;
}
const sameName = (name) => name.toLowerCase().replace(/[ _.-]/g, "");

export function cleanText(value) {
	if (typeof value !== "string" || value.length > MAX_TEXT * 2) return null;
	const text = value.replaceAll("\r\n", "\n").normalize("NFC").replace(INVISIBLE, "")
		.replace(/(\p{M}{3})\p{M}+/gu, "$1") // piles of accents spill over other messages
		.replace(/\n{3,}/g, "\n\n").trim();
	return /[\p{L}\p{N}\p{P}\p{S}]/u.test(text) && text.length <= MAX_TEXT && text.split("\n").length <= MAX_LINES ? text : null;
}

export function createChat({ store, now = Date.now }) {
	const { chat } = store;
	const here = new Map(); // key name -> when they last asked
	const recent = new Map(); // key name -> their last messages, [{ at, text }]
	const renamed = new Map(); // key name -> when

	const codeFor = (who) => createHmac("sha256", store.free.secret).update(`chat:${who}`).digest("hex").slice(0, 16);
	const find = (id) => chat.messages.find((message) => message.id === Number(id));
	const isHidden = (message) => !message.kept && message.reports.length >= HIDE_AT;
	// undefined: not muted, null: until unmuted, or a time.
	function mutedUntil(who) {
		const until = chat.muted.get(who);
		if (until === undefined || until === null || until > now()) return until;
		chat.muted.delete(who);
		store.saveChatSoon();
	}

	function tidy() {
		const old = now() - KEPT_MS;
		const keep = chat.messages.filter((message) => message.at > old).slice(-KEPT);
		if (keep.length === chat.messages.length) return;
		chat.messages = keep;
		store.saveChatSoon();
	}

	// For browsers that already have the message.
	function tellGone(message) {
		chat.gone = [...chat.gone.filter(({ id }) => id !== message.id), { id: message.id, rev: ++chat.rev }];
		// Browsers that are further behind than the list start over.
		if (chat.gone.length > KEPT) chat.goneFrom = chat.gone.shift().rev;
		store.saveChatSoon();
	}

	function add(message) {
		const rev = ++chat.rev;
		const added = { id: rev, rev, at: now(), reports: [], ...message };
		chat.messages.push(added);
		tidy();
		store.saveChatSoon();
		return added;
	}

	// --- for everyone ---
	function read(who, since) {
		if (!chat.on) return { status: 503, reason: "off" };
		tidy();
		here.set(who, now());
		for (const [name, at] of here) if (now() - at > HERE_MS) here.delete(name);
		since = Number(since);
		const fresh = !Number.isSafeInteger(since) || since <= 0 || since > chat.rev || since < chat.goneFrom;
		const until = mutedUntil(who);
		return {
			status: 200,
			rev: chat.rev,
			fresh,
			here: here.size,
			me: { name: chat.names.get(who) ?? null, by: codeFor(who), muted: until !== undefined, mutedUntil: until ?? null },
			gone: fresh ? [] : chat.gone.filter(({ rev }) => rev > since).map(({ id }) => id),
			messages: chat.messages.filter((message) => (fresh || message.rev > since) && !isHidden(message))
				.map(({ id, at, who: by, name, text }) => ({ id, at, name, text, ...(by === null ? { owner: true } : { by: codeFor(by) }) })),
		};
	}

	function join(who, wanted) {
		if (!chat.on) return { status: 503, reason: "off" };
		if (mutedUntil(who) !== undefined) return { status: 403, reason: "muted" };
		const name = cleanName(wanted);
		if (!name) return { status: 400, reason: "bad-name" };
		const before = chat.names.get(who);
		if (before === name) return { status: 200 };
		if (RESERVED.test(sameName(name))) return { status: 409, reason: "taken" };
		for (const [other, taken] of chat.names) if (other !== who && sameName(taken) === sameName(name)) return { status: 409, reason: "taken" };
		if (before && now() - (renamed.get(who) ?? -Infinity) < RENAME_MS) return { status: 429, reason: "renamed" };
		chat.names.set(who, name);
		if (before) renamed.set(who, now());
		store.saveChatSoon();
		return { status: 200 };
	}

	function send(who, value) {
		if (!chat.on) return { status: 503, reason: "off" };
		if (mutedUntil(who) !== undefined) return { status: 403, reason: "muted" };
		const name = chat.names.get(who);
		if (!name) return { status: 409, reason: "no-name" };
		const text = cleanText(value);
		if (!text) return { status: 400, reason: "bad" };
		const mine = (recent.get(who) ?? []).filter(({ at }) => now() - at < REPEAT_MS);
		if (mine.filter(({ at }) => now() - at < FLOOD_MS).length >= FLOOD) return { status: 429, reason: "slow" };
		if (mine.some((message) => message.text === text)) return { status: 429, reason: "repeat" };
		recent.set(who, [...mine, { at: now(), text }]);
		return { status: 201, id: add({ who, name, text }).id };
	}

	// People can only take back what they wrote themselves.
	function takeBack(who, id) {
		const message = find(id);
		if (!message || message.who !== who) return { status: 404 };
		return remove(id);
	}

	function report(who, id) {
		const message = find(id);
		if (!message || message.who === null || message.who === who) return { status: 404 };
		if (message.kept || message.reports.includes(who)) return { status: 200 };
		message.reports.push(who);
		if (isHidden(message)) tellGone(message);
		store.saveChatSoon();
		return { status: 200 };
	}

	// For the dot on the chat button. Nobody needs a dot for their own message.
	const newest = (who) => chat.on ? { last: chat.messages.findLast((message) => message.who !== who && !isHidden(message))?.id ?? 0 } : null;

	// --- for the admin page ---
	function remove(id) {
		const message = find(id);
		if (!message) return { status: 404 };
		chat.messages.splice(chat.messages.indexOf(message), 1);
		tellGone(message);
		return { status: 200 };
	}
	function removeAll(who) {
		for (const message of chat.messages.filter((message) => message.who === who)) remove(message.id);
		return { status: 200 };
	}
	// The reports were wrong: show it again, and ignore new ones.
	function keep(id) {
		const message = find(id);
		if (!message) return { status: 404 };
		Object.assign(message, { kept: true, reports: [], rev: ++chat.rev });
		chat.gone = chat.gone.filter((gone) => gone.id !== message.id);
		store.saveChatSoon();
		return { status: 200 };
	}
	// minutes: null for until you unmute them, 0 to unmute.
	function mute(who, minutes) {
		if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_MUTE_MINUTES)) return { status: 400 };
		if (minutes === 0) chat.muted.delete(who);
		else chat.muted.set(who, minutes === null ? null : now() + minutes * 60 * 1000);
		store.record({ at: now(), type: minutes === 0 ? "chat-unmuted" : "chat-muted", name: who, ...(minutes && { minutes }) });
		store.saveChat();
		return { status: 200 };
	}
	function say(value) {
		if (!chat.on) return { status: 503 };
		const text = cleanText(value);
		if (!text) return { status: 400 };
		add({ who: null, name: "Owner", text });
		return { status: 201 };
	}
	function setOn(on) {
		if (typeof on !== "boolean") return { status: 400 };
		if (chat.on === on) return { status: 200 };
		chat.on = on;
		store.record({ at: now(), type: "chat-switched", on, by: "admin" });
		store.saveChat();
		return { status: 200 };
	}
	// The key is gone. Whoever gets a key with this name next is someone else.
	function forget(who) {
		for (const map of [chat.names, chat.muted, here, recent, renamed]) map.delete(who);
		removeAll(who);
		store.saveChatSoon();
	}
	function overview() {
		tidy();
		return {
			on: chat.on,
			here: [...here.values()].filter((at) => now() - at <= HERE_MS).length,
			messages: chat.messages.map((message) => ({ id: message.id, at: message.at, who: message.who, name: message.name, text: message.text, reports: message.reports.length, hidden: isHidden(message) })).reverse(),
			muted: [...chat.muted.keys()].filter((who) => mutedUntil(who) !== undefined).map((who) => ({ who, name: chat.names.get(who) ?? null, until: chat.muted.get(who) })),
		};
	}

	return { read, join, send, takeBack, report, newest, remove, removeAll, keep, mute, say, setOn, forget, overview };
}
