// Nova Proxy - reader mode
//
// Picks the article out of a page and shows only that. Everything is rebuilt from a
// short list of allowed elements, so none of the site's code or styles come along.

"use strict";

const READER_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "CODE", "EM", "I", "STRONG", "B", "SUB", "SUP", "BR", "HR", "FIGURE", "FIGCAPTION", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "DL", "DT", "DD"]);
const READER_SKIP = "script,style,noscript,template,nav,aside,footer,form,button,input,select,textarea,iframe,svg,canvas,dialog,[hidden],[aria-hidden=true],[role=navigation],[role=complementary],[role=banner],[role=dialog]";
const READER_CLUTTER = /\b(comments?|share|sharing|social|related|promo|advert|ads?|sidebar|newsletter|subscribe|cookie|breadcrumbs?|mw-editsection|navbox|hatnote|toc|noprint)\b/i;

// How much running text something holds, not counting text that's all links.
function readingScore(node) {
	let score = 0;
	for (const p of node.querySelectorAll("p")) {
		const length = p.textContent.trim().length;
		if (length < 40) continue;
		const links = [...p.querySelectorAll("a")].reduce((sum, a) => sum + a.textContent.length, 0);
		score += Math.max(0, length - links * 1.5);
	}
	return score;
}

function findArticle(page) {
	const whole = readingScore(page.body);
	if (whole < 250) return null;
	// Go down as long as one part still holds nearly all of the text.
	let node = page.body;
	for (;;) {
		const next = [...node.children].find((child) => readingScore(child) > whole * 0.7);
		if (!next) return node;
		node = next;
	}
}

// Copies what's allowed. The site's own page answers with its real addresses, so
// links work as they are, and pictures are sent back through Nova.
function copyForReading(from, to, tab) {
	for (const node of from.childNodes) {
		if (node.nodeType === 3) { to.append(node.data); continue; }
		if (node.nodeType !== 1 || node.matches(READER_SKIP) || READER_CLUTTER.test(`${node.getAttribute("class") ?? ""} ${node.id}`)) continue;
		if (node.localName === "img") {
			const src = proxied(tab, node.currentSrc || node.getAttribute("src") || node.getAttribute("data-src") || "");
			if (src && !(node.naturalWidth && node.naturalWidth < 60)) to.append(make("img", { src, alt: node.getAttribute("alt") ?? "", loading: "lazy" }));
		} else if (node.localName === "a") {
			const href = node.getAttribute("href") ?? "";
			let url = "";
			try { url = new URL(href, tab.address).href; } catch {}
			const link = isWebAddress(url) ? make("a", { href: url }) : make("span");
			copyForReading(node, link, tab);
			to.append(link);
		} else if (READER_TAGS.has(node.tagName.toUpperCase())) {
			const copy = make(node.localName);
			copyForReading(node, copy, tab);
			if (copy.textContent.trim() || copy.querySelector("img") || /^(br|hr|td|th)$/.test(copy.localName)) to.append(copy);
		} else copyForReading(node, to, tab); // a plain wrapper: keep only what's inside
	}
}

function toggleReader() {
	if (activeTab.page === "reader") return closePage();
	if (activeTab.home) return toast("Open an article first, then turn on reader mode.");
	const tab = activeTab;
	let article = null;
	const text = make("div", { className: "reader-text" });
	try {
		const page = tab.iframe.contentDocument;
		article = findArticle(page);
		if (article) copyForReading(article, text, tab);
		const title = page.querySelector("h1")?.textContent.trim() || tabLabel(tab);
		if (text.querySelector("h1")?.textContent.trim() !== title) text.prepend(make("h1", {}, title));
	} catch {
		article = null;
	}
	if (!article) return toast("There's no article on this page to show.");
	const words = text.textContent.split(/\s+/).length;
	$("reader-info").textContent = `${new URL(tab.address).hostname.replace(/^www\./, "")} · ${Math.max(1, Math.round(words / 230))} min read`;
	$("reader-article").replaceChildren(text);
	openPage("reader", { over: true });
	$("page-reader").scrollTop = 0;
}

$("reader-article").addEventListener("click", (e) => {
	const link = e.target.closest("a");
	if (!link) return;
	e.preventDefault(); // or it would leave Nova
	if ((e.ctrlKey || e.metaKey) && tabsAllowed) openTab(link.href, { after: activeTab, background: true });
	else navigate(link.href);
});
$("reader-article").addEventListener("auxclick", (e) => {
	const link = e.target.closest("a");
	if (!link) return;
	e.preventDefault();
	if (e.button === 1 && tabsAllowed) openTab(link.href, { after: activeTab, background: true });
});
$("reader-close").addEventListener("click", () => closePage());

function sizeReader(step = 0) {
	const size = Math.min(28, Math.max(14, readSettings().readerSize + step));
	if (step) changeSettings({ readerSize: size });
	$("reader-article").style.fontSize = size + "px";
}
$("reader-smaller").addEventListener("click", () => sizeReader(-2));
$("reader-bigger").addEventListener("click", () => sizeReader(2));
sizeReader();
