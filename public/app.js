// Nova Proxy - client
//
// Boot order:
//   1. Terms gate. Nothing proxy-related runs until the user accepts.
//   1b. Access code, unless a valid session cookie already exists.
//   2. Register the service worker (sw.js) and wait until it's active.
//   3. Create a Scramjet Controller, wired to:
//        - the service worker (which intercepts /~/sj/... requests), and
//        - an Epoxy transport (TLS in the browser, tunneled over Wisp).
//   4. Open a tab: a Frame (a managed iframe) to navigate, see tabs.js.

// The helpers, menus and bookmarks are in ui.js.

"use strict";

// Bump this whenever the terms text changes: everyone gets re-prompted.
const TERMS_VERSION = "2026-12-16";
const TERMS_KEY = "nova:termsAccepted";

const SEARCH_URL = "https://duckduckgo.com/?q=%s";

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
	if (!usedNovaBefore) save("nova:tour", "new"); // shown once they're in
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
// The free version needs no key. This only remembers that they picked it; the server
// decides whether it's on, and counts its data by network address.
const FREE_KEY = "nova:free";
let freeOffer = null; // { dailyBytes } while the free version is on
let usingFree = false;
let signedInAs = null; // { id, key } for account.js
let signedInName = ""; // the name on their key
let blocked = false; // the owner blocked this person's key

$("free-btn").addEventListener("click", () => {
	localStorage.setItem(FREE_KEY, "yes");
	$("access").hidden = true;
	startApp();
});

$("blocked-other").addEventListener("click", () => signOut(false));

async function isSignedIn() {
	const res = await fetch("/api/session");
	const { signedIn, openAccess, free, ...session } = await res.json();
	blocked = Boolean(session.blocked);
	signedInAs = session.account;
	signedInName = session.name ?? "";
	hasDevices = Boolean(session.name);
	freeOffer = free;
	usingFree = !signedIn && !blocked && Boolean(free) && localStorage.getItem(FREE_KEY) === "yes";
	// Without keys there is nothing to log out of.
	if (openAccess) document.querySelectorAll(".sign-out, [data-sign-out-item]").forEach((node) => { node.hidden = true; });
	return signedIn || usingFree;
}

function askSignOut() {
	$("sign-out-forget").checked = false;
	$("sign-out-dialog").showModal();
}
$("sign-out-form").addEventListener("submit", (e) => {
	e.preventDefault();
	$("sign-out-dialog").close();
	signOut($("sign-out-forget").checked);
});

async function signOut(forget) {
	pinsRestored = false; // closing the tabs below mustn't count as unpinning them
	split = null;
	// Close the games and sites first, so none can save anything while storage is cleared.
	closeGames();
	for (const tab of tabs.splice(0)) {
		stopLoading(tab);
		tab.iframe.remove();
	}
	activeTab = null;
	try {
		await leaveAccount(forget);
		reloadNova();
	} catch {
		openTab();
		restorePins();
		$("status").textContent = "Couldn't reach Nova, so you're still logged in. Try again.";
	}
}

document.querySelectorAll("[data-sign-out]").forEach((node) => node.addEventListener("click", (e) => {
	e.preventDefault();
	askSignOut();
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
		if (res.status === 403) {
			$("access-code").value = "";
			$("access").hidden = true;
			$("blocked").hidden = false;
			return;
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

let proxyTransport = null; // these two are for switching servers, see wisp.js
let proxySockets = null;

async function initProxy() {
	const { Controller } = $scramjetController;
	// The UMD build sets globalThis.EpoxyTransport to the whole module, and the
	// transport class is its *default* export. (The package README's
	// "EpoxyTransport.EpoxyClient" is wrong for v3: EpoxyClient is the
	// lower-level epoxy-tls class, not a ProxyTransport.)
	const Epoxy = EpoxyTransport.default;

	// One controller and one connection to the Wisp server, shared by every tab.
	proxySockets = watchSockets(window);
	proxyTransport = new ReconnectingTransport(() => new Epoxy({ wisp: wispUrl() }), {
		sockets: proxySockets,
		viewport: () => {
			const { width, height } = activeTab?.iframe.getBoundingClientRect() ?? {};
			return width ? { width, height } : { width: innerWidth, height: innerHeight }; // hidden frames measure 0
		},
		// Nova has to open even when someone's own server is down, or they couldn't change it.
		canStartWithout: () => Boolean(customWisp()),
		lostMessage: () => customWisp()
			? `Can't reach your Wisp server (${new URL(customWisp()).host}). Try again, or go back to Nova's own server in the settings.`
			: "Lost the connection to the Nova server. Reload the page to try again.",
	});
	controller = new Controller({ serviceworker: await getServiceWorker(), transport: proxyTransport });
	await controller.wait();
	openTab();
	restorePins();
	if (!embedded?.sites.length) return;
	const [first, ...others] = embedded.sites;
	navigate(first);
	for (const site of others) {
		const tab = openTab(null, { background: true });
		if (tab) Object.assign(tab, { home: false, asleep: true, address: site }); // loads when they open it
	}
	switchTo(tabs[embedded.active] ?? tabs[0]);
}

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
		page.addEventListener("pointerdown", tab.onTouch, true);
		page.addEventListener("keydown", onShortcut, true);
		page.addEventListener("contextmenu", tab.onMenu, true);
	} catch {
		// Not ours to touch, for example a browser error page.
	}
}

// Links that save a file, for the downloads page. Sites also click links that were
// never added to the page, which no listener would hear.
const watchedLinks = new WeakSet();
function watchLinks(page) {
	if (watchedLinks.has(page.document)) return;
	watchedLinks.add(page.document);
	page.addEventListener("click", (e) => noteDownloadLink(e.target?.closest?.("a[download]")), true);
	const links = page.HTMLAnchorElement?.prototype;
	if (!links) return;
	const { click } = links;
	links.click = function () {
		if (!this.isConnected && this.hasAttribute("download")) noteDownloadLink(this);
		return click.call(this);
	};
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

const SEEN_KEY = "nova:seen-version";
const NEWS_SHOWN = 5; // the rest are on the versions page
// Read before the terms can be accepted, so a first visit isn't mistaken for a return.
const usedNovaBefore = localStorage.getItem(TERMS_KEY) !== null;

// After an update: everything added since the version this browser last saw.
function showNews(versions) {
	if (embedded) return; // an about:blank window; the main one shows it
	const current = versions[0].number;
	const seen = localStorage.getItem(SEEN_KEY);
	if (seen === current) return;
	const markSeen = () => { try { localStorage.setItem(SEEN_KEY, current); } catch {} };
	if (!seen && !usedNovaBefore) return markSeen(); // everything is new to a new visitor
	const last = versions.findIndex((version) => version.number === seen);
	const fresh = last < 0 ? [versions[0]] : versions.slice(0, last);
	$("news").replaceChildren(...fresh.slice(0, NEWS_SHOWN).map((version) => make("article", { className: "version" }, ...describe(version))));
	// Only once it's closed, so reloading by accident doesn't lose it.
	$("news-dialog").addEventListener("close", markSeen, { once: true });
	$("news-dialog").showModal();
}

async function showVersion() {
	try {
		const { versions } = await (await fetch("/api/versions")).json();
		const [current] = versions;
		if (!current) return;
		showNews(versions);
		$("version-link").textContent = `Version ${current.number}`;
		$("version-link").hidden = false;
	} catch {
		// Not worth an error message.
	}
}

// Elite members get what members get, with more data.
const MEMBER_NAMES = { member: "Member", elite: "Elite" };

async function showDataLeft() {
	if (document.hidden) return;
	lastUsageCheck = Date.now();
	try {
		const res = await fetch("/api/usage");
		if (res.status === 403) return location.reload(); // just blocked: startApp shows the message
		if (!res.ok) return;
		usage = await res.json();
		noteUsage(usage);
		const { type, memberUntil, paused, full, used, limit, resetsAt } = usage;
		const own = customWisp(); // then Nova's limits and pauses don't matter for loading sites
		showPaused(own ? null : paused);
		if (MEMBER_NAMES[type]) { allowTabs(); allowThemes(); }
		showMembership(type, memberUntil);
		renderProfile();
		updateAi();
		const left = full ? 0 : Math.max(0, limit - used);
		const badge = $("data-left");
		// On a phone only the amount fits; the word "left" is dropped by CSS.
		if (left > 0) badge.replaceChildren(formatBytes(left), Object.assign(document.createElement("span"), { textContent: " left" }));
		else badge.textContent = "No data left";
		badge.title = (full ? "Today's shared free data is used up. " : MEMBER_NAMES[type] ? `${MEMBER_NAMES[type]}${memberUntil ? ` until ${new Date(memberUntil).toLocaleDateString([], { dateStyle: "medium" })}` : ""}. ` : type === "free" ? "Free version. " : "") + `Used ${formatBytes(used)} of ${formatBytes(limit)} today. ` +
			`Resets at ${new Date(resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
		if (own) {
			badge.textContent = "Own server";
			badge.title = `Sites load through ${new URL(own).host}, so they don't use your data in Nova.`;
		}
		badge.classList.toggle("low", !own && left > 0 && left < limit * 0.1);
		badge.classList.toggle("empty", !own && left === 0);
		badge.hidden = false;
	} catch {
		// Offline for a moment; the next check will catch up.
	}
}

// On the home screen: when this person's membership ends. In the last few days
// it stands out and includes the time of day.
const DAY_MS = 24 * 60 * 60 * 1000;
function showMembership(type, until) {
	const line = $("membership");
	const name = MEMBER_NAMES[type];
	line.hidden = !name;
	if (line.hidden) return;
	const left = until - Date.now();
	const soon = Boolean(until) && left <= 3 * DAY_MS;
	line.classList.toggle("soon", soon);
	if (!until) return void (line.textContent = `${name} forever`);
	const [count, unit] = left > DAY_MS ? [Math.ceil(left / DAY_MS), "day"] : [Math.max(1, Math.ceil(left / (DAY_MS / 24))), "hour"];
	const date = new Date(until).toLocaleString([], { dateStyle: "medium", ...(soon && { timeStyle: "short" }) });
	line.textContent = `${!soon ? `${name} until` : type === "elite" ? "Elite ends" : "Membership ends"} ${date} · ${count} ${unit}${count === 1 ? "" : "s"} left`;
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
	$("paused").textContent = usingFree
		? `The free version is paused until about ${time}.`
		: `Nova is paused for everyone until about ${time}. Your key still works after that.`;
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
		className: "games-frame", title: "Games", allow: "autoplay; fullscreen; gamepad", src: usingFree ? "/free-games.html" : "/games.html",
	});
	gamesFrame.addEventListener("load", (e) => e.target.contentWindow?.addEventListener("keydown", onShortcut, true));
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
	const page = /^nova:\/*([a-z]*)\/?$/i.exec(input.trim())?.[1].toLowerCase();
	if (page !== undefined) {
		if (Object.hasOwn(PAGES, page) && !PAGES[page].fromSite) return openPage(page);
		if (!page || page === "home" || page === "newtab") return goHome();
		return toast(`Nova has no page called "${page}". Try nova://${Object.keys(PAGES).filter((name) => !PAGES[name].fromSite).join(", nova://")}.`);
	}
	const url = toUrl(input);
	if (!url || !tab) return;
	tab.home = tab.asleep = tab.under = false;
	tab.page = "";
	tab.address = url;
	tab.title = "";
	tab.icon = "";
	tab.visited = null;
	if (tab === activeTab) switchTo(tab);
	else layout();
	startLoading(tab);
	tab.frame.go(url);
}

function goHome() {
	closeGames();
	if (!activeTab) return;
	stopLoading(activeTab);
	activeTab.page = "";
	activeTab.under = false;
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
		if (tab === activeTab) {
			if (document.activeElement !== $("bar-input")) $("bar-input").value = tab.address; // not while they're typing
			renderStar();
			renderSiteButton();
		}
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
$("back-btn").addEventListener("click", () => gamesFrame ? closeGames() : activeTab?.page ? closePage() : activeTab?.frame.back());
$("fwd-btn").addEventListener("click", () => activeTab?.frame.forward());
$("reload-btn").addEventListener("click", () => {
	if (activeTab?.page && activeTab.page !== "reader") return PAGES[activeTab.page].render();
	if (activeTab?.page) closePage();
	activeTab?.frame.reload();
});
$("new-tab").addEventListener("click", () => openTab());

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function startApp() {
	if (!(await isSignedIn().catch(() => false))) {
		if (blocked) return void ($("blocked").hidden = false);
		$("access").hidden = false;
		$("free").hidden = !freeOffer;
		$("access-intro").hidden = Boolean(freeOffer);
		if (freeOffer) $("free-info").textContent = `${formatBytes(freeOffer.dailyBytes).replace(".0", "")} a day, shared with your Wi-Fi`;
		$("access-code").focus();
		return;
	}
	try {
		if (!(await useAccount(signedInAs))) return; // reloading with this person's data
	} catch (error) {
		console.error(error);
		$("access").hidden = false;
		$("access-error").textContent = "Someone else used Nova here, and their data couldn't be put away. Check your connection and reload the page.";
		return;
	}
	$("bar").hidden = false;
	renderBookmarks();
	renderProfile();
	showVersion();
	checkIn();
	const known = showDataLeft(); // also says what kind of key this is
	$("home").hidden = false;
	$("home-input").focus();
	const status = $("status");
	status.textContent = "Starting proxy…";
	try {
		await initProxy();
		status.textContent = "";
		await known; // members have more to see
		if (!embedded && readSaved("nova:tour", "") === "new" && !document.querySelector("dialog[open]")) startTour();
	} catch (err) {
		console.error(err);
		status.textContent = "Proxy failed to start: " + err.message;
	}
}

if (hasAcceptedTerms()) startApp();
else showTerms();
