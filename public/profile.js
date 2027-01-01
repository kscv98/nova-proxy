// Nova Proxy - the round profile icon and what's behind it
//
// The username and look are saved in this browser with the rest of the account's data
// (see account.js) and never sent to Nova. The name on the key stays what it is.

"use strict";

const PROFILE_KEY = "nova:profile";
const PROFILE_COLORS = ["#689f38", "#0288d1", "#7b61ff", "#c2185b", "#e64a19", "#00897b", "#f9a825", "#546e7a"];
const PROFILE_EMOJI = ["😎", "🦊", "🐱", "🐸", "🐼", "🦉", "🐉", "🐎", "🌊", "⚡", "🔥", "🌙", "🚀", "🎮", "🎧", "⚽"];
const NAME_LENGTH = 24;
const PICTURE_SIZE = 128;

const keyName = () => signedInName || (usingFree ? "Guest" : "Nova");
// Everyone starts with a color of their own, worked out from their name.
const usualColor = () => PROFILE_COLORS[[...keyName()].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % PROFILE_COLORS.length];

// Checked, because it can come from an imported file.
function readProfile(saved = readSaved(PROFILE_KEY, {})) {
	return {
		name: typeof saved?.name === "string" ? saved.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_LENGTH) : "",
		color: PROFILE_COLORS.includes(saved?.color) ? saved.color : "",
		emoji: PROFILE_EMOJI.includes(saved?.emoji) ? saved.emoji : "",
		image: typeof saved?.image === "string" && saved.image.length < 60000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(saved.image) ? saved.image : "",
	};
}
const shownName = () => readProfile().name || keyName();

function drawAvatar(node, { color, emoji, image }) {
	const back = color || usualColor();
	node.style.background = image ? `center / cover url("${image}")` : back;
	node.style.color = textOn(back);
	node.textContent = image ? "" : emoji || [...shownName()][0].toUpperCase();
	node.classList.toggle("emoji", Boolean(emoji && !image));
}

function changeProfile(changes) {
	if (!save(PROFILE_KEY, { ...readProfile(), ...changes })) toast("This browser's storage is full, so that wasn't saved.");
	renderProfile();
}

let usage = null; // the server's latest answer, from showDataLeft
function renderProfile() {
	const profile = readProfile();
	drawAvatar($("profile-icon"), profile);
	$("profile-btn").title = `Profile: ${shownName()}`;
	if (!$("profile-dialog").open) return;
	drawAvatar($("profile-picture"), profile);
	$("profile-shown").textContent = shownName();
	const type = usage && { ...MEMBER_NAMES, normal: "Normal key", free: "Free version" }[usage.type];
	$("profile-type").textContent = type ?? "";
	$("profile-type").hidden = !type;
	if (document.activeElement !== $("profile-name")) $("profile-name").value = profile.name;
	$("profile-name").placeholder = keyName();
	const facts = [
		signedInName && ["Name on your key", signedInName],
		MEMBER_NAMES[usage?.type] && ["Membership", $("membership").textContent.replace(/^(Member|Membership|Elite) (until |ends )?/, "").replace("forever", "Forever")],
		usage && !customWisp() && ["Data today", `${formatBytes(Math.min(usage.used, usage.limit))} of ${formatBytes(usage.limit)} used`],
		["Bookmarks", String(readBookmarks().length)],
	].filter(Boolean);
	$("profile-facts").replaceChildren(...facts.flatMap(([name, value]) => [make("dt", {}, name), make("dd", {}, value)]));
	for (const button of $("profile-colors").children) button.setAttribute("aria-pressed", button.dataset.color === (profile.color || usualColor()));
	for (const button of $("profile-emoji").children) button.setAttribute("aria-pressed", !profile.image && button.dataset.emoji === profile.emoji);
	$("profile-no-image").hidden = !profile.image;
}

function openProfile() {
	closeMenu();
	$("profile-name").value = readProfile().name;
	$("profile-dialog").showModal();
	renderProfile();
}
$("profile-btn").addEventListener("click", openProfile);
// Clicking next to it closes it, like a menu.
$("profile-dialog").addEventListener("pointerdown", (e) => {
	const { left, right, top, bottom } = $("profile-dialog").getBoundingClientRect();
	if (e.target === $("profile-dialog") && (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom)) $("profile-dialog").close();
});

const COLOR_NAMES = ["Green", "Blue", "Purple", "Pink", "Orange", "Teal", "Yellow", "Gray"];
$("profile-colors").append(...PROFILE_COLORS.map((color, i) => {
	const button = make("button", { type: "button", title: COLOR_NAMES[i], ariaLabel: COLOR_NAMES[i] });
	button.dataset.color = color;
	button.style.background = color;
	button.addEventListener("click", () => changeProfile({ color, image: "" }));
	return button;
}));
$("profile-emoji").append(...["", ...PROFILE_EMOJI].map((emoji) => {
	const button = make("button", { type: "button", title: emoji ? "" : "Your first letter" }, emoji || "Aa");
	button.dataset.emoji = emoji;
	button.addEventListener("click", () => changeProfile({ emoji, image: "" }));
	return button;
}));
$("profile-name").addEventListener("input", (e) => changeProfile({ name: e.target.value }));
$("profile-form").addEventListener("submit", (e) => { e.preventDefault(); $("profile-name").blur(); });

// The middle of the picture, small. Redrawing drops hidden details such as where it was taken.
$("profile-image").addEventListener("change", async (e) => {
	const [file] = e.target.files;
	e.target.value = ""; // so the same file can be picked again
	if (!file) return;
	try {
		const picture = await createImageBitmap(file);
		const side = Math.min(picture.width, picture.height);
		const canvas = make("canvas", { width: PICTURE_SIZE, height: PICTURE_SIZE });
		const pen = canvas.getContext("2d");
		pen.fillStyle = "#fff"; // JPEG has no transparency
		pen.fillRect(0, 0, PICTURE_SIZE, PICTURE_SIZE);
		pen.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
		changeProfile({ image: canvas.toDataURL("image/jpeg", 0.85) });
	} catch {
		toast("That picture couldn't be used. Try a JPG or PNG.");
	}
});
$("profile-no-image").addEventListener("click", () => { changeProfile({ image: "" }); $("profile-name").focus(); });
$("profile-settings").addEventListener("click", () => { $("profile-dialog").close(); openPage("settings"); });
$("profile-out").addEventListener("click", () => { $("profile-dialog").close(); askSignOut(); });

// Another window changed it.
addEventListener("storage", (e) => { if (e.key === PROFILE_KEY && !$("bar").hidden) renderProfile(); });
