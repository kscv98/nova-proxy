// Nova Proxy - QR codes
//
// Made here in the browser, so no other service learns the address. Text is stored as
// bytes with the lowest error correction ("L"), which keeps the squares as big as
// possible: a code on a screen doesn't get dirty or torn.

"use strict";

// For sizes 1 to 25: error correction bytes per block, and the number of blocks.
const QR_CHECK_BYTES = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26];
const QR_BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12];

const alignmentAt = (version) => {
	if (version === 1) return [];
	const count = Math.floor(version / 7) + 2, last = version * 4 + 10;
	const step = Math.floor((version * 8 + count * 3 + 5) / (count * 4 - 4)) * 2;
	return [6, ...Array.from({ length: count - 1 }, (_, i) => last - (count - 2 - i) * step)];
};
// Bits left for data after all the fixed patterns.
function dataBits(version) {
	let bits = (16 * version + 128) * version + 64;
	if (version >= 2) {
		const count = Math.floor(version / 7) + 2;
		bits -= (25 * count - 10) * count - 55;
		if (version >= 7) bits -= 36;
	}
	return bits;
}

// Multiplying in the number system QR codes use, where every byte has an inverse.
function qrMultiply(a, b) {
	let result = 0;
	for (let i = 7; i >= 0; i--) {
		result = (result << 1) ^ ((result >>> 7) * 0x11d);
		result ^= ((b >>> i) & 1) * a;
	}
	return result;
}
function checkBytes(data, count) {
	const divisor = Array(count).fill(0);
	divisor[count - 1] = 1;
	for (let i = 0, root = 1; i < count; i++, root = qrMultiply(root, 2)) {
		for (let j = 0; j < count; j++) divisor[j] = qrMultiply(divisor[j], root) ^ (divisor[j + 1] ?? 0);
	}
	const rest = Array(count).fill(0);
	for (const byte of data) {
		const factor = byte ^ rest.shift();
		rest.push(0);
		divisor.forEach((part, i) => { rest[i] ^= qrMultiply(part, factor); });
	}
	return rest;
}

const QR_MASKS = [
	(x, y) => (x + y) % 2, (x, y) => y % 2, (x) => x % 3, (x, y) => (x + y) % 3,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2, (x, y) => (x * y) % 2 + (x * y) % 3,
	(x, y) => ((x * y) % 2 + (x * y) % 3) % 2, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2,
];

// Rows of true (dark) and false, or null if the text is too long.
function makeQr(text) {
	const bytes = [...new TextEncoder().encode(text)];
	let version = 1, room;
	for (; ; version++) {
		if (version > QR_BLOCKS.length) return null;
		room = Math.floor(dataBits(version) / 8) - QR_CHECK_BYTES[version - 1] * QR_BLOCKS[version - 1];
		if (4 + (version < 10 ? 8 : 16) + bytes.length * 8 <= room * 8) break;
	}
	const size = version * 4 + 17;

	// The text as bits: kind (4 = bytes), length, bytes, end, filler.
	const bits = [];
	const put = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
	put(4, 4);
	put(bytes.length, version < 10 ? 8 : 16);
	for (const byte of bytes) put(byte, 8);
	put(0, Math.min(4, room * 8 - bits.length));
	while (bits.length % 8) bits.push(0);
	for (let filler = 0xec; bits.length < room * 8; filler ^= 0xec ^ 0x11) put(filler, 8);
	const data = Array.from({ length: room }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(""), 2));

	// Split into blocks, each with its own check bytes, then take turns between them.
	const blockCount = QR_BLOCKS[version - 1], checks = QR_CHECK_BYTES[version - 1];
	const shortSize = Math.floor(room / blockCount), longBlocks = room % blockCount;
	const blocks = [];
	for (let i = 0, at = 0; i < blockCount; i++) {
		const part = data.slice(at, at += shortSize + (i >= blockCount - longBlocks ? 1 : 0));
		blocks.push({ part, check: checkBytes(part, checks) });
	}
	const all = [];
	for (let i = 0; i <= shortSize; i++) for (const { part } of blocks) if (i < part.length) all.push(part[i]);
	for (let i = 0; i < checks; i++) for (const { check } of blocks) all.push(check[i]);

	const dark = Array.from({ length: size }, () => Array(size).fill(false));
	const fixed = Array.from({ length: size }, () => Array(size).fill(false));
	const set = (x, y, on) => { if (x >= 0 && y >= 0 && x < size && y < size) { dark[y][x] = Boolean(on); fixed[y][x] = true; } };

	for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
	for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
		for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
			const ring = Math.max(Math.abs(dx), Math.abs(dy));
			set(cx + dx, cy + dy, ring !== 2 && ring !== 4);
		}
	}
	const spots = alignmentAt(version), end = spots.length - 1;
	spots.forEach((cx, i) => spots.forEach((cy, j) => {
		if ((!i && !j) || (!i && j === end) || (i === end && !j)) return; // the big corners are there
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
	}));
	if (version >= 7) {
		let rest = version;
		for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >>> 11) * 0x1f25);
		const info = (version << 12) | rest;
		for (let i = 0; i < 18; i++) {
			const a = size - 11 + (i % 3), b = Math.floor(i / 3);
			set(a, b, (info >>> i) & 1);
			set(b, a, (info >>> i) & 1);
		}
	}
	const setFormat = (mask) => {
		const value = (1 << 3) | mask; // 1 is level "L"
		let rest = value;
		for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >>> 9) * 0x537);
		const info = ((value << 10) | rest) ^ 0x5412, bit = (i) => (info >>> i) & 1;
		for (let i = 0; i <= 5; i++) set(8, i, bit(i));
		set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
		for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
		for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
		for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
		set(8, size - 8, true);
	};
	setFormat(0); // keeps these squares free for now

	// The bits go up and down in columns two wide, from the right.
	let next = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let step = 0; step < size; step++) {
			const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
			for (const x of [right, right - 1]) {
				if (fixed[y][x] || next >= all.length * 8) continue;
				dark[y][x] = ((all[next >>> 3] >>> (7 - (next & 7))) & 1) === 1;
				next++;
			}
		}
	}

	// Flip squares in one of eight patterns, whichever is easiest for a camera.
	const flip = (mask) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && QR_MASKS[mask](x, y) === 0) dark[y][x] = !dark[y][x]; };
	let best = 0, lowest = Infinity;
	for (let mask = 0; mask < 8; mask++) {
		flip(mask);
		setFormat(mask);
		const penalty = qrPenalty(dark);
		if (penalty < lowest) [best, lowest] = [mask, penalty];
		flip(mask);
	}
	flip(best);
	setFormat(best);
	return dark;
}

function qrPenalty(dark) {
	const size = dark.length;
	let penalty = 0, total = 0;
	const columns = dark[0].map((_, x) => dark.map((row) => row[x]));
	for (const line of [...dark, ...columns]) {
		const text = line.map(Number).join("");
		for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) penalty += run.length - 2;
		for (const _ of text.matchAll(/(?=00001011101|10111010000)/g)) penalty += 40; // looks like a corner
	}
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
		total += dark[y][x];
		if (x && y && dark[y][x] === dark[y - 1][x] && dark[y][x] === dark[y][x - 1] && dark[y][x] === dark[y - 1][x - 1]) penalty += 3;
	}
	return penalty + Math.floor(Math.abs(total / size ** 2 - 0.5) * 20) * 10;
}

// Always black on white with a white edge, which cameras need.
function drawQr(canvas, text) {
	const code = makeQr(text);
	if (!code) return false;
	const edge = 4, side = code.length + edge * 2, scale = Math.max(3, Math.floor(480 / side));
	canvas.width = canvas.height = side * scale;
	const pen = canvas.getContext("2d");
	pen.fillStyle = "#fff";
	pen.fillRect(0, 0, canvas.width, canvas.height);
	pen.fillStyle = "#000";
	code.forEach((row, y) => row.forEach((on, x) => { if (on) pen.fillRect((x + edge) * scale, (y + edge) * scale, scale, scale); }));
	return true;
}
