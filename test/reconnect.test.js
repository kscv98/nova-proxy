import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// reconnect.js is a plain browser script, so load it the way a page would.
const source = readFileSync(new URL("../public/reconnect.js", import.meta.url), "utf8");
const ReconnectingTransport = new Function(`${source}; return ReconnectingTransport;`)();

const UNSENT = "Error: hyper_util::client::legacy::Error(Connect, Wisp(MuxTaskEnded))";
const MID_REQUEST = "Error: hyper_util::client::legacy::Error(SendRequest, WispCloseReason(Unknown, eof))";
const SITE_FAILED = "Error: hyper_util::client::legacy::Error(Connect, Io(tls handshake eof))";

// Each connection fails with the next listed error, or works if it is null.
function setup(...errors) {
	const stats = { connections: 0, requests: 0 };
	const transport = new ReconnectingTransport(() => {
		const error = errors[stats.connections++];
		return {
			init: async () => {},
			request: async () => { stats.requests++; if (error) throw error; return { status: 200 }; },
			connect: (...args) => { if (error) args[6](error); return [() => {}, () => {}]; },
		};
	}, { retryDelays: [1, 1, 1] });
	const send = (method, body = null) => transport.request(new URL("https://example.com"), method, body, [], undefined);
	return { transport, stats, send };
}

test("a dropped connection is replaced and the request retried", async () => {
	const { stats, send } = setup(UNSENT, null);
	assert.equal((await send("GET")).status, 200);
	assert.equal((await send("GET")).status, 200);
	assert.equal(stats.connections, 2);
});

test("a POST is repeated only if it was never sent", async () => {
	assert.equal((await setup(UNSENT, null).send("POST", "x")).status, 200);
	const sent = setup(MID_REQUEST, null);
	await assert.rejects(sent.send("POST", "x"), /Lost the connection/);
	assert.equal(sent.stats.requests, 1);
	assert.equal((await sent.send("GET")).status, 200); // ...but the next request works
});

test("a streamed body is never repeated", async () => {
	const { stats, send } = setup(UNSENT, null);
	await assert.rejects(send("POST", new ReadableStream()), /Lost the connection/);
	assert.equal(stats.requests, 1);
});

test("one broken or blocked site doesn't reset the connection", async () => {
	const { stats, send } = setup(SITE_FAILED);
	await assert.rejects(send("GET"), (err) => err === SITE_FAILED);
	assert.equal(stats.connections, 1);
});

test("gives up after the last retry", async () => {
	const { stats, send } = setup(UNSENT, UNSENT, UNSENT, UNSENT, UNSENT);
	await assert.rejects(send("GET"), /Lost the connection/);
	assert.equal(stats.requests, 4);
});

test("requests failing together share one new connection", async () => {
	const { stats, send } = setup(UNSENT, null);
	const results = await Promise.all([send("GET"), send("GET"), send("GET")]);
	assert.ok(results.every((r) => r.status === 200));
	assert.equal(stats.connections, 2);
});

test("a site's failed WebSocket also clears the dead connection", async () => {
	const { transport, stats, send } = setup(UNSENT, null);
	await new Promise((resolve) => transport.connect(new URL("wss://example.com"), [], [], () => {}, () => {}, () => {}, resolve));
	assert.equal((await send("GET")).status, 200);
	assert.equal(stats.connections, 2);
});

// Each connection never answers ("silent"), refuses to open ("refused") or works.
function setupSilent(kinds, heard = false) {
	const stats = { connections: 0, requests: 0, closedOld: 0, closedSpare: 0 };
	const sockets = {
		heardSince: () => heard,
		closeOpenedBefore: () => stats.closedOld++,
		closeOpenedAfter: () => stats.closedSpare++,
	};
	const transport = new ReconnectingTransport(() => {
		const number = stats.connections++;
		const kind = kinds[number];
		return {
			init: async () => {},
			request: async () => {
				stats.requests++;
				if (kind === "silent") return new Promise(() => {});
				if (kind === "refused") throw "Error: WebSocketConnectFailed";
				if (kind === "slow") await new Promise((resolve) => setTimeout(resolve, 45));
				return { status: 200, number };
			},
		};
	}, { retryDelays: [1, 1, 1], silentMs: 10, sockets });
	return { stats, send: (method) => transport.request(new URL("https://example.com"), method, null, [], undefined) };
}
const stillWaiting = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 60, "waiting"))]);

test("a silent connection is replaced, and later requests use the new one", async () => {
	const { stats, send } = setupSilent(["silent", "works"]);
	const results = await Promise.all([send("GET"), send("GET")]);
	assert.deepEqual(results.map((r) => r.number), [1, 1]);
	assert.equal((await send("GET")).number, 1);
	assert.deepEqual([stats.connections, stats.closedOld, stats.closedSpare], [2, 1, 0]);
});

test("a slow site on a live connection is left alone", async () => {
	const { stats, send } = setupSilent(["slow"], true);
	assert.equal((await send("GET")).number, 0);
	assert.deepEqual([stats.connections, stats.requests], [1, 1]);
});

test("a slow answer still counts, and the spare connection is closed", async () => {
	const { stats, send } = setupSilent(["slow", "refused", "refused", "refused", "refused"]);
	assert.equal((await send("GET")).number, 0);
	assert.ok(stats.closedSpare > 0);
	assert.equal(stats.closedOld, 0);
});

test("after being offline, a waiting request gets through by itself", async () => {
	const { send } = setupSilent(["silent", "refused", "works"]);
	assert.equal((await send("GET")).number, 2);
});

test("a POST is never sent twice because of silence", async () => {
	const { stats, send } = setupSilent(["silent", "works"]);
	assert.equal(await stillWaiting(send("POST")), "waiting");
	assert.equal(stats.requests, 1);
});

// A site that sends an almost empty page until it gets the client hints it wants.
function setupHints({ dest = "document", wants = "Sec-CH-Prefers-Color-Scheme, Sec-CH-Viewport-Width, Sec-CH-UA-Model", retryFails = false } = {}) {
	globalThis.matchMedia = (query) => ({ matches: query === "(prefers-color-scheme: dark)" });
	const requests = [];
	const transport = new ReconnectingTransport(() => ({
		init: async () => {},
		request: async (url, method, body, headers) => {
			requests.push(Object.fromEntries(headers));
			if (retryFails && requests.length > 1) throw SITE_FAILED;
			return { status: 200, number: requests.length, headers: [["Critical-CH", wants], ["set-cookie", `n=${requests.length}`]] };
		},
	}), { viewport: () => ({ width: 1200.4, height: 700 }) });
	const send = (method = "GET") => transport.request(new URL("https://example.com"), method, null, [["sec-fetch-dest", dest]], undefined);
	return { requests, send };
}

test("a page that asks for client hints is asked for once more, with them", async () => {
	const { requests, send } = setupHints();
	const response = await send();
	assert.equal(response.number, 2);
	assert.equal(requests.length, 2); // it still asks for more, but we stop here
	assert.deepEqual(requests[1], {
		"sec-fetch-dest": "document",
		"sec-ch-prefers-color-scheme": '"dark"',
		"sec-ch-viewport-width": "1200",
	}); // and nothing about the device's model
	assert.deepEqual(response.headers.filter(([name]) => name === "set-cookie").map(([, value]) => value), ["n=1", "n=2"]);
});

test("client hints never repeat a POST, a file, or a request we can't answer", async () => {
	const post = setupHints();
	await post.send("POST");
	const image = setupHints({ dest: "image" });
	await image.send();
	const unknown = setupHints({ wants: "Sec-CH-UA-Model, constructor" });
	await unknown.send();
	assert.deepEqual([post, image, unknown].map(({ requests }) => requests.length), [1, 1, 1]);
});

test("if asking again fails, the first answer is used", async () => {
	assert.equal((await setupHints({ retryFails: true }).send()).number, 1);
});
