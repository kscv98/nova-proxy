// Nova Proxy - using another Wisp server
//
// Sites reach the internet through a Wisp server, normally Nova's own. Anyone can
// point their browser at another one instead. HTTPS sites stay encrypted all the way,
// but that server sees which sites are opened and this computer's address, as Nova's
// server otherwise does. The choice is kept in this browser and is left out of exports,
// so a file from someone else can't change where the traffic goes.

"use strict";

const WISP_KEY = "nova:wisp";
const WISP_TEST_MS = 12000;
const WISP_TEST_SITE = "https://example.com/";

const novaWisp = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

// Gives a full address, or throws a message for the person.
function wispAddress(typed) {
	let url;
	try { url = new URL(/^[a-z]+:\/\//i.test(typed) ? typed : "wss://" + typed); } catch { throw new Error("That isn't an address. It looks like wss://example.com/wisp/"); }
	if (url.protocol === "https:") url.protocol = "wss:";
	if (url.protocol === "http:") url.protocol = "ws:";
	if (!/^wss?:$/.test(url.protocol)) throw new Error("A Wisp address starts with wss://");
	if (url.username || url.password) throw new Error("Browsers can't use a name and password in a Wisp address.");
	const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
	if (url.protocol === "ws:" && location.protocol === "https:" && !here) throw new Error("Browsers only allow encrypted servers here. Use an address that starts with wss://");
	url.hash = "";
	if (!url.pathname.endsWith("/")) url.pathname += "/"; // Wisp needs it
	return url.href;
}

function customWisp() {
	const saved = readSaved(WISP_KEY, "");
	try { return typeof saved === "string" && saved ? wispAddress(saved) : ""; } catch { return ""; }
}
const wispUrl = () => customWisp() || novaWisp();

// Drops the connection; the next request opens one to the chosen server.
function reconnectWisp() {
	if (!proxyTransport) return;
	proxyTransport.drop(proxyTransport.current);
	proxySockets.closeOpenedBefore(performance.now());
	showDataLeft();
}

// Opens a real site through it, which is the only proof that it works.
async function testWisp(address) {
	const startedAt = performance.now();
	let timer;
	try {
		const transport = new EpoxyTransport.default({ wisp: address });
		const late = new Promise((_, reject) => { timer = setTimeout(reject, WISP_TEST_MS, new Error("timeout")); });
		const response = await Promise.race([transport.init().then(() => transport.request(new URL(WISP_TEST_SITE), "GET", null, [], undefined)), late]);
		response.body?.cancel?.().catch(() => {});
		return true;
	} catch (error) {
		console.warn("Wisp server test failed:", error);
		return false;
	} finally {
		clearTimeout(timer);
		proxySockets?.closeOpenedAfter(startedAt);
	}
}

function renderWisp() {
	const custom = customWisp();
	if (document.activeElement !== $("wisp-input")) $("wisp-input").value = custom;
	$("wisp-reset").hidden = !custom;
	$("wisp-now").textContent = custom ? `Sites load through ${new URL(custom).host}.` : "Sites load through Nova's own server.";
}

function useWisp(address) {
	if (address) { if (!save(WISP_KEY, address)) return void ($("wisp-message").textContent = "This browser's storage is full, so that wasn't saved."); }
	else localStorage.removeItem(WISP_KEY);
	$("wisp-message").textContent = address ? "It works, and Nova is using it now." : "Back to Nova's own server.";
	$("wisp-input").value = address;
	renderWisp();
	reconnectWisp();
}

$("wisp-form").addEventListener("submit", async (e) => {
	e.preventDefault();
	const typed = $("wisp-input").value.trim();
	if (!typed) return useWisp("");
	let address;
	try { address = wispAddress(typed); } catch (error) { return void ($("wisp-message").textContent = error.message); }
	if (address === novaWisp()) return useWisp("");
	$("wisp-save").disabled = true;
	$("wisp-message").textContent = "Trying it…";
	const works = await testWisp(address);
	$("wisp-save").disabled = false;
	if (works) useWisp(address);
	else $("wisp-message").textContent = "No site would load through that server, so nothing changed. Check the address, and that the server allows other websites to use it.";
});
$("wisp-reset").addEventListener("click", () => { useWisp(""); $("wisp-input").focus(); });

// Another window changed it.
addEventListener("storage", (e) => {
	if (e.key !== WISP_KEY) return;
	reconnectWisp();
	renderWisp();
});
