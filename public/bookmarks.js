// Nova Proxy - bookmarks
//
// Kept in this browser's localStorage and never sent to Nova. They show on the home
// screen, in the look the person picked, and in a bar under the address bar.

"use strict";

const MAX_BOOKMARKS = 60;
const BOOKMARK_STYLES = { tiles: "Tiles", icons: "Icons", list: "List", pills: "Pills", none: "Hidden" };
const isWebAddress = (url) => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } };
const hostOf = (url) => new URL(url).hostname.replace(/^www\./, "");

const readBookmarks = () => {
	const list = readSaved("nova:bookmarks", []);
	return Array.isArray(list) ? list.filter((item) => isWebAddress(item?.url)) : [];
};
const isBookmarked = (url) => readBookmarks().some((item) => item.url === url);

function toggleBookmark(tab) {
	if (!tab || tab.home || !isWebAddress(tab.address)) return;
	const list = readBookmarks();
	const index = list.findIndex((item) => item.url === tab.address);
	if (index >= 0) list.splice(index, 1);
	else if (list.length >= MAX_BOOKMARKS) return toast(`You can keep ${MAX_BOOKMARKS} bookmarks. Remove one first.`);
	else list.push({ url: tab.address, title: tabLabel(tab).slice(0, 100) });
	if (!save("nova:bookmarks", list)) return toast("This browser's storage is full, so the bookmark wasn't saved.");
	renderBookmarks();
	const { bookmarksBar, bookmarkStyle } = readSettings();
	toast(index >= 0 ? "Bookmark removed." : bookmarksBar ? "Bookmarked. It's in your bookmarks bar."
		: bookmarkStyle === "none" ? "Bookmarked. Turn on the bookmarks bar to see it." : "Bookmarked. It's on your home screen.");
	if (index < 0) { triedIcons.delete(tab.iframe.contentDocument); saveIcon(tab); }
}

function removeBookmark(url) {
	save("nova:bookmarks", readBookmarks().filter((item) => item.url !== url));
	renderBookmarks();
}

// ---------------------------------------------------------------------------
// The sites' own icons
// ---------------------------------------------------------------------------
// The icon's address only works while its tab is open, so keep a small copy. Also
// fills in bookmarks from before Nova did this, the next time that site is opened.
const ICON_SIZE = 48;
const triedIcons = new WeakSet(); // pages

async function saveIcon(tab) {
	const page = tab.iframe.contentDocument;
	if (!page || triedIcons.has(page)) return;
	const host = hostOf(tab.address);
	const needsIt = (item) => !item.icon && hostOf(item.url) === host;
	if (!readBookmarks().some(needsIt)) return;
	triedIcons.add(page);
	try {
		const image = new Image();
		image.src = findIcon(tab, page);
		await image.decode();
		const canvas = make("canvas", { width: ICON_SIZE, height: ICON_SIZE });
		canvas.getContext("2d").drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);
		const icon = canvas.toDataURL("image/png");
		save("nova:bookmarks", readBookmarks().map((item) => needsIt(item) ? { ...item, icon } : item));
		renderBookmarks();
	} catch {
		// No icon, or one the browser can't draw. The letter stays.
	}
}

function bookmarkIcon({ url, icon }) {
	if (typeof icon === "string" && icon.startsWith("data:image/png;base64,")) return make("img", { className: "bookmark-icon", src: icon, alt: "", draggable: false });
	return make("span", { className: "bookmark-icon letter" }, hostOf(url).charAt(0).toUpperCase());
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------
// A folder is only a name on its bookmarks, so an empty one disappears by itself. It
// shows up where its first bookmark is.
const FOLDER = "M3 7V5h6l2 2h10v12H3z";
const folderOf = (item) => typeof item.folder === "string" ? item.folder.trim().slice(0, 30) : "";

// What to show: loose bookmarks, and { folder, items }.
function bookmarkEntries() {
	const entries = [], folders = new Map();
	for (const item of readBookmarks()) {
		const folder = folderOf(item);
		if (!folder) entries.push(item);
		else if (folders.has(folder)) folders.get(folder).push(item);
		else {
			folders.set(folder, [item]);
			entries.push({ folder, items: folders.get(folder) });
		}
	}
	return entries;
}

function changeBookmarks(change) {
	if (!save("nova:bookmarks", change(readBookmarks()))) toast("This browser's storage is full, so that wasn't saved.");
	renderBookmarks();
}
const renameFolder = (from, to) => changeBookmarks((list) => list.map((item) => folderOf(item) === from ? { ...item, folder: to } : item));
const moveToFolder = (url, folder) => changeBookmarks((list) => list.map((item) => item.url === url ? { ...item, folder } : item));

// Next to another bookmark (and into its folder), or to the end without one.
function moveBookmark(url, target, after) {
	if (url === target?.url) return;
	changeBookmarks((list) => {
		const from = list.findIndex((item) => item.url === url);
		if (from < 0) return list;
		const [moved] = list.splice(from, 1);
		const to = target ? list.findIndex((item) => item.url === target.url) + (after ? 1 : 0) : list.length;
		list.splice(to, 0, { ...moved, folder: target ? folderOf(target) : "" });
		return list;
	});
}

function nameInput(label, value, done) {
	const input = make("input", { value, maxLength: 30, placeholder: label, ariaLabel: label });
	input.addEventListener("keydown", (e) => {
		if (e.key !== "Enter" || e.isComposing) return;
		e.preventDefault();
		const name = input.value.trim();
		closeMenu();
		if (name) done(name);
	});
	return input;
}

function chooseFolder(item, x, y) {
	const folders = bookmarkEntries().filter((entry) => entry.items && entry.folder !== folderOf(item));
	openMenu(x, y, [
		nameInput("New folder, then Enter", "", (name) => moveToFolder(item.url, name)),
		...folders.map(({ folder }) => ({ label: folder, icon: drawIcon(FOLDER), action: () => moveToFolder(item.url, folder) })),
		...(folderOf(item) ? [null, { label: "Take out of the folder", action: () => moveToFolder(item.url, "") }] : []),
	]);
}

// ---------------------------------------------------------------------------
// Adding one by hand, or changing one
// ---------------------------------------------------------------------------
// "youtube.com" -> https://youtube.com/, or null if it isn't an address.
function typedAddress(text) {
	const typed = text.trim();
	try {
		const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : "https://" + typed);
		return /^https?:$/.test(url.protocol) && url.hostname.includes(".") ? url.href : null;
	} catch {
		return null;
	}
}

let editedMark = null; // the address of the one being changed, or null for a new one
function askShortcut(item = null) {
	editedMark = item?.url ?? null;
	$("shortcut-title").textContent = item ? "Edit shortcut" : "Add shortcut";
	$("shortcut-name").value = item?.title ?? "";
	$("shortcut-url").value = item?.url ?? "";
	$("shortcut-error").textContent = "";
	$("shortcut-dialog").showModal();
}
$("shortcut-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const problem = saveShortcut($("shortcut-name").value.trim(), typedAddress($("shortcut-url").value));
	$("shortcut-error").textContent = problem;
	if (!problem) $("shortcut-dialog").close();
});

// Gives what went wrong, or "".
function saveShortcut(name, url) {
	if (!url) return "That isn't a web address. It looks like youtube.com";
	const list = readBookmarks();
	if (url !== editedMark && list.some((item) => item.url === url)) return "You already have a shortcut to that page.";
	const title = name || hostOf(url);
	const old = list.find((item) => item.url === editedMark);
	if (old) {
		if (hostOf(old.url) !== hostOf(url)) delete old.icon; // it was the other site's
		Object.assign(old, { url, title });
	} else if (list.length >= MAX_BOOKMARKS) return `You can keep ${MAX_BOOKMARKS} bookmarks. Remove one first.`;
	else list.push({ url, title });
	if (!save("nova:bookmarks", list)) return "This browser's storage is full, so that wasn't saved.";
	renderBookmarks();
	return "";
}

function addButton() {
	const button = make("button", { type: "button", className: "bookmark-open" },
		make("span", { className: "bookmark-icon add" }, drawIcon("M12 5v14M5 12h14")), make("span", { className: "bookmark-title" }, "Add shortcut"));
	button.addEventListener("click", () => askShortcut());
	return make("div", { className: "bookmark" }, button);
}

function bookmarkMenu(item, x, y) {
	openMenu(x, y, [
		...(tabsAllowed ? [{ label: "Open in a new tab", action: () => openTab(item.url) }] : []),
		{ label: "Edit…", action: () => askShortcut(item) },
		{ label: "Move to a folder…", action: () => chooseFolder(item, x, y) },
		{ label: "Remove bookmark", action: () => removeBookmark(item.url) },
		null,
		...lookItems(),
	]);
}
const lookItems = () => [
	{ label: "Change how bookmarks look", action: openBookmarkSettings },
	{ label: labelOf(actionById("bookmarks-bar")), hint: keysHint(actionById("bookmarks-bar")), action: toggleBookmarksBar },
];

function folderMenu({ folder, items }, x, y) {
	openMenu(x, y, [
		nameInput("Folder name", folder, (name) => renameFolder(folder, name)),
		{ label: "Take everything out", action: () => renameFolder(folder, "") },
		{ label: `Delete folder and ${items.length} bookmark${items.length === 1 ? "" : "s"}`, action: () => changeBookmarks((list) => list.filter((item) => folderOf(item) !== folder)) },
	]);
}

// A line in a menu that opens a bookmark, or a folder's own menu.
const entryItem = (entry, x, y) => entry.items
	? { label: entry.folder, hint: "›", icon: drawIcon(FOLDER), action: () => openFolder(entry, x, y), context: (e) => folderMenu(entry, e.clientX, e.clientY) }
	: { label: entry.title || hostOf(entry.url), icon: bookmarkIcon(entry), action: () => navigate(entry.url), context: (e) => bookmarkMenu(entry, e.clientX, e.clientY) };
const openFolder = ({ items }, x, y) => openMenu(x, y, items.map((item) => entryItem(item, x, y)), "marks-menu");

// ---------------------------------------------------------------------------
// Drawing them
// ---------------------------------------------------------------------------
let draggedMark = null; // the address of the bookmark being dragged

function entryButton(entry) {
	const isFolder = Boolean(entry.items);
	const title = isFolder ? entry.folder : String(entry.title || hostOf(entry.url));
	const button = make("button", { type: "button", className: "bookmark-open", draggable: !isFolder, title: isFolder ? title : `${title}\n${entry.url}` },
		isFolder ? make("span", { className: "bookmark-icon folder" }, drawIcon(FOLDER)) : bookmarkIcon(entry),
		make("span", { className: "bookmark-title" }, title),
		make("span", { className: "bookmark-host" }, isFolder ? String(entry.items.length) : hostOf(entry.url)));
	button.addEventListener("click", () => {
		if (!isFolder) return navigate(entry.url);
		const { left, bottom } = button.getBoundingClientRect();
		openFolder(entry, left, bottom + 2);
	});
	if (isFolder) button.setAttribute("aria-haspopup", "menu");
	button.addEventListener("auxclick", (e) => { if (e.button === 1 && tabsAllowed && !isFolder) openTab(entry.url); });
	button.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		e.stopPropagation();
		const { left, bottom } = button.getBoundingClientRect(); // the keyboard's menu key gives no position
		(isFolder ? folderMenu : bookmarkMenu)(entry, e.clientX || left, e.clientY || bottom);
	});

	// Drag onto a folder to put it in, or beside another bookmark to reorder.
	const before = (e) => { const { left, width } = button.getBoundingClientRect(); return e.clientX < left + width / 2; };
	const clear = () => button.classList.remove("drop-in", "drop-before", "drop-after");
	button.addEventListener("dragstart", (e) => { draggedMark = entry.url; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", entry.url); });
	button.addEventListener("dragend", () => { draggedMark = null; });
	button.addEventListener("dragover", (e) => {
		if (!draggedMark || draggedMark === entry.url) return;
		e.preventDefault();
		clear();
		button.classList.add(isFolder ? "drop-in" : before(e) ? "drop-before" : "drop-after");
	});
	button.addEventListener("dragleave", clear);
	button.addEventListener("drop", (e) => {
		if (!draggedMark) return;
		e.preventDefault();
		e.stopPropagation();
		if (isFolder) moveToFolder(draggedMark, entry.folder);
		else moveBookmark(draggedMark, entry, !before(e));
	});
	return button;
}

function openBookmarkSettings() {
	openPage("settings");
	$("settings-bookmarks").scrollIntoView({ block: "center" });
}

const toggleBookmarksBar = () => changeSettings({ bookmarksBar: !readSettings().bookmarksBar });

function renderBookmarks() {
	const entries = bookmarkEntries();
	const { bookmarkStyle, bookmarksBar } = readSettings();
	$("bookmarks").className = `bookmarks ${bookmarkStyle}`;
	$("bookmarks").replaceChildren(...(bookmarkStyle === "none" ? [] : entries).map((entry) => {
		const box = make("div", { className: "bookmark" }, entryButton(entry));
		if (entry.items) return box; // too much to lose with one click
		const remove = make("button", { type: "button", className: "bookmark-remove", title: "Remove bookmark", ariaLabel: `Remove bookmark ${entry.title}` }, "×");
		remove.addEventListener("click", () => removeBookmark(entry.url));
		box.append(remove);
		return box;
	}), ...(bookmarkStyle === "none" ? [] : [addButton()]));
	$("marks").hidden = !bookmarksBar;
	document.body.classList.toggle("has-marks", bookmarksBar);
	$("marks-list").replaceChildren(...(!bookmarksBar ? [] : entries.length ? entries.map(entryButton)
		: [make("span", { className: "marks-empty" }, "Open a site and click the star to put it here.")]));
	fitMarks();
	renderStar();
}

// The ones that don't fit are behind the » button.
function fitMarks() {
	const buttons = [...$("marks-list").querySelectorAll("button")];
	for (const button of buttons) button.hidden = false;
	$("marks-more").hidden = true;
	const tooWide = () => $("marks-list").scrollWidth > $("marks-list").clientWidth;
	if (!tooWide()) return;
	$("marks-more").hidden = false;
	while (buttons.length > 1 && tooWide()) buttons.pop().hidden = true;
}
new ResizeObserver(fitMarks).observe($("marks"));

function openMarksMenu(button, entries) {
	const { right, bottom } = button.getBoundingClientRect();
	const x = right - 260, y = bottom + 2;
	openMenu(x, y, entries.length ? entries.map((entry) => entryItem(entry, x, y)) : [{ label: "No bookmarks yet", disabled: true }], "marks-menu");
}
$("marks-more").addEventListener("click", () => openMarksMenu($("marks-more"), bookmarkEntries().slice($("marks-list").querySelectorAll("button:not([hidden])").length)));
$("marks-all").addEventListener("click", () => openMarksMenu($("marks-all"), bookmarkEntries()));

// The empty part of the bar.
$("marks").addEventListener("contextmenu", (e) => {
	e.preventDefault();
	const action = actionById("bookmark");
	openMenu(e.clientX, e.clientY, [
		{ label: isBookmarked(activeTab?.address) ? "Remove this page" : "Add this page", hint: keysHint(action), disabled: action.disabled(), action: action.run }, null, ...lookItems(),
	]);
});
$("marks").addEventListener("dragover", (e) => { if (draggedMark) e.preventDefault(); });
$("marks").addEventListener("drop", (e) => { if (draggedMark) { e.preventDefault(); moveBookmark(draggedMark, null); } });

function renderStar() {
	const on = Boolean(activeTab && !activeTab.home && isBookmarked(activeTab.address));
	$("star-btn").disabled = !activeTab || activeTab.home;
	$("star-btn").classList.toggle("on", on);
	$("star-btn").title = on ? "Remove bookmark" : "Bookmark this page";
	$("star-btn").setAttribute("aria-label", $("star-btn").title);
	$("star-btn").setAttribute("aria-pressed", on);
}

$("star-btn").addEventListener("click", () => toggleBookmark(activeTab));

// ---------------------------------------------------------------------------
// Picking a look (settings)
// ---------------------------------------------------------------------------
$("bookmark-looks").append(...Object.entries(BOOKMARK_STYLES).map(([style, name]) => {
	const input = make("input", { type: "radio", name: "bookmark-style", value: style });
	input.addEventListener("change", () => changeSettings({ bookmarkStyle: style }));
	return make("label", { className: "look" }, input,
		make("span", { className: `look-view ${style}`, ariaHidden: "true" }, ...Array.from({ length: style === "none" ? 0 : 3 }, () => make("i"))), name);
}));
$("settings-bar").addEventListener("change", toggleBookmarksBar);

function renderBookmarkSettings() {
	const { bookmarkStyle, bookmarksBar } = readSettings();
	document.querySelector(`[name="bookmark-style"][value="${bookmarkStyle}"]`).checked = true;
	$("settings-bar").checked = bookmarksBar;
}

// Another window changed them.
addEventListener("storage", (e) => {
	if ((e.key === "nova:bookmarks" || e.key === "nova:settings") && !$("bar").hidden) renderBookmarks();
});
