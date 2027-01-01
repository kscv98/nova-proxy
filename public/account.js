// Nova Proxy - keeping accounts apart
//
// Bookmarks, history and the like are saved in the browser, which several people may
// share. "nova:owner" says whose they are. When that person logs out, or someone else
// signs in, they're encrypted and put away, and come back at that person's next login.
// Only the server knows each account's key and gives it to nobody else, so the next
// person can't read them with developer tools either.
//
// The free version has no accounts, so everyone using it in one browser shares its data.

"use strict";

const OWNER_KEY = "nova:owner"; // { id, key }
// These are about the browser, not a person. Everything else starting with "nova:" is
// someone's, so anything added later is kept apart unless it's listed here.
const BROWSER_KEYS = ["nova:termsAccepted", "nova:free", "nova:seen-version", "nova:tour", "nova:fireworks-off", "nova:device"];
const AFTER_LOGOUT_KEYS = ["nova:seen-version", "nova:tour", "nova:fireworks-off", "nova:device"];

let account = null; // whose Nova this page shows, from the server

const isPersonal = (key) => key.startsWith("nova:") && key !== OWNER_KEY && !BROWSER_KEYS.includes(key);
const savedEntries = (wanted) => Object.keys(localStorage).filter(wanted).map((key) => [key, localStorage.getItem(key)]);
const readOwner = () => readSaved(OWNER_KEY, null);
// False in a page left open after someone else signed in, which mustn't save over theirs.
const mayUse = (key) => !account || !isPersonal(key) || readOwner()?.id === account.id;

// ---------------------------------------------------------------------------
// The data that's put away: { id, iv, data }, encrypted
// ---------------------------------------------------------------------------
async function useVault(mode, run) {
	const db = await new Promise((resolve, reject) => {
		const request = indexedDB.open("nova-accounts", 1);
		request.onupgradeneeded = () => request.result.createObjectStore("vault", { keyPath: "id" });
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		return await new Promise((resolve, reject) => {
			const change = db.transaction("vault", mode);
			const request = run(change.objectStore("vault"));
			change.oncomplete = () => resolve(request?.result);
			change.onerror = change.onabort = () => reject(change.error);
		});
	} finally {
		db.close();
	}
}
const importKey = (key) => crypto.subtle.importKey("raw", Uint8Array.from(key.match(/../g), (byte) => parseInt(byte, 16)), "AES-GCM", false, ["encrypt", "decrypt"]);

async function sealData({ id, key }, entries) {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await importKey(key), new TextEncoder().encode(JSON.stringify(entries)));
	return { id, iv, data };
}
async function openData({ key }, { iv, data }) {
	return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await importKey(key), data)));
}

// Puts the current owner's data away. If the browser can't, it's lost rather than left
// for the next person.
async function putAway() {
	const owner = readOwner();
	if (!owner) return;
	try {
		const sealed = await sealData(owner, savedEntries(isPersonal));
		await useVault("readwrite", (store) => store.put(sealed));
	} catch (error) {
		console.warn("Couldn't keep this account's data:", error);
	}
}

// The server's answer empties all of this browser's storage for Nova, which is the only
// way to be sure no site's login is left. What should stay is put back afterwards.
async function emptyBrowser(address, keep, forgetId) {
	const vault = await useVault("readonly", (store) => store.getAll()).catch(() => []);
	const res = await fetch(address, { method: "DELETE" });
	if (!res.ok) throw new Error(`status ${res.status}`);
	localStorage.clear(); // for browsers that ignore the server's request
	sessionStorage.clear();
	for (const [key, value] of keep) try { localStorage.setItem(key, value); } catch {}
	const others = vault.filter((sealed) => sealed.id !== forgetId);
	if (others.length) await useVault("readwrite", (store) => { for (const sealed of others) store.put(sealed); }).catch((error) => console.warn("Couldn't keep the other accounts' data:", error));
}

// ---------------------------------------------------------------------------
// Switching
// ---------------------------------------------------------------------------
// Tells Nova's other browser tabs, which would stay with the old account until reloaded.
const accountChannel = new BroadcastChannel("nova:signed-out");
function reloadNova() {
	// An about:blank window lists its sites in its address. They were the last person's.
	if (location.hash) history.replaceState(null, "", location.pathname);
	location.reload();
}
accountChannel.addEventListener("message", reloadNova);

// Makes the saved data the given account's. True when the page can go on, false when it
// is about to reload. One browser tab at a time, or two could swap at once.
const useAccount = (next) => navigator.locks.request("nova-account", async () => {
	const owner = readOwner();
	const setOwner = () => localStorage.setItem(OWNER_KEY, JSON.stringify(next));
	if (owner?.id === next.id) {
		account = next;
		return true;
	}
	// Saved before Nova kept accounts apart. Nothing says whose it is, so it goes to the
	// first one to sign in.
	if (!owner && savedEntries(isPersonal).length) {
		setOwner();
		account = next;
		return true;
	}
	if (owner) {
		accountChannel.postMessage(null);
		await putAway();
		// The last person never logged out, so their site logins are still here too.
		await emptyBrowser("/api/site-data", savedEntries((key) => BROWSER_KEYS.includes(key)));
	}
	const sealed = await useVault("readonly", (store) => store.get(next.id)).catch(() => null);
	const entries = sealed ? await openData(next, sealed).catch(() => []) : [];
	for (const [key, value] of entries) if (isPersonal(key)) try { localStorage.setItem(key, value); } catch {}
	setOwner();
	account = next;
	if (!owner && !entries.length) return true; // nothing on this page came from anyone else
	reloadNova();
	return false;
});

// Logging out. Throws if the server can't be reached, with everything still in place.
async function leaveAccount(forget) {
	const id = readOwner()?.id;
	if (!forget) await putAway();
	await emptyBrowser("/api/session", savedEntries((key) => AFTER_LOGOUT_KEYS.includes(key)), forget ? id : undefined);
	accountChannel.postMessage(null);
}
