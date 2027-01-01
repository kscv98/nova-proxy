// Nova Proxy - the button in the address bar: connection, cookies and permissions of a site
//
// Every site opened through Nova runs on Nova's own address, so to the browser they are all
// one site: letting one show notifications would let them all. That's why Nova asks again
// for each site itself. Like everything in the page, this can't stop a site that sets out
// to break out of Scramjet. The camera, microphone and location are blocked for every site
// by the server (Permissions-Policy in security.js), which nothing in the page can undo.

"use strict";

const SITES_KEY = "nova:sites"; // { "example.com": { notifications: "allow" | "block" } }; not listed means ask
const ANSWERS = { ask: "Ask", allow: "Allow", block: "Block" };
const MAX_SITES = 200;

const SITE_ICONS = {
	tune: "M3 8h9M18 8h3M3 16h3M12 16h9M15 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM9 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
	lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
	warning: "M12 4l9 16H3zM12 10v4M12 17h.01",
	cookie: "M12 3a9 9 0 1 0 9 9 4 4 0 0 1-4-4 5 5 0 0 1-5-5zM8.5 9.500h.01M8 14.500h.01M13 12h.01M14 16.500h.01",
	sliders: "M4 7h16M4 12h16M4 17h16M8 5v4M16 10v4M10 15v4",
	info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5M12 8h.01",
	back: "M15 6l-6 6 6 6",
	close: "M6 6l12 12M18 6L6 18",
};

// The one in the address bar, also when a frame inside it is asking.
const siteHost = (tab) => { try { return new URL(tab.client?.global === tab.iframe.contentWindow ? tab.client.url.href : tab.address).host; } catch { return ""; } };

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------
function readSites() {
	const saved = readSaved(SITES_KEY, {});
	return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
}
function permissionOf(host) {
	const sites = readSites();
	const answer = Object.hasOwn(sites, host) ? sites[host]?.notifications : "";
	return answer === "allow" || answer === "block" ? answer : "ask";
}
function setPermission(host, answer) {
	const { [host]: old, ...others } = readSites();
	// The newest goes last, so the oldest is what's let go of.
	const list = [...Object.entries(others), ...(answer === "ask" ? [] : [[host, { notifications: answer }]])].slice(-MAX_SITES);
	if (!save(SITES_KEY, Object.fromEntries(list))) toast("That choice couldn't be saved.");
}

// True if the site may. Asks the person if they haven't chosen yet.
function mayNotify(tab) {
	const host = siteHost(tab), answer = permissionOf(host);
	if (!host || answer !== "ask") return answer === "allow";
	if (tab !== activeTab) return false; // they couldn't tell which site is asking
	const allowed = confirm(`${host} wants to show notifications.\n\nOK allows it, Cancel blocks it. You can change this with the button in the address bar.`);
	setPermission(host, allowed ? "allow" : "block");
	return allowed;
}

// Runs before the site's own code, in every page and frame of a tab.
function watchPermissions(tab, page) {
	const Original = page.Notification;
	if (!Original) return;
	const shown = () => ({ block: "denied", ask: Original.permission === "denied" ? "denied" : "default", allow: Original.permission })[permissionOf(siteHost(tab))];
	page.Notification = new page.Proxy(Original, {
		construct(target, args, self) {
			if (shown() === "granted") return Reflect.construct(target, args, self === page.Notification ? target : self);
			const silent = new page.EventTarget(); // without permission nothing appears, and the site gets an error
			silent.close = () => {};
			page.setTimeout(() => silent.dispatchEvent(new page.Event("error")), 0);
			return silent;
		},
		get(target, name) {
			if (name === "permission") return shown();
			if (name !== "requestPermission") return Reflect.get(target, name);
			return async (done) => {
				const answer = mayNotify(tab) ? await target.requestPermission() : "denied";
				if (typeof done === "function") done(answer);
				return answer;
			};
		},
	});
	const permissions = page.Permissions?.prototype;
	if (!permissions) return;
	const { query } = permissions;
	permissions.query = async function (wanted) {
		const status = await query.call(this, wanted);
		if (wanted?.name === "notifications") Object.defineProperty(status, "state", { get: () => shown().replace("default", "prompt") });
		return status;
	};
}

// ---------------------------------------------------------------------------
// Cookies and saved data. Scramjet keeps every site's cookies together, and puts the site's
// address in front of the names of everything else.
// ---------------------------------------------------------------------------
const belongsTo = (host) => ({ domain }) => { const name = String(domain).replace(/^\./, ""); return host === name || host.endsWith("." + name); };
const originPrefixes = (host) => [`https://${host}@`, `http://${host}@`];
const isOneOf = (prefixes) => (name) => prefixes.some((prefix) => String(name).startsWith(prefix));

async function siteCookies(host) {
	await controller.loadSavedCookies(true);
	const now = Date.now();
	const mine = belongsTo(host.replace(/:\d+$/, ""));
	return Object.values(JSON.parse(controller.cookieJar.dump())).filter((cookie) => mine(cookie) && !(cookie.expires !== undefined && new Date(cookie.expires) < now));
}

const storedKeys = (storage, host) => Object.keys(storage).filter((key) => key.startsWith(host + "@"));
async function siteData(host) {
	const mine = isOneOf(originPrefixes(host));
	const [cookies, databases, stores] = await Promise.all([
		siteCookies(host),
		indexedDB.databases?.().then((list) => list.map(({ name }) => name).filter(mine)).catch(() => []) ?? [],
		globalThis.caches?.keys().then((names) => names.filter(mine)).catch(() => []) ?? [],
	]);
	return { cookies, databases, stores, items: storedKeys(localStorage, host).length + storedKeys(sessionStorage, host).length };
}

async function deleteCookies(host) {
	const gone = (await siteCookies(host)).map(({ name, domain, path }) => {
		const bare = domain.replace(/^\./, "");
		// Cookies called "__Host-…" are only accepted without a domain.
		return { url: `https://${bare}${path}`, cookie: `${name}=; Path=${path}; Max-Age=0; Secure${/^__host-/i.test(name) ? "" : `; Domain=${bare}`}` };
	});
	if (!gone.length) return;
	controller.applyCookieSyncEntries(gone);
	await controller.persistCookies();
	await controller.propagateCookieSync(gone); // the service worker has its own copy
}

const waitFor = (promise, ms) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);
async function deleteSiteData(host) {
	// Its pages close first, or they would save everything again.
	const open = tabs.filter((tab) => !tab.asleep && siteOf(tab) && siteHost(tab) === host);
	await Promise.all(open.map((tab) => {
		tab.asleep = true; // so the empty page isn't noted as a visit
		const closed = new Promise((resolve) => tab.iframe.addEventListener("load", resolve, { once: true }));
		tab.iframe.contentWindow.location.replace("about:blank");
		return waitFor(closed, 3000);
	}));
	try {
		await deleteCookies(host);
		for (const storage of [localStorage, sessionStorage]) for (const key of storedKeys(storage, host)) storage.removeItem(key);
		const { databases, stores } = await siteData(host);
		await Promise.all([
			...databases.map((name) => waitFor(new Promise((resolve) => { const request = indexedDB.deleteDatabase(name); request.onsuccess = request.onerror = resolve; }), 3000)),
			...stores.map((name) => caches.delete(name)),
		]);
		const files = await navigator.storage?.getDirectory?.().catch(() => null);
		for (const prefix of originPrefixes(host)) await files?.removeEntry(prefix.slice(0, -1).replace(/\/|\s|\./g, "-"), { recursive: true }).catch(() => {}); // usually there is none
		const left = await siteData(host);
		return !left.cookies.length && !left.items && !left.databases.length && !left.stores.length;
	} finally {
		for (const tab of open) {
			if (!tab.asleep || !tabs.includes(tab)) continue; // they opened it meanwhile, or closed it
			tab.asleep = false;
			startLoading(tab);
			tab.iframe.contentWindow.location.replace(tab.frame.prefix + encodeURIComponent(tab.address)); // no extra step for Back
		}
	}
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------
const isSecure = (tab) => tab.address.startsWith("https:");
// Pictures and the like that a secure page loaded without encryption.
function insecureParts(tab) {
	try { return tab.iframe.contentWindow.performance.getEntriesByType("resource").some(({ name }) => name.startsWith("http://") && !name.startsWith(location.origin)); } catch { return false; }
}

function renderSiteButton() {
	const open = Boolean(activeTab) && !activeTab.home;
	$("site-btn").hidden = !open;
	$("bar-form").classList.toggle("has-site", open);
	if (!open) return;
	const secure = isSecure(activeTab);
	if ($("site-btn").dataset.secure === String(secure)) return;
	$("site-btn").dataset.secure = secure;
	$("site-btn").replaceChildren(drawIcon(secure ? SITE_ICONS.tune : SITE_ICONS.warning));
	$("site-btn").title = secure ? "View site information" : "Not secure. View site information";
	$("site-btn").setAttribute("aria-label", $("site-btn").title);
}

function openSitePanel(items) {
	const { left, bottom } = $("site-btn").getBoundingClientRect();
	openMenu(left - 4, bottom + 8, items, "site-menu");
}
function panelHead(title, host, back) {
	const button = (label, icon, run) => {
		const node = make("button", { type: "button", title: label, ariaLabel: label }, drawIcon(icon));
		node.addEventListener("click", run);
		return node;
	};
	return make("div", { className: "site-head" }, back ? button("Back", SITE_ICONS.back, openSiteInfo) : "",
		make("div", {}, make("b", {}, title), back ? make("span", {}, host) : ""), button("Close", SITE_ICONS.close, closeMenu));
}
const note = (...text) => make("p", { className: "menu-note" }, ...text);

function openSiteInfo() {
	const tab = activeTab;
	if (!tab || tab.home) return;
	const host = siteHost(tab);
	const secure = isSecure(tab) && !insecureParts(tab);
	const row = (label, icon, action) => ({ label, icon: drawIcon(icon), hint: "›", action });
	openSitePanel([
		panelHead(host, host),
		row(secure ? "Connection is secure" : isSecure(tab) ? "Not fully secure" : "Connection is not secure", secure ? SITE_ICONS.lock : SITE_ICONS.warning, () => showConnection(tab, host)),
		row("Cookies and site data", SITE_ICONS.cookie, () => showCookies(tab, host)),
		row("Site settings", SITE_ICONS.sliders, () => showPermissions(tab, host)),
		null,
		row("About this page", SITE_ICONS.info, () => showAbout(tab, host)),
	]);
	$("menu").querySelector(":scope > button").focus();
}

function showConnection(tab, host) {
	const [title, ...text] = !isSecure(tab)
		? ["Connection is not secure", `${host} doesn't use encryption, so others on the way there can read or change what you see and type.`, "Don't type passwords or card numbers here."]
		: insecureParts(tab)
			? ["Not fully secure", `The page itself is encrypted, but it loaded some parts, such as pictures, without encryption. Others could see or change those.`]
			: ["Connection is secure", `Your browser encrypts what you send to ${host}. The Wisp server in between passes it on without being able to read it, but does see which site you open.`];
	openSitePanel([panelHead(title, host, true), ...text.map((line) => note(line)),
		note("Encrypted doesn't mean trustworthy. Be careful with passwords: sites opened through Nova aren't as separate as in a normal browser.")]);
}

async function showCookies(tab, host) {
	const facts = make("dl", { className: "site-facts" }, make("dt", {}, "Loading…"));
	const button = make("button", { type: "button", className: "btn ghost", disabled: true }, "Delete and log out");
	button.addEventListener("click", async () => {
		if (!confirm(`Delete everything ${host} saved in this browser? You'll be logged out there, and the page reloads.`)) return;
		closeMenu();
		try {
			toast(await deleteSiteData(host) ? `Deleted what ${host} had saved.` : `Some of what ${host} saved couldn't be deleted. Try again.`);
		} catch (error) {
			console.error(error);
			toast("That didn't work. Try again.");
		}
	});
	openSitePanel([panelHead("Cookies and site data", host, true), facts, note("Cookies are how a site remembers you, for example that you're logged in."), make("div", { className: "site-actions" }, button)]);
	try {
		const { cookies, items, databases, stores } = await siteData(host);
		const rows = [["Cookies", cookies.length], ["Saved items", items], ["Databases", databases.length + stores.length]];
		facts.replaceChildren(...rows.flatMap(([name, value]) => [make("dt", {}, name), make("dd", {}, String(value))]));
		button.disabled = !rows.some(([, value]) => value);
	} catch {
		facts.replaceChildren(make("dt", {}, "Couldn't read what's saved. Try again."));
	}
}

function showPermissions(tab, host) {
	const row = (name, answers, value, change) => {
		const choice = make("select", {}, ...Object.entries(answers).map(([value, text]) => make("option", { value }, text)));
		choice.value = value;
		choice.addEventListener("change", () => change(choice.value));
		return make("label", { className: "site-choice" }, make("span", {}, name), choice);
	};
	openSitePanel([panelHead("Site settings", host, true),
		row("Notifications", ANSWERS, permissionOf(host), (answer) => setPermission(host, answer)),
		row(tabsAllowed ? "Sound in this tab" : "Sound", { on: "On", off: "Muted" }, tab.muted ? "off" : "on", (sound) => setMuted(tab, sound === "off")),
		...["Camera", "Microphone", "Location"].map((name) => make("div", { className: "site-choice" }, make("span", {}, name), make("i", {}, "Blocked"))),
		note("Nova blocks the camera, microphone and location for every site.")]);
}

function showAbout(tab, host) {
	let title = tab.title, about = "";
	try {
		const page = tab.iframe.contentDocument;
		title = page.title.trim() || title;
		about = page.querySelector('meta[name="description" i], meta[property="og:description" i]')?.getAttribute("content")?.trim() ?? "";
	} catch {}
	const visits = readHistory().filter(({ url }) => new URL(url).host === host);
	const first = visits.at(-1);
	const look = make("button", { type: "button", className: "btn ghost" }, "Search for this site");
	look.addEventListener("click", () => {
		closeMenu();
		const search = SEARCH_URL.replace("%s", encodeURIComponent(`"${host.replace(/^www\./, "")}" website`));
		if (tabsAllowed && tabs.length < MAX_TABS) openTab(search, { after: tab.pinned ? null : tab });
		else navigate(search);
	});
	openSitePanel([panelHead("About this page", host, true),
		make("p", { className: "site-title" }, title || host),
		note(about ? about.slice(0, 300) + (about.length > 300 ? "…" : "") : "This page doesn't describe itself."),
		first ? note(`In your history since ${new Date(first.at).toLocaleDateString([], { dateStyle: "medium" })}, ${count(visits.length, "page")} opened.`) : "",
		note("The title and description are the site's own words. To see what others say about it, search for it."),
		make("div", { className: "site-actions" }, look)].filter(Boolean));
}

$("site-btn").addEventListener("click", openSiteInfo);
