// Nova Proxy - menus, bookmarks, themes and bug reports
//
// Uses $ and make from version-notes.js. Loaded before tabs.js and app.js, which
// share these helpers. Bookmarks, pinned tabs and themes are kept in this browser's localStorage and never sent to Nova.

"use strict";

// What stays on this computer after logging out, unless the person says otherwise.
const KEPT_KEYS = ["nova:bookmarks", "nova:pins", "nova:theme", "nova:seen-version", "nova:fireworks-off"];

function readSaved(key, fallback) {
	try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
	try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } // storage is full
}

let toastTimer = null;
function toast(text) {
	$("toast").textContent = text;
	$("toast").hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4000);
}

document.querySelectorAll("dialog [data-close]").forEach((node) => node.addEventListener("click", () => node.closest("dialog").close()));

// ---------------------------------------------------------------------------
// Right-click menu
// ---------------------------------------------------------------------------
// items: { label, action, disabled }, a DOM node, or null for a line.
let menuOwner = null; // gets the focus back
function openMenu(x, y, items) {
	closeMenu();
	menuOwner = document.activeElement;
	const menu = $("menu");
	menu.replaceChildren(...items.map((item) => {
		if (!item) return make("hr");
		if (item instanceof Node) return item;
		const button = make("button", { textContent: item.label, disabled: Boolean(item.disabled) });
		button.setAttribute("role", "menuitem");
		button.addEventListener("click", () => { closeMenu(); item.action(); });
		return button;
	}));
	menu.hidden = false;
	menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4)) + "px";
	menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4)) + "px";
	menu.querySelector("input, button:not(:disabled)")?.focus();
}

function closeMenu() {
	if ($("menu").hidden) return;
	const hadFocus = $("menu").contains(document.activeElement);
	$("menu").hidden = true;
	if (hadFocus && menuOwner?.isConnected) menuOwner.focus();
}

addEventListener("pointerdown", (e) => { if (!$("menu").contains(e.target)) closeMenu(); }, true);
addEventListener("blur", closeMenu); // clicked into a site
addEventListener("resize", closeMenu);
$("menu").addEventListener("contextmenu", (e) => e.preventDefault());
$("menu").addEventListener("keydown", (e) => {
	if (e.key === "Escape") return closeMenu();
	const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
	if (!step) return;
	e.preventDefault();
	const buttons = [...$("menu").querySelectorAll("button:not(:disabled)")];
	const at = buttons.indexOf(document.activeElement);
	buttons[(at + step + buttons.length) % buttons.length].focus();
});

// ---------------------------------------------------------------------------
// Bookmarks
// ---------------------------------------------------------------------------
const MAX_BOOKMARKS = 60;
const isWebAddress = (url) => { try { return /^https?:$/.test(new URL(url).protocol); } catch { return false; } };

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
	toast(index >= 0 ? "Bookmark removed." : "Bookmarked. It's on your home screen.");
}

function renderBookmarks() {
	$("bookmarks").replaceChildren(...readBookmarks().map(({ url, title }) => {
		const host = new URL(url).hostname.replace(/^www\./, "");
		const open = make("button", { className: "bookmark-open", title: url },
			make("span", { className: "bookmark-letter", textContent: host.charAt(0).toUpperCase() }),
			make("span", { className: "bookmark-title", textContent: String(title || host) }));
		open.addEventListener("click", () => navigate(url));
		open.addEventListener("auxclick", (e) => { if (e.button === 1 && tabsAllowed) openTab(url); });
		const remove = make("button", { className: "bookmark-remove", textContent: "×", title: "Remove bookmark", ariaLabel: `Remove bookmark ${title}` });
		remove.addEventListener("click", () => {
			save("nova:bookmarks", readBookmarks().filter((item) => item.url !== url));
			renderBookmarks();
		});
		return make("div", { className: "bookmark" }, open, remove);
	}));
	renderStar();
}

function renderStar() {
	const on = Boolean(activeTab && !activeTab.home && isBookmarked(activeTab.address));
	$("star-btn").disabled = !activeTab || activeTab.home;
	$("star-btn").classList.toggle("on", on);
	$("star-btn").title = on ? "Remove bookmark" : "Bookmark this page";
	$("star-btn").setAttribute("aria-label", $("star-btn").title);
	$("star-btn").setAttribute("aria-pressed", on);
}

$("star-btn").addEventListener("click", () => toggleBookmark(activeTab));
// Another window changed them.
addEventListener("storage", (e) => {
	if (e.key === "nova:bookmarks") renderBookmarks();
	if (e.key === "nova:theme" && themesAllowed) applyTheme(readTheme());
});

// ---------------------------------------------------------------------------
// Themes (member keys)
// ---------------------------------------------------------------------------
const THEMES = {
	Nova: { accent: "#8b7bff", accent2: "#5ec8ff", bg: "#0b0d17", panel: "#151829" },
	Ember: { accent: "#ff7a45", accent2: "#ffc53d", bg: "#160d0b", panel: "#271713" },
	Forest: { accent: "#4ade80", accent2: "#a3e635", bg: "#0a130e", panel: "#13221a" },
	Ocean: { accent: "#38bdf8", accent2: "#2dd4bf", bg: "#07131c", panel: "#0f2230" },
	Rose: { accent: "#fb7185", accent2: "#f0abfc", bg: "#170b12", panel: "#28141f" },
	Paper: { accent: "#5b4be0", accent2: "#0284c7", bg: "#f4f4f8", panel: "#ffffff" },
};
const COLORS = ["accent", "accent2", "bg", "panel"];
const MAX_IMAGE_LENGTH = 1_200_000; // sites opened through Nova share this storage, so leave them room
let themesAllowed = false;

function readTheme() {
	const saved = readSaved("nova:theme", {});
	const theme = { ...THEMES.Nova, image: "", dim: 40 };
	// Checked, because these end up inside CSS.
	for (const name of COLORS) if (/^#[0-9a-f]{6}$/i.test(saved?.[name])) theme[name] = saved[name];
	if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(saved?.image)) theme.image = saved.image;
	if (Number.isInteger(saved?.dim) && saved.dim >= 0 && saved.dim <= 90) theme.dim = saved.dim;
	return theme;
}

// How bright a color looks, 0 to 1 (the WCAG formula).
function brightness(hex) {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
		.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// Text turns dark or light by itself, so no choice of colors makes it unreadable.
const textOn = (hex) => brightness(hex) > 0.3 ? "#14161f" : "#eceef7";

function applyTheme(theme) {
	const set = (name, value) => document.documentElement.style.setProperty(name, value);
	set("--accent", theme.accent);
	set("--accent-2", theme.accent2);
	set("--on-accent", textOn(theme.accent));
	set("--bg", theme.bg);
	set("--panel", theme.panel);
	set("--text", textOn(theme.panel));
	set("--on-bg", textOn(theme.bg));
	set("--muted", `color-mix(in srgb, ${textOn(theme.panel)} 62%, ${theme.panel})`);
	set("--border", `color-mix(in srgb, ${textOn(theme.panel)} 16%, ${theme.panel})`);
	set("--glow", `color-mix(in srgb, ${theme.accent} 22%, ${theme.bg})`);
	set("--strip", `color-mix(in srgb, ${theme.bg} 80%, black)`);
	$("home").classList.toggle("has-image", Boolean(theme.image));
	$("home").style.backgroundImage = pictureOf(theme);
}

// The darkened picture, as CSS. Empty without one.
const pictureOf = ({ image, dim }) => image ? `linear-gradient(rgb(0 0 0 / ${dim}%), rgb(0 0 0 / ${dim}%)), url("${image}")` : "";

// Members only. Called when the server says this key is a member key.
function allowThemes() {
	if (themesAllowed) return;
	themesAllowed = true;
	$("customize-btn").hidden = false;
	applyTheme(readTheme());
}

function changeTheme(changes) {
	const theme = { ...readTheme(), ...changes };
	if (!save("nova:theme", theme)) return toast("This browser's storage is full, so that wasn't saved.");
	applyTheme(theme);
	showThemeSettings(theme);
}

function showThemeSettings(theme) {
	for (const name of COLORS) $("theme-" + name).value = theme[name];
	$("theme-dim").value = theme.dim;
	$("theme-picture-tools").hidden = !theme.image;
	$("theme-picture").classList.toggle("has-picture", Boolean(theme.image));
	$("theme-picture").style.backgroundImage = pictureOf(theme);
	$("theme-picture-text").textContent = theme.image ? "Change picture" : "Choose a picture, or drop one here";
	for (const button of $("theme-presets").children) {
		button.setAttribute("aria-pressed", COLORS.every((name) => THEMES[button.dataset.theme][name] === theme[name]));
	}
}

$("theme-presets").append(...Object.entries(THEMES).map(([name, colors]) => {
	const button = make("button", { type: "button", className: "preset" }, make("span", { className: "preset-dot" }), name);
	button.dataset.theme = name;
	button.style.background = colors.panel;
	button.style.color = textOn(colors.panel);
	button.firstChild.style.background = `linear-gradient(135deg, ${colors.accent}, ${colors.accent2})`;
	button.addEventListener("click", () => changeTheme(colors));
	return button;
}));
for (const name of COLORS) $("theme-" + name).addEventListener("input", (e) => changeTheme({ [name]: e.target.value }));
$("theme-dim").addEventListener("input", (e) => changeTheme({ dim: Number(e.target.value) }));
$("theme-no-image").addEventListener("click", () => {
	changeTheme({ image: "" });
	$("theme-image").focus(); // the button just disappeared
});
$("theme-reset").addEventListener("click", () => changeTheme({ ...THEMES.Nova, image: "", dim: 40 }));
$("customize-btn").addEventListener("click", () => {
	showThemeSettings(readTheme());
	$("theme-dialog").showModal();
});

// Redrawn smaller as a JPEG, which also drops hidden details such as where a photo was taken.
async function shrinkImage(file) {
	const picture = await createImageBitmap(file);
	for (const longest of [1920, 1600, 1280, 960, 640]) {
		const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
		const canvas = make("canvas", { width: Math.round(picture.width * scale), height: Math.round(picture.height * scale) });
		const context = canvas.getContext("2d");
		context.fillStyle = "#000"; // JPEG has no transparency
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(picture, 0, 0, canvas.width, canvas.height);
		const data = canvas.toDataURL("image/jpeg", 0.8);
		if (data.length <= MAX_IMAGE_LENGTH) return data;
	}
	throw new Error("too big");
}
async function usePicture(file) {
	if (!file) return;
	try {
		changeTheme({ image: await shrinkImage(file) });
	} catch {
		toast("That picture couldn't be used. Try a JPG or PNG.");
	}
}
$("theme-image").addEventListener("change", (e) => {
	const [file] = e.target.files;
	e.target.value = ""; // so the same file can be picked again
	usePicture(file);
});
// Anywhere in the window counts, so a near miss doesn't open the picture instead of Nova.
for (const type of ["dragover", "dragleave", "drop"]) {
	$("theme-dialog").addEventListener(type, (e) => {
		e.preventDefault();
		$("theme-picture").classList.toggle("dropping", type === "dragover");
		if (type === "drop") usePicture(e.dataTransfer.files[0]);
	});
}

// ---------------------------------------------------------------------------
// Bug reports
// ---------------------------------------------------------------------------
function openBugReport() {
	const page = activeTab && !activeTab.home ? activeTab.address : "";
	$("bug-page-row").hidden = !page;
	$("bug-page").checked = false; // they choose to share which site they were on
	// Only the site and path: what comes after can hold searches or login details.
	$("bug-page-address").textContent = page ? new URL(page).origin + new URL(page).pathname.slice(0, 200) : "";
	$("bug-error").textContent = "";
	$("bug-dialog").showModal();
}
document.querySelectorAll("[data-bug]").forEach((node) => node.addEventListener("click", (e) => { e.preventDefault(); openBugReport(); }));

$("bug-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const button = $("bug-send");
	button.disabled = true;
	try {
		const res = await fetch("/api/bugs", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text: $("bug-text").value, page: $("bug-page").checked ? $("bug-page-address").textContent : "" }),
		});
		if (res.ok) {
			$("bug-text").value = "";
			$("bug-dialog").close();
			return toast("Thanks! Your report was sent.");
		}
		$("bug-error").textContent = res.status === 429 ? "That's a lot of reports. Try again in an hour."
			: res.status === 507 ? "There are too many unread reports right now. Try again later."
				: "Couldn't send that. Write a few words about the problem and try again.";
	} catch {
		$("bug-error").textContent = "Can't reach Nova. Your text is still here, so try again.";
	} finally {
		button.disabled = false;
	}
});
