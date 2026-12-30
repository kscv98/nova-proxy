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
// Drawing them
// ---------------------------------------------------------------------------
function bookmarkButton(item) {
	const button = make("button", { type: "button", className: "bookmark-open", title: `${item.title || hostOf(item.url)}\n${item.url}` },
		bookmarkIcon(item),
		make("span", { className: "bookmark-title" }, String(item.title || hostOf(item.url))),
		make("span", { className: "bookmark-host" }, hostOf(item.url)));
	button.addEventListener("click", () => navigate(item.url));
	button.addEventListener("auxclick", (e) => { if (e.button === 1 && tabsAllowed) openTab(item.url); });
	button.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		openMenu(e.clientX, e.clientY, [
			...(tabsAllowed ? [{ label: "Open in a new tab", action: () => openTab(item.url) }] : []),
			{ label: "Remove bookmark", action: () => removeBookmark(item.url) },
			null,
			{ label: "Change how bookmarks look", action: openBookmarkSettings },
			{ label: labelOf(actionById("bookmarks-bar")), hint: keysHint(actionById("bookmarks-bar")), action: toggleBookmarksBar },
		]);
	});
	return button;
}

function openBookmarkSettings() {
	openPage("settings");
	$("settings-bookmarks").scrollIntoView({ block: "center" });
}

const toggleBookmarksBar = () => changeSettings({ bookmarksBar: !readSettings().bookmarksBar });

function renderBookmarks() {
	const list = readBookmarks();
	const { bookmarkStyle, bookmarksBar } = readSettings();
	$("bookmarks").className = `bookmarks ${bookmarkStyle}`;
	$("bookmarks").replaceChildren(...(bookmarkStyle === "none" ? [] : list).map((item) => {
		const remove = make("button", { type: "button", className: "bookmark-remove", title: "Remove bookmark", ariaLabel: `Remove bookmark ${item.title}` }, "×");
		remove.addEventListener("click", () => removeBookmark(item.url));
		return make("div", { className: "bookmark" }, bookmarkButton(item), remove);
	}));
	$("marks").hidden = !bookmarksBar;
	document.body.classList.toggle("has-marks", bookmarksBar);
	$("marks-list").replaceChildren(...(!bookmarksBar ? [] : list.length ? list.map(bookmarkButton)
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

$("marks-more").addEventListener("click", () => {
	const { right, bottom } = $("marks-more").getBoundingClientRect();
	const shown = $("marks-list").querySelectorAll("button:not([hidden])").length;
	openMenu(right - 240, bottom + 2, readBookmarks().slice(shown).map((item) => ({ label: item.title || hostOf(item.url), action: () => navigate(item.url) })));
});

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
