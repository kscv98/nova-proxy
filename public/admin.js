// Nova Proxy - admin page
//
// This page never opens a proxied site, so nothing but our own code runs here.
// That is why the session token may live in a variable: keep it out of cookies
// and localStorage, which proxied sites (same origin!) could reach.

"use strict";

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 5000;

let token = sessionStorage.getItem("nova:admin"); // from the normal sign-in screen
sessionStorage.removeItem("nova:admin");

// Builds elements with textContent, never innerHTML, so no name can inject HTML.
function el(tag, props = {}, ...children) {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
}

async function api(path, method = "GET", body) {
	const headers = { Authorization: `Bearer ${token}` };
	if (body) headers["Content-Type"] = "application/json";
	const res = await fetch("/api/admin" + path, { method, headers, body: body && JSON.stringify(body) });
	if (res.status === 401) {
		showLogin("Your admin session ended. Sign in again.");
		throw new Error("signed out");
	}
	return { status: res.status, data: await res.json() };
}

// ---------------------------------------------------------------------------
// Sign in and out
// ---------------------------------------------------------------------------
function showLogin(message = "") {
	token = null;
	hideNewKey();
	$("people").replaceChildren();
	$("history").replaceChildren();
	$("admin").hidden = true;
	$("login").hidden = false;
	$("login-error").textContent = message;
	$("login-key").focus();
}

$("login-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const error = $("login-error");
	error.textContent = "";
	try {
		const res = await fetch("/api/session", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: $("login-key").value }),
		});
		const { adminToken } = await res.json();
		if (adminToken) {
			$("login-key").value = "";
			token = adminToken;
			return refresh();
		}
		error.textContent = res.status === 429
			? "Too many wrong keys. Try again in 15 minutes."
			: "That isn't the admin key.";
	} catch {
		error.textContent = "Can't reach the server.";
	}
});

$("sign-out").addEventListener("click", async () => {
	await api("/session", "DELETE").catch(() => {});
	showLogin();
});

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------
function hideNewKey() {
	$("new-key").hidden = true;
	$("new-key-value").textContent = "";
}
$("hide-key").addEventListener("click", hideNewKey);
$("copy-key").addEventListener("click", async () => {
	try {
		await navigator.clipboard.writeText($("new-key-value").textContent);
		$("copy-key").textContent = "Copied";
	} catch {
		getSelection().selectAllChildren($("new-key-value"));
	}
});

// Runs an action and shows what went wrong, if anything did.
async function act(action) {
	$("message").textContent = "";
	try {
		const problem = await action();
		await refresh();
		if (problem) $("message").textContent = problem;
	} catch {
		if (token) $("message").textContent = "That didn't work. Check that the server is running.";
	}
}

$("add-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const name = $("add-name").value.trim();
	const type = $("add-type").value;
	act(async () => {
		const { status, data } = await api("/keys", "POST", { name, type });
		if (status === 409) return `"${name}" already has a key.`;
		if (status === 400) return "Use only letters, numbers, - and _ in the name.";
		if (status !== 201) return "Couldn't save the key.";
		$("add-name").value = "";
		$("new-key-name").textContent = `${name} (${TYPE_NAMES[type]})`;
		$("new-key-name").dataset.name = name;
		$("new-key-value").textContent = data.key;
		$("copy-key").textContent = "Copy";
		$("new-key").hidden = false;
	});
});

function changeType(name, type) {
	act(async () => {
		const { status } = await api("/keys/" + encodeURIComponent(name), "PATCH", { type });
		if (status !== 200) return `Couldn't change the type for "${name}".`;
	});
}

function remove(name) {
	if (!confirm(`Remove the key for "${name}"? They'll be disconnected right away.`)) return;
	act(async () => {
		const { status } = await api("/keys/" + encodeURIComponent(name), "DELETE");
		if ($("new-key-name").dataset.name === name) hideNewKey();
		if (status >= 500) return `"${name}" is disconnected, but saving failed, so the key may work again after a restart.`;
	});
}

// ---------------------------------------------------------------------------
// Safety net
// ---------------------------------------------------------------------------
let pauseMinutes = 10;

$("pause-btn").addEventListener("click", () => {
	if (!confirm(`Pause Nova for everyone for ${pauseMinutes} minutes? Everyone browsing is disconnected now. Only you can still get in.`)) return;
	act(async () => {
		const { status } = await api("/lockdown", "POST", { minutes: pauseMinutes });
		if (status !== 200) return "Couldn't pause Nova.";
	});
});
let autoOn = true;
$("auto-btn").addEventListener("click", () => {
	if (autoOn && !confirm("Turn off the safety net? Nova won't pause by itself until you turn it back on or restart Nova. The pause button still works.")) return;
	act(async () => {
		const { status } = await api("/safety", "PUT", { auto: !autoOn });
		if (status !== 200) return "Couldn't change the safety net.";
	});
});
$("resume-btn").addEventListener("click", () => act(() => api("/lockdown", "DELETE").then(() => {})));

function drawSafety({ lockdown, safety }) {
	pauseMinutes = safety.minutes;
	autoOn = safety.auto;
	$("auto-btn").textContent = safety.auto ? "Turn off safety net" : "Turn on safety net";
	$("auto-btn").classList.toggle("primary", !safety.auto);
	$("auto-btn").classList.toggle("ghost", safety.auto);
	$("pause-btn").textContent = `Pause everyone for ${safety.minutes} min`;
	$("pause-btn").hidden = Boolean(lockdown);
	$("resume-btn").hidden = !lockdown;
	const status = $("safety-status");
	status.classList.toggle("paused", Boolean(lockdown));
	status.classList.remove("off");
	if (lockdown) {
		const until = new Date(lockdown.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
		status.textContent = `⏸ Paused until ${until} (${lockdown.by === "auto" ? "automatic, " : ""}${lockdown.reason}). Nobody can browse; only you can get in.`;
		return;
	}
	const last = `Last minute: ${safety.tunnels.lastMinute} tunnels, ${safety.sites.lastMinute} site connections.`;
	status.textContent = safety.auto
		? `● Running. ${last} Pauses by itself above ${safety.tunnels.limit} tunnels or ${safety.sites.limit} site connections a minute.`
		: `● Running, but the safety net is off: Nova won't pause by itself. ${last}` +
			(safety.autoFromSettings ? " It turns back on when Nova restarts." : " (LOCKDOWN_AUTO=false in .env.)");
	status.classList.toggle("off", !safety.auto);
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const TYPE_NAMES = { normal: "Normal", member: "Member" };

// A menu for people with a key; visitors without one (OPEN_ACCESS) are just normal.
function typeCell(person) {
	if (!person.source) return el("td", { className: "muted" }, TYPE_NAMES[person.type]);
	const menu = el("select", { ariaLabel: `Key type for ${person.name}` },
		...Object.entries(TYPE_NAMES).map(([value, label]) => el("option", { value, label, selected: value === person.type })));
	menu.dataset.name = person.name;
	menu.addEventListener("change", () => changeType(person.name, menu.value));
	return el("td", {}, menu, el("div", { className: "muted" }, person.type === "member" ? "Tabs" : "No tabs"));
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
// Same units as the limits in .env and the badge people see: 1000 MB is 1 GB.
const size = (bytes) => bytes >= 1000 * 2 ** 20 ? `${(bytes / 2 ** 20 / 1000).toFixed(1)} GB` : `${(bytes / 2 ** 20).toFixed(1)} MB`;
const duration = (s) => s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;

function svg(tag, attributes) {
	const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
	return node;
}

// A small line of ping over time. The line breaks where no answer came.
function pingCell(pings, now) {
	const answered = pings.filter((p) => p.ms !== null).map((p) => p.ms);
	if (!answered.length) return el("td", { className: "muted" }, pings.length ? "No answer" : "No data yet");

	const W = 160, H = 32, PAD = 3, SPAN = 30 * 60 * 1000;
	const worst = Math.max(...answered);
	const average = Math.round(answered.reduce((a, b) => a + b, 0) / answered.length);
	const missed = pings.length - answered.length;
	const x = (p) => PAD + Math.max(0, 1 - (now - p.at) / SPAN) * (W - 2 * PAD);
	const y = (p) => H - PAD - (p.ms / Math.max(worst, 1)) * (H - 2 * PAD);

	let path = "", previous = null;
	for (const p of pings) {
		if (p.ms !== null) {
			// Also break where they were offline (pings come every 15 seconds).
			const joined = previous && p.at - previous.at < 40_000;
			path += `${joined ? "L" : "M"}${x(p).toFixed(1)} ${y(p).toFixed(1)}`;
			if (!joined) path += "h0.01"; // makes a lone point visible
		}
		previous = p.ms === null ? null : p;
	}
	const latest = pings.at(-1);
	const summary = `${latest.ms === null ? "No answer" : `${latest.ms} ms`} · avg ${average} · worst ${worst}${missed ? ` · ${missed} missed` : ""}`;

	const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "spark", role: "img", "aria-label": `Ping: ${summary}` });
	const marker = svg("circle", { r: 4, class: "spark-dot", visibility: "hidden" });
	chart.append(svg("path", { d: `M0 ${H - 1}H${W}`, class: "spark-base" }), svg("path", { d: path, class: "spark-line" }), marker);

	const text = el("div", { className: "muted" }, summary);
	chart.addEventListener("pointermove", (e) => {
		const at = ((e.clientX - chart.getBoundingClientRect().left) / chart.clientWidth) * W;
		const near = pings.reduce((a, b) => Math.abs(x(b) - at) < Math.abs(x(a) - at) ? b : a);
		text.textContent = `${new Date(near.at).toLocaleTimeString()} · ${near.ms === null ? "no answer" : `${near.ms} ms`}`;
		marker.setAttribute("visibility", near.ms === null ? "hidden" : "visible");
		if (near.ms !== null) { marker.setAttribute("cx", x(near)); marker.setAttribute("cy", y(near)); }
	});
	chart.addEventListener("pointerleave", () => {
		text.textContent = summary;
		marker.setAttribute("visibility", "hidden");
	});
	return el("td", {}, chart, text);
}

function personRow(person, { now }) {
	const status = person.connections
		? el("td", {}, el("span", { className: "online" }, "● Online"))
		: el("td", { className: "muted" }, person.lastSeen ? `Last seen ${when(person.lastSeen)}` : "Never connected");
	const name = el("td", {}, el("strong", {}, person.name));
	if (person.source === "env") name.append(el("div", { className: "muted" }, "from .env"));
	if (person.addedAt) name.append(el("div", { className: "muted" }, `added ${when(person.addedAt)}`));
	const last = el("td");
	if (person.source) {
		const button = el("button", { className: "btn danger", ariaLabel: `Remove ${person.name}` }, "Remove");
		button.dataset.name = person.name;
		button.addEventListener("click", () => remove(person.name));
		last.append(button);
	}
	return el("tr", {}, name, typeCell(person), status, pingCell(person.pings, now),
		el("td", {}, size(person.bytesToday), el("div", { className: "muted" }, `of ${size(person.dailyLimit)}`)), last);
}

const EVENTS = {
	"connected": () => "Connected",
	"disconnected": (e) => `Disconnected after ${duration(e.seconds)}, ${size(e.bytes)}${e.ping === null ? "" : `, average ping ${e.ping} ms`}`,
	"signed-in": () => "Signed in",
	"signed-out": () => "Logged out",
	"admin-signed-in": (e) => `Signed in from ${e.ip}`,
	"wrong-key": (e) => `Wrong key from ${e.ip}`,
	"key-added": (e) => `Key added${e.keyType ? ` (${TYPE_NAMES[e.keyType]})` : ""}`,
	"key-type": (e) => `Changed to ${TYPE_NAMES[e.keyType]}`,
	"key-removed": () => "Key removed",
	"daily-limit": () => "Reached the daily data limit",
	"lockdown-started": (e) => `Paused everyone for ${e.minutes} min (${e.reason})`,
	"safety-net": (e) => `Turned the safety net ${e.on ? "on" : "off"}`,
	"lockdown-ended": (e) => e.reason === "admin" ? "Ended the pause" : "Pause ended",
};

function historyRow(event) {
	const who = event.name ?? (event.type === "admin-signed-in" || event.by === "admin" ? "Admin"
		: event.type.startsWith("lockdown") ? "Safety net" : "Unknown");
	const row = el("tr", {}, el("td", { className: "muted" }, when(event.at)), el("td", {}, who), el("td", {}, EVENTS[event.type]?.(event) ?? event.type));
	if (event.type === "wrong-key" || event.type === "lockdown-started" || (event.type === "safety-net" && !event.on)) row.className = "warn";
	return row;
}

const emptyRow = (columns, text) => el("tr", {}, el("td", { colSpan: columns, className: "muted" }, text));

async function refresh() {
	const { data } = await api("/");
	$("login").hidden = true;
	$("admin").hidden = false;
	drawSafety(data);
	const focused = document.activeElement?.dataset?.name;
	const tag = document.activeElement?.tagName;
	$("people").replaceChildren(...(data.people.length ? data.people.map((p) => personRow(p, data)) : [emptyRow(6, "No keys yet. Add one above.")]));
	$("history").replaceChildren(...(data.history.length ? data.history.map(historyRow) : [emptyRow(3, "Nothing yet.")]));
	// Put focus back on the same control after redrawing.
	if (focused) [...$("people").querySelectorAll(tag === "SELECT" ? "select" : "button")].find((b) => b.dataset.name === focused)?.focus();
}

setInterval(async () => {
	// Don't redraw a chart while someone is reading it, or close a menu they opened.
	if (!token || document.hidden || document.querySelector(".spark:hover") || document.activeElement?.tagName === "SELECT") return;
	try {
		await refresh();
		if ($("message").textContent === "Can't reach the server.") $("message").textContent = "";
	} catch {
		if (token) $("message").textContent = "Can't reach the server.";
	}
}, REFRESH_MS);

if (token) refresh().catch(() => { if (token) showLogin("Can't reach the server."); });
else showLogin();
