// Nova Proxy - client
//
// Boot order:
//   1. Terms gate. Nothing proxy-related runs until the user accepts.
//   1b. Access code, unless a valid session cookie already exists.
//   2. Register the service worker (sw.js) and wait until it's active.
//   3. Create a Scramjet Controller, wired to:
//        - the service worker (which intercepts /~/sj/... requests), and
//        - an Epoxy transport (TLS in the browser, tunneled over Wisp).
//   4. Open a tab: a Frame (a managed iframe) to navigate. Members get more.

"use strict";

// Bump this whenever the terms text changes: everyone gets re-prompted.
const TERMS_VERSION = "2026-12-16";
const TERMS_KEY = "nova:termsAccepted";

const SEARCH_URL = "https://duckduckgo.com/?q=%s";
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// 1. Terms gate
// ---------------------------------------------------------------------------
function hasAcceptedTerms() {
	try {
		return JSON.parse(localStorage.getItem(TERMS_KEY))?.version === TERMS_VERSION;
	} catch {
		return false;
	}
}

function showTerms() {
	$("declined").hidden = true;
	$("terms").hidden = false;
	$("terms-checkbox").checked = false;
	$("terms-accept").disabled = true;
}

$("terms-checkbox").addEventListener("change", (e) => {
	$("terms-accept").disabled = !e.target.checked;
});

$("terms-accept").addEventListener("click", () => {
	localStorage.setItem(
		TERMS_KEY,
		JSON.stringify({ version: TERMS_VERSION, acceptedAt: new Date().toISOString() })
	);
	$("terms").hidden = true;
	startApp();
});

$("terms-decline").addEventListener("click", () => {
	$("terms").hidden = true;
	$("declined").hidden = false;
});

$("terms-review").addEventListener("click", showTerms);
$("terms-link").addEventListener("click", (e) => {
	e.preventDefault();
	showTerms();
});

// ---------------------------------------------------------------------------
// 1b. Access code
// ---------------------------------------------------------------------------
// This screen is only the polite front door. The real check happens on the
// server, which refuses the Wisp WebSocket without a valid session cookie.
async function isSignedIn() {
	const res = await fetch("/api/session");
	const { signedIn, openAccess } = await res.json();
	// Without keys there is nothing to log out of.
	if (openAccess) document.querySelectorAll(".sign-out, [data-sign-out-item]").forEach((node) => { node.hidden = true; });
	return signedIn;
}

// Tells Nova's other browser tabs, which would stay connected until reloaded.
const signOutChannel = new BroadcastChannel("nova:signed-out");
signOutChannel.addEventListener("message", () => location.reload());

async function signOut() {
	if (!confirm("Log out of Nova? This closes your tabs and logs you out of sites you opened through Nova.")) return;
	// Close the games and sites first, so none can save anything while storage is cleared.
	closeGames();
	for (const tab of tabs.splice(0)) {
		stopLoading(tab);
		tab.iframe.remove();
	}
	activeTab = null;
	try {
		const res = await fetch("/api/session", { method: "DELETE" });
		if (!res.ok) throw new Error(`status ${res.status}`);
		signOutChannel.postMessage(null);
		location.reload();
	} catch {
		openTab();
		$("status").textContent = "Couldn't reach Nova, so you're still logged in. Try again.";
	}
}

document.querySelectorAll("[data-sign-out]").forEach((node) => node.addEventListener("click", (e) => {
	e.preventDefault();
	signOut();
}));

$("access-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const error = $("access-error");
	error.textContent = "";
	try {
		const res = await fetch("/api/session", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: $("access-code").value }),
		});
		const { adminToken } = await res.json();
		if (adminToken) {
			// Hand the admin session to the admin page, which deletes this copy as
			// it loads. No proxied site has run in this tab yet, so none can read it.
			sessionStorage.setItem("nova:admin", adminToken);
			return location.assign("/admin.html");
		}
		if (res.ok) {
			$("access-code").value = "";
			$("access").hidden = true;
			return startApp();
		}
		error.textContent = res.status === 429
			? "Too many wrong codes. Try again in 15 minutes."
			: res.status === 503
				? "Nova is paused for a few minutes. Your code is fine, try again soon."
				: "That code isn't right.";
	} catch {
		error.textContent = "Can't reach the server.";
	}
});

// ---------------------------------------------------------------------------
// 2 + 3. Service worker and controller
// ---------------------------------------------------------------------------
let controller = null;

async function getServiceWorker() {
	if (!("serviceWorker" in navigator)) {
		throw new Error("Service workers aren't available (needs HTTPS or localhost).");
	}
	const registration = await navigator.serviceWorker.register("/sw.js");
	await navigator.serviceWorker.ready;
	return navigator.serviceWorker.controller ?? registration.active;
}

function wispUrl() {
	return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";
}

async function initProxy() {
	const { Controller } = $scramjetController;
	// The UMD build sets globalThis.EpoxyTransport to the whole module, and the
	// transport class is its *default* export. (The package README's
	// "EpoxyTransport.EpoxyClient" is wrong for v3: EpoxyClient is the
	// lower-level epoxy-tls class, not a ProxyTransport.)
	const Epoxy = EpoxyTransport.default;

	// One controller and one connection to Nova, shared by every tab.
	controller = new Controller({
		serviceworker: await getServiceWorker(),
		transport: new ReconnectingTransport(() => new Epoxy({ wisp: wispUrl() }), {
			sockets: watchSockets(window),
			viewport: () => {
				const { width, height } = activeTab?.iframe.getBoundingClientRect() ?? {};
				return width ? { width, height } : { width: innerWidth, height: innerHeight }; // hidden frames measure 0
			},
		}),
	});
	await controller.wait();
	openTab();
}

// ---------------------------------------------------------------------------
// 3a. Tabs
// ---------------------------------------------------------------------------
// Every tab is its own iframe and Scramjet frame. Everyone has at least one;
// members can open more. Only the active tab is shown.
const MAX_TABS = 10;
const tabs = [];
let activeTab = null;
let tabsAllowed = false;

// Members only. Called when the server says this key is a member key.
function allowTabs() {
	if (tabsAllowed) return;
	tabsAllowed = true;
	document.body.classList.add("has-tabs");
	$("tabs").hidden = false;
	renderTabs();
}

function openTab(url = null) {
	if (!controller || tabs.length >= MAX_TABS) return null;
	const iframe = Object.assign(document.createElement("iframe"), { className: "frame", hidden: true });
	$("frames").append(iframe);
	const tab = {
		iframe,
		frame: controller.createFrame(iframe),
		client: null, // Scramjet's half inside the current page
		home: true, // showing Nova's home screen instead of a site
		address: "",
		title: "",
		loading: false,
		slow: false,
		timers: [],
	};
	tab.onLeave = () => startLoading(tab);
	tab.onHashChange = () => { syncAddress(tab); stopLoading(tab); };

	// "pre" runs before the site's own code, "post" once Scramjet knows the
	// site's address. Both also run for frames inside the site; skip those.
	const { Tap } = $scramjet;
	Tap.tap(tab.frame.hooks.init.pre, ({ window: page, isTopLevel }) => {
		if (isTopLevel) watchPage(tab, page);
	});
	Tap.tap(tab.frame.hooks.init.post, ({ client, isTopLevel }) => {
		if (!isTopLevel) return;
		tab.client = client;
		syncAddress(tab);
	});
	iframe.addEventListener("load", () => {
		watchPage(tab, iframe.contentWindow); // pages without hooks, such as images
		syncAddress(tab);
		updateTitle(tab);
		stopLoading(tab);
		maybeShowDataLeft();
	});

	tabs.push(tab);
	switchTo(tab);
	if (url) navigate(url);
	return tab;
}

function closeTab(tab) {
	const index = tabs.indexOf(tab);
	if (index < 0) return;
	stopLoading(tab);
	tabs.splice(index, 1);
	tab.iframe.remove();
	// The controller keeps a list of its frames; let this one go.
	const frames = controller.frames;
	if (frames?.includes(tab.frame)) frames.splice(frames.indexOf(tab.frame), 1);
	if (!tabs.length) return openTab();
	if (tab === activeTab) switchTo(tabs[Math.min(index, tabs.length - 1)]);
	else renderTabs();
}

function switchTo(tab) {
	closeGames();
	activeTab = tab;
	for (const other of tabs) other.iframe.hidden = other !== tab || other.home;
	$("home").hidden = !tab.home;
	$("bar-input").value = tab.home ? "" : tab.address;
	renderLoading();
	renderTabs();
	if (tab.home) $("home-input").focus();
}

function tabLabel(tab) {
	if (tab.home) return "New tab";
	if (tab.title) return tab.title;
	try { return new URL(tab.address).hostname; } catch { return "Loading…"; }
}

function updateTitle(tab) {
	try {
		const title = tab.iframe.contentDocument?.title?.trim() ?? "";
		if (title === tab.title) return;
		tab.title = title;
		renderTabs();
	} catch {
		// Not readable right now; keep the old title.
	}
}

function renderTabs() {
	if (!tabsAllowed) return;
	$("tab-list").replaceChildren(...tabs.map((tab) => {
		const label = tabLabel(tab);
		const button = Object.assign(document.createElement("button"), {
			className: "tab" + (tab === activeTab ? " active" : "") + (tab.loading ? " loading" : ""),
			title: tab.home ? label : `${label}\n${tab.address}`,
		});
		button.setAttribute("role", "tab");
		button.setAttribute("aria-selected", tab === activeTab);
		button.append(Object.assign(document.createElement("span"), { className: "tab-title", textContent: label }));
		const close = Object.assign(document.createElement("span"), { className: "tab-close", textContent: "×", title: "Close tab" });
		close.setAttribute("aria-label", `Close ${label}`);
		close.addEventListener("click", (e) => { e.stopPropagation(); closeTab(tab); });
		button.append(close);
		button.addEventListener("click", () => switchTo(tab));
		button.addEventListener("auxclick", (e) => { if (e.button === 1) closeTab(tab); }); // middle click
		return button;
	}));
	$("new-tab").disabled = tabs.length >= MAX_TABS;
	$("tab-list").querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// Sites change their title as they go (unread counts, video names).
setInterval(() => { if (tabsAllowed && !document.hidden) tabs.forEach(updateTitle); }, 2000);

// ---------------------------------------------------------------------------
// 3b. Loading bar
// ---------------------------------------------------------------------------
// A proxied page can take seconds to answer, and the old page stays up until it
// does. Without a sign that the click worked, Nova just looks broken.
const SLOW_MS = 12000;
const GIVE_UP_MS = 60000; // a download never "loads", so don't spin forever

function startLoading(tab) {
	stopLoading(tab);
	tab.loading = true;
	tab.timers = [
		setTimeout(() => { tab.slow = true; renderLoading(); }, SLOW_MS),
		setTimeout(() => stopLoading(tab), GIVE_UP_MS),
	];
	renderLoading();
	renderTabs();
}

function stopLoading(tab) {
	tab.timers.forEach(clearTimeout);
	const changed = tab.loading;
	tab.loading = tab.slow = false;
	if (changed) { renderLoading(); renderTabs(); }
}

function renderLoading() {
	$("bar").classList.toggle("loading", Boolean(activeTab?.loading));
	$("notice").hidden = !activeTab?.slow || !$("paused").hidden;
}

// "beforeunload" fires as soon as a link is clicked. Adding the same listener
// twice does nothing, so it's fine to call this more than once per page.
function watchPage(tab, page) {
	try {
		page.addEventListener("beforeunload", tab.onLeave);
		page.addEventListener("hashchange", tab.onHashChange);
	} catch {
		// Not ours to touch, for example a browser error page.
	}
}

// ---------------------------------------------------------------------------
// 3c. Data left today
// ---------------------------------------------------------------------------
// Everyone has a daily allowance. Show what's left so running out isn't a
// surprise. The server counts every few seconds, so a minute's delay is fine.
const USAGE_EVERY_MS = 30000;
let lastUsageCheck = 0;

// The owner sets the limit in MB (DAILY_MB_PER_USER), so count in those, and
// call 1000 of them a GB: a 5000 MB limit then reads "5.0 GB", not "4.8 GB".
// Always round down, so nobody is promised data they don't have.
function formatBytes(bytes) {
	const mb = bytes / 1024 ** 2;
	if (mb >= 10000) return Math.floor(mb / 1000) + " GB";
	if (mb >= 1000) return (Math.floor(mb / 100) / 10).toFixed(1) + " GB";
	if (mb >= 1) return Math.floor(mb) + " MB";
	return bytes > 0 ? "Under 1 MB" : "0 MB";
}

async function showDataLeft() {
	if (document.hidden) return;
	lastUsageCheck = Date.now();
	try {
		const res = await fetch("/api/usage");
		if (!res.ok) return;
		const { type, paused, used, limit, resetsAt } = await res.json();
		showPaused(paused);
		if (type === "member") allowTabs();
		const left = Math.max(0, limit - used);
		const badge = $("data-left");
		// On a phone only the amount fits; the word "left" is dropped by CSS.
		if (left > 0) badge.replaceChildren(formatBytes(left), Object.assign(document.createElement("span"), { textContent: " left" }));
		else badge.textContent = "No data left";
		badge.title = (type === "member" ? "Member. " : "") + `Used ${formatBytes(used)} of ${formatBytes(limit)} today. ` +
			`Resets at ${new Date(resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
		badge.classList.toggle("low", left > 0 && left < limit * 0.1);
		badge.classList.toggle("empty", left === 0);
		badge.hidden = false;
	} catch {
		// Offline for a moment; the next check will catch up.
	}
}

// The owner's safety net. Nobody can browse until it ends; check more often
// meanwhile, so the message goes away soon after.
let pausedTimer = null;
function showPaused(until) {
	clearTimeout(pausedTimer);
	$("paused").hidden = !until;
	if (!until) return;
	tabs.forEach(stopLoading); // nothing can load until the pause ends
	const time = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	$("paused").textContent = `Nova is paused for everyone until about ${time}. Your key still works after that.`;
	pausedTimer = setTimeout(showDataLeft, 15000);
}

// Also check after a page loads, but not more than every few seconds.
function maybeShowDataLeft() {
	if (Date.now() - lastUsageCheck > 5000) showDataLeft();
}

setInterval(showDataLeft, USAGE_EVERY_MS);
document.addEventListener("visibilitychange", showDataLeft);

// ---------------------------------------------------------------------------
// 3d. Games
// ---------------------------------------------------------------------------
// games.html sits on top of the tabs, so opening it doesn't close any site. It's
// removed rather than hidden when closed, or a game would keep playing sound.
// Games come straight from their CDN, so they don't use anyone's daily data.
let gamesFrame = null;

function closeGames() {
	gamesFrame?.remove();
	gamesFrame = null;
}

function toggleGames() {
	if (gamesFrame) return closeGames();
	gamesFrame = Object.assign(document.createElement("iframe"), {
		className: "games-frame", title: "Games", allow: "autoplay; fullscreen; gamepad", src: "/games.html",
	});
	document.body.append(gamesFrame);
}

document.querySelectorAll("[data-games]").forEach((node) => node.addEventListener("click", toggleGames));

// ---------------------------------------------------------------------------
// 4. Navigation
// ---------------------------------------------------------------------------
// "example.com" -> https://example.com, "how do magnets work" -> search.
function toUrl(input) {
	const text = input.trim();
	if (!text) return null;
	try {
		const url = new URL(text);
		if (url.protocol === "http:" || url.protocol === "https:") return url.href;
	} catch {}
	if (/^[^\s]+\.[a-z]{2,}(\/.*)?$/i.test(text)) return "https://" + text;
	return SEARCH_URL.replace("%s", encodeURIComponent(text));
}

function navigate(input, tab = activeTab) {
	const url = toUrl(input);
	if (!url || !tab) return;
	tab.home = false;
	tab.address = url;
	tab.title = "";
	if (tab === activeTab) switchTo(tab);
	startLoading(tab);
	tab.frame.go(url);
}

function goHome() {
	closeGames();
	if (!activeTab) return;
	stopLoading(activeTab);
	activeTab.home = true;
	switchTo(activeTab);
}

// The iframe's real URL is /~/sj/<controller>/<frame>/<encoded target>.
// Scramjet also adds notes to itself ("?$rfp=..."), which its client removes.
function syncAddress(tab) {
	try {
		if (tab.home) return;
		const page = tab.iframe.contentWindow;
		if (!page.location.pathname.startsWith(tab.frame.prefix)) return;
		tab.address = tab.client?.global === page
			? tab.client.url.href
			: decodeURIComponent(page.location.pathname.slice(tab.frame.prefix.length));
		if (tab === activeTab) $("bar-input").value = tab.address;
		renderTabs();
	} catch {
		// Cross-origin or not yet loaded; leave the bar alone.
	}
}

$("home-form").addEventListener("submit", (e) => {
	e.preventDefault();
	navigate($("home-input").value);
	$("home-input").value = "";
});
$("bar-form").addEventListener("submit", (e) => {
	e.preventDefault();
	navigate($("bar-input").value);
});
$("home-btn").addEventListener("click", goHome);
$("back-btn").addEventListener("click", () => gamesFrame ? closeGames() : activeTab?.frame.back());
$("fwd-btn").addEventListener("click", () => activeTab?.frame.forward());
$("reload-btn").addEventListener("click", () => activeTab?.frame.reload());
$("new-tab").addEventListener("click", () => openTab());

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function startApp() {
	if (!(await isSignedIn().catch(() => false))) {
		$("access").hidden = false;
		$("access-code").focus();
		return;
	}
	$("bar").hidden = false;
	showDataLeft();
	$("home").hidden = false;
	$("home-input").focus();
	const status = $("status");
	status.textContent = "Starting proxy…";
	try {
		await initProxy();
		status.textContent = "";
	} catch (err) {
		console.error(err);
		status.textContent = "Proxy failed to start: " + err.message;
	}
}

if (hasAcceptedTerms()) startApp();
else showTerms();
