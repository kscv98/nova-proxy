// Nova Proxy - ready-made colors, shared by Nova and the admin page

"use strict";

const THEMES = {
	Nova: { accent: "#8b7bff", accent2: "#5ec8ff", bg: "#0b0d17", panel: "#151829" },
	Ember: { accent: "#ff7a45", accent2: "#ffc53d", bg: "#160d0b", panel: "#271713" },
	Forest: { accent: "#4ade80", accent2: "#a3e635", bg: "#0a130e", panel: "#13221a" },
	Ocean: { accent: "#38bdf8", accent2: "#2dd4bf", bg: "#07131c", panel: "#0f2230" },
	Rose: { accent: "#fb7185", accent2: "#f0abfc", bg: "#170b12", panel: "#28141f" },
	Paper: { accent: "#5b4be0", accent2: "#0284c7", bg: "#f4f4f8", panel: "#ffffff" },
};
const COLORS = ["accent", "accent2", "bg", "panel"];

// How bright a color looks, 0 to 1 (the WCAG formula).
function brightness(hex) {
	const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
		.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
// Text turns dark or light by itself, so no choice of colors makes it unreadable.
const textOn = (hex) => brightness(hex) > 0.3 ? "#14161f" : "#eceef7";

function paintColors(theme) {
	const set = (name, value) => document.documentElement.style.setProperty(name, value);
	set("--accent", theme.accent);
	set("--accent-2", theme.accent2);
	set("--on-accent", textOn(theme.accent));
	set("--bg", theme.bg);
	set("--panel", theme.panel);
	set("--text", textOn(theme.panel));
	set("--on-bg", textOn(theme.bg));
	set("--muted", `color-mix(in srgb, ${textOn(theme.panel)} 62%, ${theme.panel})`);
	set("--border", `color-mix(in srgb, ${textOn(theme.panel)} 16%, ${theme.panel})`);
	set("--glow", `color-mix(in srgb, ${theme.accent} 22%, ${theme.bg})`);
	set("--strip", `color-mix(in srgb, ${theme.bg} 80%, black)`);
	// Green and yellow text needs darker versions on a light background.
	document.documentElement.classList.toggle("light", brightness(theme.panel) > 0.3);
}
