// Nova Proxy - server
//
// The server does two jobs, and only two:
//   1. Serve static files (our UI + the Scramjet/controller/transport bundles).
//   2. Run a Wisp endpoint at /wisp/ - a WebSocket that multiplexes raw TCP
//      streams. The browser's transport (epoxy) does TLS *inside* the browser
//      and tunnels the encrypted bytes through here, so this server never sees
//      plaintext HTTPS traffic. All the URL rewriting happens client-side in
//      the Scramjet service worker.

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { controllerPath } from "@mercuryworkshop/scramjet-controller/path";

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";

const publicPath = fileURLToPath(new URL("./public/", import.meta.url));
const epoxyPath = fileURLToPath(
	new URL("./node_modules/@mercuryworkshop/epoxy-transport/dist/", import.meta.url)
);

// --- Wisp hardening -------------------------------------------------------
// An open TCP relay on your machine is a loaded weapon. These options stop
// users from reaching your LAN (router admin page, other PCs) or the server
// itself via 127.0.0.1. wisp-js defaults to this already; we pin it explicitly
// so a future default change can't silently open it up.
logging.set_level(logging.WARN);
Object.assign(wisp.options, {
	allow_loopback_ips: false,
	allow_private_ips: false,
	allow_udp_streams: false, // web browsing only needs TCP
	port_whitelist: [80, 443], // only HTTP/HTTPS - no SMTP spam relays, etc.
	dns_servers: ["1.1.1.3", "1.0.0.3"], // Cloudflare "family" DNS: blocks malware + adult
	hostname_blacklist: [],
});

// --- HTTP server -----------------------------------------------------------
const fastify = Fastify({
	serverFactory: (handler) =>
		createServer()
			.on("request", handler)
			.on("upgrade", (req, socket, head) => {
				if (req.url.startsWith("/wisp/")) wisp.routeRequest(req, socket, head);
				else socket.destroy();
			}),
});

fastify.register(fastifyStatic, { root: publicPath, decorateReply: true });
fastify.register(fastifyStatic, { root: scramjetPath, prefix: "/scramjet/", decorateReply: false });
fastify.register(fastifyStatic, { root: controllerPath, prefix: "/controller/", decorateReply: false });
fastify.register(fastifyStatic, { root: epoxyPath, prefix: "/epoxy/", decorateReply: false });

fastify.setNotFoundHandler((req, reply) => reply.code(404).type("text/plain").send("Not found"));

const shutdown = () => fastify.close().then(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await fastify.listen({ port: PORT, host: HOST });
console.log(`Nova Proxy running at http://localhost:${PORT}`);
