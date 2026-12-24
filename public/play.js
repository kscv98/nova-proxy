// Nova Proxy - runs one game inside play.html
//
// The CDN sends .html files as plain text, so pointing an iframe at one shows its
// code instead of the game. We download that text and write it into this page.
// The server sends this page with PLAY_PAGE_POLICY (security.js), which locks it
// away from the rest of Nova and lets it load files from the CDN only.

"use strict";

(() => {
	const id = new URLSearchParams(location.search).get("game");
	const game = NOVA_GAMES.find((entry) => entry.id === id);
	const fail = (text) => { document.getElementById("message").textContent = text; };
	if (!game) return fail("That game doesn't exist.");
	if (window.parent === window) return fail("Open games from Nova's Games page.");

	// Locked-in pages get an error when they touch localStorage, which breaks many
	// games. Give them a stand-in, and send changes to Nova to keep.
	function addStorage(saved) {
		let values = {};
		try { values = JSON.parse(saved) ?? {}; } catch {}
		const items = new Map(Object.entries(values));
		let timer = null;
		const changed = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				window.parent.postMessage({ type: "nova:save", save: JSON.stringify(Object.fromEntries(items)) }, "*");
			}, 200);
		};
		const methods = {
			getItem: (key) => items.get(String(key)) ?? null,
			setItem: (key, value) => { items.set(String(key), String(value)); changed(); },
			removeItem: (key) => { items.delete(String(key)); changed(); },
			clear: () => { items.clear(); changed(); },
			key: (index) => [...items.keys()][index] ?? null,
		};
		// Games also write localStorage.score = 5, so plain properties must work too.
		const storage = new Proxy({}, {
			get: (_, key) => key === "length" ? items.size : methods[key] ?? items.get(key),
			set: (_, key, value) => { methods.setItem(key, value); return true; },
			has: (_, key) => key in methods || items.has(key),
			deleteProperty: (_, key) => { methods.removeItem(key); return true; },
			ownKeys: () => [...items.keys()],
			getOwnPropertyDescriptor: (_, key) => items.has(key)
				? { value: items.get(key), writable: true, enumerable: true, configurable: true }
				: undefined,
		});
		Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
	}

	// WebGL refuses pictures from another address unless they're requested with
	// crossOrigin. And "/ball.png" means the top of the CDN, not the game's folder.
	function fixImages() {
		const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
		Object.defineProperty(HTMLImageElement.prototype, "src", {
			...src,
			set(value) {
				const url = String(value).replace(/^\/(?!\/)/, game.cdn);
				if (!/^(data|blob):/i.test(url)) this.crossOrigin = "anonymous";
				src.set.call(this, url);
			},
		});
	}

	async function start(saved) {
		try {
			const res = await fetch(game.cdn + "index.html");
			if (!res.ok) throw new Error(`status ${res.status}`);
			const html = await res.text();
			addStorage(saved);
			fixImages();
			// <base> makes the game's own relative links ("js/game.js") point at the CDN.
			const base = `<base href="${game.cdn}">`;
			document.open();
			document.write(/<head[^>]*>/i.test(html)
				? html.replace(/<head[^>]*>/i, (head) => head + base)
				: html.replace(/^\s*(<!doctype[^>]*>)?/i, (doctype) => doctype + base));
			document.close();
		} catch (err) {
			console.error(err);
			fail("Couldn't load this game. Your network may block cdn.jsdelivr.net.");
		}
	}

	let started = false;
	addEventListener("message", ({ source, data }) => {
		if (started || source !== window.parent || data?.type !== "nova:start") return;
		started = true;
		start(data.save);
	});
	window.parent.postMessage({ type: "nova:ready" }, "*");
})();
