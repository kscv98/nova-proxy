// Nova Proxy - muting one tab
//
// A page can't mute a frame, so Nova mutes everything inside it that makes sound:
// - Players (video and audio). The site is still told what *it* set, or its own mute
//   button would get confused, and that comes back when the tab is unmuted.
// - Web Audio, which games use. Nova puts a volume control in front of the speakers.

"use strict";

const PLAYERS_MUTED = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted");
const siteWants = new WeakMap(); // player -> what the site set, only while its tab is muted

function silence(tab, player) {
	if (tab.muted) {
		if (!siteWants.has(player)) siteWants.set(player, PLAYERS_MUTED.get.call(player));
		PLAYERS_MUTED.set.call(player, true);
	} else if (siteWants.has(player)) {
		PLAYERS_MUTED.set.call(player, siteWants.get(player));
		siteWants.delete(player);
	}
}

// Runs before the site's own code, in every page and frame of a tab.
function watchSound(tab, page) {
	const players = page.HTMLMediaElement?.prototype;
	if (players) {
		Object.defineProperty(players, "muted", {
			...PLAYERS_MUTED,
			get() { return siteWants.has(this) ? siteWants.get(this) : PLAYERS_MUTED.get.call(this); },
			set(value) {
				if (!tab.muted) return PLAYERS_MUTED.set.call(this, value);
				silence(tab, this);
				siteWants.set(this, Boolean(value));
			},
		});
		// Before the first sound of a video that starts by itself.
		page.document.addEventListener("loadstart", (e) => { if (tab.muted && e.target instanceof page.HTMLMediaElement) silence(tab, e.target); }, true);
	}
	const nodes = page.AudioNode?.prototype;
	if (!nodes) return;
	const { connect, disconnect } = nodes;
	const volumes = new WeakMap(); // audio context -> our volume control
	const volumeFor = (node, target) => {
		const { context } = node;
		if (target !== context.destination || context instanceof page.OfflineAudioContext) return null; // that one makes files, not sound
		let volume = volumes.get(context);
		if (!volume) {
			volume = context.createGain();
			volume.gain.value = tab.muted ? 0 : 1;
			connect.call(volume, target);
			volumes.set(context, volume);
			tab.volumes.push(new WeakRef(volume)); // weak, so closed pages can be forgotten
		}
		return volume;
	};
	nodes.connect = function (target, ...rest) {
		const volume = volumeFor(this, target);
		if (!volume) return connect.call(this, target, ...rest);
		connect.call(this, volume, ...rest);
		return target;
	};
	nodes.disconnect = function (...args) {
		if (args[0] instanceof page.AudioDestinationNode && volumes.has(this.context)) args[0] = volumes.get(this.context);
		return disconnect.apply(this, args);
	};
}

function playersIn(page) {
	try {
		return [...page.document.querySelectorAll("video, audio"), ...Array.from({ length: page.length }, (_, i) => playersIn(page[i])).flat()];
	} catch {
		return []; // not ours to touch, such as a browser error page
	}
}

function setMuted(tab, muted) {
	tab.muted = muted;
	for (const player of new Set([...tab.media, ...playersIn(tab.iframe.contentWindow)])) silence(tab, player);
	tab.volumes = tab.volumes.filter((ref) => ref.deref());
	for (const ref of tab.volumes) ref.deref().gain.value = muted ? 0 : 1;
	renderTabs();
	renderMedia();
	if (!tabsAllowed) toast(muted ? "Muted." : "Sound is back on."); // there's no tab to show it on
}

// The speaker on a tab: shown while it plays sound or is muted. Click it to switch.
const SPEAKER = "M4 10v4h3l5 4V6l-5 4zM16 9a4 4 0 0 1 0 6M18.500 6.500a8 8 0 0 1 0 11";
const SPEAKER_OFF = "M4 10v4h3l5 4V6l-5 4zM16 10l5 5M21 10l-5 5";
function renderSound() {
	if (!tabsAllowed) return;
	const heard = new Set(playing().filter(({ player }) => !player.paused && !player.muted).map(({ tab }) => tab));
	for (const tab of tabs) {
		const speaker = tab.button?.querySelector(".tab-sound");
		if (!speaker) continue;
		const state = tab.muted ? "muted" : heard.has(tab) ? "on" : "";
		if (speaker.dataset.state === state) continue;
		speaker.dataset.state = state;
		speaker.hidden = !state;
		speaker.title = tab.muted ? "Unmute tab" : "Mute tab";
		speaker.replaceChildren(drawIcon(tab.muted ? SPEAKER_OFF : SPEAKER));
	}
}
