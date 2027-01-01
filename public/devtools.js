// Nova Proxy - developer tools for the open site
//
// The browser's own tools show Nova with the site buried inside. These show only the
// site, with its real addresses.

"use strict";

const LOGS_KEPT = 300;
let toolsOpen = false;
let toolsTab = "console";
let shownIn = null; // the page the panel was drawn for
let selected = null; // the element chosen in the tree

// Short text for anything a site might log.
function describeValue(value, depth = 0) {
	try {
		if (typeof value === "string") return depth ? JSON.stringify(value.slice(0, 200)) : value.slice(0, 5000);
		if (typeof value === "function") return `ƒ ${value.name || "anonymous"}()`;
		if (value === null || typeof value !== "object") return String(value);
		if (typeof value.stack === "string" && "message" in value) return String(value.stack || value.message).slice(0, 2000);
		if (value.nodeType === 1) return value.outerHTML.slice(0, 200);
		if (depth > 1) return Array.isArray(value) ? "[…]" : "{…}";
		if (Array.isArray(value)) return `[${value.slice(0, 20).map((item) => describeValue(item, depth + 1)).join(", ")}${value.length > 20 ? ", …" : ""}]`;
		const keys = Object.keys(value);
		const kind = value.constructor?.name;
		return `${kind && kind !== "Object" ? kind + " " : ""}{${keys.slice(0, 12).map((key) => `${key}: ${describeValue(value[key], depth + 1)}`).join(", ")}${keys.length > 12 ? ", …" : ""}}`;
	} catch {
		return "(can't be shown)";
	}
}

function addLog(tab, kind, text) {
	tab.logs.push({ kind, text });
	if (tab.logs.length > LOGS_KEPT) tab.logs.shift();
	if (toolsOpen && toolsTab === "console" && tab === activeTab) drawLogs();
}

// Called before a page's own code runs, so nothing it logs is missed.
function watchConsole(tab, page) {
	tab.logs = [];
	for (const kind of ["log", "info", "warn", "error", "debug"]) {
		const original = page.console[kind];
		page.console[kind] = function (...args) {
			// "%cHello" is styled text; leave out the styles.
			let list = args;
			if (typeof args[0] === "string" && args[0].includes("%c")) {
				const styles = args[0].split("%c").length - 1;
				list = [args[0].replaceAll("%c", ""), ...args.slice(1 + styles)];
			}
			addLog(tab, kind, list.map((item) => describeValue(item)).join(" "));
			return original.apply(this, args);
		};
	}
	page.addEventListener("error", (e) => { if (e.message) addLog(tab, "error", `${e.message}${e.lineno ? ` (line ${e.lineno})` : ""}`); });
	page.addEventListener("unhandledrejection", (e) => addLog(tab, "error", `Unhandled: ${describeValue(e.reason)}`));
}

// The site's page, or null when this tab isn't showing one.
function inspected() {
	if (!activeTab || activeTab.home || activeTab.asleep) return null;
	try { return activeTab.iframe.contentWindow.document.body ? activeTab.iframe.contentWindow : null; } catch { return null; }
}

// Runs code as if the site had written it. A plain eval() would skip Scramjet's
// rewriting: "location" would be Nova's, and "parent" would be Nova itself.
async function runInSite(code) {
	const page = inspected();
	const tab = activeTab;
	if (!page) return toast("Open a site first.");
	addLog(tab, "input", code);
	const name = "__novaRun" + Math.random().toString(36).slice(2);
	let answer;
	page[name] = (run) => { try { answer = { value: run() }; } catch (error) { answer = { error }; } };
	if (selected?.isConnected && selected.ownerDocument === page.document) page.$0 = selected;
	const script = page.document.createElement("script");
	script.textContent = `window[${JSON.stringify(name)}](() => (0, eval)(${JSON.stringify(code)}))`;
	(page.document.head ?? page.document.body).append(script);
	script.remove();
	delete page[name];
	if (!answer) return addLog(tab, "error", "The site didn't let that run.");
	if (answer.error !== undefined) return addLog(tab, "error", describeValue(answer.error).split("\n")[0]);
	let { value } = answer;
	if (typeof value?.then === "function") {
		try { value = await value; } catch (error) { return addLog(tab, "error", `Rejected: ${describeValue(error).split("\n")[0]}`); }
	}
	addLog(tab, "output", typeof value === "string" ? JSON.stringify(value) : describeValue(value));
}

function drawLogs() {
	const list = $("tools-logs");
	const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 30;
	list.replaceChildren(...activeTab.logs.map(({ kind, text }) => make("div", { className: `log ${kind}` }, text)));
	if (atEnd) list.scrollTop = list.scrollHeight;
}

// ---------------------------------------------------------------------------
// Elements
// ---------------------------------------------------------------------------
const rowOf = new WeakMap(); // element -> its row in the tree
const EMPTY_TAGS = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

function elementRow(element) {
	const attributes = element.getAttributeNames().slice(0, 12).flatMap((name) => [
		" ", make("i", {}, name), "=", make("q", {}, `"${(element.getAttribute(name) ?? "").slice(0, 80)}"`)]);
	let inside = null; // a frame holds a whole page
	if (/^i?frame$/.test(element.localName)) try { inside = element.contentDocument?.documentElement; } catch {}
	const kids = inside ? [inside] : [...element.childNodes].filter((node) => node.nodeType === 1 || (node.nodeType === 3 && node.data.trim()));
	const onlyText = kids.length === 1 && kids[0].nodeType === 3 ? kids[0].data.trim().slice(0, 100) : "";
	const line = make("button", { type: "button", className: "node" }, "<", make("b", {}, element.localName), ...attributes, ">",
		onlyText || (kids.length ? "…" : ""), ...(EMPTY_TAGS.test(element.localName) ? [] : [`</${element.localName}>`]));
	const row = make("div", { className: "branch" }, line);
	const open = () => {
		if (row.children.length > 1 || onlyText || !kids.length) return;
		row.append(make("div", { className: "leaves" }, ...kids.slice(0, 300).map((node) =>
			node.nodeType === 1 ? elementRow(node) : make("div", { className: "node-text" }, node.data.trim().slice(0, 200)))));
	};
	rowOf.set(element, { row, open });
	line.addEventListener("click", () => {
		if (selected === element && row.children.length > 1) row.lastChild.remove();
		else open();
		selectElement(element);
	});
	line.addEventListener("pointerenter", () => outline(element));
	line.addEventListener("pointerleave", () => outline(null));
	return row;
}

function outline(element) {
	const box = $("tools-outline");
	const area = element?.getBoundingClientRect();
	box.hidden = !area?.width && !area?.height;
	if (box.hidden) return;
	const corner = pageCorner(element.ownerDocument.defaultView);
	box.style.cssText = `left:${corner.x + area.left}px;top:${corner.y + area.top}px;width:${area.width}px;height:${area.height}px`;
}

function selectElement(element) {
	selected = element;
	for (const old of $("tools-tree").querySelectorAll(".selected")) old.classList.remove("selected");
	const line = rowOf.get(element)?.row.firstChild;
	line?.classList.add("selected");
	const style = element.ownerDocument.defaultView.getComputedStyle(element);
	const { width, height } = element.getBoundingClientRect();
	const facts = [["Size", `${Math.round(width)} × ${Math.round(height)}`], ...["display", "position", "color", "background-color", "font-size", "font-family", "margin", "padding"].map((name) => [name, style.getPropertyValue(name)])];
	$("tools-style").replaceChildren(...facts.map(([name, value]) => make("div", {}, make("i", {}, name), ` ${value}`)),
		make("div", { className: "hint" }, "In the console, $0 is this element."));
}

// Opens the tree down to an element clicked on the page.
function revealElement(element) {
	const path = [];
	for (let node = element; node && node !== activeTab.iframe; node = node.parentElement ?? node.getRootNode().host ?? frameOf(node.ownerDocument.defaultView)) path.unshift(node);
	for (const node of path) rowOf.get(node)?.open();
	selectElement(element);
	rowOf.get(element)?.row.firstChild.scrollIntoView({ block: "center" });
}

let stopPicking = null;
function pickElement() {
	if (stopPicking) return stopPicking();
	const page = inspected();
	if (!page) return toast("Open a site first.");
	const over = (e) => outline(e.target);
	const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
	const take = (e) => { swallow(e); stopPicking(); revealElement(e.target); };
	const others = ["pointerdown", "mousedown", "pointerup", "mouseup"];
	page.addEventListener("pointermove", over, true);
	page.addEventListener("click", take, true);
	for (const type of others) page.addEventListener(type, swallow, true);
	$("tools-pick").classList.add("on");
	stopPicking = () => {
		stopPicking = null;
		page.removeEventListener("pointermove", over, true);
		page.removeEventListener("click", take, true);
		for (const type of others) page.removeEventListener(type, swallow, true);
		$("tools-pick").classList.remove("on");
		outline(null);
	};
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------
function drawNetwork(page) {
	const files = [...page.performance.getEntriesByType("navigation"), ...page.performance.getEntriesByType("resource")]
		.filter(({ name }) => !name.startsWith(location.origin)).slice(-300);
	$("tools-files").replaceChildren(...files.map(({ name, initiatorType, decodedBodySize, duration, responseStatus }) => {
		const { hostname } = new URL(name);
		return make("tr", { title: name }, ...[lastPart(name) || hostname, hostname, String(responseStatus || "–"), initiatorType, decodedBodySize ? sizeText(decodedBodySize) : "–", `${Math.round(duration)} ms`].map((text) => make("td", {}, text)));
	}));
}

function drawTools() {
	if (!toolsOpen) return;
	const page = inspected();
	for (const name of ["console", "elements", "network"]) {
		$("tools-" + name).hidden = name !== toolsTab;
		document.querySelector(`[data-tool="${name}"]`).setAttribute("aria-pressed", name === toolsTab);
	}
	$("tools-pick").hidden = toolsTab !== "elements";
	$("tools-again").hidden = toolsTab === "console";
	shownIn = page?.document ?? null;
	stopPicking?.();
	if (toolsTab === "console") return drawLogs();
	if (toolsTab === "network") return page ? drawNetwork(page) : $("tools-files").replaceChildren();
	selected = null;
	$("tools-style").replaceChildren();
	$("tools-tree").replaceChildren(...(page ? [elementRow(page.document.documentElement)] : [make("p", { className: "hint" }, "Open a site to see its elements.")]));
	if (page) { rowOf.get(page.document.documentElement).open(); rowOf.get(page.document.body)?.open(); }
}

function toggleTools() {
	toolsOpen = !toolsOpen;
	$("tools").hidden = !toolsOpen;
	document.body.classList.toggle("has-tools", toolsOpen);
	if (!toolsOpen) return void (stopPicking?.(), outline(null));
	drawTools();
	if (toolsTab === "console") $("tools-input").focus();
}

for (const button of document.querySelectorAll("[data-tool]")) button.addEventListener("click", () => { toolsTab = button.dataset.tool; drawTools(); });
$("tools-pick").addEventListener("click", pickElement);
$("tools-again").addEventListener("click", drawTools);
$("tools-close").addEventListener("click", toggleTools);

const typedBefore = [];
let typedAt = 0;
$("tools-input").addEventListener("keydown", (e) => {
	const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
	if (step) {
		e.preventDefault();
		typedAt = Math.min(typedBefore.length, Math.max(0, typedAt + step));
		e.target.value = typedBefore[typedAt] ?? "";
	} else if (e.key === "Enter" && e.target.value.trim()) {
		typedBefore.push(e.target.value);
		typedAt = typedBefore.length;
		runInSite(e.target.value);
		e.target.value = "";
	}
});

// Follow the open tab and its page.
setInterval(() => {
	if (!toolsOpen || document.hidden) return;
	const page = inspected();
	if ((page?.document ?? null) !== shownIn) drawTools();
	else if (toolsTab === "network" && page) drawNetwork(page);
}, 1000);
