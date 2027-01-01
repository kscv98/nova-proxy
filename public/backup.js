// Nova Proxy - moving someone's data to another browser or computer
//
// Export saves a file on this computer; import reads one back. Nothing goes to Nova.
// The file never has the key or any site's logins in it. It could have been edited, so
// importing keeps only what Nova understands and rebuilds every entry.

"use strict";

const BACKUP_FORMAT = 1;
const MAX_BACKUP_BYTES = 12_000_000;
const listOf = (value) => Array.isArray(value) ? value : [];
const textOf = (value, most) => typeof value === "string" ? value.slice(0, most) : "";
const shortWebAddress = (url) => isWebAddress(url) && url.length <= 2000;

const cleanTabs = (list) => listOf(list).filter((tab) => shortWebAddress(tab?.address)).slice(0, 50)
	.map((tab) => ({ address: tab.address, title: textOf(tab.title, 200), ...(tab.muted === true && { muted: true }) }));

// name: what it's called, clean: keep what's valid, merge: add the file's to what's here.
// Without merge, the file's version is used.
const newestFirst = (most) => (mine, theirs, same) => {
	const seen = new Set(mine.map(same));
	return [...mine, ...theirs.filter((item) => !seen.has(same(item)))].sort((a, b) => b.at - a.at).slice(0, most);
};
const BACKUP_KINDS = {
	"nova:bookmarks": {
		name: (list) => count(list.length, "bookmark"),
		clean: (list) => listOf(list).filter((item) => shortWebAddress(item?.url)).slice(0, MAX_BOOKMARKS).map(({ url, title, icon, folder }) => ({
			url, title: textOf(title, 100), ...(textOf(folder, 30).trim() && { folder: textOf(folder, 30).trim() }), ...(typeof icon === "string" && icon.length < 40000 && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(icon) && { icon }),
		})),
		merge: (mine, theirs) => [...mine, ...theirs.filter(({ url }) => !mine.some((item) => item.url === url))].slice(0, MAX_BOOKMARKS),
	},
	"nova:history": {
		name: (list) => `${count(list.length, "page")} of history`,
		clean: (list) => listOf(list).filter((visit) => shortWebAddress(visit?.url) && Number.isFinite(visit.at)).slice(0, MAX_VISITS)
			.map(({ url, title, at }) => ({ url, title: textOf(title, 200), at })),
		merge: (mine, theirs) => newestFirst(MAX_VISITS)(mine, theirs, ({ url, at }) => `${at} ${url}`),
	},
	"nova:downloads": {
		name: (list) => `a list of ${count(list.length, "download")}`,
		clean: (list) => listOf(list).filter((item) => typeof item?.name === "string" && Number.isFinite(item.at)).slice(0, MAX_DOWNLOADS)
			.map(({ name, url, size, from, at }) => ({ name: name.slice(0, 200), url: shortWebAddress(url) ? url : "", size: Number.isFinite(size) ? size : null, from: textOf(from, 200), at })),
		merge: (mine, theirs) => newestFirst(MAX_DOWNLOADS)(mine, theirs, ({ name, at }) => `${at} ${name}`),
	},
	"nova:pins": {
		name: (list) => count(list.length, "pinned tab"),
		clean: cleanTabs,
		merge: (mine, theirs) => [...mine, ...theirs.filter(({ address }) => !mine.some((tab) => tab.address === address))],
	},
	"nova:groups": {
		name: (list) => count(list.length, "tab group"),
		clean: (list) => listOf(list).slice(0, 20).map((group) => ({
			name: textOf(group?.name, 24), color: GROUP_COLORS.includes(group?.color) ? group.color : GROUP_COLORS[0], collapsed: group?.collapsed === true, tabs: cleanTabs(group?.tabs),
		})).filter((group) => group.tabs.length),
		merge: (mine, theirs) => {
			const all = structuredClone(mine);
			for (const group of theirs) {
				const twin = all.find(({ name }) => name === group.name);
				if (twin) twin.tabs.push(...group.tabs.filter(({ address }) => !twin.tabs.some((tab) => tab.address === address)));
				else all.push(group);
			}
			return all;
		},
	},
	"nova:theme": { name: ({ image }) => image ? "colors and a background picture" : "colors", clean: (theme) => readTheme(theme) },
	"nova:profile": { name: () => "username and profile icon", clean: (profile) => readProfile(profile) },
	"nova:settings": { name: () => "settings and shortcuts", clean: (settings) => readSettings(settings) },
};
const count = (n, thing) => `${n} ${thing}${n === 1 ? "" : "s"}`;
const PRIVATE_KINDS = ["nova:history", "nova:downloads"];

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
function exportData() {
	const data = {};
	for (const [key, { clean }] of Object.entries(BACKUP_KINDS)) {
		const saved = readSaved(key, null);
		if (saved === null || (PRIVATE_KINDS.includes(key) && !$("export-history").checked)) continue;
		const value = clean(saved);
		if (!Array.isArray(value) || value.length) data[key] = value;
	}
	if (!Object.keys(data).length) return void ($("backup-message").textContent = "There's nothing to export yet.");
	const day = new Date().toLocaleDateString("sv"); // 2026-12-31, in their own time zone
	const file = new Blob([JSON.stringify({ app: "Nova", format: BACKUP_FORMAT, saved: new Date().toISOString(), data })], { type: "application/json" });
	const link = make("a", { href: URL.createObjectURL(file), download: `nova-backup-${day}.json` });
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 60000);
	$("backup-message").textContent = `Saved ${link.download} to your downloads.`;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------
let importing = null; // the cleaned data, while they decide

// Gives the cleaned data, or throws a message for the person.
function readBackup(text) {
	let file;
	try { file = JSON.parse(text); } catch { throw new Error("That file isn't a Nova export."); }
	if (file?.app !== "Nova" || !file.data || typeof file.data !== "object") throw new Error("That file isn't a Nova export.");
	if (!(file.format <= BACKUP_FORMAT)) throw new Error("That file is from a newer version of Nova. Update this Nova first.");
	const data = {};
	for (const [key, { clean }] of Object.entries(BACKUP_KINDS)) {
		if (!Object.hasOwn(file.data, key) || !file.data[key] || typeof file.data[key] !== "object") continue;
		const value = clean(file.data[key]);
		if (!Array.isArray(value) || value.length) data[key] = value;
	}
	if (!Object.keys(data).length) throw new Error("There's nothing in that file Nova can use.");
	return data;
}

const combine = (data, add) => Object.fromEntries(Object.entries(data).map(([key, value]) => {
	const { clean, merge } = BACKUP_KINDS[key];
	return [key, add && merge ? merge(clean(readSaved(key, [])), value) : value];
}));

async function chooseBackup(file) {
	if (!file) return;
	try {
		if (file.size > MAX_BACKUP_BYTES) throw new Error("That file is too big to be a Nova export.");
		importing = readBackup(await file.text());
	} catch (error) {
		return void ($("backup-message").textContent = error.message);
	}
	$("backup-message").textContent = "";
	$("import-list").replaceChildren(...Object.entries(importing).map(([key, value]) => make("li", {}, BACKUP_KINDS[key].name(value))));
	const all = combine(importing, true);
	const kept = (all["nova:pins"] ?? []).length + (all["nova:groups"] ?? []).reduce((sum, group) => sum + group.tabs.length, 0);
	$("import-tabs").hidden = kept < MAX_TABS;
	$("import-tabs").textContent = `Nova opens up to ${MAX_TABS} tabs, so some pinned or grouped tabs may not fit.`;
	$("import-error").textContent = "";
	$("import-dialog").showModal();
}

function importData(add) {
	const wanted = combine(importing, add);
	const before = Object.keys(wanted).map((key) => [key, localStorage.getItem(key)]);
	const restoring = pinsRestored;
	pinsRestored = false; // or drawing the tabs would save the old ones over these
	for (const [key, value] of Object.entries(wanted)) {
		if (save(key, value)) continue;
		// All or nothing: put everything back.
		for (const [old] of before) localStorage.removeItem(old);
		for (const [old, text] of before) if (text !== null) try { localStorage.setItem(old, text); } catch {}
		pinsRestored = restoring;
		return void ($("import-error").textContent = "This browser's storage is too full, so nothing was imported. Deleting your history or sites' data makes room.");
	}
	location.reload();
}

$("export-btn").addEventListener("click", exportData);
$("import-btn").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", (e) => {
	const [file] = e.target.files;
	chooseBackup(file).finally(() => { e.target.value = ""; }); // so the same file can be picked again
});
$("import-add").addEventListener("click", () => importData(true));
$("import-replace").addEventListener("click", () => importData(false));
