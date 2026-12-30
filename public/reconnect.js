// Nova Proxy - reconnecting transport
//
// All proxied traffic shares one Wisp WebSocket. When it drops (tunnel hiccup,
// the server restarts or sleeps), an Epoxy client never reconnects: every later
// request fails with "MuxTaskEnded" until the page is reloaded. This wrapper
// throws the dead client away, makes a new one and tries again.
//
// A connection can also die silently: after a Wi-Fi change or a laptop's sleep,
// messages vanish and no error ever comes. So when a page request hears nothing
// for a few seconds, the same request is also sent over a second connection. If
// that one answers first, it takes over and the silent one is closed.
//
// It also answers sites that ask for client hints, see CLIENT_HINTS below.

"use strict";

// Keeps an eye on the WebSockets this page opens, which Epoxy keeps to itself.
// Proxied sites run in an iframe with its own WebSocket, so they aren't affected.
function watchSockets(scope) {
	const open = new Set(); // { socket, openedAt, heardAt }
	scope.WebSocket = class extends scope.WebSocket {
		constructor(...args) {
			super(...args);
			const entry = { socket: this, openedAt: performance.now(), heardAt: 0 };
			open.add(entry);
			this.addEventListener("message", () => { entry.heardAt = performance.now(); });
			this.addEventListener("close", () => open.delete(entry));
		}
	};
	return {
		heardSince: (time) => [...open].some((entry) => entry.heardAt >= time),
		closeOpenedBefore: (time) => open.forEach((entry) => { if (entry.openedAt < time) entry.socket.close(); }),
		closeOpenedAfter: (time) => open.forEach((entry) => { if (entry.openedAt >= time) entry.socket.close(); }),
	};
}

// Some sites want to know things like dark mode or the window size before they send
// a page. They answer with an almost empty page and a "critical-ch" header listing
// what they want, and expect the browser to ask again with those details. Browsers do
// that themselves, but not for proxied sites, so without this the page stays blank
// (play.xbox.com does it). These are true values, and only what's listed is sent.
// Details that identify the device, such as its exact model, are left out on purpose.
const mediaChoice = (feature, values, otherwise) =>
	`"${values.find((value) => matchMedia(`(${feature}: ${value})`).matches) ?? otherwise}"`;
const CLIENT_HINTS = {
	"sec-ch-prefers-color-scheme": () => mediaChoice("prefers-color-scheme", ["dark"], "light"),
	"sec-ch-prefers-contrast": () => mediaChoice("prefers-contrast", ["more", "less", "custom"], "no-preference"),
	"sec-ch-prefers-reduced-motion": () => mediaChoice("prefers-reduced-motion", ["reduce"], "no-preference"),
	"sec-ch-prefers-reduced-transparency": () => mediaChoice("prefers-reduced-transparency", ["reduce"], "no-preference"),
	"sec-ch-forced-colors": () => mediaChoice("forced-colors", ["active"], "none"),
	"sec-ch-viewport-width": ({ width }) => String(Math.round(width)),
	"sec-ch-viewport-height": ({ height }) => String(Math.round(height)),
	"sec-ch-dpr": () => String(devicePixelRatio),
};

const headerValues = (headers, name) => headers.filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);

// The headers a site says it needs and didn't get, if we have an answer for them.
function missingHints(requestHeaders, responseHeaders, viewport) {
	return headerValues(responseHeaders, "critical-ch").join(",").split(",")
		.map((name) => name.trim().toLowerCase())
		.filter((name) => Object.hasOwn(CLIENT_HINTS, name) && !headerValues(requestHeaders, name).length)
		.map((name) => [name, CLIENT_HINTS[name](viewport)]);
}

class ReconnectingTransport {
	// Errors meaning the shared socket is gone, not that one site failed.
	static DROPPED = /MuxTaskEnded|WispCloseReason\(Unknown|WebSocketConnectFailed/;
	// "Connect" errors happen before the request is sent, so repeating is safe.
	static NOT_SENT = /legacy::Error\(Connect/;

	constructor(create, { canStartWithout = () => false, lostMessage = () => "Lost the connection to the Nova server. Reload the page to try again.", retryDelays = [250, 1000, 3000], silentMs = 5000, sockets = null, viewport = () => ({ width: innerWidth, height: innerHeight }) } = {}) {
		this.create = create; // () => a new, uninitialized transport
		this.canStartWithout = canStartWithout;
		this.lostMessage = lostMessage;
		this.retryDelays = retryDelays;
		this.silentMs = silentMs;
		this.sockets = sockets; // from watchSockets()
		this.viewport = viewport; // () => the size sites are shown at
		this.spare = null; // { attempt, openedAt, users }, the second connection
		this.ready = false;
		this.current = null; // promise of the live transport
	}

	async start() {
		const transport = this.create();
		await transport.init();
		return transport;
	}

	// Requests that arrive together share one connection attempt.
	open() {
		if (!this.current) {
			const attempt = this.start();
			this.current = attempt;
			attempt.then(
				() => { if (this.current === attempt) this.ready = true; },
				() => this.drop(attempt)
			);
		}
		return this.current;
	}

	// Only drop the connection that failed, never a newer one that replaced it.
	drop(attempt) {
		if (this.current !== attempt) return;
		this.current = null;
		this.ready = false;
	}

	async init() {
		if (!this.canStartWithout()) return void await this.open();
		// Requests try again by themselves, so don't hold everything up for this.
		this.open().catch(() => {});
	}

	async request(remote, method, body, headers, signal) {
		const response = await this.requestOnce(remote, method, body, headers, signal);
		// Only pages, and only GET: asking twice for those changes nothing on the site.
		if (method !== "GET" || !/^(document|iframe)$/.test(headerValues(headers, "sec-fetch-dest")[0])) return response;
		const hints = missingHints(headers, response.headers, this.viewport());
		if (!hints.length) return response;
		// Ask again just once, or a site that always wants more would loop forever.
		let better;
		try {
			better = await this.requestOnce(remote, method, body, [...headers, ...hints], signal);
		} catch {
			return response; // whatever we have beats an error
		}
		response.body?.cancel?.().catch(() => {});
		// Keep cookies set by the answer we're throwing away. Newer ones go last and win.
		const cookies = headerValues(response.headers, "set-cookie").map((value) => ["set-cookie", value]);
		return { ...better, headers: [...cookies, ...better.headers] };
	}

	// One request, repeated only if the connection to Nova drops.
	async requestOnce(remote, method, body, headers, signal) {
		for (let tries = 0; ; tries++) {
			const attempt = this.open();
			try {
				return await this.send(attempt, remote, method, body, headers, signal);
			} catch (err) {
				const text = String(err);
				if (!ReconnectingTransport.DROPPED.test(text)) throw err;
				this.drop(attempt);

				// Repeating a POST that may have arrived could order something twice.
				// A streamed body can only be read once, so it can't be repeated.
				const repeatable =
					!(body instanceof ReadableStream) &&
					(ReconnectingTransport.NOT_SENT.test(text) || method === "GET" || method === "HEAD");
				if (signal?.aborted || !repeatable || tries >= this.retryDelays.length) {
					throw new Error(this.lostMessage(), { cause: err });
				}
				await new Promise((resolve) => setTimeout(resolve, this.retryDelays[tries]));
			}
		}
	}

	async send(attempt, ...request) {
		let startedAt = performance.now();
		const first = attempt.then((transport) => transport.request(...request));
		const method = request[1];
		if (method !== "GET" && method !== "HEAD") return first; // never send these twice

		let second = null; // the same request over the spare connection
		for (;;) {
			let timer;
			const silence = new Promise((resolve) => { timer = setTimeout(resolve, this.silentMs, "silence"); });
			const result = await Promise.race([first, second, silence].filter(Boolean)).finally(() => clearTimeout(timer));
			if (result !== "silence" && result !== "spare failed") return result;
			if (result === "spare failed") {
				// Offline, or too many connections. Wait, then look again.
				second = null;
				continue;
			}
			// Any sign of life means the site is slow, not the connection.
			if (second || this.sockets?.heardSince(startedAt)) { startedAt = performance.now(); continue; }
			second = this.sendOnSpare(attempt, request);
		}
	}

	async sendOnSpare(attempt, request) {
		// Another request may have replaced the silent connection already.
		if (this.current && this.current !== attempt) return (await this.current).request(...request);

		const spare = (this.spare ??= { attempt: this.start(), openedAt: performance.now(), users: 0 });
		spare.users++;
		try {
			const response = await (await spare.attempt).request(...request);
			if (this.spare === spare && this.current === attempt) {
				this.current = spare.attempt;
				this.spare = null;
				this.sockets?.closeOpenedBefore(spare.openedAt);
			}
			return response;
		} catch (err) {
			if (ReconnectingTransport.DROPPED.test(String(err))) return "spare failed";
			throw err;
		} finally {
			if (--spare.users === 0 && this.spare === spare) {
				this.spare = null;
				this.sockets?.closeOpenedAfter(spare.openedAt);
			}
		}
	}

	// WebSockets opened by proxied sites. Sites reconnect these themselves, so
	// it's enough to make sure their next attempt gets a working connection.
	connect(url, protocols, requestHeaders, onopen, onmessage, onclose, onerror) {
		const attempt = this.open();
		const fail = (err) => {
			if (ReconnectingTransport.DROPPED.test(String(err))) this.drop(attempt);
			onerror(String(err));
		};
		const socket = attempt.then((transport) =>
			transport.connect(url, protocols, requestHeaders, onopen, onmessage, onclose, fail)
		);
		socket.catch(fail);
		return [
			(data) => socket.then(([send]) => send(data)).catch(() => {}),
			(code, reason) => socket.then(([, close]) => close(code, reason)).catch(() => {}),
		];
	}
}
