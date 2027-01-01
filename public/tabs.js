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
	applyVertical();
	renderTabs();
	restorePins();
}

// Tabs down the left side instead of on top. A phone has no room for that.
const narrow = matchMedia("(max-width: 700px)");
function applyVertical() {
	document.body.classList.toggle("vertical", tabsAllowed && readSettings().vertical && !narrow.matches);
	if (tabsAllowed) renderTabs();
}
narrow.addEventListener("change", applyVertical);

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
		home: true, // showing something of Nova's instead of a site
		page: "", // which nova:// page, or "" for the home screen; see pages.js
		under: false, // a site is open underneath that page
		media: new Set(), // players that have played, see menu.js
		muted: false, // see sound.js
		volumes: [],
		logs: [], // what the site logged, see devtools.js
		address: "",
		title: "",
		icon: "", // the site's own icon, loaded through Nova
		button: null, // this tab in the strip, see renderTabs
		pinned: false,
		group: null, // one of the objects made by newGroup()
		asleep: false, // a pinned tab from last time that hasn't loaded yet
		loading: false,
		slow: false,
		visited: null, // its latest entry in the history
		timers: [],
	};
	tab.onLeave = () => startLoading(tab);
	tab.onTouch = () => { closeMenu(); if (activeTab !== tab) activate(tab); };
	const openIt = (e) => openPageMenu(tab, e);
	tab.onMenu = (e) => goLast(e.currentTarget, "contextmenu", openIt);
	tab.onHashChange = () => { syncAddress(tab); stopLoading(tab); };

	// "pre" runs before the site's own code, "post" once Scramjet knows the
	// site's address. Both also run for frames inside the site; skip those.
	const { Tap } = $scramjet;
	Tap.tap(tab.frame.hooks.init.pre, ({ window: page, isTopLevel }) => {
		if (isTopLevel) { watchPage(tab, page); watchConsole(tab, page); }
		else {
			page.addEventListener("keydown", onShortcut, true);
			page.addEventListener("contextmenu", tab.onMenu, true);
		}
		watchMedia(tab, page);
		watchPermissions(tab, page);
		watchLinks(page);
	});
	Tap.tap(tab.frame.hooks.init.post, ({ client, isTopLevel }) => {
		frameClients.set(client.global, client);
		if (!isTopLevel) return;
		tab.client = client;
		syncAddress(tab);
	});
	watchDownloads(tab);
	iframe.addEventListener("load", () => {
		watchPage(tab, iframe.contentWindow); // pages without hooks, such as images
		syncAddress(tab);
		stopLoading(tab);
		updateTitle(tab);
		recordVisit(tab);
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
	const address = siteOf(tab);
	if (address || (tab.page && !PAGES[tab.page].fromSite)) {
		closedTabs.push({ address, page: tab.page, index, group: tab.group });
		if (closedTabs.length > MAX_CLOSED) closedTabs.shift();
	}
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

// Only until Nova is reloaded.
const MAX_CLOSED = 25;
const closedTabs = [];
function reopenTab() {
	const last = closedTabs.at(-1);
	if (!last) return toast("No closed tabs to reopen.");
	if (tabs.length >= MAX_TABS) return openTab(); // says why not
	closedTabs.pop();
	if (!last.address) return openPage(last.page);
	const group = allGroups().includes(last.group) ? last.group : null;
	const tab = openTab(last.address, { group });
	if (!tab) return;
	tabs.splice(tabs.indexOf(tab), 1);
	tabs.splice(Math.min(last.index, tabs.length), 0, tab);
	sortTabs();
	renderTabs();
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
	if (tab.home && !tab.page) $("home-input").focus();
}

// The active tab is the one the address bar controls.
function activate(tab) {
	activeTab = tab;
	layout();
	$("bar-input").value = shownAddress(tab);
	renderLoading();
	renderTabs();
	renderStar();
	renderSiteButton();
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
	const onHome = (tab) => tab.home && !tab.page;
	const homeTab = onHome(activeTab) ? activeTab : shown.find(onHome);
	const emptyTab = isSplit && shown.every(onHome) ? shown.find((tab) => tab !== homeTab) : null;
	const pages = Object.keys(PAGES).map((name) => [$("page-" + name), shown.find((tab) => tab.page === name)]);
	for (const [node, tab] of [[$("home"), homeTab], [$("empty-pane"), emptyTab], ...pages]) {
		node.hidden = !tab;
		node.classList.toggle("pane-a", isSplit && tab === shown[0]);
		node.classList.toggle("pane-b", isSplit && tab === shown[1]);
		node.classList.toggle("focused", isSplit && tab === activeTab);
	}
	$("divider").hidden = !isSplit;
	document.body.classList.toggle("split", isSplit);
	// An about:blank window with one site shows only that, until they open more.
	document.body.classList.toggle("bare", Boolean(embedded?.bare) && tabs.length === 1 && !activeTab.home);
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
const homeSide = () => split?.includes(activeTab) && !(activeTab.home && !activeTab.page) && split.find((tab) => tab.home && !tab.page);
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
	const area = $("divider").parentElement.getBoundingClientRect();
	resizeSplit(stacked.matches ? ((e.clientY - area.top) / area.height) * 100 : ((e.clientX - area.left) / area.width) * 100);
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

function groupInNew(tab) {
	setGroup(tab, newGroup());
	const { left, bottom } = tab.group.chip.getBoundingClientRect();
	groupMenu(tab.group, left, bottom + 4); // name it straight away
}

// For the shortcuts. Hiding a group moves to another tab, so remember which one it was.
let lastHidden = null;
function toggleCurrentGroup() {
	const groups = allGroups();
	const group = activeTab.group ?? (groups.includes(lastHidden) ? lastHidden : groups[0]);
	if (group) toggleGroup(group);
	else toast("There are no tab groups yet.");
}
function nextGroup() {
	const groups = allGroups();
	const group = groups[(groups.indexOf(activeTab.group) + 1) % groups.length];
	if (group) switchTo(tabs.find((tab) => tab.group === group));
	else toast("There are no tab groups yet.");
}
// Skips tabs inside a hidden group, like the arrows you'd expect from the strip.
function stepTab(step) {
	const shown = tabs.filter((tab) => !tab.group?.collapsed);
	switchTo(shown[(shown.indexOf(activeTab) + step + shown.length) % shown.length]);
}

$("groups-btn").addEventListener("click", () => {
	const { left, bottom } = $("groups-btn").getBoundingClientRect();
	const groups = allGroups();
	openMenu(left, bottom + 4, [
		{ label: "New group with this tab", action: () => groupInNew(activeTab) },
		...(groups.length ? [null] : []),
		...groups.map((group) => {
			const members = tabs.filter((tab) => tab.group === group);
			return { label: `${group.name || "Group"} (${members.length})`, color: group.color, action: () => switchTo(members[0]) };
		}),
	]);
});

function toggleGroup(group) {
	group.collapsed = !group.collapsed;
	if (group.collapsed) lastHidden = group;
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

// Pinned tabs and groups come back next time. They load only when opened, to save data.
let pinsRestored = false;
let savedPins = "";
function savePins() {
	if (!pinsRestored || embedded) return;
	const list = (wanted) => tabs.filter((tab) => siteOf(tab) && wanted(tab)).map(({ address, title, muted }) => ({ address, title, ...(muted && { muted }) }));
	const pins = list((tab) => tab.pinned);
	const groups = allGroups()
		.map((group) => ({ name: group.name, color: group.color, collapsed: group.collapsed, tabs: list((tab) => tab.group === group) }))
		.filter((group) => group.tabs.length);
	const text = JSON.stringify([pins, groups]);
	if (text === savedPins) return;
	savedPins = text;
	save("nova:pins", pins);
	save("nova:groups", groups);
}

// Needs both the controller and the server's word that this is a member.
function restorePins() {
	if (pinsRestored || !tabsAllowed || !tabs.length) return;
	pinsRestored = true;
	if (embedded) return;
	const asList = (value) => Array.isArray(value) ? value : [];
	const pins = asList(readSaved("nova:pins", []));
	const groups = asList(readSaved("nova:groups", []));
	const restore = (list, group) => {
		for (const saved of asList(list)) {
			if (tabs.length >= MAX_TABS || !isWebAddress(saved?.address)) continue;
			const tab = openTab(null, { background: true, group });
			Object.assign(tab, { home: false, asleep: true, pinned: !group, address: saved.address, title: String(saved.title ?? "").slice(0, 200), muted: saved.muted === true });
		}
	};
	restore(pins, null);
	for (const saved of groups) {
		const group = newGroup();
		group.name = String(saved?.name ?? "").slice(0, 24);
		if (GROUP_COLORS.includes(saved?.color)) group.color = saved.color; // it ends up inside CSS
		group.collapsed = saved?.collapsed === true;
		restore(saved?.tabs, group);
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
const duplicateTab = (tab) => openTab(siteOf(tab) || null, { after: tab, group: tab.group });

function closeRight(tab) {
	const right = tabs.slice(tabs.indexOf(tab) + 1).filter((other) => !other.pinned);
	if (right.includes(activeTab)) switchTo(tab);
	right.forEach(closeTab);
}

function tabMenu(tab, x, y) {
	const isSplit = Boolean(split?.includes(tab));
	const right = tabs.slice(tabs.indexOf(tab) + 1).some((other) => !other.pinned);
	const full = tabs.length >= MAX_TABS;
	openMenu(x, y, [
		{ label: "Duplicate", action: () => duplicateTab(tab), disabled: full || (Boolean(tab.page) && !tab.under) },
		{ label: tab.muted ? "Unmute tab" : "Mute tab", action: () => setMuted(tab, !tab.muted), disabled: !siteOf(tab) },
		{ label: tab.pinned ? "Unpin" : "Pin", action: () => setPinned(tab, !tab.pinned) },
		isSplit ? { label: "Close split view", action: endSplit }
			: { label: tab === activeTab ? "Split view" : "Split view with open tab", action: () => splitWith(tab), disabled: full && tabs.length === 1 },
		{ label: "Open only this tab in about:blank", action: () => openInBlank(tab), disabled: !siteOf(tab) },
		{ label: !tab.home && isBookmarked(tab.address) ? "Remove bookmark" : "Bookmark", action: () => toggleBookmark(tab), disabled: tab.home },
		null,
		{ label: "Add to new group", action: () => groupInNew(tab) },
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
	if (tab.page && tab.page !== "reader") return PAGES[tab.page].title;
	if (tab.home && !tab.page) return "New tab";
	if (tab.title) return tab.title;
	try { return new URL(tab.address).hostname; } catch { return "Loading…"; }
}

// An address on the site, sent through Nova: loading it directly would contact the
// site from the user's own connection.
function proxied(tab, href) {
	if (!href || href.startsWith("data:image/")) return href;
	const ours = new URL(tab.frame.prefix, location.href).href;
	try {
		const url = new URL(href, tab.address);
		if (url.href.startsWith(ours) || href.startsWith(tab.frame.prefix)) return new URL(href, location.href).href;
		return /^https?:$/.test(url.protocol) ? ours + encodeURIComponent(url.href) : "";
	} catch {
		return "";
	}
}
const findIcon = (tab, page) => proxied(tab, page.querySelector('link[rel~="icon" i]')?.getAttribute("href") || "/favicon.ico");

function updateTitle(tab) {
	if (tab.home || tab.loading || tab.asleep) return;
	try {
		const page = tab.iframe.contentDocument;
		const title = page?.title?.trim() ?? "";
		if (page) saveIcon(tab);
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
	const speaker = make("span", "tab-sound", { hidden: true });
	speaker.addEventListener("click", (e) => { e.stopPropagation(); setMuted(tab, !tab.muted); });
	button.append(make("span", "tab-icon"), make("span", "tab-title"), speaker, close);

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
		const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
		if (step) {
			e.preventDefault();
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
		const { left, top, width, height } = button.getBoundingClientRect();
		const from = tabs.indexOf(draggedTab), to = tabs.indexOf(tab);
		const past = document.body.classList.contains("vertical") ? e.clientY > top + height / 2 : e.clientX > left + width / 2;
		if ((from < to) !== past) return;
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
		button.title = !siteOf(tab) ? label : `${label}\n${tab.address}`;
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
	renderSound();
	savePins();
	if (!draggedTab) activeTab?.button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// Sites change their title as they go (unread counts, video names).
// Some also change their address without loading a new page.
setInterval(() => {
	if (document.hidden) return;
	for (const tab of tabs) {
		if (tab.home || tab.loading || tab.asleep) continue;
		try {
			if (tab.client?.global === tab.iframe.contentWindow && tab.client.url.href !== tab.address) syncAddress(tab);
		} catch {
			// Not readable right now.
		}
		updateTitle(tab);
		recordVisit(tab);
	}
}, 2000);

