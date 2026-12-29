// Nova status bot - the Discord side. Start with: npm run bot
//
// Run it on the same computer as Nova. Every minute it checks Nova, then:
//   - sets the bot's own status ("Watching Nova: Online")
//   - edits one status message in DISCORD_STATUS_CHANNEL_ID, if set
//   - posts there when Nova goes down or comes back
// Anyone in the server can use /status. In DISCORD_KEY_CHANNEL_ID, if set, people can
// use /key to make themselves one key.
//
// If this computer sleeps or switches off, the bot goes offline with it. The
// status message then says "Last checked 2 hours ago", so it can't quietly lie.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ActivityType, Client, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { requestKey } from "./keys.js";
import { createMonitor, MINUTE, STATES } from "./monitor.js";
import { changeMessage, statusEmbed } from "./format.js";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = process.env;
if (!env.DISCORD_TOKEN) {
	console.error("Set DISCORD_TOKEN in .env first. The setup steps are in bot/README.md.");
	process.exit(1);
}
const dataDir = env.DATA_DIR || fileURLToPath(new URL("../data/", import.meta.url));
mkdirSync(dataDir, { recursive: true, mode: 0o700 });

// --- saved state: the timeline, and which message to keep editing ---
const files = { timeline: join(dataDir, "uptime.json"), bot: join(dataDir, "bot.json") };
const load = (file, fallback) => {
	try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; }
};
const save = (file, data) => {
	writeFileSync(file + ".tmp", JSON.stringify(data));
	renameSync(file + ".tmp", file);
};
const saved = load(files.bot, {});

const novaUrl = `http://127.0.0.1:${env.PORT || 8080}`;
const monitor = createMonitor({
	localUrl: novaUrl,
	publicUrl: env.STATUS_PUBLIC_URL || "auto",
	timeline: load(files.timeline, []),
});

// --- Discord ---
const client = new Client({ intents: [GatewayIntentBits.Guilds] }); // reads nothing people write

const commands = [{ name: "status", description: "Is Nova online? Shows its uptime too." }];
if (env.DISCORD_KEY_CHANNEL_ID) commands.push({ name: "key", description: "Make your own Nova key. One per person, and only you see it." });

async function registerCommands() {
	// A command for one server appears at once. A global one can take a while.
	if (env.DISCORD_GUILD_ID) await client.application.commands.set(commands, env.DISCORD_GUILD_ID);
	else await client.application.commands.set(commands);
}

let warned = false;
const warnOnce = (message) => {
	if (!warned) console.error(message);
	warned = true;
};

async function statusChannel() {
	if (!env.DISCORD_STATUS_CHANNEL_ID) return null;
	const channel = await client.channels.fetch(env.DISCORD_STATUS_CHANNEL_ID).catch(() => null);
	if (!channel?.isTextBased()) {
		warnOnce("Can't find DISCORD_STATUS_CHANNEL_ID, or it isn't a text channel. Check the ID and that the bot can see that channel.");
		return null;
	}
	return channel;
}

// Edit the same message every minute instead of posting a new one.
async function updateStatusMessage(channel) {
	const embeds = [statusEmbed(monitor.summary())];
	if (saved.channelId === channel.id && saved.messageId) {
		const message = await channel.messages.fetch(saved.messageId).catch(() => null);
		if (message) return message.edit({ embeds });
	}
	const message = await channel.send({ embeds });
	Object.assign(saved, { channelId: channel.id, messageId: message.id });
	save(files.bot, saved);
}

async function tick() {
	const before = monitor.summary().since;
	const change = await monitor.check();
	save(files.timeline, monitor.timeline);

	const { state } = monitor.summary();
	client.user.setPresence({
		status: state === "up" ? "online" : state === "tunnel" ? "idle" : "dnd",
		activities: [{ name: `Nova: ${STATES[state].label}`, type: ActivityType.Watching }],
	});

	const channel = await statusChannel();
	if (!channel) return;
	try {
		if (change.changed) await channel.send(changeMessage(change.state, before));
		await updateStatusMessage(channel);
		warned = false;
	} catch (err) {
		warnOnce(`Can't post in the status channel (${err.message}). Give the bot "Send Messages" and "Embed Links" there.`);
	}
}

// Who can see the channel decides who can get a key, so it only works in there.
async function giveKey(interaction) {
	const flags = MessageFlags.Ephemeral; // only that person sees the answer
	if (!env.DISCORD_KEY_CHANNEL_ID || interaction.channelId !== env.DISCORD_KEY_CHANNEL_ID) {
		return interaction.reply({ content: "You can't make a key in this channel.", flags });
	}
	// First, so a key is only made once Discord is ready to show it.
	await interaction.deferReply({ flags });
	await interaction.editReply(await requestKey({ novaUrl, token: env.DISCORD_TOKEN, user: interaction.user }));
}

client.on(Events.InteractionCreate, async (interaction) => {
	if (!interaction.isChatInputCommand()) return;
	try {
		if (interaction.commandName === "status") await interaction.reply({ embeds: [statusEmbed(monitor.summary())] });
		if (interaction.commandName === "key") await giveKey(interaction);
	} catch (err) {
		console.error(`Couldn't answer /${interaction.commandName}:`, err.message);
	}
});

client.once(Events.ClientReady, async () => {
	console.log(`Nova status bot signed in as ${client.user.tag}`);
	await registerCommands().catch((err) => console.error("Couldn't add the commands:", err.message));
	const loop = async () => {
		try { await tick(); } catch (err) { console.error("Check failed:", err.message); }
		setTimeout(loop, MINUTE);
	};
	loop();
});

process.on("unhandledRejection", (err) => console.error("Unexpected error:", err?.message ?? err));
const stop = () => client.destroy().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

client.login(env.DISCORD_TOKEN).catch((err) => {
	console.error("Discord refused to sign the bot in:", err.message);
	console.error("Check DISCORD_TOKEN in .env. If you pasted it anywhere public, reset it in the Developer Portal.");
	process.exit(1);
});
