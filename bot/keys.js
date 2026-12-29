// Nova Discord bot - lets people make their own key
//
// The bot asks Nova for the key, and Nova decides: it's Nova that remembers who
// already made one, so restarting or changing the bot can't get anyone a second.
// Nothing here knows about discord.js, so it can be tested on its own.

import { createHmac } from "node:crypto";

// Proves to Nova that it's really the bot asking. Both read DISCORD_TOKEN from the
// same .env, so they can each work this out and there's no extra password to set up.
// It can only make keys: it doesn't open the admin page.
export const botSecret = (token) => createHmac("sha256", token).update("nova-bot-makes-keys").digest("hex");

// Asks Nova for a key and returns the private answer for that person.
// user: { id, username } from Discord. The id never changes, the username can.
export async function requestKey({ novaUrl, token, user, fetchFn = fetch }) {
	let status, body;
	try {
		const res = await fetchFn(new URL("/api/bot/keys", novaUrl), {
			method: "POST",
			headers: { Authorization: `Bearer ${botSecret(token)}`, "Content-Type": "application/json" },
			body: JSON.stringify({ id: user.id, username: user.username }),
			signal: AbortSignal.timeout(10 * 1000),
		});
		status = res.status;
		body = await res.json();
	} catch {
		return "🔴 Nova isn't answering right now, so I couldn't make your key. Try again later.";
	}
	if (status === 201) {
		return `🔑 **Your Nova key:** \`${body.key}\`\n` +
			`Your name in Nova is **${body.name.replaceAll("_", "\\_")}**.\n\n` +
			"**Save it now.** Only you can see this message, it goes away, and I can't show the key again. " +
			"You can only make one, and it's just for you: whatever is done with it counts as you.";
	}
	if (body?.reason === "blocked") return "🚫 Oh no! Your key is blocked! DM the owner if you think this is a mistake.";
	if (body?.reason === "already-made") return "You already made a key, and it's one per person. If you lost it, ask the owner.";
	if (body?.reason === "name-taken") return "There's already a key with your username. If it isn't yours, ask the owner to make you one.";
	if (status === 401) return "Nova didn't recognize me. The owner needs to restart Nova and the bot so both use the same settings.";
	return "Something went wrong, so I couldn't make your key. Tell the owner.";
}
