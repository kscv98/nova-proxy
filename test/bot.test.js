import test from "node:test";
import assert from "node:assert/strict";
import { createMonitor, findQuickTunnel, MINUTE } from "../bot/monitor.js";
import { changeMessage, duration, percent, statusEmbed } from "../bot/format.js";

const HOUR = 60 * MINUTE;
const LOCAL = "http://127.0.0.1:8123";
const PUBLIC = "https://nova.example";

// A pretend network: `up` says which addresses answer like Nova does.
function network(up) {
	return async (url) => {
		const text = String(url);
		if (text.includes(":2024")) {
			if (up.cloudflared && text.includes(":20242")) return new Response(JSON.stringify({ hostname: "nova.example" }));
			throw new Error("nothing listening");
		}
		const target = text.startsWith(LOCAL) ? "local" : text.startsWith(PUBLIC) ? "public" : null;
		if (!up[target]) {
			if (target === "public" && up.errorPage) return new Response("<h1>Error 1033</h1>", { status: 530 });
			throw new Error("refused");
		}
		return new Response(JSON.stringify({ signedIn: false }));
	};
}

function setup(publicUrl = PUBLIC, up = { local: true, public: true }) {
	let time = Date.UTC(2026, 11, 19);
	const monitor = createMonitor({ localUrl: LOCAL, publicUrl, fetchFn: network(up), now: () => time });
	const minutes = async (n) => {
		const results = [];
		for (let i = 0; i < n; i++) { results.push(await monitor.check()); time += MINUTE; }
		return results;
	};
	return { monitor, up, minutes, skip: (ms) => (time += ms), now: () => time };
}

test("finds the quick tunnel's address from cloudflared", async () => {
	assert.equal(await findQuickTunnel(network({ cloudflared: true })), "https://nova.example");
	assert.equal(await findQuickTunnel(network({})), null);
});

test("tells apart Nova being off from the tunnel being down", async () => {
	const { monitor, up, minutes } = setup();
	await minutes(1);
	assert.equal(monitor.summary().state, "up");

	up.public = false;
	up.errorPage = true; // Cloudflare's error page must not count as Nova answering
	await minutes(2);
	assert.equal(monitor.summary().state, "tunnel");

	up.local = false;
	await minutes(2);
	assert.equal(monitor.summary().state, "down");
});

test("auto mode follows cloudflared, and none only checks this computer", async () => {
	const auto = setup("auto", { local: true, public: true, cloudflared: true });
	await auto.minutes(1);
	assert.equal(auto.monitor.summary().state, "up");
	auto.up.cloudflared = false; // the tunnel window was closed
	await auto.minutes(2);
	assert.equal(auto.monitor.summary().state, "tunnel");

	const none = setup("none", { local: true });
	await none.minutes(1);
	assert.equal(none.monitor.summary().state, "up");
});

test("one failed check is a hiccup, two in a row are an outage", async () => {
	const { monitor, up, minutes } = setup();
	await minutes(3);
	up.local = false;
	const [first, second] = await minutes(2);
	assert.equal(first.changed, false);
	assert.deepEqual(second, { changed: true, previous: "up", state: "down" });
	up.local = true;
	await minutes(1);
	up.local = false;
	await minutes(1);
	assert.equal(monitor.summary().state, "down"); // a single good answer doesn't flip it back either
});

test("uptime counts the time Nova was down, and ignores time the bot was off", async () => {
	const { monitor, up, minutes, skip } = setup();
	await minutes(91); // 90 minutes up
	up.local = false;
	await minutes(31); // the first failure is still counted as up, then 30 minutes down
	up.local = true;
	await minutes(2);
	const share = monitor.summary().uptime.day;
	assert.ok(share > 0.74 && share < 0.76, String(share));

	skip(5 * HOUR); // the bot wasn't running
	await minutes(1);
	assert.ok(Math.abs(monitor.summary().uptime.day - share) < 0.01);
	assert.equal(monitor.summary().since, monitor.timeline.at(-1).from); // "up since" restarts after a gap
});

test("the timeline carries on after the bot restarts", async () => {
	const first = setup();
	await first.minutes(10);
	let time = first.now();
	const again = createMonitor({ localUrl: LOCAL, publicUrl: PUBLIC, fetchFn: network(first.up), now: () => time, timeline: first.monitor.timeline });
	await again.check();
	assert.equal(again.summary().since, Date.UTC(2026, 11, 19));
});

test("numbers read well and never round up to a perfect score", () => {
	assert.equal(percent(0.99999), "99.99%");
	assert.equal(percent(1), "100%");
	assert.equal(percent(null), "no data yet");
	assert.equal(duration(30_000), "less than a minute");
	assert.equal(duration(125 * MINUTE), "2 h 5 min");
	assert.equal(duration(50 * HOUR), "2 d 2 h");
});

test("messages never contain the address", async () => {
	const { monitor, up, minutes, now } = setup("auto", { local: true, public: true, cloudflared: true });
	await minutes(5);
	up.public = false;
	await minutes(2);
	const text = JSON.stringify([statusEmbed(monitor.summary(), now()), changeMessage("up", now() - HOUR, now()), changeMessage("tunnel"), changeMessage("down")]);
	assert.ok(!text.includes("nova.example"));
	assert.match(changeMessage("up", now() - HOUR, now()), /after 1 h 0 min down/);
	assert.match(text, /Unreachable from the internet/);
});
