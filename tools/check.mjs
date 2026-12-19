// Nova Proxy - self-check. Run with: npm run check
//
// Starts a private copy of Nova on port 8123 and sends requests through it, first
// directly and then with a real Chrome, to show whether a problem is in Nova,
// this computer or the tunnel. Prints no access codes, and only this computer
// can reach the copy.

import { createRequire } from "node:module";
import { spawn, execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs"; import { join } from "node:path";
import os from "node:os"; import net from "node:net"; import dns from "node:dns/promises";
import { browserCheck } from "./browser-check.mjs";
const require = createRequire(process.cwd() + "/node_modules/@mercuryworkshop/wisp-js/package.json");
const WS = require("ws"), say = (...a) => console.log(...a);
const sh = (c) => { try { return execSync(c, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "(none)"; } catch { return "(none)"; } };
const limit = (p, ms = 8000) => Promise.race([p, new Promise((_, j) => setTimeout(() => j(new Error("timeout")), ms))]);
const test = async (name, f) => { try { say(name + ":", await limit(f(), 12000)); } catch (e) { say(name + ": FAILED", e.cause?.code ?? e.code ?? e.message); } };
say("node", process.version, process.platform, process.arch, os.release(), "| env proxy:", Object.keys(process.env).filter((k) => /proxy/i.test(k)).join() || "none");
if (process.platform === "darwin") {
  say("macOS", sh("sw_vers -productVersion"));
  say("[port 8080]\n" + sh("lsof -nP -iTCP:8080 -sTCP:LISTEN"));
  say("[system proxy]\n" + sh("scutil --proxy | grep -E 'Enable|Proxy|Port'"));
  say("[network/security extensions]\n" + sh("systemextensionsctl list | grep -v '^---'"));
}
for (const h of ["localhost", "127.0.0.1"]) await test(`Nova at ${h}:8080`, async () => (await fetch(`http://${h}:8080/api/session`)).status);
const r = new dns.Resolver(); r.setServers(["1.1.1.3"]);
await test("DNS 1.1.1.3", async () => (await r.resolve4("example.com"))[0]);
for (const p of [80, 443]) await test(`reach example.com:${p}`, () => new Promise((ok, no) => { const s = net.connect(p, "example.com", () => { s.destroy(); ok("ok"); }); s.on("error", no); }));
// The copy must not touch your real keys or history.
process.env.DATA_DIR = mkdtempSync(join(os.tmpdir(), "nova-check-data-")); process.env.ADMIN_KEY = "";
const code = randomBytes(12).toString("hex"), base = "http://127.0.0.1:8123";
const run = async (label, extra) => {
  say(`--- test copy (${label})`);
  const env = { ...process.env, PORT: "8123", HOST: "127.0.0.1", ACCESS_CODES: "check:" + code, OPEN_ACCESS: "false", ...extra };
  const nova = spawn(process.execPath, ["server.js"], { env }); let log = "", dead = "";
  nova.stdout.on("data", (d) => (log += d)); nova.stderr.on("data", (d) => (log += d)); nova.on("exit", (c, s) => (dead = `exited: code ${c} signal ${s}`));
  await new Promise((ok) => setTimeout(ok, 2500));
  await test("wisp", async () => {
    const res = await fetch(base + "/api/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    const Cookie = res.headers.get("set-cookie")?.split(";")[0];
    return new Promise((ok) => {
      const steps = ["sign-in " + res.status], end = (x) => { steps.push(x); ok(steps.join(" > ")); w.terminate(); };
      const w = new WS("ws://127.0.0.1:8123/wisp/", { headers: { Origin: base, Cookie } });
      w.on("open", () => steps.push("open")); w.on("error", (e) => end("error " + e.message)); w.on("close", (c, why) => end(`CLOSED ${c} ${why}`));
      w.on("message", (d) => {
        if (d[0] === 3) { w.send(Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 1, 80, 0]), Buffer.from("example.com")])); w.send(Buffer.concat([Buffer.from([2, 1, 0, 0, 0]), Buffer.from(`GET / HTTP/1.1\r\nHost: example.com\r\nX-Pad: ${"x".repeat(300)}\r\nConnection: close\r\n\r\n`)])); steps.push("request"); }
        else if (d[0] === 2) end("GOT " + d.subarray(5, 20)); else if (d[0] === 4) end("site refused, code " + d[5]);
      });
    });
  });
  await new Promise((ok) => setTimeout(ok, 300)); say("log:", log.replaceAll(code, "***").trim()); if (dead) say(dead); nova.kill(); await new Promise((ok) => setTimeout(ok, 500));
};
await run("normal", {}); await run("no native ws helper", { WS_NO_BUFFER_UTIL: "1" });
say("--- real browser (about 45 seconds)");
try { await browserCheck({ base, port: "8123", code }); } catch (e) { say("browser check FAILED:", e.message); }
rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(0);
