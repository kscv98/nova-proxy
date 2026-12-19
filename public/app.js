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
		transport: new ReconnectingTransport(() => new Epoxy({ wisp: wispUrl() })),
	});
	await controller.wait();

	frame = controller.createFrame($("proxy-frame"));
	$("proxy-frame").addEventListener("load", syncAddressBar);
}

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
	frame.go(url);
}

function goHome() {
	$("proxy-frame").hidden = true;
	$("home").hidden = false;
	$("bar-input").value = "";
	$("home-input").focus();
}

// The iframe's real URL is /~/sj/<controller>/<frame>/<encoded target>.
// Decode the tail so the address bar shows the site, not our internals.
function syncAddressBar() {
	try {
		const loc = $("proxy-frame").contentWindow.location;
		const path = loc.pathname + loc.search + loc.hash;
		if (!path.startsWith(frame.prefix)) return;
		$("bar-input").value = decodeURIComponent(path.slice(frame.prefix.length));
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
