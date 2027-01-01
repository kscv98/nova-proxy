// Nova Proxy - what's behind the "GB left" button
//
// The numbers are the server's, from showDataLeft in app.js. Only the "enough for"
// part is a guess: MB per hour or page, on the high side so nobody is promised too much.

"use strict";

const TYPICAL_MB = [["Video in 480p", 700, "hour"], ["Video in 1080p", 3000, "hour"], ["Music", 150, "hour"], ["Web pages", 3, "page"]];

// Two decimals, rounded down like formatBytes.
function exactBytes(bytes) {
	const mb = Math.max(0, bytes) / 1024 ** 2;
	return mb >= 1000 ? (Math.floor(mb / 10) / 100).toFixed(2) + " GB" : formatBytes(bytes);
}

// What was already used when Nova was opened. Starts again if the server's count did.
let usedBefore = null;
function noteUsage({ used, resetsAt }) {
	if (!usedBefore || used < usedBefore.used || resetsAt !== usedBefore.resetsAt) usedBefore = { used: usedBefore ? 0 : used, resetsAt };
	renderDataPanel();
}

function timeUntil(at) {
	const minutes = Math.max(1, Math.ceil((at - Date.now()) / 60000));
	const hours = Math.floor(minutes / 60);
	return [hours && count(hours, "hour"), minutes % 60 && count(minutes % 60, "minute")].filter(Boolean).join(" ");
}

function enoughFor(left, [name, mb, unit]) {
	const amount = left / 1024 ** 2 / mb;
	if (unit === "hour" && amount < 1) return [name, count(Math.floor(amount * 60), "minute")];
	const whole = Math.floor(amount);
	// 4779 pages would sound far more certain than it is.
	const rounded = whole >= 100 ? Math.floor(whole / 10 ** (String(whole).length - 2)) * 10 ** (String(whole).length - 2) : whole;
	return [name, `${rounded.toLocaleString()} ${unit}${rounded === 1 ? "" : "s"}`];
}

let dataPanel = null;
function renderDataPanel() {
	if (!dataPanel?.isConnected || $("menu").hidden) return;
	const list = (rows) => make("dl", { className: "site-facts" }, ...rows.flatMap(([name, value]) => [make("dt", {}, name), make("dd", {}, value)]));
	if (customWisp()) return dataPanel.replaceChildren(note(`Sites load through your own server, ${new URL(customWisp()).host}, so they don't use your data in Nova.`));
	if (!usage) return dataPanel.replaceChildren(note("Loading…"));
	const { type, used, limit, full, resetsAt, ai } = usage;
	const left = full ? 0 : Math.max(0, limit - used);
	const percent = limit ? (left / limit) * 100 : 0;
	const fill = make("i");
	fill.style.width = percent + "%";
	const meter = make("div", { className: `data-meter ${!left ? "empty" : percent < 10 ? "low" : ""}`, role: "img", ariaLabel: `${Math.floor(percent)}% left` }, fill);
	dataPanel.replaceChildren(
		make("p", { className: "data-big" }, make("b", {}, left ? exactBytes(left) : "No data left"), make("span", {}, `of ${formatBytes(limit).replace(".0", "")}`)),
		meter,
		list([
			["Used today", exactBytes(Math.min(used, limit))],
			["Since you opened Nova", exactBytes(used - usedBefore.used)],
			["Fills up again", `in ${timeUntil(resetsAt)}`],
			["", `at ${new Date(resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`],
			...(ai?.ready ? [["Nova AI messages left", String(ai.left)]] : []),
		]),
		...(left ? [make("hr"), make("p", { className: "data-title" }, "Enough for about one of these"), list(TYPICAL_MB.map((kind) => enoughFor(left, kind)))] : []),
		note(full ? "Today's shared free data is used up." : type === "free" ? "Everyone on your Wi-Fi using the free version shares this." : "All devices using your key share this. Games in Nova don't count."));
}

function openDataPanel() {
	dataPanel = make("div", { className: "data-panel" });
	const { right, bottom } = $("data-left").getBoundingClientRect();
	openMenu(right - 320, bottom + 8, [panelHead("Data left today"), dataPanel], "site-menu");
	renderDataPanel();
	showDataLeft(); // the newest numbers
}
$("data-left").addEventListener("click", openDataPanel);
