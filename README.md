# Nova Proxy

A web proxy built on [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.x.

## Run

```
npm install
npm start
```

Then open http://localhost:8080. Set `PORT` to use a different port.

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

## Layout

| Path | What |
| --- | --- |
| `server.js` | Fastify static server + Wisp endpoint, with LAN/loopback blocked |
| `public/index.html` | UI shell and terms gate |
| `public/app.js` | Terms logic, SW registration, controller, navigation |
| `public/sw.js` | Service worker that routes proxy requests |
| `public/style.css` | Styles |

## Terms of Use

Visitors must accept the terms before the proxy starts. Acceptance is stored in
`localStorage` under `nova:termsAccepted`. Bump `TERMS_VERSION` in
`public/app.js` when you change the terms, so everyone is asked again.

## License

AGPL-3.0, inherited from Scramjet. If you host this publicly, you must offer
your source code to users.
