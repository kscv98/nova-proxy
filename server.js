// Nova Proxy - server
//
// The server does three jobs:
//   1. Serve static files (our UI + the Scramjet/controller/transport bundles).
//   2. Run a Wisp endpoint at /wisp/ - a WebSocket that multiplexes raw TCP
//      streams. The browser's transport (epoxy) does TLS *inside* the browser
//      and tunnels the encrypted bytes through here, so this server never sees
//      plaintext HTTPS traffic. All the URL rewriting happens client-side in
//      the Scramjet service worker.
//   3. Pass elite members' AI chats on to OpenAI, see ai.js. Those it does see.

import { createServer, STATUS_CODES } from "node:http";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { WebSocketServer } from "ws";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { controllerPath } from "@mercuryworkshop/scramjet-controller/path";
import { createGuard, loadSettings, parseBlockedSites, ADMIN_PAGE_POLICY, PLAY_PAGE_POLICY, SECURITY_HEADERS } from "./security.js";
import { createAi } from "./ai.js";
import { createChat } from "./chat.js";
import { createMailboxes } from "./devices.js";
import { createStore } from "./store.js";
import { readVersions } from "./versions.js";
import { fixScramjet } from "./scramjet-fix.js";

// Optional settings file, see .env.example. Real environment variables win.
const envFile = fileURLToPath(new URL("./.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const settings = loadSettings();
const store = createStore(process.env.DATA_DIR || fileURLToPath(new URL("./data/", import.meta.url)));
const guard = createGuard(settings, { store });
const ai = createAi({ settings, store });
const chat = createChat({ store });
// Read once: a new version only runs after a restart.
const versions = await readVersions(fileURLToPath(new URL(".", import.meta.url)));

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

// wisp.routeRequest() would do this for us, but it keeps the WebSocket to itself
// and we need it to measure ping.
const sockets = new WebSocketServer({ noServer: true });
function openTunnel(user, req, socket, head) {
	sockets.handleUpgrade(req, socket, head, async (ws) => {
		const tunnel = new wisp.ServerConnection(ws, req.url, { wisp_version: req.headers["sec-websocket-protocol"] ? 2 : 1 });
		// Count every connection to a website for the safety net (not which site).
		const createStream = tunnel.create_stream.bind(tunnel);
		tunnel.create_stream = (...args) => {
			guard.noteSiteConnection(user);
			return createStream(...args);
		};
		try {
			await tunnel.setup();
			guard.watchPing(user, ws, socket);
			await tunnel.run();
		} catch {
			ws.close(); // the browser left or sent nonsense while connecting
		}
	});
}

// --- HTTP server -----------------------------------------------------------
const fastify = Fastify({
	bodyLimit: 1024, // people only POST access codes and names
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
				openTunnel(user, req, socket, head);
			}),
});

fastify.addHook("onSend", async (req, reply) => {
	for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
		if (!reply.hasHeader(name)) reply.header(name, value);
	}
});

// --- Access codes ------------------------------------------------------------
fastify.get("/api/session", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { signedIn: settings.openAccess || guard.sessionName(req.raw) !== null, blocked: !settings.openAccess && guard.isBlocked(req.raw), openAccess: settings.openAccess, free: guard.freeOffer(), account: guard.accountFor(req.raw), name: settings.openAccess ? null : guard.sessionName(req.raw) };
});

// Sites opened through Nova keep their logins in the browser under our address, so
// signing out clears that too. Otherwise the next person here would be signed in to them.
fastify.delete("/api/session", async (req, reply) => {
	reply.header("Cache-Control", "no-store")
		.header("Set-Cookie", guard.signOut(req.raw))
		.header("Clear-Site-Data", '"storage"');
	return { signedIn: false };
});

fastify.post("/api/session", async (req, reply) => {
	const { status, name, adminToken, blocked } = guard.signIn(req.raw, req.body?.code);
	reply.code(status).header("Cache-Control", "no-store");
	if (name) {
		// nginx and tunnels talk plain HTTP to us, so ask the browser's Origin
		// whether the visitor is really on HTTPS.
		const secure = (req.headers.origin ?? "").startsWith("https://");
		reply.header("Set-Cookie", guard.sessionCookie(name, secure));
	}
	return { signedIn: Boolean(name), adminToken, blocked };
});

// Only ever the asker's own numbers, so it's fine that proxied sites (which share
// our origin and the cookie) could read it too.
fastify.get("/api/usage", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	const usage = guard.usageFor(req.raw);
	if (!usage && guard.isBlocked(req.raw)) return reply.code(403).send({ blocked: true });
	if (!usage) return reply.code(401).send({ error: "Sign in again." });
	const name = settings.openAccess ? null : guard.sessionName(req.raw);
	return { ...usage, ...(usage.type === "elite" && { ai: ai.forPerson(name) }), ...(name && { chat: chat.newest(name) }) };
});

// Nova AI, for elite members. The answer is one JSON object per line, as it's written.
fastify.post("/api/ai", { bodyLimit: 256 * 1024 }, async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	const usage = guard.usageFor(req.raw);
	if (!usage) return reply.code(401).send({ reason: "signed-out" });
	if (usage.type !== "elite") return reply.code(403).send({ reason: "not-elite" });
	if (usage.paused) return reply.code(503).send({ reason: "paused" });
	const left = new AbortController(); // stops OpenAI too when the person stops or leaves
	reply.raw.on("close", () => left.abort());
	const { status, reason, answer } = ai.ask(guard.sessionName(req.raw), req.body?.messages, left.signal);
	if (!answer) return reply.code(status).send({ reason });
	const lines = async function* () { for await (const part of answer) yield JSON.stringify(part) + "\n"; };
	return reply.type("application/x-ndjson; charset=utf-8").send(Readable.from(lines(), { objectMode: false }));
});

// "Send to your device", see devices.js. Only for people with a key: the free version has
// no accounts, so there everyone would be sending to everyone.
const mailboxes = createMailboxes();
for (const [path, use] of [["/api/devices", mailboxes.checkIn], ["/api/devices/send", mailboxes.send]]) {
	fastify.post(path, { bodyLimit: 8 * 1024 }, async (req, reply) => {
		reply.header("Cache-Control", "no-store");
		const name = settings.openAccess ? null : guard.sessionName(req.raw);
		if (!name) return reply.code(401).send({ error: "Sign in again." });
		const { status, ...answer } = use(name, req.body ?? {});
		return reply.code(status).send(answer);
	});
}

// The chat, see chat.js. Only for people with a key: without accounts, someone who
// misbehaves couldn't be muted. Another website can't post here as you: browsers don't
// send it your cookie, and ask us first before sending JSON, which we don't allow.
fastify.register(async (room) => {
	room.addHook("preHandler", async (req, reply) => {
		reply.header("Cache-Control", "no-store");
		req.who = settings.openAccess ? null : guard.sessionName(req.raw);
		if (!req.who) return reply.code(401).send({ reason: "no-key" });
		if (guard.lockdownState()) return reply.code(503).send({ reason: "paused" });
	});
	const answer = (run) => async (req, reply) => {
		const { status, ...rest } = run(req);
		reply.code(status);
		return rest;
	};
	room.get("/", answer((req) => chat.read(req.who, req.query.since)));
	room.post("/", { bodyLimit: 8 * 1024 }, answer((req) => chat.send(req.who, req.body?.text)));
	room.put("/name", answer((req) => chat.join(req.who, req.body?.name)));
	room.delete("/:id", answer((req) => chat.takeBack(req.who, req.params.id)));
	room.post("/:id/report", answer((req) => chat.report(req.who, req.params.id)));
}, { prefix: "/api/chat" });

// For the performance page to time. Says nothing, so it needs no key.
fastify.get("/api/ping", async (req, reply) => reply.code(204).header("Cache-Control", "no-store").send());

// "Delete my data" in the settings: forgets the sites' logins but keeps the person's
// Nova session. It only affects the browser that asks. Another website can't ask for
// it, because browsers check with us before a cross-site DELETE and we don't allow it.
fastify.delete("/api/site-data", async (req, reply) => {
	reply.header("Cache-Control", "no-store").header("Clear-Site-Data", '"storage"');
	return {};
});

// Public, like the source code it describes.
fastify.get("/api/versions", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	return { versions };
});

fastify.post("/api/bugs", { bodyLimit: 16 * 1024 }, async (req, reply) => {
	reply.code(guard.addBug(req.raw, req.body ?? {}).status).header("Cache-Control", "no-store");
	return {};
});

// Only the Discord bot, and only to make one key per person.
fastify.post("/api/bot/keys", async (req, reply) => {
	reply.header("Cache-Control", "no-store");
	if (!guard.isBot(req.raw)) return reply.code(401).send({});
	const { status, ...answer } = guard.claimKey(req.body ?? {});
	reply.code(status);
	return answer;
});

// --- Admin -------------------------------------------------------------------
fastify.register(async (admin) => {
	admin.addHook("onRequest", async (req, reply) => {
		reply.header("Cache-Control", "no-store");
		if (!guard.isAdmin(req.raw)) return reply.code(401).send({ error: "Sign in again." });
	});
	admin.get("/", async (req) => ({ ...guard.overview(req.raw), ai: ai.status(), chat: chat.overview() }));
	for (const [method, path, run] of [
		["put", "/chat", (req) => chat.setOn(req.body?.on)],
		["post", "/chat", (req) => chat.say(req.body?.text)],
		["delete", "/chat/:id", (req) => chat.remove(req.params.id)],
		["post", "/chat/:id/keep", (req) => chat.keep(req.params.id)],
		["put", "/chat/people/:name/mute", (req) => chat.mute(req.params.name, req.body?.minutes)],
		["delete", "/chat/people/:name/messages", (req) => chat.removeAll(req.params.name)],
	]) admin[method](path, { bodyLimit: 8 * 1024 }, async (req, reply) => { reply.code(run(req).status); return {}; });
	admin.put("/ai/key", async (req, reply) => {
		const { status, problem } = await ai.setKey(req.body?.key);
		reply.code(status);
		return { problem };
	});
	admin.delete("/ai/key", async () => { ai.removeKey(); return {}; });
	admin.post("/ai/check", async () => { await ai.check(); return {}; });
	admin.delete("/session", async (req) => ({ signedOut: guard.endAdmin(req.raw) }));
	admin.post("/lockdown", async (req, reply) => {
		const minutes = req.body?.minutes ?? settings.lockdownMinutes;
		if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) return reply.code(400).send({});
		return guard.startLockdown({ minutes, reason: "started by the admin", by: "admin" });
	});
	admin.delete("/lockdown", async () => ({ ended: guard.endLockdown() }));
	admin.put("/safety", async (req, reply) => {
		reply.code(guard.setLockdownAuto(req.body?.auto).status);
		return {};
	});
	admin.put("/free", async (req, reply) => {
		reply.code(guard.setFree(req.body?.on).status);
		return {};
	});
	admin.delete("/bugs/:id", async (req, reply) => {
		reply.code(guard.removeBug(req.params.id).status);
		return {};
	});
	admin.post("/keys", async (req, reply) => {
		const { status, key } = guard.addKey(req.body?.name, req.body?.type, req.body?.days);
		reply.code(status);
		return { key };
	});
	admin.patch("/keys/:name", async (req, reply) => {
		reply.code(guard.setKeyType(req.params.name, req.body?.type, req.body?.days).status);
		return {};
	});
	admin.delete("/claims/:id", async (req, reply) => {
		reply.code(guard.allowClaim(req.params.id).status);
		return {};
	});
	admin.put("/keys/:name/blocked", async (req, reply) => {
		reply.code(guard.setBlocked(req.params.name, req.body?.on).status);
		return {};
	});
	admin.post("/keys/:name/reset", async (req, reply) => {
		const { status, key } = guard.resetKey(req.params.name);
		reply.code(status);
		return { key };
	});
	admin.put("/look", async (req, reply) => {
		reply.code(guard.setLook(req.body).status);
		return {};
	});
	admin.delete("/keys/:name", async (req, reply) => {
		const { status } = guard.removeKey(req.params.name);
		if (status === 200) chat.forget(req.params.name);
		reply.code(status);
		return {};
	});
}, { prefix: "/api/admin" });

// Nothing may frame the admin page, not even our own pages: proxied sites run on
// this origin. It also may not run or load anything from elsewhere. This goes by
// the file being served, so a differently spelled URL can't dodge it.
const setHeaders = (reply, path) => {
	if (path.endsWith("admin.html")) reply.header("Content-Security-Policy", ADMIN_PAGE_POLICY);
	if (path.endsWith("play.html")) reply.header("Content-Security-Policy", PLAY_PAGE_POLICY);
};
fastify.register(fastifyStatic, { root: publicPath, decorateReply: true, setHeaders });
// This one file goes out with a fix, see scramjet-fix.js.
const scramjet = fixScramjet(readFileSync(new URL("scramjet.js", pathToFileURL(scramjetPath + "/")), "utf8"));
if (!scramjet.fixed) console.warn("WARNING: This version of Scramjet doesn't match scramjet-fix.js, so logging in through pop-ups may not work.");
const scramjetTag = `"${createHash("sha256").update(scramjet.code).digest("base64url")}"`;
fastify.get("/scramjet/scramjet.js", async (req, reply) => {
	reply.header("Cache-Control", "public, max-age=0").header("ETag", scramjetTag);
	if (req.headers["if-none-match"]?.includes(scramjetTag)) return reply.code(304).send();
	return reply.type("text/javascript; charset=utf-8").send(scramjet.code);
});
fastify.register(fastifyStatic, { root: scramjetPath, prefix: "/scramjet/", decorateReply: false });
fastify.register(fastifyStatic, { root: controllerPath, prefix: "/controller/", decorateReply: false });
fastify.register(fastifyStatic, { root: epoxyPath, prefix: "/epoxy/", decorateReply: false });

fastify.setNotFoundHandler((req, reply) => reply.code(404).type("text/plain").send("Not found"));

const shutdown = () => fastify.close().then(() => process.exit(0));
process.on("exit", () => { try { store.flush(); } catch {} });
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await fastify.listen({ port: PORT, host: HOST });
console.log(`Nova Proxy running at http://localhost:${PORT}`);
if (settings.openAccess) console.warn("WARNING: OPEN_ACCESS is on. Anyone who finds this address can browse through your IP.");
if (settings.adminKey) console.log(`Admin page: http://localhost:${PORT}/admin.html`);
if (settings.temporaryCode) console.log(`No ACCESS_CODES set. Temporary access code: ${settings.temporaryCode}`);
