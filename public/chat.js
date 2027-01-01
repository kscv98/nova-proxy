// Nova Proxy - the chat for everyone with a key, at nova://chat
//
// Everything here was typed by someone else, so it's only ever shown as text. The server
// (chat.js next to server.js) decides who may write, and never says whose key it is.

"use strict";

const CHAT_SEEN_KEY = "nova:chat-seen"; // the newest message this person saw
const CHAT_HIDDEN_KEY = "nova:chat-hidden"; // codes of people they don't want to see
const CHAT_EVERY_MS = 2000;
const CHAT_KEPT = 200;
const TOGETHER_MS = 5 * 60 * 1000; // messages this close share one name

let room = { rev: 0, messages: [], me: null, here: 0 };
let roomProblem = ""; // why there's no chat to show, if there isn't
let roomTimer = null;
let renaming = false;

const CHAT_REASONS = {
	"no-key": "The chat is for people with a key.",
	paused: "Nova is paused for a moment. The chat comes back when it ends.",
	off: "The chat is switched off right now.",
	muted: "You're muted, so you can't write here.",
	"bad-name": "Use 2 to 20 letters or numbers. Spaces, dots, - and _ are fine too.",
	taken: "That name is taken. Try another one.",
	renamed: "You changed your name just now. Wait 10 minutes before the next one.",
	"no-name": "Pick a chat name first.",
	bad: "That can't be sent. Keep it under 500 characters and 10 lines.",
	slow: "That's a lot of messages. Wait a few seconds.",
	repeat: "You just sent that.",
};

async function askChat(path = "", method = "GET", body) {
	try {
		const res = await fetch("/api/chat" + path, { method, cache: "no-store", ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
		const data = await res.json().catch(() => ({}));
		return { ok: res.ok, status: res.status, data, problem: res.ok ? "" : CHAT_REASONS[data.reason] ?? "That didn't work. Try again." };
	} catch {
		return { ok: false, status: 0, data: {}, problem: "Can't reach Nova. Check your connection." };
	}
}

const hiddenPeople = () => { const list = readSaved(CHAT_HIDDEN_KEY, []); return Array.isArray(list) ? list.filter((by) => typeof by === "string") : []; };
const shownMessages = () => { const hidden = hiddenPeople(); return room.messages.filter((message) => message.owner || !hidden.includes(message.by)); };

// ---------------------------------------------------------------------------
// Getting news, only while someone is looking
// ---------------------------------------------------------------------------
let asking = null;
function getNews() {
	return asking ??= (async () => {
		const { ok, status, data, problem } = await askChat(`?since=${room.rev}`);
		if (!ok) {
			// One lost answer isn't worth a message when there's a chat on the screen.
			if (status || !room.me) roomProblem = problem;
			if (status) room = { rev: 0, messages: [], me: null, here: 0 };
			return drawRoom();
		}
		const changed = data.fresh || data.gone.length || data.messages.length || roomProblem || !room.me || room.me.name !== data.me.name;
		const known = new Map(data.fresh ? [] : room.messages.map((message) => [message.id, message]));
		for (const id of data.gone) known.delete(id);
		for (const message of data.messages) known.set(message.id, message);
		room = { rev: data.rev, me: data.me, here: data.here, messages: [...known.values()].sort((a, b) => a.id - b.id).slice(-CHAT_KEPT) };
		roomProblem = "";
		if (changed) drawRoom();
		else drawRoomState();
	})().finally(() => { asking = null; });
}

const lookingAtChat = () => pageOpen("chat") && !document.hidden && !$("page-chat").hidden;
function startChat() {
	drawRoom();
	clearTimeout(roomTimer);
	const once = async () => {
		if (!pageOpen("chat")) return;
		if (lookingAtChat()) await getNews();
		clearTimeout(roomTimer); // the page may have been opened again meanwhile
		roomTimer = setTimeout(once, CHAT_EVERY_MS);
	};
	roomTimer = setTimeout(once, 0); // the page is only shown after this returns
}

function noteSeen() {
	const last = shownMessages().at(-1)?.id ?? 0;
	if (!lookingAtChat() || last === readSaved(CHAT_SEEN_KEY, 0)) return;
	save(CHAT_SEEN_KEY, last);
	updateChatButton();
}

// Called with the server's news every half minute.
function updateChatButton() {
	const button = $("chat-btn");
	button.hidden = !signedInName;
	const last = usage?.chat?.last ?? 0;
	button.classList.toggle("unread", last > readSaved(CHAT_SEEN_KEY, 0) && !lookingAtChat());
	button.title = button.classList.contains("unread") ? "New messages" : "";
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const chatPage = $("page-chat");
const chatAtBottom = () => chatPage.scrollHeight - chatPage.scrollTop - chatPage.clientHeight < 80;
const chatToBottom = () => { chatPage.scrollTop = chatPage.scrollHeight; $("chat-newer").hidden = true; };

// Links open in Nova, never outside it.
function withLinks(text) {
	const nodes = [];
	let from = 0;
	for (const { 0: url, index } of text.matchAll(/https?:\/\/[^\s<>]*[^\s<>().,;:!?'"*]/g)) {
		const link = make("button", { type: "button", className: "ai-link" }, url);
		link.addEventListener("click", () => tabsAllowed ? openTab(url, { after: activeTab.pinned ? null : activeTab }) : navigate(url));
		nodes.push(text.slice(from, index), link);
		from = index + url.length;
	}
	return [...nodes, text.slice(from)].filter((node) => node !== "");
}

const chatTime = (at) => {
	const date = new Date(at), time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
};

function chatAvatar({ name, owner }) {
	const node = make("span", { className: "avatar", ariaHidden: "true" }, owner ? "✦" : [...name][0].toUpperCase());
	const color = owner ? "" : PROFILE_COLORS[[...name].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % PROFILE_COLORS.length];
	node.style.background = color || "var(--accent)";
	node.style.color = color ? textOn(color) : "var(--on-accent)";
	return node;
}

function openMessageMenu(button, message) {
	const mine = message.by === room.me?.by;
	const { right, bottom } = button.getBoundingClientRect();
	openMenu(right - 220, bottom + 4, [
		{ label: "Copy", action: () => copyText(message.text) },
		mine && { label: "Delete", action: () => changeMessage(message, "", "DELETE", "") },
		!mine && !message.owner && { label: "Report to the owner", action: () => changeMessage(message, "/report", "POST", "Reported. The owner will see it.") },
		!mine && !message.owner && { label: `Hide everything from ${message.name}`, action: () => hidePerson(message) },
	].filter(Boolean));
}

async function changeMessage({ id }, path, method, done) {
	const { ok, status, problem } = await askChat(`/${id}${path}`, method);
	if (!ok && status !== 404) return toast(problem);
	if (done) toast(done);
	void getNews();
}

function hidePerson({ by, name }) {
	if (!save(CHAT_HIDDEN_KEY, [...new Set([...hiddenPeople(), by])].slice(-200))) return toast("This browser's storage is full, so that wasn't saved.");
	toast(`You won't see ${name}'s messages any more.`);
	drawRoom();
}

function drawMessages() {
	const nodes = [];
	let last = null;
	for (const message of shownMessages()) {
		const mine = message.by !== undefined && message.by === room.me?.by;
		const joined = last && last.by === message.by && last.name === message.name && message.at - last.at < TOGETHER_MS;
		const more = make("button", { type: "button", className: "chat-more", title: "More", ariaLabel: `More for ${message.name}'s message`, ariaHasPopup: "menu" }, "⋯");
		more.addEventListener("click", () => openMessageMenu(more, message));
		const text = make("p", { className: "chat-text" }, ...withLinks(message.text));
		const body = make("div", { className: "chat-body" });
		if (!joined) body.append(make("div", { className: "chat-name" },
			make("b", {}, message.name), ...(message.owner ? [make("span", { className: "chat-tag" }, "Runs Nova")] : mine ? [make("span", { className: "chat-you" }, "you")] : []),
			make("time", { dateTime: new Date(message.at).toISOString() }, chatTime(message.at))));
		body.append(text);
		nodes.push(make("div", { className: `chat-message${joined ? " joined" : ""}${message.owner ? " owner" : ""}`, title: new Date(message.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) }, joined ? make("span") : chatAvatar(message), body, more));
		last = message;
	}
	$("chat-messages").replaceChildren(...(nodes.length ? nodes : [make("p", { className: "hint chat-empty" }, "Nobody has written anything yet. Say hi!")]));
}

let newestDrawn = 0;
function drawRoom() {
	const follow = chatAtBottom() || !newestDrawn, top = chatPage.scrollTop;
	const open = Boolean(room.me) && !roomProblem;
	const naming = open && (renaming || !room.me.name) && !room.me.muted;
	$("chat-closed").hidden = open || !roomProblem;
	$("chat-closed").textContent = roomProblem;
	$("chat-messages").hidden = !open;
	if (naming && $("chat-join").hidden) $("chat-name").value = room.me.name ?? readProfile().name.slice(0, 20);
	$("chat-join").hidden = !naming;
	$("chat-rename-cancel").hidden = !room.me?.name;
	$("chat-form").hidden = !open || naming;
	if (!open) newestDrawn = 0;
	else drawMessages();
	drawRoomState();
	if (!open) return;
	const newest = shownMessages().at(-1)?.id ?? 1;
	if (follow) chatToBottom();
	else {
		chatPage.scrollTop = top;
		if (newest > newestDrawn) $("chat-newer").hidden = false;
	}
	newestDrawn = newest;
	noteSeen();
}

function drawRoomState() {
	const { me, here } = room;
	$("chat-here").textContent = me ? `${here} here now` : "";
	$("chat-rename").hidden = !me?.name || me.muted || renaming;
	$("chat-rename").textContent = me?.name ? "Change name" : "";
	$("chat-unhide").hidden = !me || !hiddenPeople().length;
	$("chat-input").disabled = $("chat-send").disabled = Boolean(me?.muted);
	$("chat-input").placeholder = !me?.muted ? "Message everyone" : me.mutedUntil ? `You're muted until ${new Date(me.mutedUntil).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "You're muted";
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------
let sending = false;
async function sendToChat() {
	const input = $("chat-input"), text = input.value.trim();
	if (!text || sending) return;
	sending = true;
	$("chat-problem").textContent = "";
	const { ok, problem } = await askChat("", "POST", { text });
	sending = false;
	if (!ok) $("chat-problem").textContent = problem; // what they typed stays
	else {
		if (input.value.trim() === text) input.value = "";
		growChatInput();
	}
	await asking; // that one may have been asked before the message arrived
	await getNews();
	if (ok) chatToBottom();
}

function growChatInput() {
	const input = $("chat-input");
	input.style.height = "auto";
	input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
}

$("chat-input").addEventListener("input", () => { growChatInput(); $("chat-problem").textContent = ""; });
$("chat-input").addEventListener("keydown", (e) => {
	if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
	e.preventDefault();
	void sendToChat();
});
$("chat-form").addEventListener("submit", (e) => { e.preventDefault(); void sendToChat(); });

$("chat-join").addEventListener("submit", async (e) => {
	e.preventDefault();
	$("chat-join-problem").textContent = "";
	const { ok, problem } = await askChat("/name", "PUT", { name: $("chat-name").value });
	if (!ok) return void ($("chat-join-problem").textContent = problem);
	renaming = false;
	await asking;
	await getNews();
	drawRoom();
	chatToBottom();
	$("chat-input").focus();
});
$("chat-rename").addEventListener("click", () => { renaming = true; $("chat-join-problem").textContent = ""; drawRoom(); $("chat-name").select(); });
$("chat-rename-cancel").addEventListener("click", () => { renaming = false; drawRoom(); });
$("chat-unhide").addEventListener("click", () => { localStorage.removeItem(CHAT_HIDDEN_KEY); drawRoom(); });
$("chat-newer").addEventListener("click", chatToBottom);
chatPage.addEventListener("scroll", () => { if (chatAtBottom()) $("chat-newer").hidden = true; });
$("chat-btn").addEventListener("click", () => openPage("chat"));
document.addEventListener("visibilitychange", () => { if (lookingAtChat()) void getNews(); });
