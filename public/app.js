// Nova Proxy - client
//
// Boot order:
//   1. Terms gate. Nothing proxy-related runs until the user accepts.
//   1b. Access code, unless a valid session cookie already exists.
//   2. Register the service worker (sw.js) and wait until it's active.
//   3. Create a Scramjet Controller, wired to:
//        - the service worker (which intercepts /~/sj/... requests), and
//        - an Epoxy transport (TLS in the browser, tunneled over Wisp).
//   4. Create a Frame (a managed iframe) and navigate it.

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
	return (await res.json()).signedIn;
}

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
			: "That code isn't right.";
	} catch {
		error.textContent = "Can't reach the server.";
	}
});

// ---------------------------------------------------------------------------
// 2 + 3. Service worker and controller
// ---------------------------------------------------------------------------
let controller = null;
let frame = null;
let pageClient = null; // Scramjet's half inside the current page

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

	controller = new Controller({
		serviceworker: await getServiceWorker(),
		transport: new ReconnectingTransport(() => new Epoxy({ wisp: wispUrl() }), {
			sockets: watchSockets(window),
		}),
	});
	await controller.wait();

	frame = controller.createFrame($("proxy-frame"));

	// "pre" runs before the site's own code, "post" once Scramjet knows the
	// site's address. Both also run for frames inside the site; skip those.
	const { Tap } = $scramjet;
	Tap.tap(frame.hooks.init.pre, ({ window: page, isTopLevel }) => {
		if (isTopLevel) watchPage(page);
	});
	Tap.tap(frame.hooks.init.post, ({ client, isTopLevel }) => {
		if (!isTopLevel) return;
		pageClient = client;
		syncAddressBar();
	});
	$("proxy-frame").addEventListener("load", () => {
		watchPage($("proxy-frame").contentWindow); // pages without hooks, such as images
		syncAddressBar();
		stopLoading();
		maybeShowDataLeft();
	});
}

// ---------------------------------------------------------------------------
// 3b. Loading bar
// ---------------------------------------------------------------------------
// A proxied page can take seconds to answer, and the old page stays up until it
// does. Without a sign that the click worked, Nova just looks broken.
const SLOW_MS = 12000;
const GIVE_UP_MS = 60000; // a download never "loads", so don't spin forever
let loadingTimers = [];

function startLoading() {
	stopLoading();
	$("bar").classList.add("loading");
	loadingTimers = [
		setTimeout(() => { $("notice").hidden = false; }, SLOW_MS),
		setTimeout(stopLoading, GIVE_UP_MS),
	];
}

function stopLoading() {
	loadingTimers.forEach(clearTimeout);
	$("bar").classList.remove("loading");
	$("notice").hidden = true;
}

function onHashChange() {
	syncAddressBar();
	stopLoading(); // same page, nothing to load
}

// "beforeunload" fires as soon as a link is clicked. Adding the same listener
// twice does nothing, so it's fine to call this more than once per page.
function watchPage(page) {
	try {
		page.addEventListener("beforeunload", startLoading);
		page.addEventListener("hashchange", onHashChange);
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
		const { used, limit, resetsAt } = await res.json();
		const left = Math.max(0, limit - used);
		const badge = $("data-left");
		// On a phone only the amount fits; the word "left" is dropped by CSS.
		if (left > 0) badge.replaceChildren(formatBytes(left), Object.assign(document.createElement("span"), { textContent: " left" }));
		else badge.textContent = "No data left";
		badge.title = `Used ${formatBytes(used)} of ${formatBytes(limit)} today. ` +
			`Resets at ${new Date(resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`;
		badge.classList.toggle("low", left > 0 && left < limit * 0.1);
		badge.classList.toggle("empty", left === 0);
		badge.hidden = false;
	} catch {
		// Offline for a moment; the next check will catch up.
	}
}

// Also check after a page loads, but not more than every few seconds.
function maybeShowDataLeft() {
	if (Date.now() - lastUsageCheck > 5000) showDataLeft();
}

setInterval(showDataLeft, USAGE_EVERY_MS);
document.addEventListener("visibilitychange", showDataLeft);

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

function navigate(input) {
	const url = toUrl(input);
	if (!url || !frame) return;
	$("home").hidden = true;
	$("proxy-frame").hidden = false;
	$("bar-input").value = url;
	startLoading();
	frame.go(url);
}

function goHome() {
	$("proxy-frame").hidden = true;
	$("home").hidden = false;
	$("bar-input").value = "";
	stopLoading();
	$("home-input").focus();
}

// The iframe's real URL is /~/sj/<controller>/<frame>/<encoded target>.
// Scramjet also adds notes to itself ("?$rfp=..."), which its client removes.
function syncAddressBar() {
	try {
		if ($("proxy-frame").hidden) return;
		const page = $("proxy-frame").contentWindow;
		if (!page.location.pathname.startsWith(frame.prefix)) return;
		$("bar-input").value = pageClient?.global === page
			? pageClient.url.href
			: decodeURIComponent(page.location.pathname.slice(frame.prefix.length));
	} catch {
		// Cross-origin or not yet loaded; leave the bar alone.
	}
}

$("home-form").addEventListener("submit", (e) => {
	e.preventDefault();
	navigate($("home-input").value);
});
$("bar-form").addEventListener("submit", (e) => {
	e.preventDefault();
	navigate($("bar-input").value);
});
$("home-btn").addEventListener("click", goHome);
$("back-btn").addEventListener("click", () => frame?.back());
$("fwd-btn").addEventListener("click", () => frame?.forward());
$("reload-btn").addEventListener("click", () => frame?.reload());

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
