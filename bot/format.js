// Nova status bot - what the messages look like
//
// The status never includes Nova's address: share that with people yourself.

import { STATES } from "./monitor.js";

export function duration(ms) {
	const minutes = Math.floor(ms / 60000);
	if (minutes < 1) return "less than a minute";
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} h ${minutes % 60} min`;
	return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

export function percent(share) {
	if (share === null) return "no data yet";
	if (share === 1) return "100%";
	return `${(Math.floor(share * 10000) / 100).toFixed(2)}%`; // never round 99.999% up to 100%
}

// Discord shows <t:...> in each reader's own time zone; :R means "3 minutes ago".
const time = (ms, style) => `<t:${Math.floor(ms / 1000)}:${style}>`;

export function statusEmbed(summary, now = Date.now()) {
	if (!summary.state) {
		return { title: "✦ Nova status", description: "Checking…", color: 0x8b7bff };
	}
	const { emoji, label, color } = STATES[summary.state];
	const lines = [`**${emoji} ${label}**`];
	if (summary.since) {
		lines.push(`${summary.state === "up" ? "Up" : "Down"} for **${duration(now - summary.since)}**, since ${time(summary.since, "f")}`);
	}
	if (summary.state === "tunnel") lines.push("Nova is running, but the tunnel to the internet isn't working.");

	const fields = [
		{ name: "Uptime, 24 hours", value: percent(summary.uptime.day), inline: true },
		{ name: "7 days", value: percent(summary.uptime.week), inline: true },
		{ name: "30 days", value: percent(summary.uptime.month), inline: true },
	];
	if (summary.state === "up" && summary.ms !== null) fields.push({ name: "Response time", value: `${summary.ms} ms`, inline: true });
	if (summary.checkedAt) fields.push({ name: "Last checked", value: time(summary.checkedAt, "R"), inline: true });

	return {
		title: "✦ Nova status",
		description: lines.join("\n"),
		color,
		fields,
		footer: { text: "Checks every minute" + (summary.trackingSince ? ". Uptime counts from when the bot started tracking." : "") },
		timestamp: summary.checkedAt ? new Date(summary.checkedAt).toISOString() : undefined,
	};
}

// previousSince: when the state that just ended began.
export function changeMessage(state, previousSince, now = Date.now()) {
	if (state === "up") {
		const after = previousSince ? ` after ${duration(now - previousSince)} down` : "";
		return `${STATES.up.emoji} **Nova is back online**${after}.`;
	}
	if (state === "tunnel") return `${STATES.tunnel.emoji} **Nova can't be reached from the internet.** It's running, but the tunnel is down.`;
	return `${STATES.down.emoji} **Nova is offline.**`;
}
