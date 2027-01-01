// Nova Proxy - right-clicking inside a site
//
// The browser's own menu sees Nova instead of the site: "Save as" would save Nova, and
// "View page source" would show rewritten code. Links, videos, text boxes and selected
// text keep the browser's menu, because copying and pasting need it. So does Shift.
// Pictures get Nova's, because many sites use one as the background of the whole page.

"use strict";

const KEEPS_BROWSER_MENU = "a[href],area[href],video,audio,input,textarea,select,embed,object";

// Sites get their own versions of these from Scramjet. This asks the browser itself.
const askBrowser = (name, page) => { try { return Object.getOwnPropertyDescriptor(window, name)?.get.call(page); } catch { return undefined; } };
const frameOf = (page) => askBrowser("frameElement", page);

// Where a page's top left corner is on the screen, also for a frame inside a frame.
function pageCorner(page) {
	let x = 0, y = 0;
	for (let frame = frameOf(page); frame; frame = frameOf(frame.ownerDocument.defaultView)) {
		const { left, top } = frame.getBoundingClientRect();
		x += left + frame.clientLeft;
		y += top + frame.clientTop;
		if (frame.ownerDocument === document) break;
	}
	return { x, y };
}

const frameClients = new WeakMap(); // page -> Scramjet's client, which knows its real address
const canGo = (way) => { const history = askBrowser("navigation", activeTab.iframe.contentWindow); return history ? history[way] : true; };

function openPageMenu(tab, e) {
	if (!e.isTrusted || e.defaultPrevented || e.shiftKey || e.pointerType === "touch") return; // or the site has its own menu
	const target = e.composedPath()[0];
	const element = target?.nodeType === 1 ? target : target?.parentElement;
	const page = element?.ownerDocument.defaultView;
	if (!page || element.closest(KEEPS_BROWSER_MENU) || element.isContentEditable) return;
	const picture = element.localName === "img" ? element : null;
	if (!picture && String(page.getSelection() ?? "").trim()) return;
	e.preventDefault();
	if (activeTab !== tab) activate(tab);
	const corner = pageCorner(page), x = corner.x + e.clientX, y = corner.y + e.clientY;

	const item = (id, more = {}) => {
		const action = actionById(id);
		return { label: labelOf(action), hint: keysHint(action), disabled: action.disabled?.(), action: () => runAction(action), ...more };
	};
	const inFrame = page !== tab.iframe.contentWindow;
	const frameAddress = inFrame ? frameClients.get(page)?.url.href : "";
	openMenu(x, y, [
		...(picture ? [...pictureItems(tab, picture), null] : []),
		item("back", { disabled: !canGo("canGoBack") }), item("forward", { disabled: !canGo("canGoForward") }), item("reload"),
		null,
		item("save-page"), item("print"), item("reader"),
		null,
		...(hasDevices ? [{ label: "Send to your device", hint: "›", action: () => openDeviceMenu(x, y) }] : []),
		item("qr"),
		null,
		item("translate"),
		null,
		item("source"),
		...(inFrame ? [
			{ label: "View frame source", disabled: !isWebAddress(frameAddress), action: () => showSource(tab, frameAddress) },
			{ label: "Reload frame", action: () => page.location.reload() },
		] : []),
		{ label: "Inspect", action: () => inspectElement(element) },
	], "page-menu");
}

// ---------------------------------------------------------------------------
// Pictures
// ---------------------------------------------------------------------------
// Its address on the site. Empty for one the page made itself.
function pictureAddress(tab, picture) {
	const ours = new URL(tab.frame.prefix, location.href).href;
	let address = picture.currentSrc || picture.src;
	try { if (address.startsWith(ours)) address = decodeURIComponent(address.slice(ours.length)); } catch {}
	return isWebAddress(address) ? address : "";
}

function pictureItems(tab, picture) {
	const address = pictureAddress(tab, picture), disabled = !address;
	return [
		{ label: tabsAllowed ? "Open image in new tab" : "Open image", disabled, action: () => tabsAllowed ? openTab(address, { after: tab.pinned ? null : tab }) : navigate(address) },
		{ label: "Save image", action: () => savePicture(tab, picture, address) },
		{ label: "Copy image", action: () => copyPicture(picture) },
		{ label: "Copy image address", disabled, action: () => copyText(address) },
		{ label: "Create QR code for this image", disabled, action: () => showQr(address) },
	];
}

function pictureAsPng(picture) {
	const canvas = make("canvas", { width: picture.naturalWidth || picture.width, height: picture.naturalHeight || picture.height });
	canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
	return new Promise((done, fail) => canvas.toBlob((blob) => blob ? done(blob) : fail(new Error("empty")), "image/png"));
}

// The site's own file. If it won't send it again, a copy of what's on the screen.
async function savePicture(tab, picture, address) {
	try {
		const res = address ? await fetch(proxied(tab, address)).catch(() => null) : null;
		const sent = res?.ok ? await res.blob() : null;
		const file = sent?.type.startsWith("image/") ? sent : await pictureAsPng(picture);
		const ending = /^image\/([a-z0-9]+)/.exec(file.type)[1].replace("jpeg", "jpg");
		const name = lastPart(address).replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 100) || "Image";
		saveFile(`${name}.${ending}`, file, address ? hostOf(address) : tabLabel(tab));
		toast("Saved to your downloads.");
	} catch {
		toast("This image couldn't be saved.");
	}
}

async function copyPicture(picture) {
	try {
		await navigator.clipboard.write([new ClipboardItem({ "image/png": pictureAsPng(picture) })]);
		toast("Copied");
	} catch {
		toast("This image couldn't be copied.");
	}
}

function inspectElement(element) {
	toolsTab = "elements";
	if (toolsOpen) drawTools();
	else toggleTools();
	revealElement(element);
}

// ---------------------------------------------------------------------------
// The page as the site sent it
// ---------------------------------------------------------------------------
// Asks for it again. Only page loads get rewritten, so this is the original.
async function fetchOriginal(tab, address) {
	const res = await fetch(proxied(tab, address), { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } });
	const type = res.headers.get("content-type") ?? "";
	const bytes = await res.arrayBuffer();
	const readAs = (charset) => { try { return new TextDecoder(charset).decode(bytes); } catch { return new TextDecoder().decode(bytes); } };
	const start = new TextDecoder("latin1").decode(bytes.slice(0, 2048));
	const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(start)?.[1] ?? "utf-8";
	return { type, bytes, text: () => readAs(charset), isPage: /html/i.test(type) || (!type && /<(!doctype|html)/i.test(start)) };
}

function saveFile(name, blob, from) {
	const url = URL.createObjectURL(blob);
	make("a", { href: url, download: name }).click();
	setTimeout(() => URL.revokeObjectURL(url), 60000);
	recordDownload({ name, size: blob.size, from });
}

// One file. Pictures and styles still come from the site, so it needs the internet.
async function savePage() {
	const tab = activeTab, address = siteOf(tab);
	const title = tabLabel(tab);
	toast("Saving…");
	try {
		const { type, bytes, text, isPage } = await fetchOriginal(tab, address);
		if (isPage) {
			const base = make("base", { href: address }).outerHTML;
			const html = text().replace(/^\uFEFF?\s*(<!doctype[^>]*>)?/i, (start) => `${start}<meta charset="utf-8">${base}`);
			saveFile(`${title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 100) || "Page"}.html`, new Blob([html], { type: "text/html" }), hostOf(address));
		} else saveFile(lastPart(address) || "Download", new Blob([bytes], { type }), hostOf(address));
		toast("Saved to your downloads.");
	} catch {
		toast("The page couldn't be saved. Try again.");
	}
}

function printPage() {
	try { activeTab.iframe.contentWindow.print(); } catch { toast("This page can't be printed."); }
}

const SOURCE_SHOWN = 1500000; // characters; more would freeze the page
let sourceOf = ""; // the address

async function showSource(tab, address) {
	sourceOf = address;
	$("source-title").textContent = `Source of ${address}`;
	$("source-text").replaceChildren();
	$("source-note").textContent = "Loading…";
	openPage("source");
	try {
		const { text, isPage, type } = await fetchOriginal(tab, address);
		if (sourceOf !== address) return; // they opened another one meanwhile
		if (!isPage && !/text|json|xml|javascript/i.test(type)) return void ($("source-note").textContent = "This isn't a text page, so there's no source to show.");
		const all = text();
		$("source-text").replaceChildren(...all.slice(0, SOURCE_SHOWN).split(/\r\n|\r|\n/).map((line) => make("div", {}, line)));
		$("source-note").textContent = all.length > SOURCE_SHOWN ? "This page is very long, so only the first part is shown. Save it to see all of it." : "";
	} catch {
		if (sourceOf === address) $("source-note").textContent = "The source couldn't be loaded. Try again.";
	}
}

// ---------------------------------------------------------------------------
// Translating, by Google. It fetches the page itself, so it sees the address, and pages
// that need a login don't work.
// ---------------------------------------------------------------------------
const TRANSLATED = ".translate.goog";
const isTranslated = (address) => isWebAddress(address) && new URL(address).hostname.endsWith(TRANSLATED);

// "my--site-example-com.translate.goog" is my-site.example.com.
function originalAddress(address) {
	const url = new URL(address);
	url.hostname = url.hostname.slice(0, -TRANSLATED.length).replace(/--|-/g, (dashes) => dashes === "--" ? "-" : ".");
	if (url.searchParams.get("_x_tr_sch") === "http") url.protocol = "http:";
	for (const name of [...url.searchParams.keys()]) if (name.startsWith("_x_tr_")) url.searchParams.delete(name);
	return url.href;
}
function translatePage() {
	const address = siteOf(activeTab);
	navigate(isTranslated(address) ? originalAddress(address) : `https://translate.google.com/translate?sl=auto&tl=en&u=${encodeURIComponent(address)}`);
}

// ---------------------------------------------------------------------------
// QR code
// ---------------------------------------------------------------------------
function showQr(address = siteOf(activeTab)) {
	if (!drawQr($("qr-code"), address)) return toast("This address is too long for a QR code.");
	$("qr-address").textContent = address;
	$("qr-dialog").showModal();
}
$("qr-save").addEventListener("click", () => $("qr-code").toBlob((picture) => saveFile(`qr-${hostOf($("qr-address").textContent)}.png`, picture, "QR code")));
