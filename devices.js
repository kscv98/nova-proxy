// Nova Proxy - "Send to your device"
//
// A small mailbox per key: pages sent from one device wait here until the other one
// asks. Only in memory, so nothing is written to disk and a restart empties it. Each
// person only ever sees devices and pages of their own key.

const DEVICES_KEPT = 10; // per key
const WAITING_KEPT = 10; // per device
const FORGET_MS = 7 * 24 * 60 * 60 * 1000;
const DEVICE_ID = /^[0-9a-f]{32}$/;

const isWebAddress = (url) => { try { return url.length <= 2000 && /^https?:$/.test(new URL(url).protocol); } catch { return false; } };
const textOf = (value, length) => (typeof value === "string" ? value : "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, length);

export function createMailboxes({ now = Date.now } = {}) {
	const people = new Map(); // key name -> Map(device id -> { name, seen, waiting })

	function devicesOf(who) {
		const devices = people.get(who) ?? new Map();
		for (const [id, { seen }] of devices) if (now() - seen > FORGET_MS) devices.delete(id);
		return devices;
	}

	// A device says it's here. Gives its owner's other devices, and what was sent to it.
	function checkIn(who, { id, name } = {}) {
		if (typeof id !== "string" || !DEVICE_ID.test(id)) return { status: 400 };
		const devices = devicesOf(who);
		const waiting = devices.get(id)?.waiting ?? [];
		if (!devices.has(id) && devices.size >= DEVICES_KEPT) {
			const [oldest] = [...devices].sort(([, a], [, b]) => a.seen - b.seen)[0];
			devices.delete(oldest);
		}
		devices.set(id, { name: textOf(name, 40) || "A device", seen: now(), waiting: [] });
		people.set(who, devices);
		const others = [...devices].filter(([other]) => other !== id).map(([other, device]) => ({ id: other, name: device.name, seen: device.seen }));
		return { status: 200, devices: others.sort((a, b) => b.seen - a.seen), waiting };
	}

	function send(who, { from, to, url, title } = {}) {
		const devices = devicesOf(who);
		const sender = devices.get(from), target = devices.get(to);
		if (typeof url !== "string" || !isWebAddress(url)) return { status: 400 };
		if (!sender || !target || from === to) return { status: 404 };
		if (target.waiting.length >= WAITING_KEPT) return { status: 429 };
		target.waiting.push({ url, title: textOf(title, 100), from: sender.name, at: now() });
		return { status: 200 };
	}

	return { checkIn, send };
}
