// Nova Proxy - reconnecting transport
//
// All proxied traffic shares one Wisp WebSocket. When it drops (tunnel hiccup,
// the server restarts or sleeps), an Epoxy client never reconnects: every later
// request fails with "MuxTaskEnded" until the page is reloaded. This wrapper
// throws the dead client away, makes a new one and tries again.

"use strict";

class ReconnectingTransport {
	// Errors meaning the shared socket is gone, not that one site failed.
	static DROPPED = /MuxTaskEnded|WispCloseReason\(Unknown|WebSocketConnectFailed/;
	// "Connect" errors happen before the request is sent, so repeating is safe.
	static NOT_SENT = /legacy::Error\(Connect/;

	constructor(create, retryDelays = [250, 1000, 3000]) {
		this.create = create; // () => a new, uninitialized transport
		this.retryDelays = retryDelays;
		this.ready = false;
		this.current = null; // promise of the live transport
	}

	// Requests that arrive together share one connection attempt.
	open() {
		if (!this.current) {
			const attempt = (async () => {
				const transport = this.create();
				await transport.init();
				return transport;
			})();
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
		await this.open();
	}

	async request(remote, method, body, headers, signal) {
		for (let tries = 0; ; tries++) {
			const attempt = this.open();
			try {
				return await (await attempt).request(remote, method, body, headers, signal);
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
					throw new Error("Lost the connection to the Nova server. Reload the page to try again.", { cause: err });
				}
				await new Promise((resolve) => setTimeout(resolve, this.retryDelays[tries]));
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
