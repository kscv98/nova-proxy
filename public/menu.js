// Nova Proxy - the three-dot menu, command palette, now playing, screenshots,
// about:blank windows and installing Nova as an app

"use strict";

// ---------------------------------------------------------------------------
// Three-dot menu
// ---------------------------------------------------------------------------
const canUse = (action) => tabsAllowed || !action.members;

// null is a line. Everything here is also in the command palette.
const MENU = [
	"new-tab", "reopen-tab", "new-group", null,
	"chat", "ai", "history", "downloads", "performance", null,
	"bookmark", "bookmarks-bar", "mute", null,
	"palette", "reader", "screenshot", "devtools", null,
	"vertical", "customize", "blank-tab", "blank-nova", "install", null,
	"settings", "tour", "bug", "sign-out",
];

function openMainMenu() {
	const { right, bottom } = $("menu-btn").getBoundingClientRect();
	const items = MENU.map((id) => {
		if (!id) return null;
		const action = actionById(id);
		if (!canUse(action) || action.hidden?.()) return undefined;
		return { label: labelOf(action), hint: keysHint(action), disabled: action.disabled?.(), action: () => runAction(action) };
	}).filter((item) => item !== undefined).filter((item, i, all) => item || (all[i - 1] && i < all.length - 1));
	const who = signedInName ? ["Signed in as ", make("b", {}, shownName())] : usingFree ? ["Free version, not signed in"] : null;
	if (who) items.unshift(make("p", { className: "menu-who" }, make("span", {}, ...who), tabsAllowed ? make("i", {}, MEMBER_NAMES[usage?.type] ?? "Member") : ""), null);
	openMenu(right - 320, bottom + 4, items, "main-menu");
}
$("menu-btn").addEventListener("click", openMainMenu);

const labelOf = (action) => typeof action.label === "function" ? action.label() : action.label;
const keysHint = (action) => { const keys = shortcutFor(action); return keys ? keysText(keys) : ""; };

function runAction(action) {
	if (!activeTab) return;
	const before = activeTab;
	action.run();
	// Typing and scrolling go to the tab they jumped to.
	if (activeTab && activeTab !== before && !activeTab.home) activeTab.iframe.contentWindow?.focus();
}

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------
const MOST_RESULTS = 12;
let results = [];
let chosen = 0;

// Every word has to appear somewhere; earlier matches come first.
function matches(text, words) {
	const low = text.toLowerCase();
	let score = 0;
	for (const word of words) {
		const at = low.indexOf(word);
		if (at < 0) return -1;
		score += at === 0 || low[at - 1] === " " ? 0 : 10;
		score += Math.min(at, 9);
	}
	return score;
}

function findCommands(typed) {
	const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
	const found = [];
	const add = (kind, text, hint, run, extra = "", penalty = 0) => {
		const score = matches(`${text} ${extra}`, words);
		if (score >= 0) found.push({ kind, text, hint, run, score: score + penalty });
	};
	for (const action of ACTIONS) {
		if (!canUse(action) || action.hidden?.() || action.disabled?.() || action.id === "palette" || action.group === "Jump to a tab") continue;
		add("Command", labelOf(action), keysHint(action), () => runAction(action));
	}
	if (tabs.length > 1) for (const tab of tabs) if (tab !== activeTab) add("Tab", tabLabel(tab), "", () => switchTo(tab), shownAddress(tab), 2);
	if (words.length) {
		const seen = new Set();
		for (const { url, title } of [...readBookmarks().map((item) => ({ ...item })), ...readHistory()]) {
			if (seen.has(url)) continue;
			seen.add(url);
			add(isBookmarked(url) ? "Bookmark" : "History", title || url, new URL(url).hostname.replace(/^www\./, ""), () => navigate(url), url, 5);
		}
		found.sort((a, b) => a.score - b.score);
	}
	const list = found.slice(0, MOST_RESULTS);
	if (words.length) list.push({ kind: "Go", text: typed, hint: /^https?:|^[^\s]+\.[a-z]{2,}(\/.*)?$/i.test(typed) ? "Open" : "Search the web", run: () => navigate(typed) });
	return list;
}

function renderPalette() {
	$("palette-list").replaceChildren(...results.map((result, i) => {
		const row = make("button", { type: "button", id: `palette-${i}`, className: "palette-row", tabIndex: -1 },
			make("span", { className: "palette-kind" }, result.kind),
			make("span", { className: "palette-text" }, result.text),
			make("span", { className: "palette-hint" }, result.hint));
		row.setAttribute("role", "option");
		row.setAttribute("aria-selected", i === chosen);
		row.addEventListener("click", () => useResult(i));
		return row;
	}));
	$("palette-input").setAttribute("aria-activedescendant", results.length ? `palette-${chosen}` : "");
	$("palette-list").children[chosen]?.scrollIntoView({ block: "nearest" });
}

function useResult(i) {
	const result = results[i];
	if (!result) return;
	$("palette-dialog").close();
	result.run();
}

function togglePalette() {
	if ($("palette-dialog").open) return $("palette-dialog").close();
	$("palette-input").value = "";
	results = findCommands("");
	chosen = 0;
	renderPalette();
	$("palette-dialog").showModal();
}
$("palette-input").addEventListener("input", (e) => {
	results = findCommands(e.target.value.trim());
	chosen = 0;
	renderPalette();
});
$("palette-input").addEventListener("keydown", (e) => {
	const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
	if (step && results.length) {
		e.preventDefault();
		chosen = (chosen + step + results.length) % results.length;
		renderPalette();
	} else if (e.key === "Enter") {
		e.preventDefault();
		useResult(chosen);
	}
});
$("palette-dialog").addEventListener("click", (e) => { if (e.target === $("palette-dialog")) $("palette-dialog").close(); }); // outside it

// ---------------------------------------------------------------------------
// Now playing
// ---------------------------------------------------------------------------
const patchedPages = new WeakSet();
const mutedHere = new WeakSet(); // muted with Nova's button, so keep listing it

// Called for every page and frame a site loads. Sound made without a player, as
// some games do (Web Audio), can't be seen this way.
function watchMedia(tab, page) {
	if (patchedPages.has(page.document)) return; // "page" itself stays the same object from site to site
	patchedPages.add(page.document);
	watchSound(tab, page);
	const note = (player) => { tab.media.add(player); silence(tab, player); renderMedia(); };
	page.document.addEventListener("play", (e) => note(e.target), true);
	// Players that aren't part of the page (music sites) are only visible here.
	const players = page.HTMLMediaElement?.prototype;
	if (!players) return;
	const { play } = players;
	players.play = function (...args) {
		const started = play.apply(this, args);
		note(this); // after, or it would still count as paused
		return started;
	};
}

function playing() {
	const list = [];
	for (const tab of tabs) {
		for (const player of tab.media) {
			try {
				const gone = !player.ownerDocument.defaultView || player.ended || player.error;
				if (gone) { tab.media.delete(player); continue; }
				// Skip silent background videos and short sounds.
				if (((player.muted || !player.volume) && !mutedHere.has(player)) || player.duration < 5) continue;
				list.push({ tab, player });
			} catch {
				tab.media.delete(player);
			}
		}
	}
	return list;
}

let mediaPanel = null;
function renderMedia() {
	const list = playing();
	renderSound();
	$("media-btn").hidden = !list.length;
	$("media-btn").classList.toggle("on", list.some(({ player }) => !player.paused));
	if (!mediaPanel?.isConnected || $("menu").hidden) return;
	if (!list.length) return closeMenu();
	const state = list.map(({ tab, player }) => [tabs.indexOf(tab), tabLabel(tab), player.paused, player.muted, tab.muted, mediaTitle(tab, player)].join()).join("|");
	if (mediaPanel.dataset.state === state) return; // or the buttons lose the focus every second
	mediaPanel.dataset.state = state;
	const focused = [...mediaPanel.querySelectorAll("button")].indexOf(document.activeElement);
	mediaPanel.replaceChildren(...list.map(({ tab, player }) => {
		const button = (label, icon, run) => {
			const node = make("button", { type: "button", title: label, ariaLabel: label, className: "media-key" }, icon);
			node.addEventListener("click", () => { run(); setTimeout(renderMedia, 50); });
			return node;
		};
		const name = make("button", { type: "button", className: "media-name", title: "Go to this tab" }, make("b", {}, mediaTitle(tab, player)), make("span", {}, new URL(tab.address).hostname.replace(/^www\./, "")));
		name.addEventListener("click", () => { closeMenu(); switchTo(tab); });
		return make("div", { className: "media-row" }, name,
			button("Back 10 seconds", "−10", () => { player.currentTime = Math.max(0, player.currentTime - 10); }),
			button(player.paused ? "Play" : "Pause", player.paused ? "▶" : "❚❚", () => player.paused ? player.play().catch(() => {}) : player.pause()),
			button("Forward 10 seconds", "+10", () => { player.currentTime += 10; }),
			button(tab.muted ? "Unmute tab" : player.muted ? "Unmute" : "Mute", tab.muted || player.muted ? "🔇" : "🔊", () => {
				if (tab.muted) return setMuted(tab, false);
				player.muted = !player.muted;
				if (player.muted) mutedHere.add(player); else mutedHere.delete(player);
			}));
	}));
	mediaPanel.querySelectorAll("button")[focused]?.focus();
}

function mediaTitle(tab, player) {
	try {
		const { title, artist } = player.ownerDocument.defaultView.navigator.mediaSession?.metadata ?? {};
		if (title) return artist ? `${title} · ${artist}` : title;
	} catch {}
	return tabLabel(tab);
}

function openMedia() {
	if ($("media-btn").hidden) return toast("Nothing is playing in Nova.");
	const { right, bottom } = $("media-btn").getBoundingClientRect();
	mediaPanel = make("div", { className: "media" });
	openMenu(right - 340, bottom + 4, [mediaPanel], "media-menu");
	renderMedia();
}
$("media-btn").addEventListener("click", openMedia);
setInterval(() => { if (!document.hidden) renderMedia(); }, 1000);

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------
// A page can't photograph itself, so this shares the browser tab for one picture.
// The browser asks first, every time.
async function takeScreenshot() {
	if (!navigator.mediaDevices?.getDisplayMedia) return toast("This browser can't take screenshots from a page.");
	// Only what they were looking at: the site or Nova page, without Nova's bars.
	const shown = activeTab.page ? $("page-" + activeTab.page) : activeTab.home ? $("home") : activeTab.iframe;
	let stream;
	try {
		stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser", width: { ideal: 7680 }, height: { ideal: 4320 } }, audio: false, preferCurrentTab: true });
	} catch (error) {
		if (error.name !== "NotAllowedError") toast("The screenshot didn't work. Try again.");
		return;
	}
	try {
		const video = make("video", { muted: true, srcObject: stream });
		await video.play();
		await new Promise((resolve) => setTimeout(resolve, 300)); // the browser's question fades out first
		const wide = video.videoWidth, high = video.videoHeight;
		const [track] = stream.getVideoTracks();
		// If they picked a whole window or screen instead, keep all of it. The same goes
		// for a Nova inside another page, which doesn't know where it sits.
		const box = track.getSettings().displaySurface === "browser" && parent === window ? shown.getBoundingClientRect() : null;
		const scale = wide / innerWidth;
		const top = box ? Math.max(0, box.top) : 0;
		const area = box ? [Math.max(0, box.left) * scale, top * scale, box.width * scale, (Math.min(innerHeight, box.bottom) - top) * scale].map(Math.round) : [0, 0, wide, high];
		const canvas = make("canvas", { width: area[2], height: area[3] });
		canvas.getContext("2d").drawImage(video, ...area, 0, 0, area[2], area[3]);
		const picture = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
		const now = new Date();
		const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join("-");
		const name = `nova-${stamp}.png`;
		const url = URL.createObjectURL(picture);
		make("a", { href: url, download: name }).click();
		setTimeout(() => URL.revokeObjectURL(url), 60000);
		recordDownload({ name, size: picture.size, from: "Screenshot" });
		toast("Screenshot saved to your downloads.");
	} catch {
		toast("The screenshot didn't work. Try again.");
	} finally {
		for (const track of stream.getTracks()) track.stop();
	}
}

// ---------------------------------------------------------------------------
// about:blank windows
// ---------------------------------------------------------------------------
// A window with Nova inside. It runs on its own, so it keeps working when this page
// closes. What to open goes after "#", which browsers don't send to the server.
function openBlank(hash) {
	const page = open("about:blank", "_blank");
	if (!page) return toast("Your browser blocked the new window. Allow pop-ups for Nova and try again.");
	page.document.title = "about:blank";
	page.document.body.style.cssText = "margin:0;overflow:hidden;background:#0b0d17";
	const frame = page.document.createElement("iframe");
	frame.style.cssText = "display:block;width:100vw;height:100vh;border:0";
	frame.allow = "autoplay; fullscreen; gamepad; clipboard-write; display-capture";
	frame.src = `${location.origin}/#${hash}`;
	page.document.body.append(frame);
}
const siteOf = (tab) => tab.home && !tab.under ? "" : tab.address;
// Just the site, without Nova's bars.
const openInBlank = (tab) => openBlank("open=" + encodeURIComponent(siteOf(tab)));
// Nova with every tab.
function openAllInBlank() {
	const open = tabs.filter(siteOf);
	openBlank("all=" + encodeURIComponent(JSON.stringify({ sites: open.map(siteOf), active: open.indexOf(activeTab) })));
}

// Set when this page is one of those. Only our own pages can put Nova in a frame.
const embedded = (() => {
	const [, kind, value] = (parent !== window && /^#(open|all)=(.*)$/.exec(location.hash)) || [];
	if (!kind) return null;
	try {
		if (kind === "open") return { sites: [decodeURIComponent(value)].filter(isWebAddress), active: 0, bare: Boolean(value) };
		const { sites, active } = JSON.parse(decodeURIComponent(value));
		return { sites: sites.filter(isWebAddress).slice(0, MAX_TABS), active, bare: false };
	} catch {
		return { sites: [], active: 0, bare: false };
	}
})();

// ---------------------------------------------------------------------------
// Installing Nova as an app
// ---------------------------------------------------------------------------
let installQuestion = null; // the browser's own, saved until they ask for it
addEventListener("beforeinstallprompt", (e) => {
	e.preventDefault();
	installQuestion = e;
});
addEventListener("appinstalled", () => { installQuestion = null; });
const isInstalled = () => matchMedia("(display-mode: standalone)").matches;

async function installNova() {
	if (installQuestion) {
		installQuestion.prompt();
		await installQuestion.userChoice;
		installQuestion = null; // it works only once
		return;
	}
	toast(/iPhone|iPad/.test(navigator.userAgent) ? "Tap Share, then Add to Home Screen."
		: isMac && /Version\/.*Safari/.test(navigator.userAgent) ? "In Safari's menu, choose File, then Add to Dock."
			: "Look for Install or Add to Home screen in your browser's own menu. If Nova is already installed, it won't be there.");
}
