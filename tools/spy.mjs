// Nova Proxy - connection logger, used only by the self-check (tools/check.mjs).
//
// Loaded into the private test copy of Nova before server.js starts. It logs
// when each Wisp connection opens, and which side closes it and why.
// It also logs the sites visited, so never load it into a Nova people use.

import http from "node:http";
import { createRequire } from "node:module";
import { logging } from "@mercuryworkshop/wisp-js/server";

const require = createRequire(new URL("../node_modules/@mercuryworkshop/wisp-js/package.json", import.meta.url));
const WS = require("ws");

const startedAt = Date.now();
const log = (...args) => console.log("  nova  ", `${Date.now() - startedAt}ms`, ...args);

// "destroy (net.js:12) < close (websocket.js:34)": which code did this?
function caller() {
	return new Error().stack
		.split("\n")
		.slice(3, 8)
		.map((line) => line.trim().replace(/^at /, "").replace(/\(?(?:file:|node:|[A-Z]:|\/)\S*[\\/]/, "("))
		.join(" < ");
}

let count = 0;
const serverEmit = http.Server.prototype.emit;
http.Server.prototype.emit = function (name, req, socket, ...rest) {
	if (name === "upgrade") {
		const id = `#${++count}`;
		log(id, "opened");
		socket.on("end", () => log(id, "the browser's side closed it"));
		socket.on("error", (e) => log(id, "socket error", e.code ?? e.message));
		socket.on("close", () => log(id, `closed, received ${socket.bytesRead}B, sent ${socket.bytesWritten}B`));
		const destroy = socket.destroy;
		socket.destroy = function (error) {
			if (!socket.destroyed) log(id, "destroyed by", caller());
			return destroy.call(this, error);
		};
	}
	return serverEmit.call(this, name, req, socket, ...rest);
};

const wsEmit = WS.prototype.emit;
WS.prototype.emit = function (name, ...args) {
	if (name === "close") log("WebSocket close code", args[0], String(args[1] ?? ""));
	if (name === "error") log("WebSocket error", args[0]?.code, args[0]?.message);
	return wsEmit.call(this, name, ...args);
};

const wsClose = WS.prototype.close;
WS.prototype.close = function (...args) {
	if (this.readyState === WS.OPEN) log("Nova closes it:", caller());
	return wsClose.apply(this, args);
};

// server.js sets its own log level as it starts, so raise it afterwards.
setTimeout(() => logging.set_level(logging.DEBUG), 1500);
