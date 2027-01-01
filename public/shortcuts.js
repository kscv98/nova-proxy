// Nova Proxy - settings and keyboard shortcuts
//
// A shortcut is saved as text like "Alt+Shift+KeyG". The last part is the key's
// place on the keyboard (event.code), not what it types: on a Mac, Option+H types "˙".

"use strict";

const jumpTo = (tab) => { if (tab) switchTo(tab); };

// The browser's own keys for these. "late" lets a site use them first: Ctrl+S in a
// document editor should save the document.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const command = (code) => `${isMac ? "Meta" : "Ctrl"}+${code}`;

// Everything Nova can do from the menu, the command palette or a shortcut.
// members: only with a member key. hidden and disabled are asked each time.
const noSite = () => !activeTab || activeTab.home;
const ACTIONS = [
	{ id: "palette", group: "General", label: "Command palette", keys: "Alt+KeyK", run: () => togglePalette() },
	{ id: "menu", group: "General", label: "Open the menu", keys: "Alt+KeyM", hidden: () => true, run: () => openMainMenu() },
	{ id: "address", group: "General", label: "Go to the address bar", keys: "Alt+KeyL", run: () => $("bar-input").select() },
	{ id: "bookmark", group: "General", label: "Bookmark this page", keys: "Alt+KeyB", disabled: noSite, run: () => toggleBookmark(activeTab) },
	{ id: "bookmarks-bar", group: "General", label: () => readSettings().bookmarksBar ? "Hide bookmarks bar" : "Show bookmarks bar", keys: "Alt+Shift+KeyB", run: () => toggleBookmarksBar() },
	{ id: "mute", group: "General", label: () => `${activeTab?.muted ? "Unmute" : "Mute"} this ${tabsAllowed ? "tab" : "site"}`, keys: "Alt+KeyU", disabled: () => !activeTab || !siteOf(activeTab), run: () => setMuted(activeTab, !activeTab.muted) },
	{ id: "media", group: "General", label: "Show what's playing", keys: "Alt+Shift+KeyM", hidden: () => $("media-btn").hidden, run: () => openMedia() },
	{ id: "history", group: "Pages", label: "History", keys: "Alt+KeyH", run: () => togglePage("history") },
	{ id: "downloads", group: "Pages", label: "Downloads", keys: "Alt+Shift+KeyD", run: () => togglePage("downloads") },
	{ id: "performance", group: "Pages", label: "Performance", keys: "Alt+KeyP", run: () => togglePage("performance") },
	{ id: "data", group: "Pages", label: "Data left today", keys: "", hidden: () => $("data-left").hidden, run: () => openDataPanel() },
	{ id: "chat", group: "Pages", label: "Chat", keys: "Alt+Shift+KeyC", hidden: () => !signedInName, run: () => togglePage("chat") },
	{ id: "ai", group: "Pages", label: "Nova AI", keys: "Alt+KeyA", hidden: () => !isElite(), run: () => togglePage("ai") },
	{ id: "settings", group: "Pages", label: "Settings", keys: "Alt+Comma", run: () => togglePage("settings") },
	{ id: "back", group: "This page", label: "Back", keys: isMac ? "Meta+BracketLeft" : "Alt+ArrowLeft", late: true, run: () => $("back-btn").click() },
	{ id: "forward", group: "This page", label: "Forward", keys: isMac ? "Meta+BracketRight" : "Alt+ArrowRight", late: true, run: () => $("fwd-btn").click() },
	{ id: "reload", group: "This page", label: "Reload", keys: command("KeyR"), late: true, disabled: noSite, run: () => $("reload-btn").click() },
	{ id: "save-page", group: "This page", label: "Save as…", keys: command("KeyS"), late: true, disabled: noSite, run: () => savePage() },
	{ id: "print", group: "This page", label: "Print…", keys: command("KeyP"), late: true, disabled: noSite, run: () => printPage() },
	{ id: "source", group: "This page", label: "View page source", keys: command("KeyU"), late: true, disabled: noSite, run: () => showSource(activeTab, siteOf(activeTab)) },
	{ id: "translate", group: "This page", label: () => activeTab && isTranslated(siteOf(activeTab)) ? "Show original" : "Translate to English", keys: "", disabled: noSite, run: () => translatePage() },
	{ id: "site-info", group: "This page", label: "Site information", keys: "", disabled: noSite, run: () => openSiteInfo() },
	{ id: "qr", group: "This page", label: "Create QR code for this page", keys: "", disabled: noSite, run: () => showQr() },
	{ id: "send", group: "This page", label: "Send to your device", keys: "", hidden: () => !hasDevices, disabled: noSite, run: () => openDeviceMenu(innerWidth / 2 - 150, 120) },
	{ id: "reader", group: "Tools", label: () => activeTab?.page === "reader" ? "Close reader mode" : "Reader mode", keys: "Alt+KeyR", disabled: () => noSite() && activeTab?.page !== "reader", run: () => toggleReader() },
	{ id: "screenshot", group: "Tools", label: "Take a screenshot", keys: "Alt+KeyS", run: () => takeScreenshot() },
	{ id: "devtools", group: "Tools", label: "Developer tools", keys: "Alt+KeyI", run: () => toggleTools() },
	{ id: "blank-tab", group: "Tools", label: "Only this tab in about:blank", keys: "Alt+KeyO", disabled: () => !activeTab || !siteOf(activeTab), run: () => openInBlank(activeTab) },
	{ id: "blank-nova", group: "Tools", label: "All of Nova in about:blank", keys: "Alt+Shift+KeyO", run: () => openAllInBlank() },
	{ id: "install", group: "Tools", label: "Install Nova as an app", keys: "", hidden: () => Boolean(embedded) || isInstalled(), run: () => installNova() },
	{ id: "profile", group: "Tools", label: "Profile", keys: "", run: () => openProfile() },
	{ id: "customize", group: "Tools", label: "Customize colors", keys: "Alt+KeyC", members: true, run: () => $("customize-btn").click() },
	{ id: "tour", group: "Tools", label: "Take the tour", keys: "", run: () => startTour() },
	{ id: "bug", group: "Tools", label: "Report a bug", keys: "", run: () => openBugReport() },
	{ id: "sign-out", group: "Tools", label: "Log out", keys: "", hidden: () => document.querySelector("[data-sign-out-item]").hidden, run: () => askSignOut() },
	{ id: "new-tab", group: "Tabs", label: "New tab", keys: "Alt+KeyT", members: true, run: () => openTab() },
	{ id: "close-tab", group: "Tabs", label: "Close tab", keys: "Alt+KeyW", members: true, run: () => closeTab(activeTab) },
	{ id: "reopen-tab", group: "Tabs", label: "Reopen closed tab", keys: "Alt+Shift+KeyT", members: true, disabled: () => !closedTabs.length, run: () => reopenTab() },
	{ id: "next-tab", group: "Tabs", label: "Next tab", keys: "Alt+BracketRight", members: true, run: () => stepTab(1) },
	{ id: "previous-tab", group: "Tabs", label: "Previous tab", keys: "Alt+BracketLeft", members: true, run: () => stepTab(-1) },
	{ id: "vertical", group: "Tabs", label: () => readSettings().vertical ? "Tabs on top" : "Vertical tabs", keys: "Alt+KeyV", members: true, hidden: () => narrow.matches, run: () => changeSettings({ vertical: !readSettings().vertical }) },
	{ id: "new-group", group: "Tab groups", label: "New group with this tab", keys: "Alt+KeyG", members: true, run: () => groupInNew(activeTab) },
	{ id: "toggle-group", group: "Tab groups", label: "Hide or show the group", keys: "Alt+Shift+KeyG", members: true, run: () => toggleCurrentGroup() },
	{ id: "next-group", group: "Tab groups", label: "Jump to the next group", keys: "Alt+KeyJ", members: true, run: () => nextGroup() },
	...Array.from({ length: MAX_TABS }, (_, i) => (
		{ id: `tab-${i + 1}`, group: "Jump to a tab", label: `Tab ${i + 1}`, keys: `Alt+Digit${(i + 1) % 10}`, members: true, run: () => jumpTo(tabs[i]) })),
];

const actionById = (id) => ACTIONS.find((action) => action.id === id);

// ---------------------------------------------------------------------------
// Reading keys
// ---------------------------------------------------------------------------
const MODIFIERS = [["ctrlKey", "Ctrl", "Ctrl"], ["altKey", "Alt", isMac ? "Option" : "Alt"], ["shiftKey", "Shift", "Shift"], ["metaKey", "Meta", isMac ? "Cmd" : "Win"]];
const KEY_NAMES = {
	Comma: ",", Period: ".", Slash: "/", Backslash: "\\", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]",
	Minus: "-", Equal: "=", Backquote: "`", ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓",
};
const VALID_KEYS = /^((Ctrl|Alt|Shift|Meta)\+)*[A-Z][A-Za-z0-9]{1,20}$/;

// What's printed on this person's keys, where the browser can tell (AZERTY and so on).
let printed = null;
navigator.keyboard?.getLayoutMap?.().then((map) => { printed = map; showShortcutHints(); }).catch(() => {});

function keysOf(e) {
	if (!e.code || /^(Control|Alt|Shift|Meta|OS|CapsLock|Fn)/.test(e.code)) return null; // only a modifier so far
	return [...MODIFIERS.filter(([flag]) => e[flag]).map(([, name]) => name), e.code].join("+");
}

function keysText(keys) {
	if (!keys) return "Off";
	const parts = keys.split("+"), code = parts.pop();
	const key = KEY_NAMES[code] ?? code.replace(/^(Key|Digit)/, "");
	return [...parts.map((part) => MODIFIERS.find(([, name]) => name === part)[2]), printed?.get(code)?.toUpperCase() ?? key].join(" + ");
}

// Why these keys can't be used, or "" if they can.
function problemWith(keys, action) {
	const parts = keys.split("+"), code = parts.pop();
	const command = parts.includes("Ctrl") || parts.includes("Meta");
	if (/^F([1-9]|1[0-2])$/.test(code) ? !parts.length && /^F(1|5|11|12)$/.test(code) : !command && !parts.includes("Alt")) {
		return "Hold Ctrl or Alt together with another key, or you couldn't type it anymore.";
	}
	// Browsers never let a page have these; the rest is for editing text.
	if ((command && /^(KeyN|KeyT|KeyW|KeyQ|Tab|F4)$/.test(code)) || (parts.includes("Alt") && /^(F4|Tab)$/.test(code))) return `Your browser or computer keeps ${keysText(keys)} for itself. Try another one.`;
	if (command && parts.length === 1 && /^Key[ACVXYZ]$/.test(code)) return `${keysText(keys)} is needed for copying and editing text. Try another one.`;
	const other = ACTIONS.find((a) => a !== action && shortcutFor(a) === keys);
	return other ? `${keysText(keys)} is already used for "${labelOf(other)}".` : "";
}

// ---------------------------------------------------------------------------
// Saved settings
// ---------------------------------------------------------------------------
const SETTINGS_KEY = "nova:settings";

function readSettings(saved = readSaved(SETTINGS_KEY, {})) {
	const shortcuts = {}; // only the ones they changed; "" is off
	for (const { id } of ACTIONS) {
		const keys = saved?.shortcuts?.[id];
		if (keys === "" || (typeof keys === "string" && VALID_KEYS.test(keys))) shortcuts[id] = keys;
	}
	const size = saved?.readerSize;
	return {
		history: saved?.history !== false, searches: saved?.searches !== false, vertical: saved?.vertical === true,
		bookmarksBar: saved?.bookmarksBar !== false, bookmarkStyle: Object.hasOwn(BOOKMARK_STYLES, saved?.bookmarkStyle) ? saved.bookmarkStyle : "tiles",
		engine: Object.hasOwn(SEARCH_ENGINES, saved?.engine) ? saved.engine : "duckduckgo", fullUrls: saved?.fullUrls !== false,
		readerSize: Number.isInteger(size) && size >= 14 && size <= 28 ? size : 18, shortcuts,
	};
}
const shortcutFor = ({ id, keys }) => readSettings().shortcuts[id] ?? keys;

function changeSettings(changes) {
	if (!save(SETTINGS_KEY, { ...readSettings(), ...changes })) toast("This browser's storage is full, so that wasn't saved.");
	showShortcutHints();
	if (activeTab) { applyVertical(); renderBookmarks(); $("bar-input").value = barAddress(activeTab); }
	if (pageOpen("settings")) renderSettings();
}

// Buttons that have a shortcut say so when you point at them.
function showShortcutHints() {
	for (const [selector, id, label] of [["#new-tab", "new-tab", "New tab"], ["#menu-btn", "menu", "Menu"], ["#media-btn", "media", "Playing now"]]) {
		const keys = shortcutFor(actionById(id));
		$(selector.slice(1)).title = keys ? `${label} (${keysText(keys)})` : label;
	}
}

// ---------------------------------------------------------------------------
// Using them
// ---------------------------------------------------------------------------
// Added to our page and to every page inside a tab, or shortcuts would stop
// working as soon as someone clicks into a site.
// Listeners run in the order they were added. Adding this one again on every event puts
// it after the site's own, so the site can use the event first.
function goLast(page, type, listener) {
	page.removeEventListener(type, listener);
	page.addEventListener(type, listener);
}
const onShortcut = (e) => {
	goLast(e.currentTarget, "keydown", onLateShortcut);
	useShortcut(e, false);
};
const onLateShortcut = (e) => useShortcut(e, true); // after the site had its turn
function useShortcut(e, late) {
	if (!e.isTrusted || $("bar").hidden) return; // sites can't press keys for people
	if (!e.altKey && !e.ctrlKey && !e.metaKey && !/^F\d/.test(e.code)) return; // just typing
	if (listening && activeTab?.page === "settings") return; // they're choosing new keys
	const keys = keysOf(e);
	const action = keys && ACTIONS.find((a) => canUse(a) && shortcutFor(a) === keys);
	if (!action || !activeTab || Boolean(action.late) !== late) return;
	if (late && (e.defaultPrevented || action.disabled?.())) return; // the browser does it
	const dialog = document.querySelector("dialog[open]");
	if (dialog && dialog.id !== `${action.id}-dialog`) return;
	e.preventDefault();
	e.stopImmediatePropagation();
	if (e.repeat) return;
	closeMenu();
	if (!action.disabled?.()) runAction(action);
}
addEventListener("keydown", onShortcut, true);

// ---------------------------------------------------------------------------
// The settings window
// ---------------------------------------------------------------------------
let listening = null; // the action whose new keys we're waiting for

function renderSettings() {
	const { history, searches, vertical } = readSettings();
	$("settings-history").checked = history;
	$("settings-searches").checked = searches;
	$("settings-vertical").checked = vertical;
	renderBookmarkSettings();
	renderAddressSettings();
	renderWisp();
	$("settings-look").hidden = $("settings-tabs").hidden = !tabsAllowed;
	$("settings-install").hidden = Boolean(embedded) || isInstalled();
	const shown = ACTIONS.filter((action) => canUse(action));
	$("shortcuts").replaceChildren(...[...new Set(shown.map(({ group }) => group))].flatMap((group) => [
		make("h3", {}, group),
		make("div", { className: "shortcuts" }, ...shown.filter((action) => action.group === group).map((action) => {
			const keys = shortcutFor(action);
			const button = make("button", { type: "button", className: "keys", ariaLabel: `${labelOf(action)}: ${keysText(keys)}. Change` },
				listening === action ? "Press keys…" : keysText(keys));
			button.dataset.action = action.id;
			button.classList.toggle("listening", listening === action);
			button.classList.toggle("off", !keys);
			button.addEventListener("click", () => listenFor(listening === action ? null : action));
			return make("div", { className: "shortcut" }, make("span", {}, labelOf(action)), button);
		})),
	]));
}

function listenFor(action, message = "") {
	const last = action ?? listening;
	listening = action;
	$("settings-message").textContent = message || (action ? "Press the new keys. Esc cancels, Backspace turns it off." : "");
	renderSettings();
	if (last) $("shortcuts").querySelector(`[data-action="${last.id}"]`)?.focus();
}

$("page-settings").addEventListener("keydown", (e) => {
	if (!listening) return;
	if (e.key === "Tab" && !e.ctrlKey && !e.altKey) return listenFor(null);
	e.preventDefault();
	e.stopPropagation();
	if (e.repeat) return;
	const action = listening;
	const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
	if (plain && e.key === "Escape") return listenFor(null);
	const off = plain && (e.key === "Backspace" || e.key === "Delete");
	const keys = off ? "" : keysOf(e);
	if (keys === null) return; // still holding only Ctrl or Alt
	const problem = off ? "" : problemWith(keys, action);
	if (problem) return listenFor(action, problem);
	changeSettings({ shortcuts: { ...readSettings().shortcuts, [action.id]: keys } });
	listenFor(null, off ? "Turned off." : "Saved.");
});
for (const name of ["history", "searches", "vertical"]) $("settings-" + name).addEventListener("change", (e) => changeSettings({ [name]: e.target.checked }));
for (const id of ["customize", "install", "blank-nova", "tour"]) document.querySelector(`[data-run="${id}"]`).addEventListener("click", () => actionById(id).run());
$("settings-reset").addEventListener("click", () => {
	changeSettings({ shortcuts: {} });
	listening = null;
	$("settings-message").textContent = "Shortcuts are back to normal.";
	renderSettings();
});
showShortcutHints();
