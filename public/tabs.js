// Nova Proxy - tabs
//
// Shares its variables with ui.js (loaded before) and app.js (loaded after).

"use strict";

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
	restorePins();
}

// options: after (the tab to put it next to), group, background (don't switch to it).
function openTab(url = null, { after = null, group = null, background = false } = {}) {
	if (!controller) return null;
	if (tabs.length >= MAX_TABS) {
		toast(`You can have ${MAX_TABS} tabs open. Close one first.`);
		return null;
	}
	const iframe = Object.assign(document.createElement("iframe"), { className: "frame", hidden: true });
	$("frames").append(iframe);
	const tab = {
		iframe,
		frame: controller.createFrame(iframe),
		client: null, // Scramjet's half inside the current page
		home: true, // showing Nova's home screen instead of a site
		address: "",
		title: "",
		icon: "", // the site's own icon, loaded through Nova
		button: null, // this tab in the strip, see renderTabs
		pinned: false,
		group: null, // one of the objects made by newGroup()
		asleep: false, // a pinned tab from last time that hasn't loaded yet
		loading: false,
		slow: false,
		timers: [],
	};
	tab.onLeave = () => startLoading(tab);
	tab.onTouch = () => { closeMenu(); if (activeTab !== tab) activate(tab); };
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
		stopLoading(tab);
		updateTitle(tab);
		maybeShowDataLeft();
	});

	tab.group = group;
	tabs.splice(after ? tabs.indexOf(after) + 1 : tabs.length, 0, tab);
	sortTabs();
	if (background) renderTabs();
	else switchTo(tab);
	if (url) navigate(url, tab);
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
	const partner = split?.includes(tab) ? split.find((other) => other !== tab) : null;
	if (partner) split = null;
	if (!tabs.length) return openTab();
	if (tab === activeTab) switchTo(partner ?? nearestShown(index));
	else { layout(); renderTabs(); }
}

// After closing: the next tab that isn't inside a collapsed group.
function nearestShown(index) {
	const shown = (tab) => !tab.group?.collapsed;
	return tabs.slice(index).find(shown) ?? tabs.slice(0, index).findLast(shown) ?? tabs[Math.min(index, tabs.length - 1)];
}

function switchTo(tab) {
	closeGames();
	if (tab.group) tab.group.collapsed = false;
	activate(tab);
	if (tab.home) $("home-input").focus();
}

// The active tab is the one the address bar controls.
function activate(tab) {
	activeTab = tab;
	layout();
	$("bar-input").value = tab.home ? "" : tab.address;
	renderLoading();
	renderTabs();
	renderStar();
}

// ---------------------------------------------------------------------------
// Split view: two tabs side by side
// ---------------------------------------------------------------------------
let split = null; // [left tab, right tab]

// Decides what's on screen, and on which side.
function layout() {
	const shown = split?.includes(activeTab) ? split : [activeTab];
	const isSplit = shown.length === 2;
	for (const tab of shown) wake(tab);
	for (const tab of tabs) {
		tab.iframe.hidden = tab.home || !shown.includes(tab);
		tab.iframe.classList.toggle("pane-a", isSplit && tab === shown[0]);
		tab.iframe.classList.toggle("pane-b", isSplit && tab === shown[1]);
		tab.iframe.classList.toggle("focused", isSplit && tab === activeTab);
	}
	// There is one home screen. If both sides are new tabs, the active one gets it.
	const homeTab = activeTab.home ? activeTab : shown.find((tab) => tab.home);
	const emptyTab = isSplit && shown.every((tab) => tab.home) ? shown.find((tab) => tab !== homeTab) : null;
	for (const [node, tab] of [[$("home"), homeTab], [$("empty-pane"), emptyTab]]) {
		node.hidden = !tab;
		node.classList.toggle("pane-a", isSplit && tab === shown[0]);
		node.classList.toggle("pane-b", isSplit && tab === shown[1]);
		node.classList.toggle("focused", isSplit && tab === activeTab);
	}
	$("divider").hidden = !isSplit;
	document.body.classList.toggle("split", isSplit);
}

function splitWith(tab) {
	let other = activeTab;
	if (tab === activeTab) {
		// Split the open tab with its neighbor, or a new tab if it's alone.
		const index = tabs.indexOf(tab);
		other = tabs[index + 1] ?? tabs[index - 1] ?? openTab(null, { after: tab, background: true });
		if (!other) return;
	}
	closeGames();
	split = tab === activeTab ? [tab, other] : [other, tab];
	activate(tab);
}

function endSplit() {
	split = null;
	layout();
	renderTabs();
}

// Clicking either side makes it the active one. Sites do this through tab.onTouch.
const homeSide = () => split?.includes(activeTab) && !activeTab.home && split.find((tab) => tab.home);
for (const type of ["pointerdown", "focusin"]) $("home").addEventListener(type, () => { const tab = homeSide(); if (tab) activate(tab); });
$("empty-pane").addEventListener("click", () => switchTo(split.find((tab) => tab !== activeTab)));

const stacked = matchMedia("(max-width: 700px)"); // on a phone, one above the other
function resizeSplit(percent) {
	const size = Math.round(Math.min(80, Math.max(20, percent)));
	document.body.style.setProperty("--split", size + "%");
	document.body.style.setProperty("--part", size / 100); // the same, for heights
	$("divider").setAttribute("aria-valuenow", size);
}
$("divider").addEventListener("pointerdown", (e) => {
	e.preventDefault();
	$("divider").setPointerCapture(e.pointerId);
	document.body.classList.add("resizing"); // or the sites would swallow the mouse
});
$("divider").addEventListener("pointermove", (e) => {
	if (!$("divider").hasPointerCapture(e.pointerId)) return;
	const top = $("divider").parentElement.getBoundingClientRect().top;
	resizeSplit(stacked.matches ? ((e.clientY - top) / (innerHeight - top)) * 100 : (e.clientX / innerWidth) * 100);
});
$("divider").addEventListener("lostpointercapture", () => document.body.classList.remove("resizing"));
$("divider").addEventListener("dblclick", () => resizeSplit(50));
$("divider").addEventListener("keydown", (e) => {
	const step = { ArrowLeft: -5, ArrowUp: -5, ArrowRight: 5, ArrowDown: 5 }[e.key];
	if (step) resizeSplit(Number($("divider").getAttribute("aria-valuenow")) + step);
});

// ---------------------------------------------------------------------------
// Pins and groups
// ---------------------------------------------------------------------------
const GROUP_COLORS = ["#8b7bff", "#38bdf8", "#4ade80", "#facc15", "#fb923c", "#fb7185"];
let groupsMade = 0;
const newGroup = () => ({ name: "Group", color: GROUP_COLORS[groupsMade++ % GROUP_COLORS.length], collapsed: false, chip: null });
const allGroups = () => [...new Set(tabs.map((tab) => tab.group).filter(Boolean))];

// Pinned tabs first, and every group in one piece.
function sortTabs() {
	const sorted = tabs.filter((tab) => tab.pinned);
	for (const tab of tabs) {
		if (sorted.includes(tab)) continue;
		if (tab.group) sorted.push(...tabs.filter((other) => !other.pinned && other.group === tab.group));
		else sorted.push(tab);
	}
	tabs.splice(0, tabs.length, ...sorted);
}

function setPinned(tab, pinned) {
	tab.pinned = pinned;
	tab.group = null;
	sortTabs();
	renderTabs();
}

function setGroup(tab, group) {
	tab.group = group;
	tab.pinned = false;
	sortTabs();
	renderTabs();
}

function toggleGroup(group) {
	group.collapsed = !group.collapsed;
	if (group.collapsed && activeTab.group === group) {
		const other = tabs.find((tab) => !tab.group?.collapsed);
		if (other) switchTo(other);
		else if (!openTab()) group.collapsed = false;
	}
	renderTabs();
}

function groupMenu(group, x, y) {
	const name = make("input", { value: group.name, maxLength: 24, ariaLabel: "Group name" });
	name.addEventListener("input", () => { group.name = name.value; renderTabs(); });
	name.addEventListener("keydown", (e) => { if (e.key === "Enter") closeMenu(); });
	const colors = make("div", { className: "menu-colors" }, ...GROUP_COLORS.map((color, i) => {
		const button = make("button", { ariaLabel: `Color ${i + 1}` });
		button.style.background = color;
		button.addEventListener("click", () => { group.color = color; renderTabs(); });
		return button;
	}));
	const members = () => tabs.filter((tab) => tab.group === group);
	openMenu(x, y, [
		name, colors, null,
		{ label: group.collapsed ? "Expand" : "Collapse", action: () => toggleGroup(group) },
		{ label: "New tab in group", action: () => openTab(null, { after: members().at(-1), group }) },
		{ label: "Ungroup", action: () => { for (const tab of members()) tab.group = null; renderTabs(); } },
		{ label: "Close group", action: () => members().forEach(closeTab) },
	]);
	name.select();
}

// Pinned tabs come back next time. They load only when opened, to save data.
let pinsRestored = false;
let savedPins = "";
function savePins() {
	if (!pinsRestored || embeddedTarget !== null) return;
	const pins = tabs.filter((tab) => tab.pinned && !tab.home).map(({ address, title }) => ({ address, title }));
	const text = JSON.stringify(pins);
	if (text === savedPins) return;
	savedPins = text;
	save("nova:pins", pins);
}

// Needs both the controller and the server's word that this is a member.
function restorePins() {
	if (pinsRestored || !tabsAllowed || !tabs.length) return;
	pinsRestored = true;
	if (embeddedTarget !== null) return;
	const pins = readSaved("nova:pins", []);
	for (const pin of Array.isArray(pins) ? pins.slice(0, MAX_TABS - 1) : []) {
		if (!isWebAddress(pin?.address)) continue;
		const tab = openTab(null, { background: true });
		if (!tab) break;
		Object.assign(tab, { home: false, asleep: true, pinned: true, address: pin.address, title: String(pin.title ?? "").slice(0, 200) });
	}
	sortTabs();
	renderTabs();
}

function wake(tab) {
	if (!tab.asleep) return;
	tab.asleep = false;
	startLoading(tab);
	tab.frame.go(tab.address);
}

// ---------------------------------------------------------------------------
// Right-click menu on a tab
// ---------------------------------------------------------------------------
const duplicateTab = (tab) => openTab(tab.home ? null : tab.address, { after: tab, group: tab.group });

function closeRight(tab) {
	const right = tabs.slice(tabs.indexOf(tab) + 1).filter((other) => !other.pinned);
	if (right.includes(activeTab)) switchTo(tab);
	right.forEach(closeTab);
}

// A window with Nova inside, opened on this tab's site. It runs on its own, so it
// keeps working when this page closes. The address goes after "#", which browsers
// don't send to the server.
function openInBlank(tab) {
	const page = open("about:blank", "_blank");
	if (!page) return toast("Your browser blocked the new window. Allow pop-ups for Nova and try again.");
	page.document.title = "about:blank";
	page.document.body.style.cssText = "margin:0;overflow:hidden;background:#0b0d17";
	const frame = page.document.createElement("iframe");
	frame.style.cssText = "display:block;width:100vw;height:100vh;border:0";
	frame.allow = "autoplay; fullscreen; gamepad; clipboard-write";
	frame.src = `${location.origin}/#open=${encodeURIComponent(tab.home ? "" : tab.address)}`;
	page.document.body.append(frame);
}
// Set when this page is that Nova. Only our own pages can put Nova in a frame.
const embeddedTarget = parent !== window && location.hash.startsWith("#open=") ? (() => {
	try { return decodeURIComponent(location.hash.slice(6)); } catch { return ""; }
})() : null;

function tabMenu(tab, x, y) {
	const isSplit = Boolean(split?.includes(tab));
	const right = tabs.slice(tabs.indexOf(tab) + 1).some((other) => !other.pinned);
	const full = tabs.length >= MAX_TABS;
	openMenu(x, y, [
		{ label: "Duplicate", action: () => duplicateTab(tab), disabled: full },
		{ label: tab.pinned ? "Unpin" : "Pin", action: () => setPinned(tab, !tab.pinned) },
		isSplit ? { label: "Close split view", action: endSplit }
			: { label: tab === activeTab ? "Split view" : "Split view with open tab", action: () => splitWith(tab), disabled: full && tabs.length === 1 },
		{ label: "Open in about:blank", action: () => openInBlank(tab) },
		{ label: !tab.home && isBookmarked(tab.address) ? "Remove bookmark" : "Bookmark", action: () => toggleBookmark(tab), disabled: tab.home },
		null,
		{ label: "Add to new group", action: () => {
			setGroup(tab, newGroup());
			const { left, bottom } = tab.group.chip.getBoundingClientRect();
			groupMenu(tab.group, left, bottom + 4); // name it straight away
		} },
		...allGroups().filter((group) => group !== tab.group).map((group) => ({ label: `Add to "${group.name || "Group"}"`, action: () => setGroup(tab, group) })),
		...(tab.group ? [{ label: "Remove from group", action: () => {
			// Put it after the group, or it would split the group in two.
			const last = tabs.findLastIndex((other) => other.group === tab.group);
			tabs.splice(last, 0, ...tabs.splice(tabs.indexOf(tab), 1));
			setGroup(tab, null);
		} }] : []),
		null,
		{ label: "Close tab", action: () => closeTab(tab) },
		{ label: "Close tabs to the right", action: () => closeRight(tab), disabled: !right },
	]);
}

// ---------------------------------------------------------------------------
// Drawing the tabs
// ---------------------------------------------------------------------------
function tabLabel(tab) {
	if (tab.home) return "New tab";
	if (tab.title) return tab.title;
	try { return new URL(tab.address).hostname; } catch { return "Loading…"; }
}

// The page gives us the site's real address for its icon. Always send that through
// Nova: loading it directly would contact the site from the user's own connection.
function findIcon(tab, page) {
	const href = page.querySelector('link[rel~="icon" i]')?.getAttribute("href") || "/favicon.ico";
	if (href.startsWith("data:image/")) return href;
	const proxied = new URL(tab.frame.prefix, location.href).href;
	const url = new URL(href, tab.address);
	if (url.href.startsWith(proxied) || href.startsWith(tab.frame.prefix)) return new URL(href, location.href).href;
	return /^https?:$/.test(url.protocol) ? proxied + encodeURIComponent(url.href) : "";
}

function updateTitle(tab) {
	if (tab.home || tab.loading || tab.asleep) return;
	try {
		const page = tab.iframe.contentDocument;
		const title = page?.title?.trim() ?? "";
		const icon = tabsAllowed && page ? findIcon(tab, page) : "";
		if (title === tab.title && icon === tab.icon) return;
		tab.title = title;
		tab.icon = icon;
		renderTabs();
	} catch {
		// Not readable right now; keep the old title.
	}
}

function makeTabButton(tab) {
	const make = (tag, className, props) => Object.assign(document.createElement(tag), { className, ...props });
	const button = make("button", "tab", { draggable: true });
	button.setAttribute("role", "tab");
	const close = make("span", "tab-close", { textContent: "×", title: "Close tab" });
	button.append(make("span", "tab-icon"), make("span", "tab-title"), close);

	close.addEventListener("click", (e) => { e.stopPropagation(); closeTab(tab); });
	button.addEventListener("click", () => switchTo(tab));
	button.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		const { left, bottom } = button.getBoundingClientRect();
		// The keyboard's menu key gives no useful position.
		tabMenu(tab, e.clientX || left, e.clientY || bottom);
	});
	button.addEventListener("auxclick", (e) => { if (e.button === 1) closeTab(tab); }); // middle click
	button.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); }); // no scroll circle
	button.addEventListener("keydown", (e) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
		if (step) {
			switchTo(tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]);
			activeTab.button.focus();
		} else if (e.key === "Delete") closeTab(tab);
	});

	// Drag to reorder: the dragged tab takes the place of whichever it's over.
	button.addEventListener("dragstart", (e) => {
		draggedTab = tab;
		e.dataTransfer.effectAllowed = "move";
		button.classList.add("dragging");
	});
	button.addEventListener("dragend", () => { draggedTab = null; button.classList.remove("dragging"); });
	button.addEventListener("dragover", (e) => {
		if (!draggedTab) return;
		e.preventDefault();
		if (draggedTab === tab || draggedTab.pinned !== tab.pinned) return;
		// Wait until the pointer passes the middle, or tabs of different widths flicker.
		const { left, width } = button.getBoundingClientRect();
		const from = tabs.indexOf(draggedTab), to = tabs.indexOf(tab);
		if ((from < to) !== (e.clientX > left + width / 2)) return;
		tabs.splice(to, 0, ...tabs.splice(from, 1));
		draggedTab.group = tab.group; // dragging in or out of a group joins or leaves it
		sortTabs();
		renderTabs();
	});
	return button;
}
let draggedTab = null;

function renderTabIcon(tab, label) {
	const holder = tab.button.querySelector(".tab-icon");
	const wanted = tab.home ? "home" : tab.icon || label;
	if (holder.dataset.shows === wanted) return; // don't download the icon again
	holder.dataset.shows = wanted;
	const showLetter = () => {
		holder.classList.remove("has-image");
		holder.textContent = tab.home ? "✦" : label.charAt(0).toUpperCase();
	};
	holder.classList.toggle("nova", tab.home);
	showLetter();
	if (tab.home || !tab.icon) return;
	const image = Object.assign(document.createElement("img"), { alt: "", draggable: false });
	image.addEventListener("load", () => {
		if (holder.dataset.shows !== wanted) return; // the tab moved on
		holder.classList.add("has-image");
		holder.replaceChildren(image);
	});
	image.src = tab.icon; // if it fails, the letter stays
}

function makeGroupChip(group) {
	const chip = make("button", { className: "group-chip" });
	chip.addEventListener("click", () => toggleGroup(group));
	chip.addEventListener("contextmenu", (e) => {
		e.preventDefault();
		const { left, bottom } = chip.getBoundingClientRect();
		groupMenu(group, e.clientX || left, e.clientY || bottom);
	});
	return chip;
}

// Buttons are kept and updated, not remade, so hovering and dragging survive.
function renderTabs() {
	if (!tabsAllowed) return;
	const list = $("tab-list");
	for (const group of allGroups()) {
		const chip = (group.chip ??= makeGroupChip(group));
		const count = tabs.filter((tab) => tab.group === group).length;
		chip.textContent = (group.name || "•") + (group.collapsed ? ` (${count})` : "");
		chip.style.setProperty("--group", group.color);
		chip.style.color = textOn(group.color);
		chip.title = `${group.name}: click to ${group.collapsed ? "show" : "hide"} its tabs, right-click for more`;
		chip.setAttribute("aria-expanded", !group.collapsed);
	}
	for (const tab of tabs) {
		const label = tabLabel(tab);
		const button = (tab.button ??= makeTabButton(tab));
		button.classList.toggle("active", tab === activeTab);
		button.classList.toggle("loading", tab.loading);
		button.classList.toggle("pinned", tab.pinned);
		button.classList.toggle("in-split", Boolean(split?.includes(tab)));
		button.classList.toggle("in-group", Boolean(tab.group));
		button.style.setProperty("--group", tab.group?.color ?? "");
		button.hidden = Boolean(tab.group?.collapsed);
		button.title = tab.home ? label : `${label}\n${tab.address}`;
		button.setAttribute("aria-selected", tab === activeTab);
		button.tabIndex = tab === activeTab ? 0 : -1; // arrow keys reach the others
		button.querySelector(".tab-title").textContent = label;
		renderTabIcon(tab, label);
	}
	// A group's label goes in front of its first tab.
	const buttons = tabs.flatMap((tab, i) => tab.group && tabs[i - 1]?.group !== tab.group ? [tab.group.chip, tab.button] : [tab.button]);
	for (const old of [...list.children]) if (!buttons.includes(old)) old.remove();
	buttons.forEach((button, i) => {
		if (list.children[i] !== button) list.insertBefore(button, list.children[i] ?? null);
	});
	$("new-tab").disabled = tabs.length >= MAX_TABS;
	savePins();
	if (!draggedTab) activeTab?.button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// Sites change their title as they go (unread counts, video names).
setInterval(() => { if (tabsAllowed && !document.hidden) tabs.forEach(updateTitle); }, 2000);

