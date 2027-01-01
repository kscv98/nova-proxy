// Nova Proxy - the address bar: search engines, short addresses and the right-click menu
//
// The home screen's search box gets the same menu. Shift and touch keep the browser's own.

"use strict";

const SEARCH_ENGINES = {
	duckduckgo: ["DuckDuckGo", "https://duckduckgo.com/?q=%s"],
	google: ["Google", "https://www.google.com/search?q=%s"],
	bing: ["Bing", "https://www.bing.com/search?q=%s"],
	brave: ["Brave Search", "https://search.brave.com/search?q=%s"],
	ecosia: ["Ecosia", "https://www.ecosia.org/search?q=%s"],
};
const searchUrl = (text) => SEARCH_ENGINES[readSettings().engine][1].replace("%s", () => encodeURIComponent(text));

// ---------------------------------------------------------------------------
// What the bar says
// ---------------------------------------------------------------------------
const addressBar = $("bar-input");
const usingBar = () => document.activeElement === addressBar || (!$("menu").hidden && menuOwner === addressBar);

// "http://" always stays, because it means the connection isn't encrypted.
const shortAddress = (address) => address.replace(/^https:\/\/(www\.)?/i, "").replace(/^([^/?#]+)\/$/, "$1");
const barAddress = (tab) => readSettings().fullUrls || usingBar() ? shownAddress(tab) : shortAddress(shownAddress(tab));

// Short only while nobody is using it, so copying and editing get the whole address.
addressBar.addEventListener("focus", () => {
	if (!activeTab || readSettings().fullUrls || addressBar.value !== shortAddress(shownAddress(activeTab))) return;
	addressBar.value = shownAddress(activeTab);
	addressBar.select();
});
addressBar.addEventListener("blur", (e) => {
	if (!activeTab || $("menu").contains(e.relatedTarget) || addressBar.value !== shownAddress(activeTab)) return;
	const address = barAddress(activeTab);
	if (addressBar.value !== address) addressBar.value = address; // setting it would clear the undo list
});

// ---------------------------------------------------------------------------
// The menu
// ---------------------------------------------------------------------------
const oneLine = (text) => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

// Only if the browser already allows it, because asking on every right-click would be annoying.
async function peekClipboard() {
	try {
		if ((await navigator.permissions.query({ name: "clipboard-read" })).state !== "granted") return null;
		return oneLine(await navigator.clipboard.readText());
	} catch {
		return null;
	}
}

function pasteLabel(text) {
	if (!text) return "Paste and go or search";
	const short = (words) => words.length > 24 ? words.slice(0, 24) + "…" : words;
	return /^nova:/i.test(text) || toUrl(text) !== searchUrl(text) ? `Paste and go to ${short(shortAddress(text))}` : `Paste and search for “${short(text)}”`;
}

async function openBoxMenu(input, e) {
	if (!e.isTrusted || e.shiftKey || e.pointerType === "touch" || !activeTab) return;
	e.preventDefault();
	input.focus();
	const { selectionStart: start, selectionEnd: end } = input;
	const canUndo = document.queryCommandEnabled("undo");
	const box = input.getBoundingClientRect();
	const [x, y] = e.clientX || e.clientY ? [e.clientX, e.clientY] : [box.left, box.bottom]; // opened with the keyboard
	closeSuggestions();
	const copied = await Promise.race([peekClipboard(), new Promise((done) => setTimeout(done, 200, null))]);

	// Through the browser's own commands, so Ctrl+Z can take them back.
	const edit = (command, text) => {
		input.focus();
		input.setSelectionRange(start, end);
		return document.execCommand(command, false, text);
	};
	const paste = async (use) => {
		try { use(oneLine(await navigator.clipboard.readText())); } catch { toast(`Your browser didn't allow pasting. Press ${keysText(command("KeyV"))} instead.`); }
	};
	const none = start === end, hint = (code) => keysText(command(code));
	const cantPaste = !navigator.clipboard?.readText || copied === "";
	const { fullUrls } = readSettings();
	openMenu(x, y, [
		...(hasDevices ? [{ label: "Send to your device", hint: "›", disabled: !siteOf(activeTab), action: () => openDeviceMenu(x, y) }, null] : []),
		{ label: "Undo", hint: hint("KeyZ"), disabled: !canUndo, action: () => edit("undo") },
		null,
		{ label: "Cut", hint: hint("KeyX"), disabled: none, action: () => edit("cut") },
		{ label: "Copy", hint: hint("KeyC"), disabled: none, action: () => edit("copy") },
		{ label: "Paste", hint: hint("KeyV"), disabled: cantPaste, action: () => paste((text) => edit("insertText", text)) },
		{ label: pasteLabel(copied), disabled: cantPaste, action: () => paste((text) => { if (text) { input.value = ""; input.blur(); navigate(text); } }) },
		{ label: "Delete", disabled: none, action: () => edit("delete") },
		null,
		{ label: "Select all", hint: hint("KeyA"), disabled: !input.value || (start === 0 && end === input.value.length), action: () => { input.focus(); input.select(); } },
		null,
		{ label: "Change search engine", hint: SEARCH_ENGINES[readSettings().engine][0], action: () => { openPage("settings"); $("settings-engine").scrollIntoView({ block: "center" }); $("settings-engine").focus(); } },
		...(input === addressBar ? [{ label: "Always show full URLs", hint: fullUrls ? "✓" : "", action: () => changeSettings({ fullUrls: !fullUrls }) }] : []),
	], "page-menu");
}
for (const input of [addressBar, $("home-input")]) input.addEventListener("contextmenu", (e) => void openBoxMenu(input, e));

// ---------------------------------------------------------------------------
// In the settings
// ---------------------------------------------------------------------------
$("settings-engine").append(...Object.entries(SEARCH_ENGINES).map(([value, [name]]) => make("option", { value }, name)));
$("settings-engine").addEventListener("change", (e) => changeSettings({ engine: e.target.value }));
$("settings-full-urls").addEventListener("change", (e) => changeSettings({ fullUrls: e.target.checked }));
function renderAddressSettings() {
	const { engine, fullUrls } = readSettings();
	$("settings-engine").value = engine;
	$("settings-full-urls").checked = fullUrls;
}
