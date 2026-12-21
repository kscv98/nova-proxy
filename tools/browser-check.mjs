// Nova Proxy - the browser half of the self-check (tools/check.mjs).
//
// Opens the private test copy of Nova in a real Chrome, with a temporary
// profile, loads a few sites through it and logs both ends of the connection.

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BROWSERS = [
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
	"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
	"C:/Program Files/Google/Chrome/Application/chrome.exe",
	"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
];
const SITES = ["https://example.com", "http://example.com", "https://www.wikipedia.org"];

const say = (...args) => console.log(...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (text) => String(text).split("\n")[0].slice(0, 260);

function logEvent({ method, params: p }, state) {
	if (method === "Runtime.consoleAPICalled" && p.type === "error") say("  chrome error:", firstLine(p.args.map((a) => a.value ?? a.description).join(" ")));
	if (method === "Runtime.exceptionThrown") say("  chrome exception:", firstLine(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
	if (method === "Network.webSocketCreated") { state.frames = 0; say("  chrome connection created"); }
	if (method === "Network.webSocketHandshakeResponseReceived") say("  chrome handshake", p.response.status);
	if (method === "Network.webSocketFrameError") say("  chrome connection error:", p.errorMessage);
	if (method === "Network.webSocketClosed") say("  chrome connection closed");
	if (/webSocketFrame(Sent|Received)$/.test(method) && ++state.frames <= 8) {
		const data = Buffer.from(p.response.payloadData, p.response.opcode === 1 ? "utf8" : "base64");
		say("  chrome", method.endsWith("Sent") ? "sent" : "got", `${data.length}B`, data.subarray(0, 12).toString("hex"));
	}
}

export async function browserCheck({ base, port, code }) {
	const executable = BROWSERS.find(existsSync);
	if (!executable) return say("No Chrome, Edge or Brave found, skipped.");

	const env = { ...process.env, PORT: port, HOST: "127.0.0.1", ACCESS_CODES: `check:${code}`, OPEN_ACCESS: "false" };
	const nova = spawn(process.execPath, ["--import", new URL("./spy.mjs", import.meta.url).href, "server.js"], { env });
	const print = (data) => process.stdout.write(String(data).replaceAll(code, "***"));
	nova.stdout.on("data", print);
	nova.stderr.on("data", print);

	const profile = mkdtempSync(join(tmpdir(), "nova-check-"));
	const chrome = spawn(executable, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
	try {
		// Chrome prints the address of its control socket as it starts.
		const address = await new Promise((resolve, reject) => {
			let output = "";
			chrome.on("error", reject);
			chrome.stderr.on("data", (data) => {
				const match = (output += data).match(/ws:\/\/\S+/);
				if (match) resolve(match[0]);
			});
			setTimeout(() => reject(new Error("the browser didn't start")), 30000);
		});
		const control = new WebSocket(address);
		await new Promise((resolve, reject) => { control.onopen = resolve; control.onerror = reject; });

		let id = 0;
		const waiting = new Map();
		const state = { frames: 0 };
		const send = (method, params = {}, sessionId) => new Promise((resolve) => {
			waiting.set(++id, resolve);
			control.send(JSON.stringify({ id, method, params, sessionId }));
		});
		control.onmessage = ({ data }) => {
			const message = JSON.parse(data);
			if (message.id) waiting.get(message.id)?.(message);
			else logEvent(message, state);
		};

		say((await send("Browser.getVersion")).result.product);
		const { targetId } = (await send("Target.createTarget", { url: "about:blank" })).result;
		const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })).result;
		for (const domain of ["Runtime", "Network", "Page"]) await send(`${domain}.enable`, {}, sessionId);
		const run = async (expression) =>
			(await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId)).result?.result?.value;

		await send("Page.navigate", { url: base }, sessionId);
		await sleep(5000);
		await run(`document.getElementById("terms-checkbox").click(); document.getElementById("terms-accept").click()`);
		await sleep(1500);
		await run(`document.getElementById("access-code").value = "${code}"; document.getElementById("access-form").requestSubmit()`);
		await sleep(6000);
		say("start message:", JSON.stringify(await run(`document.getElementById("status").textContent`)));

		for (const site of SITES) {
			say(`> ${site}`);
			await run(`navigate("${site}")`);
			await sleep(9000);
			say("  PAGE:", JSON.stringify(await run(`(() => { const d = document.querySelector("#frames iframe:not([hidden])")?.contentDocument; return [d?.title, d?.body?.innerText.slice(0, 120)]; })()`)));
		}
	} finally {
		chrome.kill();
		nova.kill();
		await sleep(1500);
		try { rmSync(profile, { recursive: true, force: true }); } catch {}
	}
}
