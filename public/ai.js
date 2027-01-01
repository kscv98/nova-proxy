// Nova Proxy - Nova AI, at nova://ai, for elite members
//
// The chat is kept in this browser. The server passes it on to OpenAI (see ai.js next
// to server.js) and has the daily limits.

"use strict";

const AI_KEY = "nova:ai-chat";
const AI_KEPT = 100; // messages
const AI_MAX_TEXT = 8000; // the same as in the server's ai.js

function readChat() {
	const list = readSaved(AI_KEY, []);
	return Array.isArray(list) ? list.filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string") : [];
}
let chat = null; // read once it's needed, because account.js may still be switching accounts
let answering = null; // { stop, text, node } while an answer comes in
let aiProblem = "";
let aiLeft = null; // messages left today

const REASONS = {
	"signed-out": "You were logged out. Reload Nova and sign in again.",
	"not-elite": "Nova AI is for elite members.",
	paused: "Nova is paused for a moment. Try again soon.",
	off: "Nova AI isn't switched on. Ask the owner.",
	busy: "Nova AI is still answering you somewhere else. Wait for that first.",
	yours: "You used all your messages for today.",
	everyone: "Everyone's messages for today are used up.",
	bad: "That message can't be sent.",
};

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------
// Made with elements and text only, never innerHTML: an answer can contain anything.
function inlineMarkdown(text) {
	const nodes = [];
	const pattern = /`([^`\n]+)`|\*\*(.+?)\*\*|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"*])/g;
	let from = 0;
	for (const match of text.matchAll(pattern)) {
		const [whole, code, bold, italic, label, url, bare] = match;
		nodes.push(text.slice(from, match.index));
		if (code) nodes.push(make("code", {}, code));
		else if (bold) nodes.push(make("strong", {}, ...inlineMarkdown(bold)));
		else if (italic) nodes.push(make("em", {}, ...inlineMarkdown(italic)));
		else {
			// A button, because a real link could be opened outside Nova.
			const link = make("button", { type: "button", className: "ai-link", title: url ?? bare }, label ?? bare);
			link.addEventListener("click", () => openTab(url ?? bare, { after: activeTab.pinned ? null : activeTab }));
			nodes.push(link);
		}
		from = match.index + whole.length;
	}
	nodes.push(text.slice(from));
	return nodes.filter((node) => node !== "");
}

const LIST_ITEM = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;
const TABLE_LINE = /^\s*\|.*\|\s*$/;
function markdown(text) {
	const lines = text.split("\n");
	const blocks = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = /^\s*(```+|~~~+)\s*(\S*)/.exec(line);
		if (fence) {
			const code = [];
			while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i]);
			const copy = make("button", { type: "button", className: "ai-copy" }, "Copy");
			copy.addEventListener("click", () => copyText(code.join("\n")));
			blocks.push(make("div", { className: "ai-code" }, make("div", { className: "ai-code-head" }, make("span", {}, fence[2]), copy), make("pre", {}, make("code", {}, code.join("\n")))));
		} else if (/^#{1,6}\s/.test(line)) {
			blocks.push(make("h3", {}, ...inlineMarkdown(line.replace(/^#+\s+/, "").replace(/\s#+$/, ""))));
		} else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
			blocks.push(make("hr"));
		} else if (LIST_ITEM.test(line)) {
			const number = LIST_ITEM.exec(line)[1];
			const list = make(number ? "ol" : "ul");
			if (number) list.start = Number(number);
			for (; i < lines.length; i++) {
				const item = LIST_ITEM.exec(lines[i]);
				if (item) {
					// Deeper items only get a margin: enough to read, without a tree of lists.
					const node = make("li", {}, ...inlineMarkdown(item[2]));
					if (item[1]) node.value = Number(item[1]); // or bullets in between would count too
					const depth = Math.min(3, Math.floor(/^\s*/.exec(lines[i])[0].length / 2));
					if (list.children.length && depth) node.classList.add("deeper");
					if (Boolean(item[1]) !== Boolean(number)) {
						if (!depth) break;
						node.classList.add("bullet");
					}
					list.append(node);
				} else if (/^\s{2,}\S/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i])) list.lastChild.append(make("br"), ...inlineMarkdown(lines[i].trim()));
				else if (lines[i].trim() || !LIST_ITEM.test(lines[i + 1] ?? "")) break;
			}
			i--;
			blocks.push(list);
		} else if (TABLE_LINE.test(line) && /^[\s|:-]+$/.test(lines[i + 1] ?? "")) {
			const cells = (row, tag) => make("tr", {}, ...row.trim().slice(1, -1).split("|").map((cell) => make(tag, {}, ...inlineMarkdown(cell.trim()))));
			const table = make("table", {}, cells(line, "th"));
			for (i += 2; i < lines.length && TABLE_LINE.test(lines[i]); i++) table.append(cells(lines[i], "td"));
			i--;
			blocks.push(make("div", { className: "ai-table" }, table));
		} else if (line.trim()) {
			const paragraph = make("p", {}, ...inlineMarkdown(line.replace(/^\s*>\s?/, "")));
			while (i + 1 < lines.length && lines[i + 1].trim() && !/^\s*(```|~~~|#{1,6}\s|\|)/.test(lines[i + 1]) && !LIST_ITEM.test(lines[i + 1])) paragraph.append(make("br"), ...inlineMarkdown(lines[++i].replace(/^\s*>\s?/, "")));
			blocks.push(paragraph);
		}
	}
	return blocks;
}

function copyText(text) {
	navigator.clipboard.writeText(text).then(() => toast("Copied"), () => toast("Your browser didn't allow copying."));
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const aiRoom = $("page-ai");
const atBottom = () => aiRoom.scrollHeight - aiRoom.scrollTop - aiRoom.clientHeight < 80;
const toBottom = () => { aiRoom.scrollTop = aiRoom.scrollHeight; };

function messageNode({ role, content }) {
	if (role === "user") return make("div", { className: "ai-mine" }, content);
	const copy = make("button", { type: "button", className: "ai-copy" }, "Copy");
	copy.addEventListener("click", () => copyText(content));
	return make("div", { className: "ai-answer" }, ...markdown(content), copy);
}

const isElite = () => usage?.type === "elite";
function renderAi() {
	chat ??= readChat();
	const known = usage !== null;
	const open = isElite() && (usage.ai?.ready || chat.length > 0);
	$("ai-closed").hidden = !known || open;
	$("ai-closed").textContent = isElite() ? REASONS.off : "Nova AI is for elite members. Ask the owner if you'd like to become one.";
	$("ai-form").hidden = !open;
	$("ai-new").hidden = !open || !chat.length;
	$("ai-start").hidden = !open || chat.length > 0;
	$("ai-messages").hidden = !open;
	if (!open) return;
	$("ai-messages").replaceChildren(...chat.map(messageNode));
	if (answering) $("ai-messages").append(answering.node);
	renderAiState();
	toBottom();
}

function renderAiState() {
	$("ai-send").hidden = Boolean(answering);
	$("ai-stop").hidden = !answering;
	$("ai-problem").hidden = !aiProblem;
	$("ai-problem-text").textContent = aiProblem;
	$("ai-again").hidden = chat.at(-1)?.role !== "user";
	const left = aiLeft ?? usage?.ai?.left;
	$("ai-left").textContent = left === undefined ? "" : `${left} message${left === 1 ? "" : "s"} left today`;
}

// Called with the server's news every half minute. Redraws only if the page opens or closes.
function updateAi() {
	aiLeft = null;
	$("ai-btn").hidden = !isElite();
	if (!pageOpen("ai")) return;
	if ($("ai-form").hidden || !isElite()) renderAi();
	else renderAiState();
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------
function saveChat() {
	chat = chat.slice(-AI_KEPT);
	if (!save(AI_KEY, chat)) toast("This chat couldn't be saved in this browser.");
}

function sendMessage(text) {
	text = text.trim();
	if (!text || answering) return;
	$("ai-input").value = "";
	growInput();
	chat.push({ role: "user", content: text });
	saveChat();
	void getAnswer();
}

async function getAnswer() {
	const stop = new AbortController();
	const node = make("div", { className: "ai-answer waiting" }, make("span", { className: "ai-dots", ariaLabel: "Thinking" }, make("i"), make("i"), make("i")));
	const mine = answering = { stop, text: "", node };
	aiProblem = "";
	renderAi();

	let drawing = false;
	const draw = () => {
		if (drawing) return;
		drawing = true;
		requestAnimationFrame(() => {
			drawing = false;
			if (answering !== mine) return;
			const follow = atBottom();
			node.classList.remove("waiting");
			node.replaceChildren(...markdown(mine.text));
			if (follow) toBottom();
		});
	};

	let problem = "", cut = false, finished = false;
	try {
		const res = await fetch("/api/ai", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ messages: chat.slice(-40) }),
			signal: stop.signal,
		});
		if (!res.ok) problem = REASONS[(await res.json().catch(() => ({}))).reason] ?? "Nova AI can't answer right now.";
		else {
			// One JSON object per line; the last line may still be on its way.
			let rest = "";
			for (const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(); ;) {
				const { value, done } = await reader.read();
				if (done) break;
				const lines = (rest + value).split("\n");
				rest = lines.pop();
				for (const part of lines.map((line) => JSON.parse(line))) {
					if (part.text) { mine.text += part.text; draw(); }
					if (part.left !== undefined) aiLeft = part.left;
					if (part.error) problem = part.error;
					if (part.done) { finished = true; cut = part.cut; }
				}
			}
			if (!finished && !problem) problem = "The connection stopped in the middle of the answer.";
		}
	} catch {
		if (!stop.signal.aborted) problem = "Can't reach Nova. Check your connection.";
	}
	if (answering !== mine) return; // a new chat was started meanwhile
	answering = null;
	if (mine.text) {
		chat.push({ role: "assistant", content: mine.text });
		saveChat();
	}
	if (cut) problem = mine.text ? "That answer got too long and was cut off. Ask it to go on." : "That question took too long to think about. Try a smaller one.";
	else if (finished && !mine.text) problem = "Nova AI gave an empty answer.";
	aiProblem = problem;
	const follow = atBottom(), top = aiRoom.scrollTop;
	renderAi();
	if (!follow) aiRoom.scrollTop = top;
}

function newChat() {
	answering?.stop.abort();
	answering = null;
	aiProblem = "";
	chat = [];
	localStorage.removeItem(AI_KEY);
	renderAi();
	$("ai-input").focus();
}

function growInput() {
	const input = $("ai-input");
	input.style.height = "auto";
	input.style.height = `${Math.min(input.scrollHeight + 2, 200)}px`;
}

$("ai-input").maxLength = AI_MAX_TEXT;
$("ai-input").addEventListener("input", growInput);
$("ai-input").addEventListener("keydown", (e) => {
	// isComposing: Enter is also how you pick a word when typing Japanese, for example.
	if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
	e.preventDefault();
	sendMessage($("ai-input").value);
});
$("ai-form").addEventListener("submit", (e) => { e.preventDefault(); sendMessage($("ai-input").value); });
$("ai-stop").addEventListener("click", () => { answering?.stop.abort(); $("ai-input").focus(); });
$("ai-again").addEventListener("click", () => { if (!answering) void getAnswer(); });
$("ai-new").addEventListener("click", newChat);
$("ai-btn").addEventListener("click", () => openPage("ai"));
for (const button of $("ai-start").querySelectorAll("button")) button.addEventListener("click", () => sendMessage(button.textContent));
