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
	}, [1, 1, 1]);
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
