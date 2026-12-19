# Nova status bot

A Discord bot that checks Nova every minute and shows:

- 🟢 Online, 🟠 unreachable from the internet (the tunnel is down) or 🔴 offline
- how long it has been up or down
- uptime over the last 24 hours, 7 days and 30 days
- how long Nova took to answer

It does this in three places: the bot's own status ("Watching Nova: Online"), the
`/status` command anyone in your server can use, and, if you choose a channel, one
status message it keeps up to date plus a post whenever Nova goes down or comes back.

It never shows Nova's address. You decide who gets that.

## 1. Make the bot on Discord

1. Go to https://discord.com/developers/applications and click **New Application**.
   Name it something like `Nova Status`.
2. Open **Bot** on the left. Click **Reset Token**, then **Copy**.
   This token is the bot's password. Don't paste it in Discord, in a chat or on GitHub.
3. Open **OAuth2** on the left. Under **OAuth2 URL Generator**, tick `bot` and
   `applications.commands`. Under **Bot Permissions**, tick **View Channels**,
   **Send Messages** and **Embed Links**.
4. Open the link at the bottom and add the bot to your server.

The bot doesn't need any of the "Privileged Gateway Intents". It never reads messages.

## 2. Settings

Add these to Nova's `.env` (the same file as `ADMIN_KEY`):

```
DISCORD_TOKEN=the token you copied
DISCORD_STATUS_CHANNEL_ID=
DISCORD_GUILD_ID=
```

For the two IDs, turn on **Developer Mode** in Discord (Settings > Advanced). Then
right-click the channel for status updates > **Copy Channel ID**, and right-click
your server's icon > **Copy Server ID**. Both are optional: without a channel there
is only `/status`, and without a server ID `/status` can take a while to appear.

## 3. Run it

Run it on the same computer as Nova, in its own Terminal window, while Nova and the
tunnel are running:

```
cd ~/nova-proxy
npm run bot
```

It finds the Cloudflare quick tunnel's address by itself, even after the address
changes. For a permanent address, set `STATUS_PUBLIC_URL=https://your.address`.

## Good to know

- **If the computer sleeps or turns off, the bot goes offline too.** The status
  message keeps saying "Last checked …", so people can see it's out of date.
- A change only counts after two checks in a row, so a single hiccup doesn't post an alert.
- Time when the bot wasn't running doesn't count towards the uptime, either way.
- The timeline is saved in `data/uptime.json`, so it survives restarts.
- If the token ever leaks, click **Reset Token** in the Developer Portal right away.
