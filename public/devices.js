// Nova Proxy - sending a page to another device with the same key
//
// The page waits on Nova's server until the other device asks, which it does twice a
// minute while Nova is open there. See devices.js on the server.

"use strict";

const DEVICE_KEY = "nova:device";
const CHECK_IN_MS = 30000;
let hasDevices = false; // only with a key; the free version has no accounts
let otherDevices = [];
const arrived = []; // pages waiting for an answer

function deviceId() {
	let id = readSaved(DEVICE_KEY, "");
	if (/^[0-9a-f]{32}$/.test(id)) return id;
	id = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	save(DEVICE_KEY, id);
	return id;
}

function deviceName() {
	const agent = navigator.userAgent;
	const find = (list) => list.find(([pattern]) => pattern.test(agent))?.[1];
	const browser = find([[/Edg/, "Edge"], [/OPR/, "Opera"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]) ?? "Browser";
	const system = find([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/CrOS/, "Chromebook"], [/Windows/, "Windows"], [/Mac/, "Mac"], [/Linux/, "Linux"]]);
	return system ? `${browser} on ${system}` : browser;
}

const askDevices = (path, body) => fetch(`/api/devices${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function checkIn() {
	if (!hasDevices || document.hidden) return;
	try {
		const res = await askDevices("", { id: deviceId(), name: deviceName() });
		if (!res.ok) return;
		const { devices, waiting } = await res.json();
		otherDevices = devices;
		arrived.push(...waiting.filter(({ url }) => isWebAddress(url)));
		showArrived();
	} catch {
		// Offline for a moment; the next one will catch up.
	}
}
setInterval(checkIn, CHECK_IN_MS);
document.addEventListener("visibilitychange", checkIn);

function showArrived() {
	const [page] = arrived;
	$("arrived").hidden = !page;
	if (!page) return;
	$("arrived-from").textContent = `Sent from ${page.from}`;
	$("arrived-title").textContent = page.title || hostOf(page.url);
	$("arrived-host").textContent = hostOf(page.url);
}
$("arrived-open").addEventListener("click", () => {
	const { url } = arrived[0];
	if (tabsAllowed && !(activeTab.home && !activeTab.page)) { if (!openTab(url)) return; } // it says there are too many
	else navigate(url);
	arrived.shift();
	showArrived();
});
$("arrived-close").addEventListener("click", () => { arrived.shift(); showArrived(); });

function lastSeen(at) {
	const minutes = Math.floor((Date.now() - at) / 60000);
	return minutes < 2 ? "open now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} d ago`;
}

function openDeviceMenu(x, y) {
	const page = { url: siteOf(activeTab), title: tabLabel(activeTab) };
	openMenu(x, y, otherDevices.length
		? otherDevices.map(({ id, name, seen }) => ({ label: name, hint: lastSeen(seen), action: () => sendTo(id, name, page) }))
		: [make("p", { className: "menu-note" }, "No other devices yet. Open Nova on your phone or another computer and log in with the same key.")], "page-menu");
}

async function sendTo(to, name, page) {
	try {
		const res = await askDevices("/send", { from: deviceId(), to, ...page });
		toast(res.ok ? `Sent. It shows up on ${name} while Nova is open there.`
			: res.status === 429 ? "That device already has 10 pages waiting." : res.status === 400 ? "This address is too long to send." : "That device isn't there anymore.");
	} catch {
		toast("Couldn't reach Nova, so nothing was sent.");
	}
}
