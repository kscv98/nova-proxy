// Nova Proxy - suggestions under the search box and the address bar
//
// Clicking an empty box shows the person's most frequent searches; typing finds
// searches and sites that match. All of it comes from the history on this computer,
// so nothing typed is sent anywhere, and deleting the history deletes these too.

"use strict";

const TOP_SEARCHES = 6;
const SUGGESTED_SEARCHES = 4;
const SUGGESTED_SITES = 4;
const CLOCK = "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z";
const STAR = "M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.700l5.900-.800z";
const GLOBE = "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18";

// What was searched for, if this is a search engine's results page.
function searchIn(url) {
	const { hostname, pathname, searchParams } = new URL(url);
	if (!/(^|\.)(duckduckgo|google|bing|yahoo|ecosia|startpage)\.[a-z.]{2,6}$|^search\.brave\.com$/.test(hostname)) return "";
	if (!/^\/(search.*|html\/?|images\/search)?$/.test(pathname)) return "";
	return (searchParams.get("q") ?? searchParams.get("p") ?? "").trim().slice(0, 100);
}

// Every search, the most frequent first.
function pastSearches() {
	const counts = new Map();
	let previous = "";
	for (const { url, at } of readHistory().reverse()) {
		const text = searchIn(url), key = text.toLowerCase();
		// Search engines often change their own address right after loading.
		if (text && key !== previous) counts.set(key, { text, at, count: (counts.get(key)?.count ?? 0) + 1 });
		previous = key;
	}
	return [...counts.values()].sort((a, b) => b.count - a.count || b.at - a.at);
}

const forgetVisits = (gone) => save(HISTORY_KEY, readHistory().filter((visit) => !gone(visit.url)));

function findSuggestions(typed) {
	const wanted = typed.trim().toLowerCase();
	const searches = pastSearches().filter(({ text }) => text.toLowerCase().includes(wanted) && text.toLowerCase() !== wanted);
	if (wanted) searches.sort((a, b) => b.text.toLowerCase().startsWith(wanted) - a.text.toLowerCase().startsWith(wanted));
	const found = searches.slice(0, wanted ? SUGGESTED_SEARCHES : TOP_SEARCHES).map(({ text }) => ({
		icon: CLOCK, text, open: () => navigate(SEARCH_URL.replace("%s", encodeURIComponent(text))),
		forget: () => forgetVisits((url) => searchIn(url).toLowerCase() === text.toLowerCase()),
	}));
	if (!wanted) return found;
	const seen = new Set();
	for (const [icon, list] of [[STAR, readBookmarks()], [GLOBE, readHistory()]]) {
		for (const { url, title } of list) {
			if (seen.size >= SUGGESTED_SITES) break;
			if (seen.has(url) || searchIn(url) || !`${title} ${hostOf(url)}`.toLowerCase().includes(wanted)) continue;
			seen.add(url);
			found.push({ icon, text: title || hostOf(url), hint: hostOf(url), open: () => navigate(url),
				forget: icon === GLOBE ? () => forgetVisits((other) => other === url) : null });
		}
	}
	return found;
}

let suggestions = [];
let suggestFor = null; // the box they belong to
let picked = -1; // chosen with the arrow keys

function closeSuggestions() {
	$("suggest").hidden = true;
	suggestFor?.setAttribute("aria-expanded", "false");
	suggestFor?.removeAttribute("aria-activedescendant");
	suggestFor = null;
	picked = -1;
}

function openSuggestions(input) {
	if (!readSettings().searches) return;
	// The address of the open site isn't something they typed.
	const typed = input === $("bar-input") && activeTab && input.value === shownAddress(activeTab) ? "" : input.value;
	suggestions = findSuggestions(typed);
	if (!suggestions.length) return closeSuggestions();
	if (suggestFor !== input) closeSuggestions();
	suggestFor = input;
	picked = -1;
	const { left, bottom, width } = input.getBoundingClientRect();
	Object.assign($("suggest").style, { left: left + "px", top: bottom + 6 + "px", width: width + "px" });
	$("suggest").hidden = false;
	input.setAttribute("aria-expanded", "true");
	input.removeAttribute("aria-activedescendant");
	$("suggest").replaceChildren(...suggestions.map((item, i) => {
		const open = make("button", { type: "button", tabIndex: -1, className: "suggest-open", id: `suggest-${i}` },
			drawIcon(item.icon), make("span", { className: "suggest-text" }, item.text), make("span", { className: "suggest-hint" }, item.hint ?? ""));
		open.setAttribute("role", "option");
		open.addEventListener("click", () => choose(item));
		const row = make("div", { className: "suggest-row" }, open);
		if (item.forget) {
			const forget = make("button", { type: "button", tabIndex: -1, className: "suggest-forget", title: "Delete from history", ariaLabel: `Delete ${item.text} from history` }, "×");
			forget.addEventListener("click", () => { item.forget(); openSuggestions(input); });
			row.append(forget);
		}
		return row;
	}));
}

function choose(item) {
	const input = suggestFor;
	closeSuggestions();
	input.blur();
	if (input === $("home-input")) input.value = "";
	item.open();
}

$("suggest").addEventListener("pointerdown", (e) => e.preventDefault()); // or the box would lose focus first
$("suggest").addEventListener("mousedown", (e) => e.preventDefault());
for (const input of [$("home-input"), $("bar-input")]) {
	for (const [name, value] of [["role", "combobox"], ["aria-autocomplete", "list"], ["aria-controls", "suggest"], ["aria-expanded", "false"]]) input.setAttribute(name, value);
	// Not on focus: a new tab puts the cursor in the box by itself.
	input.addEventListener("click", () => openSuggestions(input));
	input.addEventListener("input", () => openSuggestions(input));
	input.addEventListener("blur", closeSuggestions);
	input.form.addEventListener("submit", closeSuggestions);
	input.addEventListener("keydown", (e) => {
		if (e.isComposing) return;
		const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (step) {
			e.preventDefault();
			if (suggestFor !== input) return openSuggestions(input);
			const count = suggestions.length + 1; // one more, for what they typed
			picked = (picked + 1 + step + count) % count - 1;
			$("suggest").querySelectorAll(".suggest-row").forEach((row, i) => row.classList.toggle("picked", i === picked));
			if (picked < 0) input.removeAttribute("aria-activedescendant");
			else input.setAttribute("aria-activedescendant", `suggest-${picked}`);
		} else if (suggestFor === input && e.key === "Escape") {
			e.preventDefault();
			closeSuggestions();
		} else if (suggestFor === input && e.key === "Enter" && picked >= 0) {
			e.preventDefault();
			choose(suggestions[picked]);
		}
	});
}
addEventListener("resize", closeSuggestions);
