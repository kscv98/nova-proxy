# Nova Proxy

A web proxy built on [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.x.

## Run

```
npm install
npm start
```

Then open http://localhost:8080 and enter the temporary access code the server
printed. Set `PORT` to use a different port.

For permanent codes, copy `.env.example` to `.env` and fill in `ACCESS_CODES`.
Run the security tests with `npm test`.
If sites won't load, `npm run check` shows where the problem is.

To host it on a VPS (nginx + HTTPS + systemd), follow [deploy/DEPLOY.md](deploy/DEPLOY.md).
Serverless hosts like Vercel can't run it, because they don't support WebSocket servers.

## How it works

```
 Browser tab                                              Server (server.js)
 ┌─────────────────────────────────────────────┐          ┌──────────────────┐
 │ index.html + app.js                         │          │ static files     │
 │   └─ Controller (scramjet-controller)       │          │                  │
 │        ├─ Frame (iframe at /~/sj/...)       │          │                  │
 │        └─ EpoxyClient ── TLS in-browser ────┼─ wss ───▶│ /wisp/  ──TCP──▶ internet
 │ sw.js (service worker)                      │          └──────────────────┘
 │   intercepts /~/sj/* → controller rewrites  │
 └─────────────────────────────────────────────┘
```

- **Scramjet** rewrites every URL, script, and stylesheet the proxied site uses,
  so the site keeps talking to `/~/sj/...` instead of escaping to the real origin.
- **The service worker** catches those requests and hands them to the controller.
- **Epoxy** speaks TLS *inside the browser* and tunnels the encrypted bytes over
  **Wisp** (TCP-over-WebSocket). The server relays bytes; it can't read HTTPS content.

## Security

`server.js` limits **where** the tunnel can go; `security.js` limits **who** can
use it and **how much**.

| Protection | What it stops |
| --- | --- |
| Access code per person (`ACCESS_CODES`) | Strangers browsing through your IP. No codes set = a temporary one is generated, never an open proxy |
| 5 wrong codes per IP, then a 15-minute lockout | Guessing codes |
| Signed, `HttpOnly` session cookie (7 days) | Forged sessions, and proxied pages reading the session |
| `Origin` check and exact `/wisp/` path | Other websites using a visitor's session; wisp-js's second protocol that skips stream limits |
| Socket limits and a daily data limit | One person using up the server or your internet connection |
| Family DNS filter, no raw IP addresses, `BLOCKED_SITES` | Known malware and adult sites, and dodging the filter with an IP |
| No LAN, no localhost, ports 80/443 only | Reaching your router or other devices, sending spam email |
| Response headers | Clickjacking; proxied sites asking for camera, mic or location |

To cut someone off, remove their code from `.env` and restart the server.

**What it can't do:** people with a code still browse from your IP address, and
the filter only knows sites Cloudflare has listed. Only give codes to people you trust.

The log records which code connected, for how long and how much data, not which sites.

## Layout

| Path | What |
| --- | --- |
| `server.js` | Fastify static server + Wisp endpoint, with LAN/loopback blocked |
| `security.js` | Access codes, sessions, limits, response headers |
| `test/` | Security and reconnect tests |
| `tools/check.mjs` | Self-check for when sites won't load |
| `public/index.html` | UI shell, terms gate and access code screen |
| `public/app.js` | Terms logic, SW registration, controller, navigation |
| `public/reconnect.js` | Reopens the Wisp connection when it drops |
| `public/sw.js` | Service worker that routes proxy requests |
| `public/style.css` | Styles |

## Terms of Use

Visitors must accept the terms before the proxy starts. Acceptance is stored in
`localStorage` under `nova:termsAccepted`. Bump `TERMS_VERSION` in
`public/app.js` when you change the terms, so everyone is asked again.

## License

[AGPL-3.0](LICENSE), inherited from Scramjet. If you host this publicly, you must offer
your source code to users. The home page links to this repo; if you change the code,
point that link in `public/index.html` at your own version.
