# Nova Proxy

A web proxy built on [Scramjet](https://github.com/MercuryWorkshop/scramjet) 2.x.

## Run

```
npm install
npm start
```

Then open http://localhost:8080 and enter the temporary access code the server
printed. Set `PORT` to use a different port.

To manage keys on a web page, copy `.env.example` to `.env`, fill in `ADMIN_KEY`
and sign in with it (see [Admin page](#admin-page)). Or list fixed codes in `ACCESS_CODES`.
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

## Admin page

Enter your `ADMIN_KEY` where you'd enter an access code, or open `/admin.html`.
You can make and remove keys, see who is connected and their ping, and read the
recent history. The admin key can't browse: make yourself a member key for that.

There are four kinds of key:

| Type | Daily data | Tabs and themes | Made with |
|---|---|---|---|
| Admin | Can't browse | | `ADMIN_KEY` in `.env` |
| Normal | `DAILY_MB_PER_USER` (5000 MB) | No | The admin page (the default), or `ACCESS_CODES` |
| Member | `MEMBER_DAILY_MB` (10000 MB) | Yes | The admin page |
| Elite | `ELITE_DAILY_MB` (15000 MB) | Yes | The admin page |

Change a key's type on the admin page at any time, including codes from `ACCESS_CODES`.
The new data limit applies at once. Tabs appear within 30 seconds of becoming a member, and go
the next time that person opens Nova after becoming normal, so no open page is closed under them.
Member and Elite can last a number of days, weeks or months (30 days each), or forever. You choose when
you give it to someone, and can change it by clicking the end date. When it runs out the key
becomes normal by itself; the person keeps the same code.
Tabs are a convenience shown by the page, not a security boundary: the data limit is
what the server enforces.

- A new key is shown once. Only its hash is saved, so write it down.
- **Block** disconnects someone at once and tells them their key is blocked. The key is kept, so
  Unblock lets them straight back in.
- **Reset** gives someone a new key, for when theirs was lost or shared. The old one stops working at
  once; their type, membership, block and saved data stay. This also works for codes in `ACCESS_CODES`.
- **Customize** changes this page's title, colors and sections. It's saved in `data/look.json`.
- Removing a key disconnects that person at once. This also works for codes in `ACCESS_CODES`.
- The history holds the last 1000 events. Ping covers the last 30 minutes and resets on restart.
- Keys and history are saved in `data/`, or in `DATA_DIR` if you set it. Git ignores that folder.

### Free version

Off until you switch it on from the admin page. Visitors then get a "Use the free version"
button: no key, `FREE_DAILY_MB` (1000 MB) a day, and the open-source games in
`free-games.html`. No tabs or themes.

- **Usage is counted on the server, by network address**, and saved in `data/free.json`, so
  clearing the browser or restarting Nova doesn't reset it. Everyone on the same Wi-Fi shares
  one allowance. Someone who changes network or uses a VPN gets a new one.
- Addresses are saved as keyed hashes, not as they are.
- **Behind a tunnel, set `REAL_IP_HEADER`** (`cf-connecting-ip` for Cloudflare). Without it every
  visitor looks the same and they all share one allowance.
- All free visitors together get `FREE_TOTAL_DAILY_MB` (20000 MB), and have their own connection
  limits and pause, so they can't use up what people with keys need.
- **Strangers browse from your IP address** while it's on. Leave it off if that's not OK.

### Bug reports

"Report a bug" on the home screen sends a message to the admin page. It includes the page's
address only if the person ticks the box. Up to 5 an hour each, 200 kept.

### Safety net

If signed-in people open more than `LOCKDOWN_TUNNELS_PER_MIN` tunnels (300) or
`LOCKDOWN_SITES_PER_MIN` connections to websites (6000) in one minute, Nova pauses for
`LOCKDOWN_MINUTES` (10): everyone browsing is disconnected, and nobody but the admin
can get in. Keys keep working once it ends. The admin page shows the last minute's
numbers and has buttons to pause by hand or end a pause early.

Only signed-in activity counts, so strangers can't pause Nova on purpose by spamming it.
A pause is kept in memory: restarting Nova ends it. The admin page can also switch the
automatic pause off; that lasts until Nova restarts, so it can't stay off by accident.
To keep it off, set `LOCKDOWN_AUTO=false` (the pause button still works).

## Tabs, bookmarks and themes

Members can right-click a tab to duplicate it, pin it, split the view, group it, open it in an
`about:blank` window, or close the tabs to its right. Pinned tabs come back next time and load
when clicked. Members also get **Customize** on the home screen for colors and a background picture.

Members can also reopen closed tabs, put the tabs down the left side and make tab groups. Groups
come back next time.

The three-dot menu has the rest, and is for everyone:

- **Nova's own pages** open in tabs: `nova://history`, `nova://downloads`, `nova://performance` and
  `nova://settings`. They are part of `index.html`, not sites.
- **Nova AI** (`nova://ai`, Alt+A) is a chat for elite members. See below.
- **Chat** (`nova://chat`, Alt+Shift+C) is for everyone with a key. See below.
- **Command palette** (Alt+K) finds commands, tabs, bookmarks and history.
- **Reader mode** shows only the article. **Developer tools** have a console, elements and network
  list for the open site; console code goes through Scramjet, so it sees the site and not Nova.
- **Screenshots** use the browser's screen sharing, which asks every time.
- **about:blank** opens either only this tab, without Nova's bars, or all of Nova with every tab.
- **Mute this tab** (Alt+U) silences players and game sounds (Web Audio) in one tab only.
- **Take the tour** points out the features one by one. New visitors see it once by themselves.
- **Wisp server** in the settings lets someone use another one instead of Nova's. It's tested by
  opening a site through it before it's saved. Nova's daily limits, pauses and blocked sites
  only apply to Nova's own server.
- **Right-click the address bar** to paste and go, send the page to your device, change the search engine
  or choose whether full URLs are shown.
- **Right-click inside a site** for save, print, reading mode, QR code, translate, page source and
  inspect. Pictures also get open, save, copy and QR code. Links, text boxes and selected text keep the browser's menu, and Shift always gives it.
  Ctrl+R, S, P and U work on the open site; F5 reloads Nova itself. Translating goes through Google, which sees the address.
- **Site information** (the button in the address bar) shows whether the connection is encrypted, deletes one
  site's cookies and saved data, and sets whether it may show notifications.
  To the browser all sites opened through Nova are one site, so Nova asks for each of them itself. The camera,
  microphone and location stay blocked for every site.
- **Data left today** opens from the amount in the top bar: exact numbers, when it fills up again, and roughly
  what it's enough for.
- **Send to your device** passes a page to another device using the same key. It waits in the
  server's memory for up to 7 days, and is never written to disk. Not in the free version.
- **Profile** (the round icon) shows the account, and lets people pick a username, color, icon or
  picture. These stay in the browser: the admin page still shows the name on the key.
- **Install as an app**, in browsers that support it. The app belongs to one address, so it stops
  working when a quick tunnel gets a new one.

History, downloads and settings stay in that browser's `localStorage` and are never sent to Nova.
History keeps the last 1,000 sites, and the suggestions under the search box come from it. Settings
can delete any of it, including the logins of sites opened through Nova. It can also
export everything except site logins and the Wisp server to a file, and import that on another computer. Imported files
are checked and rebuilt, since anyone could have edited them. Every shortcut can be
changed. They use Alt because browsers keep keys like Ctrl+T and Ctrl+W for themselves.

Bookmarks (the star, or "Add shortcut" on the home screen) are for everyone. Settings has five looks for them. The bookmarks bar has folders and dragging, and can be hidden
(Alt+Shift+B). Bookmarks, pinned tabs and themes stay in that browser
and are never sent to Nova.

People who share a browser don't see each other's data. Logging out, or signing in with another
key, encrypts the last person's data and puts it away until they're back (`public/account.js`).
Each account's encryption key comes from the server, made from a secret in `data/`. If that folder is lost,
data that was put away can't be opened again. The free version has no accounts, so everyone using
it in one browser shares its data.

## Versions

`/versions.html` lists every version, with the one that's running at the top. Each commit is a
version (1.0, 1.1 ... 1.9, 2.0), read from git when Nova starts: the title is the first line of the commit message and the
notes are the rest, so **write commit messages for the people who use Nova**. A copy
downloaded without git has no list.

After an update, people see a "What's new" popup once, with everything added since the version their
browser last saw. New visitors don't get it. The last seen version stays in their browser.

## Discord status bot

`npm run bot` starts a bot that checks Nova every minute and shows whether it's
online, for how long, and its uptime over 24 hours, 7 days and 30 days. Setup:
[bot/README.md](bot/README.md).

In a channel you choose, it can also let people make themselves one key each with `/key`.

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

The admin session lasts 8 hours and lives only in the admin page's memory, never in
a cookie, because proxied sites run on Nova's origin and could use a cookie.

To cut someone off, remove their key on the admin page.

**What it can't do:** people with a code still browse from your IP address, and
the filter only knows sites Cloudflare has listed. Only give codes to people you trust.

The log and history record which key connected, for how long, how much data and the
ping, not which sites. Wrong codes are recorded with the IP address.

## Layout

| Path | What |
| --- | --- |
| `server.js` | Fastify static server + Wisp endpoint, with LAN/loopback blocked |
| `security.js` | Access codes, sessions, limits, response headers |
| `versions.js`, `public/versions.html`, `public/versions.js`, `public/version-notes.js` | Version list, from the git history |
| `store.js` | Saves keys, history, free usage and bug reports to `data/` |
| `bot/` | Discord status bot |
| `test/` | Security and reconnect tests |
| `tools/check.mjs` | Self-check for when sites won't load |
| `public/index.html` | UI shell, terms gate and access code screen |
| `public/app.js` | Terms logic, SW registration, controller, navigation |
| `public/ui.js` | Menus, bookmarks, themes, bug reports |
| `public/tabs.js` | Tabs: split view, pins, groups, right-click menu |
| `public/pages.js` | Nova's own pages: downloads, performance, deleting data |
| `public/bookmarks.js` | Bookmarks, their looks and the bookmarks bar |
| `public/suggest.js` | Top searches and matching sites under the search box |
| `scramjet-fix.js` | Makes logging in through a pop-up work, by fixing one Scramjet function as it's served |
| `public/history.js` | The history page |
| `public/shortcuts.js` | Every command, its keyboard shortcut, and the settings page |
| `public/menu.js` | Three-dot menu, command palette, now playing, screenshots, about:blank, installing |
| `public/sound.js` | Muting one tab |
| `public/wisp.js` | Using another Wisp server |
| `public/address.js` | Search engines, short addresses and right-clicking the address bar |
| `public/page-menu.js`, `public/qr.js` | Right-clicking inside a site, QR codes |
| `public/data-panel.js` | What the "GB left" button shows |
| `public/site-info.js` | The button in the address bar: connection, cookies and permissions of a site |
| `devices.js`, `public/devices.js` | Sending a page to another device |
| `ai.js`, `public/ai.js` | Nova AI: the part that talks to OpenAI, and the chat page |
| `chat.js`, `public/chat.js` | The chat: messages, names, muting and reports, and the chat page |
| `public/profile.js` | The profile icon, username and look |
| `public/account.js` | Keeping the data of people who share a browser apart |
| `public/backup.js` | Exporting and importing someone's data |
| `public/tour.js` | The walkthrough |
| `public/reader.js`, `public/devtools.js` | Reader mode and developer tools |
| `public/new-year.js` | Fireworks and countdown, December 28 to January 3 |
| `public/games.html` | Games for people with a key |
| `public/free-games.html`, `public/games-list.js`, `public/play.html`, `public/play.js` | Open-source games for the free version |
| `public/admin.html`, `public/admin.js` | Admin page |
| `public/colors.js` | Ready-made colors, shared by Nova and the admin page |
| `public/reconnect.js` | Reopens the Wisp connection when it drops |
| `public/sw.js` | Service worker that routes proxy requests |
| `public/style.css` | Styles |

## Nova AI

Elite members can chat at `nova://ai`. It uses OpenAI's API, which you pay for: make a key at
platform.openai.com and add it under Nova AI on the admin page, which also shows whether the key
works and the ping to OpenAI. A ChatGPT subscription doesn't include the API.

- The key is saved in `data/ai.json` and never sent to a browser. It isn't a hash, because Nova has
  to use it, so don't share that file. A new key replaces the old one only if OpenAI accepts it.
- Limits: `AI_DAILY_MESSAGES` each and `AI_TOTAL_DAILY_MESSAGES` together. Set a spending limit at
  OpenAI as well.
- Unlike the sites people open, chats do pass through the server in readable form. Nova doesn't save
  or log them; it keeps only how many messages each person sent today. The chat is saved in the
  person's browser. OpenAI gets the chat and a code that stands for the person, not their name.
- `AI_MODEL` picks the model.

## Chat

Everyone with a key can chat at `nova://chat`. The free version can't, because without accounts
nobody could be muted.

- People pick a chat name. Others never see the name on the key; you do, on the admin page.
- On the admin page you can delete messages, mute people, write as the owner and switch the chat off.
- People can delete their own messages, report others and hide someone for themselves. A message
  three different people reported is hidden until you keep or delete it.
- Messages pass through the server in readable form. The last 200 are saved in `data/chat.json`
  for up to a week, with the chat names and who is muted.

## Terms of Use

Visitors must accept the terms before the proxy starts. Acceptance is stored in
`localStorage` under `nova:termsAccepted`. Bump `TERMS_VERSION` in
`public/app.js` when you change the terms, so everyone is asked again.

## License

[AGPL-3.0](LICENSE), inherited from Scramjet. If you host this publicly, you must offer
your source code to users. The home page links to this repo; if you change the code,
point that link in `public/index.html` at your own version.
