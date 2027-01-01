// Nova Proxy - Nova's own pages, such as nova://history
//
// They open in tabs but are part of this page, not of a site. While a tab shows one,
// tab.home is true (it isn't showing a site) and tab.page says which. If a site was
// open in that tab, it keeps running underneath and Back returns to it.

"use strict";

const PAGES = {
	history: { title: "History", render: () => renderHistory() },
	downloads: { title: "Downloads", render: () => renderDownloads() },
	settings: { title: "Settings", render: () => renderSettings() },
	performance: { title: "Performance", render: () => startMeasuring() },
	ai: { title: "Nova AI", render: () => renderAi() },
	chat: { title: "Chat", render: () => startChat() },
	// Made from a site, so they can't be opened by typing nova://…
	reader: { title: "Reader", render: () => {}, fromSite: true }, // drawn by reader.js, over the site it came from
	source: { title: "Page source", render: () => {}, fromSite: true }, // drawn by page-menu.js
};
const pageOpen = (name) => tabs.some((tab) => tab.page === name);

// What the address bar says for a tab.
function shownAddress(tab) {
	if (tab.page === "source") return `view-source:${sourceOf}`;
	if (tab.page && tab.page !== "reader") return `nova://${tab.page}`;
	return tab.home && !tab.page ? "" : tab.address;
}

// over: show it on top of this tab's site instead of in a tab of its own.
function openPage(name, { over = false } = {}) {
	if (!activeTab) return;
	const already = tabs.find((tab) => tab.page === name);
	if (already && !over) {
		PAGES[name].render();
		return switchTo(already);
	}
	if (already && already !== activeTab) leavePage(already);
	const reuse = over || !tabsAllowed || tabs.length >= MAX_TABS || (activeTab.home && !activeTab.page);
	const tab = reuse ? activeTab : openTab(null, { after: activeTab.pinned ? null : activeTab });
	if (!tab) return;
	if (!tab.home) tab.under = true;
	tab.home = true;
	tab.page = name;
	PAGES[name].render();
	switchTo(tab);
}

function leavePage(tab) {
	tab.page = "";
	if (!tab.under) return;
	tab.under = false;
	tab.home = false;
	syncAddress(tab); // it may have moved on meanwhile
	updateTitle(tab);
}
function closePage(tab = activeTab) {
	leavePage(tab);
	switchTo(tab);
}

// For shortcuts: the same keys open it and close it again.
function togglePage(name) {
	if (activeTab?.page !== name) return openPage(name);
	if (activeTab.under || tabs.length === 1) closePage();
	else closeTab(activeTab);
}

// Clicking a page in split view makes its side the active one.
for (const name of Object.keys(PAGES)) {
	for (const type of ["pointerdown", "focusin"]) {
		$("page-" + name).addEventListener(type, () => {
			const tab = tabs.find((other) => other.page === name);
			if (tab && tab !== activeTab) activate(tab);
		});
	}
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------
// The browser does the downloading. Nova only notes down what was started, in this
// browser's localStorage, so it can't tell whether a download finished.
const DOWNLOADS_KEY = "nova:downloads";
const MAX_DOWNLOADS = 200;
const readDownloads = () => {
	const list = readSaved(DOWNLOADS_KEY, []);
	return Array.isArray(list) ? list.filter((item) => typeof item?.name === "string" && Number.isFinite(item.at)) : [];
};

function recordDownload({ name, url = "", size = null, from = "" }) {
	if (!readSettings().history) return;
	const list = readDownloads();
	// One click can be noticed twice: as a link and as an answer from the site.
	const twin = list.find((item) => Date.now() - item.at < 5000 && (item.name === name || (url && item.url === url)));
	if (twin) twin.size ??= size;
	else list.unshift({ name: name.slice(0, 200), url: isWebAddress(url) && url.length <= 2000 ? url : "", size, from, at: Date.now() });
	save(DOWNLOADS_KEY, list.slice(0, MAX_DOWNLOADS));
	if (pageOpen("downloads")) renderDownloads();
}

const lastPart = (url) => { try { return decodeURIComponent(new URL(url).pathname.split("/").pop()); } catch { return ""; } };

// content-disposition: attachment; filename="report.pdf"; filename*=UTF-8''report.pdf
function fileName(disposition, url) {
	const encoded = /filename\*\s*=\s*[\w-]*'[^']*'([^;]+)/i.exec(disposition)?.[1];
	try { if (encoded) return decodeURIComponent(encoded.trim()); } catch {}
	const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(disposition);
	return (plain?.[1] ?? plain?.[2] ?? "").trim() || lastPart(url) || "Download";
}

// The site answered a page load with a file instead of a page.
const SHOWN_TYPES = /^(text\/|image\/|audio\/|video\/|application\/(pdf|json|xhtml\+xml|xml|javascript|ld\+json)|multipart\/)/i;
function watchDownloads(tab) {
	$scramjet.Tap.tap(tab.frame.hooks.fetch.response, ({ parsed }, { response }) => {
		if (!/^(document|iframe|frame)$/.test(parsed.destination) || response.status >= 300) return;
		const disposition = response.headers.get("content-disposition") ?? "";
		const type = response.headers.get("content-type") ?? "";
		if (!/^\s*attachment/i.test(disposition) && (!type || SHOWN_TYPES.test(type))) return;
		const size = Number(response.headers.get("content-length")) || null;
		recordDownload({ name: fileName(disposition, parsed.url.href), url: parsed.url.href, size, from: parsed.url.hostname });
	});
}

// Links that save something the site made itself, such as an exported picture.
function noteDownloadLink(link) {
	const name = link?.getAttribute?.("download");
	if (name === null || name === undefined) return;
	recordDownload({ name: name || lastPart(link.href) || "Download", url: link.href, from: link.hostname ?? "" });
}

function sizeText(bytes) {
	if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + " GB";
	if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + " MB";
	return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

function renderDownloads() {
	const list = readDownloads();
	const rows = [];
	let day = "";
	for (const item of list) {
		if (dayName(item.at) !== day) rows.push(make("h3", {}, day = dayName(item.at)));
		const again = make("button", { type: "button", className: "visit-open", disabled: !item.url, title: item.url ? "Download again" : "Made in the browser, so it can't be downloaded again" },
			make("span", { className: "visit-time" }, new Date(item.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })),
			make("span", { className: "visit-title" }, item.name),
			make("span", { className: "visit-host" }, [item.size && sizeText(item.size), item.from].filter(Boolean).join(" · ")));
		again.addEventListener("click", () => {
			toast(`Downloading ${item.name} again…`);
			activeTab.frame.go(item.url);
		});
		const remove = make("button", { type: "button", className: "visit-remove", title: "Remove from this list", ariaLabel: `Remove ${item.name} from the list` }, "×");
		remove.addEventListener("click", () => {
			save(DOWNLOADS_KEY, readDownloads().filter((other) => other.at !== item.at));
			renderDownloads();
		});
		rows.push(make("div", { className: "visit" }, again, remove));
	}
	$("downloads-list").replaceChildren(...(rows.length ? rows : [make("p", { className: "hint" }, "Nothing here yet.")]));
	$("downloads-clear").hidden = !list.length;
}
$("downloads-clear").addEventListener("click", () => { localStorage.removeItem(DOWNLOADS_KEY); renderDownloads(); });

// ---------------------------------------------------------------------------
// Performance
// ---------------------------------------------------------------------------
const PING_EVERY_MS = 2000;
const PINGS_KEPT = 60;
let pings = []; // milliseconds, or null when nothing came back
let measuring = null;

async function measurePing() {
	const from = performance.now();
	try {
		const res = await fetch("/api/ping", { cache: "no-store", signal: AbortSignal.timeout(5000) });
		if (!res.ok) throw new Error();
		return Math.round(performance.now() - from);
	} catch {
		return null;
	}
}

// Only while someone is looking at it.
function startMeasuring() {
	renderPerformance();
	if (measuring) return;
	const once = async () => {
		if (!pageOpen("performance")) return void (measuring = null);
		if (!document.hidden && !$("page-performance").hidden) {
			pings = [...pings, await measurePing()].slice(-PINGS_KEPT);
			renderPerformance();
		}
		measuring = setTimeout(once, PING_EVERY_MS);
	};
	measuring = setTimeout(once, 0);
}

function pingChart() {
	const W = 600, H = 120, PAD = 6;
	const answered = pings.filter((ms) => ms !== null);
	const top = Math.max(50, ...answered) * 1.15;
	const x = (i) => PAD + ((i + PINGS_KEPT - pings.length) / (PINGS_KEPT - 1)) * (W - 2 * PAD);
	const y = (ms) => H - PAD - (ms / top) * (H - 2 * PAD);
	const draw = (tag, attributes) => {
		const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
		for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
		return node;
	};
	let path = "";
	pings.forEach((ms, i) => {
		if (ms !== null) path += `${i && pings[i - 1] !== null ? "L" : "M"}${x(i).toFixed(1)} ${y(ms).toFixed(1)}`;
	});
	const chart = draw("svg", { viewBox: `0 0 ${W} ${H}`, class: "ping-chart", preserveAspectRatio: "none", role: "img", "aria-label": "Ping over the last two minutes" });
	chart.append(draw("path", { d: `M0 ${H - 1}H${W}`, class: "spark-base" }), draw("path", { d: path, class: "spark-line", "vector-effect": "non-scaling-stroke" }));
	chart.addEventListener("pointermove", (e) => {
		const box = chart.getBoundingClientRect();
		const i = Math.round((((e.clientX - box.left) / box.width) * W - PAD) / (W - 2 * PAD) * (PINGS_KEPT - 1)) - (PINGS_KEPT - pings.length);
		if (!(i in pings)) return;
		const ago = Math.round((pings.length - 1 - i) * PING_EVERY_MS / 1000);
		$("ping-note").textContent = `${ago ? `${ago} seconds ago` : "Now"}: ${pings[i] === null ? "no answer" : `${pings[i]} ms`}`;
	});
	chart.addEventListener("pointerleave", () => { $("ping-note").textContent = PING_NOTE; });
	return chart;
}
const PING_NOTE = "The last two minutes, from this computer to Nova and back.";

function renderPerformance() {
	const answered = pings.filter((ms) => ms !== null);
	const latest = pings.at(-1);
	const average = answered.length ? Math.round(answered.reduce((a, b) => a + b, 0) / answered.length) : null;
	const memory = performance.memory?.usedJSHeapSize;
	const stats = [
		["Ping", latest === undefined ? "…" : latest === null ? "No answer" : `${latest} ms`],
		["Average", average === null ? "…" : `${average} ms`],
		["Worst", answered.length ? `${Math.max(...answered)} ms` : "…"],
		["Lost", pings.length ? `${Math.round((1 - answered.length / pings.length) * 100)}%` : "…"],
		[customWisp() ? "Sites load through" : "Data left today", $("data-left").textContent.replace(" left", "") || "…"],
		...(memory ? [["Memory used", sizeText(memory)]] : []),
	];
	$("stats").replaceChildren(...stats.map(([label, value]) => make("div", { className: "stat" }, make("span", {}, label), make("b", {}, value))));
	if (!$("ping-chart").matches(":hover")) {
		$("ping-chart").replaceChildren(pingChart());
		$("ping-note").textContent = PING_NOTE;
	}
	const rows = tabs.filter((tab) => (!tab.home || tab.under) && !tab.asleep).map((tab) => {
		const name = tab.title || new URL(tab.address).hostname;
		try {
			const { performance: inside } = tab.iframe.contentWindow;
			const [page] = inside.getEntriesByType("navigation");
			// Nova's own files inside every page don't come through the proxy.
			const files = inside.getEntriesByType("resource").filter(({ name }) => !name.startsWith(location.origin));
			const bytes = files.reduce((sum, file) => sum + file.decodedBodySize, page?.decodedBodySize ?? 0);
			return [name, page?.duration ? `${(page.duration / 1000).toFixed(1)} s` : "loading", String(files.length + 1), bytes ? sizeText(bytes) : "–"];
		} catch {
			return [name, "–", "–", "–"];
		}
	});
	$("load-times").hidden = !rows.length;
	$("load-rows").replaceChildren(...rows.map((cells) => make("tr", {}, ...cells.map((text) => make("td", {}, text)))));
}

// ---------------------------------------------------------------------------
// Deleting data (settings)
// ---------------------------------------------------------------------------
const DATA_KEYS = {
	history: ["nova:history"], downloads: ["nova:downloads"], bookmarks: ["nova:bookmarks"], tabs: ["nova:pins", "nova:groups"],
	look: ["nova:theme", "nova:profile", "nova:fireworks-off"], settings: ["nova:settings", "nova:wisp", "nova:sites", "nova:chat-seen", "nova:chat-hidden"], ai: ["nova:ai-chat"], sites: [],
};
$("data-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const chosen = [...new FormData(e.target).keys()];
	if (!chosen.length) return void ($("data-message").textContent = "Tick what you want to delete first.");
	if (!confirm("Delete the things you ticked from this computer? This can't be undone. Nova reloads afterwards.")) return;
	const gone = chosen.flatMap((kind) => DATA_KEYS[kind]);
	pinsRestored = false; // or closing or drawing tabs would save them again
	if (chosen.includes("sites")) {
		// Sites keep their logins in the same storage as Nova's own things. Sites close
		// first so none saves again.
		for (const tab of tabs) tab.iframe.remove();
		try {
			await emptyBrowser("/api/site-data", savedEntries((key) => key.startsWith("nova:")));
		} catch {
			alert("Couldn't reach Nova, so nothing was deleted.");
			return location.reload();
		}
	}
	for (const key of gone) localStorage.removeItem(key);
	location.reload();
});
