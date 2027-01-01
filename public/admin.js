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
	$("ai-key").value = "";
	$("chat-list").replaceChildren();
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

// The two "how long" pickers. The menu's value is how many days one unit is; 0 is forever.
for (const id of ["add", "member"]) $(id + "-unit").addEventListener("change", () => showLength(id));
function showLength(id) {
	const forever = $(id + "-unit").value === "0";
	$(id + "-amount").hidden = forever;
	// Disabled fields aren't checked, so a hidden one can't block the form.
	$(id + "-amount").disabled = forever || (id === "add" && $("add-type").value === "normal");
}
const pickedDays = (id) => Number($(id + "-unit").value) * Number($(id + "-amount").value) || null;

$("add-type").addEventListener("change", () => {
	$("add-length").hidden = $("add-type").value === "normal";
	showLength("add");
});
showLength("add");

$("add-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const name = $("add-name").value.trim();
	const type = $("add-type").value;
	const days = type === "normal" ? null : pickedDays("add");
	if (days > MAX_MEMBER_DAYS) return void ($("message").textContent = TOO_LONG);
	act(async () => {
		const { status, data } = await api("/keys", "POST", { name, type, days });
		if (status === 409) return `"${name}" already has a key.`;
		if (status === 400) return "Use only letters, numbers, - and _ in the name.";
		if (status !== 201) return "Couldn't save the key.";
		$("add-name").value = "";
		showNewKey(name, `${name} (${TYPE_NAMES[type]})`, data.key);
	});
});

const MAX_MEMBER_DAYS = 3650; // the same as in security.js
const TOO_LONG = "That's over 10 years. Choose Forever instead.";

// Asks how long, then makes them a member or elite. Also used to change the end date.
let memberName = null;
let memberType = "member";
function askMemberLength(name, type) {
	memberName = name;
	memberType = type;
	$("member-type").textContent = TYPE_NAMES[type];
	$("member-title").textContent = `Membership for ${name}`;
	showLength("member");
	$("member-dialog").showModal();
}
$("member-cancel").addEventListener("click", () => $("member-dialog").close());
// Cancelled: redraw, so the menu goes back to what the key really is.
$("member-dialog").addEventListener("close", () => { if (memberName) act(async () => {}); memberName = null; });
$("member-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const days = pickedDays("member");
	$("member-amount").setCustomValidity(days > MAX_MEMBER_DAYS ? TOO_LONG : "");
	if (!$("member-form").reportValidity()) return;
	changeType(memberName, memberType, days);
	memberName = null;
	$("member-dialog").close();
});
for (const id of ["member-amount", "member-unit"]) $(id).addEventListener("input", () => $("member-amount").setCustomValidity(""));

function changeType(name, type, days = null) {
	act(async () => {
		const { status } = await api("/keys/" + encodeURIComponent(name), "PATCH", { type, days });
		if (status !== 200) return `Couldn't change the type for "${name}".`;
	});
}

function remove({ name, source }) {
	const again = source === "discord" ? " They can't make another one in Discord unless you allow it." : "";
	if (!confirm(`Remove the key for "${name}"? They'll be disconnected right away.${again}`)) return;
	act(async () => {
		const { status } = await api("/keys/" + encodeURIComponent(name), "DELETE");
		if ($("new-key-name").dataset.name === name) hideNewKey();
		if (status >= 500) return `"${name}" is disconnected, but saving failed, so the key may work again after a restart.`;
	});
}

function showNewKey(name, label, key) {
	$("new-key-name").textContent = label;
	$("new-key-name").dataset.name = name;
	$("new-key-value").textContent = key;
	$("copy-key").textContent = "Copy";
	$("new-key").hidden = false;
	$("new-key").scrollIntoView({ block: "center" });
}

function reset({ name, source, blocked }) {
	if (!confirm(`Make a new key for "${name}"? The old one stops working and they're disconnected right away. Their type, membership and saved data stay.${blocked ? " They stay blocked." : ""}${source === "env" ? " You can delete their old code from .env." : ""}`)) return;
	act(async () => {
		const { status, data } = await api(`/keys/${encodeURIComponent(name)}/reset`, "POST");
		if (status !== 200) return `Couldn't reset the key for "${name}". The old one still works.`;
		showNewKey(name, `${name} (new, send it to them)`, data.key);
	});
}

// ---------------------------------------------------------------------------
// Customizing this page
// ---------------------------------------------------------------------------
const SECTION_NAMES = { safety: "Safety net", free: "Free version", bugs: "Bug reports", keys: "Keys", history: "History", ai: "Nova AI", chat: "Chat" };
const NORMAL_LOOK = { title: "", compact: false, colors: null, order: Object.keys(SECTION_NAMES), hidden: [] };
let look = NORMAL_LOOK;
let paused = false;

function applyLook() {
	const title = look.title || "Nova admin";
	$("admin-title").textContent = `✦ ${title}`;
	document.title = title;
	paintColors(look.colors ?? THEMES.Nova);
	$("admin").classList.toggle("compact", look.compact);
	const sections = look.order.map((name) => $("section-" + name));
	// Only when it changed: moving a section takes the focus out of what's being typed in it.
	const now = [...$("admin").querySelectorAll("section")];
	if (sections.some((section, i) => section !== now[i])) $("admin").append(...sections);
	// A pause has to be seen, or you'd wonder why nobody can get in.
	look.order.forEach((name, i) => { sections[i].hidden = look.hidden.includes(name) && !(name === "safety" && paused); });
}

function showLook() {
	if (document.activeElement !== $("look-title")) $("look-title").value = look.title;
	const colors = look.colors ?? THEMES.Nova;
	for (const name of ["accent", "bg", "panel"]) $("look-" + name).value = colors[name];
	$("look-compact").checked = look.compact;
	for (const button of $("look-presets").children) button.setAttribute("aria-pressed", COLORS.every((name) => THEMES[button.dataset.theme][name] === colors[name]));
	$("look-sections").replaceChildren(...look.order.map((name, i) => {
		const shown = el("input", { type: "checkbox", checked: !look.hidden.includes(name) });
		shown.dataset.key = name;
		shown.addEventListener("change", () => changeLook({ hidden: shown.checked ? look.hidden.filter((other) => other !== name) : [...look.hidden, name] }));
		const move = (by, sign, word) => {
			const button = el("button", { type: "button", className: "btn ghost", disabled: !look.order[i + by], ariaLabel: `Move ${SECTION_NAMES[name]} ${word}` }, sign);
			button.dataset.key = name + word;
			button.addEventListener("click", () => {
				const order = [...look.order];
				[order[i], order[i + by]] = [order[i + by], order[i]];
				changeLook({ order });
			});
			return button;
		};
		return el("li", {}, el("label", { className: "check" }, shown, ` ${SECTION_NAMES[name]}`), move(-1, "↑", "up"), move(1, "↓", "down"));
	}));
}

// Shown at once; saved a moment later, because dragging in a color picker changes it a lot.
let lookTimer = null;
function changeLook(changes) {
	look = { ...look, ...changes };
	const key = document.activeElement?.dataset?.key;
	applyLook();
	showLook();
	if (key) $("look-sections").querySelector(`[data-key="${key}"]:not(:disabled)`)?.focus();
	clearTimeout(lookTimer);
	lookTimer = setTimeout(saveLook, 400);
}
async function saveLook() {
	lookTimer = null;
	try {
		const { status } = await api("/look", "PUT", look);
		$("look-error").textContent = status === 200 ? "" : "That couldn't be saved.";
	} catch {
		$("look-error").textContent = "Can't reach the server, so that wasn't saved.";
	}
}

$("look-presets").append(...Object.entries(THEMES).map(([name, colors]) => {
	const button = el("button", { type: "button", className: "preset" }, el("span", { className: "preset-dot" }), name);
	button.dataset.theme = name;
	button.style.background = colors.panel;
	button.style.color = textOn(colors.panel);
	button.firstChild.style.background = `linear-gradient(135deg, ${colors.accent}, ${colors.accent2})`;
	button.addEventListener("click", () => changeLook({ colors }));
	return button;
}));
for (const name of ["accent", "bg", "panel"]) $("look-" + name).addEventListener("input", (e) => changeLook({ colors: { ...(look.colors ?? THEMES.Nova), [name]: e.target.value } }));
$("look-title").addEventListener("input", (e) => changeLook({ title: e.target.value }));
$("look-compact").addEventListener("change", (e) => changeLook({ compact: e.target.checked }));
$("look-reset").addEventListener("click", () => { $("look-title").value = ""; changeLook(NORMAL_LOOK); });
$("look-btn").addEventListener("click", () => { $("look-error").textContent = ""; showLook(); $("look-dialog").showModal(); });
$("look-done").addEventListener("click", () => $("look-dialog").close());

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
// Free version and bug reports
// ---------------------------------------------------------------------------
let freeOn = false;
$("free-btn").addEventListener("click", () => {
	if (!freeOn && !confirm("Turn on the free version? Anyone with your address can then browse through your internet connection, up to the free limits, without a key.")) return;
	act(async () => {
		const { status } = await api("/free", "PUT", { on: !freeOn });
		if (status !== 200) return "Couldn't change the free version.";
	});
});

function drawFree({ free }) {
	freeOn = free.enabled;
	$("free-btn").textContent = freeOn ? "Turn off free version" : "Turn on free version";
	$("free-warning").hidden = !(freeOn && free.sharedAddress);
	$("free-status").textContent = !freeOn ? "Off. Everyone needs a key."
		: `● On${free.pausedUntil ? `, paused until ${when(free.pausedUntil)} (too much activity)` : ""}. ${free.online} online now, ${free.peopleToday} today. ` +
			`Used ${size(free.bytesToday)} of the ${size(free.totalLimit)} they share; ${size(free.dailyLimit)} each.`;
}

function drawAi({ ai }) {
	const status = $("ai-status");
	for (const id of ["ai-check", "ai-remove"]) $(id).hidden = !ai.hasKey;
	$("ai-save").textContent = ai.hasKey ? "Change key" : "Save key";
	status.classList.toggle("off", Boolean(ai.hasKey && ai.problem));
	if (!ai.hasKey) return void (status.textContent = "Off. Add an OpenAI API key, and elite members can chat at nova://ai.");
	const ping = !ai.ping ? "Checking…" : ai.ping.ms === null ? "No ping" : `Ping ${ai.ping.ms} ms`;
	status.textContent = `${ai.problem ? `● ${ai.problem}.` : ai.ping ? "● Working." : "●"} ${ping}${ai.ping ? `, checked ${new Date(ai.ping.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}. ` +
		`Key ending in ${ai.keyEnd}, using ${ai.model}. ${ai.today} of ${ai.limit} messages today; ${ai.each} each.`;
}
$("ai-key-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const key = $("ai-key").value;
	$("ai-save").disabled = true;
	$("ai-message").textContent = "";
	act(async () => {
		const { status, data } = await api("/ai/key", "PUT", { key });
		if (status !== 200) return void ($("ai-message").textContent = data.problem ? `${data.problem}. The key wasn't changed.` : "Couldn't save the key.");
		$("ai-key").value = "";
	}).finally(() => { $("ai-save").disabled = false; });
});
$("ai-check").addEventListener("click", () => act(async () => { await api("/ai/check", "POST"); }));
$("ai-remove").addEventListener("click", () => {
	if (!confirm("Remove the OpenAI key? Nova AI stops working until you add one. The key itself keeps existing at OpenAI, so delete it there too if someone else has it.")) return;
	act(async () => {
		const { status } = await api("/ai/key", "DELETE");
		if (status !== 200) return "Couldn't remove the key.";
	});
});

// ---------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------
let chatOn = true;
$("chat-switch").addEventListener("click", () => act(async () => {
	const { status } = await api("/chat", "PUT", { on: !chatOn });
	if (status !== 200) return "Couldn't change the chat.";
}));
$("chat-say-form").addEventListener("submit", (e) => {
	e.preventDefault();
	act(async () => {
		const { status } = await api("/chat", "POST", { text: $("chat-say").value });
		if (status !== 201) return "That can't be sent.";
		$("chat-say").value = "";
	});
});

const MUTES = [["Mute…", ""], ["for 10 minutes", 10], ["for an hour", 60], ["for a day", 1440], ["for a week", 10080], ["until I unmute", "forever"]];
const chatPerson = (who) => "/chat/people/" + encodeURIComponent(who);
function chatButton(text, label, id, run) {
	const button = el("button", { className: "btn ghost", ariaLabel: label }, text);
	button.dataset.name = id;
	button.addEventListener("click", () => act(async () => {
		const { status } = (await run()) ?? { status: 200 };
		if (status !== 200 && status !== 404) return "That couldn't be saved.";
	}));
	return button;
}

function chatLine({ id, at, who, name, text, reports, hidden }, muted) {
	const about = [who === null ? "You" : name, who !== null && `key: ${who}`, when(at), hidden && "hidden from the chat", reports && `${reports} report${reports === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
	const actions = el("div", { className: "key-actions" });
	if (reports) actions.append(chatButton("Keep", "Keep this message and clear its reports", id, () => api(`/chat/${id}/keep`, "POST")));
	actions.append(chatButton("Delete", "Delete this message", id, () => api(`/chat/${id}`, "DELETE")));
	if (who !== null) {
		actions.append(chatButton("Delete all theirs", `Delete every message from ${name}`, id, async () => confirm(`Delete every chat message from ${name} (key: ${who})?`) ? api(chatPerson(who) + "/messages", "DELETE") : null));
		if (!muted) {
			const mute = el("select", { ariaLabel: `Mute ${name}` }, ...MUTES.map(([label, value]) => el("option", { value }, label)));
			mute.dataset.name = id;
			mute.addEventListener("change", () => act(async () => {
				mute.blur();
				const { status } = await api(chatPerson(who) + "/mute", "PUT", { minutes: mute.value === "forever" ? null : Number(mute.value) });
				if (status !== 200) return `Couldn't mute ${name}.`;
			}));
			actions.append(mute);
		}
	}
	return el("article", { className: `chat-line${reports ? " reported" : ""}` }, el("div", {}, el("div", { className: "muted" }, about), el("p", {}, text)), actions);
}

function drawChat({ chat }) {
	chatOn = chat.on;
	const reported = chat.messages.filter(({ reports }) => reports);
	$("chat-reported").textContent = reported.length ? `${reported.length} reported` : "";
	$("chat-switch").textContent = chat.on ? "Turn off the chat" : "Turn on the chat";
	$("chat-say-form").hidden = !chat.on;
	$("chat-status").textContent = chat.on ? `● On, for everyone with a key. ${chat.here} there now.` : "Off. Nobody can read or write.";
	$("chat-muted").replaceChildren(...chat.muted.map(({ who, name, until }) => chatButton(`Unmute ${name ?? who} (${until ? `until ${when(until)}` : "no end"})`, `Unmute ${name ?? who}`, "mute:" + who, () => api(chatPerson(who) + "/mute", "PUT", { minutes: 0 }))));
	const muted = new Set(chat.muted.map(({ who }) => who));
	const { scrollTop } = $("chat-list");
	$("chat-list").replaceChildren(...[...reported, ...chat.messages.filter(({ reports }) => !reports)].map((message) => chatLine(message, muted.has(message.who))));
	$("chat-list").scrollTop = scrollTop;
}

function drawClaims({ removedClaims }) {
	$("claims").hidden = !removedClaims.length;
	$("claim-list").replaceChildren(...removedClaims.map(({ id, name }) => {
		const button = el("button", { className: "btn ghost" }, `Allow ${name}`);
		button.dataset.name = id;
		button.addEventListener("click", () => act(async () => {
			const { status } = await api("/claims/" + id, "DELETE");
			if (status !== 200 && status !== 404) return `Couldn't allow ${name}.`;
		}));
		return button;
	}));
}

function drawBugs({ bugs }) {
	$("bug-count").textContent = bugs.length ? `(${bugs.length})` : "";
	$("bugs").replaceChildren(...(bugs.length ? bugs.map((bug) => {
		const done = el("button", { className: "btn ghost" }, "Done");
		done.dataset.name = bug.id;
		done.addEventListener("click", () => act(async () => {
			const { status } = await api("/bugs/" + bug.id, "DELETE");
			if (status !== 200 && status !== 404) return "Couldn't remove that report.";
		}));
		const who = bug.who.startsWith("free:") ? `Free visitor ${bug.who.slice(5, 11)}` : bug.who;
		const details = el("div", {}, el("div", { className: "muted" }, `${who} · ${when(bug.at)}`), el("p", {}, bug.text));
		// Shown as text, not a link: it's whatever the visitor typed.
		if (bug.page) details.append(el("div", { className: "muted" }, `On ${bug.page}`));
		return el("article", { className: "bug" }, details, done);
	}) : [el("p", { className: "muted" }, "No reports.")]));
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------
const TYPE_NAMES = { normal: "Normal", member: "Member", elite: "Elite" };

// A menu for people with a key; visitors without one (OPEN_ACCESS) are just normal.
function typeCell(person) {
	if (!person.source) return el("td", { className: "muted" }, TYPE_NAMES[person.type]);
	const menu = el("select", { ariaLabel: `Key type for ${person.name}` },
		...Object.entries(TYPE_NAMES).map(([value, label]) => el("option", { value, label, selected: value === person.type })));
	menu.dataset.name = person.name;
	menu.addEventListener("change", () => menu.value === "normal" ? changeType(person.name, "normal") : askMemberLength(person.name, menu.value));
	if (person.type === "normal") return el("td", {}, menu, el("div", { className: "muted" }, "No tabs"));
	const text = person.memberUntil ? `Until ${new Date(person.memberUntil).toLocaleDateString([], { dateStyle: "medium" })}` : "Forever";
	const pencil = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
	pencil.append(svg("path", { d: "M4 20h4L19 9l-4-4L4 16z" }));
	const length = el("button", {
		className: "length-btn",
		title: person.memberUntil ? `Ends ${endDate(person.memberUntil)}. Click to change.` : "Click to change",
		ariaLabel: `${text}. Change how long ${person.name} is ${person.type === "elite" ? "elite" : "a member"}`,
	}, text, pencil);
	length.dataset.name = person.name;
	length.addEventListener("click", () => askMemberLength(person.name, person.type));
	return el("td", {}, menu, length);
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
	if (!answered.length) return el("td", { className: "muted" }, pings.length ? "No answer" : "No ping yet");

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
	const status = person.blocked
		? el("td", {}, el("span", { className: "blocked" }, "Blocked"))
		: person.connections
		? el("td", {}, el("span", { className: "online" }, "● Online"))
		: person.lastSeen
		? el("td", {}, "Offline", el("div", { className: "muted" }, `since ${when(person.lastSeen)}`))
		: el("td", { className: "muted" }, "Never connected");
	const from = [
		person.source === "env" && "from .env",
		person.source === "discord" && "Discord",
		person.addedAt && `added ${new Date(person.addedAt).toLocaleDateString([], { month: "short", day: "numeric" })}`,
	].filter(Boolean).join(" · ");
	const name = el("td", {}, el("strong", {}, person.name));
	if (from) name.append(el("div", { className: "muted", title: person.addedAt ? `Added ${endDate(person.addedAt)}` : "" }, from));
	const last = el("td");
	if (person.source) {
		const button = el("button", { className: "btn danger", ariaLabel: `Remove ${person.name}` }, "Remove");
		button.dataset.name = person.name;
		button.addEventListener("click", () => remove(person));
		const block = el("button", { className: "btn ghost", ariaLabel: `${person.blocked ? "Unblock" : "Block"} ${person.name}` }, person.blocked ? "Unblock" : "Block");
		block.dataset.name = person.name;
		block.addEventListener("click", () => act(async () => {
			const { status } = await api(`/keys/${encodeURIComponent(person.name)}/blocked`, "PUT", { on: !person.blocked });
			if (status !== 200) return `Couldn't save that for "${person.name}". It may be undone when Nova restarts.`;
		}));
		const again = el("button", { className: "btn ghost", ariaLabel: `Reset the key for ${person.name}`, title: "Give them a new key" }, "Reset");
		again.dataset.name = person.name;
		again.addEventListener("click", () => reset(person));
		last.append(el("div", { className: "key-actions" }, again, block, button));
	}
	return el("tr", {}, name, typeCell(person), status, pingCell(person.pings, now),
		el("td", {}, size(person.bytesToday), el("div", { className: "muted" }, `of ${size(person.dailyLimit)}`)), last);
}

const endDate = (at) => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }); // with the year
const lasts = (e) => e.until ? ` until ${endDate(e.until)}` : "";
const EVENTS = {
	"connected": () => "Connected",
	"disconnected": (e) => `Disconnected after ${duration(e.seconds)}, ${size(e.bytes)}${e.ping === null ? "" : `, average ping ${e.ping} ms`}`,
	"signed-in": () => "Signed in",
	"signed-out": () => "Logged out",
	"admin-signed-in": (e) => `Signed in from ${e.ip}`,
	"wrong-key": (e) => `Wrong key from ${e.ip}`,
	"key-added": (e) => `Key added${e.keyType ? ` (${TYPE_NAMES[e.keyType]}${lasts(e)})` : ""}${e.discord ? " in Discord" : ""}`,
	"claim-allowed": () => "Allowed to make a key in Discord again",
	"key-type": (e) => `Changed to ${TYPE_NAMES[e.keyType]}${lasts(e)}`,
	"member-ended": (e) => `${e.keyType === "elite" ? "Elite" : "Membership"} ended ${when(e.until)}, now Normal`,
	"key-blocked": () => "Key blocked",
	"key-unblocked": () => "Key unblocked",
	"key-reset": () => "Got a new key, the old one stopped working",
	"key-removed": () => "Key removed",
	"daily-limit": () => "Reached the daily data limit",
	"lockdown-started": (e) => `Paused everyone for ${e.minutes} min (${e.reason})`,
	"safety-net": (e) => `Turned the safety net ${e.on ? "on" : "off"}`,
	"ai-key": (e) => e.on ? "Changed the OpenAI key" : "Removed the OpenAI key",
	"chat-switched": (e) => `Turned the chat ${e.on ? "on" : "off"}`,
	"chat-muted": (e) => `Muted in the chat${e.minutes ? ` for ${duration(e.minutes * 60)}` : ""}`,
	"chat-unmuted": () => "Unmuted in the chat",
	"free-switched": (e) => `Turned the free version ${e.on ? "on" : "off"}`,
	"free-paused": (e) => `Paused the free version for ${e.minutes} min (${e.reason})`,
	"lockdown-ended": (e) => e.reason === "admin" ? "Ended the pause" : "Pause ended",
};

function historyRow(event) {
	const who = event.name ?? (event.type === "admin-signed-in" || event.by === "admin" ? "Admin"
		: /^lockdown|^free-paused/.test(event.type) ? "Safety net" : "Unknown");
	const row = el("tr", {}, el("td", { className: "muted" }, when(event.at)), el("td", {}, who), el("td", {}, EVENTS[event.type]?.(event) ?? event.type));
	if (event.type === "wrong-key" || /^(lockdown-started|free-paused)$/.test(event.type) || (event.type === "safety-net" && !event.on)) row.className = "warn";
	return row;
}

const emptyRow = (columns, text) => el("tr", {}, el("td", { colSpan: columns, className: "muted" }, text));

async function refresh() {
	const { data } = await api("/");
	$("login").hidden = true;
	$("admin").hidden = false;
	paused = Boolean(data.lockdown);
	if (!$("look-dialog").open && !lookTimer) { look = data.look ?? NORMAL_LOOK; applyLook(); }
	drawSafety(data);
	drawFree(data);
	drawBugs(data);
	const focused = document.activeElement?.dataset?.name;
	const tag = document.activeElement?.tagName, label = document.activeElement?.ariaLabel;
	drawAi(data);
	drawChat(data);
	drawClaims(data);
	$("people").replaceChildren(...(data.people.length ? data.people.map((p) => personRow(p, data)) : [emptyRow(6, "No keys yet. Add one above.")]));
	$("history").replaceChildren(...(data.history.length ? data.history.map(historyRow) : [emptyRow(3, "Nothing yet.")]));
	// Put focus back on the same control after redrawing.
	if (focused) [...$("admin").querySelectorAll(tag === "SELECT" ? "select" : "button")].find((b) => b.dataset.name === focused && b.ariaLabel === label)?.focus();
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
