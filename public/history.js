// Nova Proxy - history
//
// The sites someone opened, kept in this browser's localStorage. It is never sent
// to Nova, so the owner can't see it, and it doesn't follow a key to another computer.

"use strict";

const HISTORY_KEY = "nova:history";
const MAX_VISITS = 1000;
const VISITS_SHOWN = 100; // at a time

const readHistory = () => {
	const list = readSaved(HISTORY_KEY, []);
	return Array.isArray(list) ? list.filter((visit) => isWebAddress(visit?.url) && Number.isFinite(visit.at)) : [];
};

// Called when a page has loaded, and every 2 seconds in case the site changed its
// address or title without loading a new page, as video sites do.
function recordVisit(tab) {
	if (tab.home || tab.asleep || tab.loading || !readSettings().history) return;
	const { address: url, title } = tab;
	if (tab.visited?.url === url && tab.visited.title === title) return;
	if (!isWebAddress(url) || url.length > 2000) return;
	const list = readHistory();
	const same = tab.visited?.url === url && list.find((visit) => visit.at === tab.visited.at && visit.url === url);
	const at = same ? same.at : Date.now();
	if (same) same.title = title.slice(0, 200);
	else if (tab.visited?.url === url) return; // they deleted it while the page was open
	else list.unshift({ url, title: title.slice(0, 200), at });
	tab.visited = { url, title, at };
	list.length = Math.min(list.length, MAX_VISITS);
	// Storage is shared with the sites. If it's full, let go of the oldest half.
	if (!save(HISTORY_KEY, list)) save(HISTORY_KEY, list.slice(0, Math.ceil(list.length / 2)));
	if (pageOpen("history")) renderHistory();
}

let visitsShown = VISITS_SHOWN;

function dayName(at) {
	const day = new Date(at).toDateString();
	const yesterday = new Date();
	yesterday.setDate(yesterday.getDate() - 1);
	if (day === new Date().toDateString()) return "Today";
	if (day === yesterday.toDateString()) return "Yesterday";
	return new Date(at).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
}

function visitRow({ url, title, at }) {
	const host = new URL(url).hostname.replace(/^www\./, "");
	const open = make("button", { type: "button", className: "visit-open", title: url },
		make("span", { className: "visit-time" }, new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })),
		make("span", { className: "visit-title" }, title || host),
		make("span", { className: "visit-host" }, host));
	const go = (newTab) => {
		if (newTab && tabsAllowed) openTab(url, { after: activeTab, background: true });
		else navigate(url);
	};
	open.addEventListener("click", (e) => go(e.ctrlKey || e.metaKey));
	open.addEventListener("auxclick", (e) => { if (e.button === 1) go(true); });
	const remove = make("button", { type: "button", className: "visit-remove", title: "Remove", ariaLabel: `Remove ${title || host} from history` }, "×");
	remove.addEventListener("click", () => {
		save(HISTORY_KEY, readHistory().filter((visit) => visit.at !== at || visit.url !== url));
		renderHistory();
	});
	return make("div", { className: "visit" }, open, remove);
}

function renderHistory() {
	const words = $("history-search").value.trim().toLowerCase();
	const all = readHistory();
	const found = words ? all.filter(({ url, title }) => `${title} ${url}`.toLowerCase().includes(words)) : all;
	const rows = [];
	let day = "";
	for (const visit of found.slice(0, visitsShown)) {
		if (dayName(visit.at) !== day) rows.push(make("h3", {}, day = dayName(visit.at)));
		rows.push(visitRow(visit));
	}
	if (!found.length) {
		rows.push(make("p", { className: "hint" }, words ? "Nothing found."
			: readSettings().history ? "Nothing here yet. Sites you open will show up here." : "History is off. You can turn it on in Settings."));
	}
	if (found.length > visitsShown) {
		const more = make("button", { type: "button", className: "btn ghost" }, "Show more");
		more.addEventListener("click", () => { visitsShown += VISITS_SHOWN; renderHistory(); });
		rows.push(more);
	}
	$("history-list").replaceChildren(...rows);
	$("history-clear").hidden = !all.length;
}

$("history-search").addEventListener("input", () => { visitsShown = VISITS_SHOWN; renderHistory(); });
$("history-clear").addEventListener("click", () => {
	if (!confirm("Delete all your Nova history from this computer? This can't be undone.")) return;
	localStorage.removeItem(HISTORY_KEY);
	renderHistory();
});
addEventListener("storage", (e) => { if (e.key === HISTORY_KEY && pageOpen("history")) renderHistory(); });
