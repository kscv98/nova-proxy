// Nova Proxy - server
//
// The server does two jobs, and only two:
//   1. Serve static files (our UI + the Scramjet/controller/transport bundles).
//   2. Run a Wisp endpoint at /wisp/ - a WebSocket that multiplexes raw TCP
//      streams. The browser's transport (epoxy) does TLS *inside* the browser
//      and tunnels the encrypted bytes through here, so this server never sees
//      plaintext HTTPS traffic. All the URL rewriting happens client-side in
//      the Scramjet service worker.

import { createServer, STATUS_CODES } from "node:http";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { controllerPath } from "@mercuryworkshop/scramjet-controller/path";
import { createGuard, loadSettings, parseBlockedSites, SECURITY_HEADERS } from "./security.js";

// Optional settings file, see .env.example. Real environment variables win.
const envFile = fileURLToPath(new URL("./.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const settings = loadSettings();
const guard = createGuard(settings);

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
logging.set_level(logging.ERROR); // warnings name the sites people visit; keep those out of the logs
Object.assign(wisp.options, {
	allow_loopback_ips: false,
	allow_private_ips: false,
	allow_udp_streams: false, // web browsing only needs TCP
	port_whitelist: [80, 443], // only HTTP/HTTPS - no SMTP spam relays, etc.
	// Cloudflare "family" DNS: answers 0.0.0.0 for malware + adult sites, which
	// allow_loopback_ips then refuses. dns_method must be "resolve": with the
	// default ("lookup"), wisp-js uses the system DNS and ignores dns_servers.
	dns_method: "resolve",
	dns_servers: ["1.1.1.3", "1.0.0.3"],
	dns_result_order: "ipv4first",
	allow_direct_ip: false, // https://1.2.3.4 would skip the DNS filter
	hostname_blacklist: parseBlockedSites(process.env.BLOCKED_SITES),
	stream_limit_total: 200, // per WebSocket
	stream_limit_per_host: 50,
});

// --- HTTP server -----------------------------------------------------------
const fastify = Fastify({
	bodyLimit: 1024, // the only thing anyone POSTs is an access code
	serverFactory: (handler) =>
		createServer()
			.on("request", handler)
			.on("upgrade", (req, socket, head) => {
				socket.on("error", () => socket.destroy());
				const { user, status } = guard.checkUpgrade(req);
				if (!user) {
					socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
					return;
				}
				guard.track(user, socket);
				wisp.routeRequest(req, socket, head);
			}),
});

fastify.addHook("onSend", async (req, reply) => {
	reply.headers(SECURITY_HEADERS);
});

// --- Access codes ------------------------------------------------------------
fastify.get("/api/session", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { signedIn: settings.openAccess || guard.sessionName(req.raw) !== null };
});

fastify.post("/api/session", async (req, reply) => {
	const { status, name } = guard.signIn(req.raw, req.body?.code);
	reply.code(status).header("Cache-Control", "no-store");
	if (name) {
		// nginx and tunnels talk plain HTTP to us, so ask the browser's Origin
		// whether the visitor is really on HTTPS.
		const secure = (req.headers.origin ?? "").startsWith("https://");
		reply.header("Set-Cookie", guard.sessionCookie(name, secure));
	}
	return { signedIn: Boolean(name) };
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
if (settings.openAccess) console.warn("WARNING: OPEN_ACCESS is on. Anyone who finds this address can browse through your IP.");
if (settings.temporaryCode) console.log(`No ACCESS_CODES set. Temporary access code: ${settings.temporaryCode}`);
