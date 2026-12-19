// Nova status bot - the monitor
//
// Every minute it asks Nova "are you there?" twice:
//   1. directly, on this computer  -> is Nova running?
//   2. through the public address  -> can people on the internet reach it?
// It keeps a timeline of the answers, which is where the uptime numbers come from.
// Nothing here knows about Discord, so it can be tested on its own.

export const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KEEP_MS = 30 * DAY;
const TIMEOUT_MS = 10 * 1000;

export const STATES = {
	up: { emoji: "🟢", label: "Online", color: 0x4ade80 },
	tunnel: { emoji: "🟠", label: "Unreachable from the internet", color: 0xfbbf24 },
	down: { emoji: "🔴", label: "Offline", color: 0xf87171 },
};

// cloudflared serves its quick tunnel's address on the first free port of these.
const CLOUDFLARED_PORTS = [20241, 20242, 20243, 20244, 20245];

export async function findQuickTunnel(fetchFn = fetch) {
	for (const port of CLOUDFLARED_PORTS) {
		try {
			const res = await fetchFn(`http://127.0.0.1:${port}/quicktunnel`, { signal: AbortSignal.timeout(2000) });
			const { hostname } = await res.json();
			if (hostname) return `https://${hostname}`;
		} catch {}
	}
	return null;
}

// publicUrl: an address, "auto" (ask cloudflared) or "none" (only check this computer).
export function createMonitor({ localUrl, publicUrl = "auto", timeline = [], fetchFn = fetch, now = Date.now, interval = MINUTE }) {
	// A gap longer than this means the bot wasn't running. We don't know what
	// happened then, so it counts neither for nor against the uptime.
	const GAP_MS = 3 * interval;

	async function ask(base) {
		const startedAt = performance.now();
		try {
			const res = await fetchFn(new URL("/api/session", base), { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
			const body = await res.json(); // a tunnel error page isn't JSON
			return { ok: res.ok && typeof body.signedIn === "boolean", ms: Math.round(performance.now() - startedAt) };
		} catch {
			return { ok: false, ms: null };
		}
	}

	async function probe() {
		const local = await ask(localUrl);
		if (!local.ok) return { state: "down", ms: null };
		if (publicUrl === "none") return { state: "up", ms: local.ms };
		const address = publicUrl === "auto" ? await findQuickTunnel(fetchFn) : publicUrl;
		if (!address) return { state: "tunnel", ms: null };
		const remote = await ask(address);
		return remote.ok ? { state: "up", ms: remote.ms } : { state: "tunnel", ms: null };
	}

	// Add one result to the timeline: [{ from, to, state }].
	function record(state, at) {
		const last = timeline.at(-1);
		const joined = last && at - last.to <= GAP_MS;
		if (joined && last.state === state) last.to = at;
		else timeline.push({ from: joined ? last.to : at, to: at, state });
		while (timeline.length && timeline[0].to < at - KEEP_MS) timeline.shift();
	}

	// One bad answer could be a hiccup, so a change only counts after two in a row.
	let confirmed = null;
	let candidate = null;
	let latest = null;

	async function check() {
		const result = await probe();
		const at = now();
		if (confirmed === null || result.state === confirmed) {
			candidate = null;
		} else if (candidate === result.state) {
			candidate = null;
		} else {
			candidate = result.state;
		}
		const previous = confirmed;
		if (candidate === null) confirmed = result.state;
		record(confirmed, at);
		latest = { ...result, at };
		return { changed: previous !== null && previous !== confirmed, previous, state: confirmed };
	}

	// Share of the known time in the last `windowMs` that Nova was reachable.
	function uptime(windowMs, at = now()) {
		let up = 0;
		let known = 0;
		for (const { from, to, state } of timeline) {
			const overlap = Math.min(to, at) - Math.max(from, at - windowMs);
			if (overlap <= 0) continue;
			known += overlap;
			if (state === "up") up += overlap;
		}
		return known ? up / known : null;
	}

	// When the current state began, as far as we know without a gap.
	function since() {
		let start = null;
		for (let i = timeline.length - 1; i >= 0; i--) {
			const segment = timeline[i];
			if (segment.state !== confirmed) break;
			start = segment.from;
			if (i > 0 && segment.from - timeline[i - 1].to > GAP_MS) break;
		}
		return start;
	}

	function summary() {
		return {
			state: confirmed,
			since: since(),
			ms: latest?.ms ?? null,
			checkedAt: latest?.at ?? null,
			trackingSince: timeline[0]?.from ?? null,
			uptime: { day: uptime(DAY), week: uptime(7 * DAY), month: uptime(30 * DAY) },
		};
	}

	return { check, summary, timeline };
}
