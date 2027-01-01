// Nova Proxy - the walkthrough
//
// Points at the real buttons one by one. New visitors see it once by itself; everyone
// can open it from the menu, the settings and the "What's new" popup.

"use strict";

const TOUR_KEY = "nova:tour"; // "new" until a new visitor has seen it, then "done"

const seen = (...ids) => ids.map($).find((node) => node.getClientRects().length);
const keysFor = (id) => keysText(shortcutFor(actionById(id)));
const feature = (name, text, id) => make("li", {}, make("b", {}, name), id && canUse(actionById(id)) && shortcutFor(actionById(id)) ? make("kbd", {}, keysFor(id)) : "", make("span", {}, text));

// A mouse with its right button lit up.
function rightClickPicture() {
	const mouse = drawIcon("M12 3a6 6 0 0 0-6 6v6a6 6 0 0 0 12 0V9a6 6 0 0 0-6-6zM12 3v7M6 10h12");
	const button = document.createElementNS("http://www.w3.org/2000/svg", "path");
	button.setAttribute("d", "M12 3a6 6 0 0 1 6 6v1h-6z");
	button.setAttribute("class", "lit");
	mouse.prepend(button);
	return mouse;
}
const noMouse = () => matchMedia("(hover: none)").matches;

// at: what to point at. Steps whose target isn't there, or that need a member key, are skipped.
const TOUR = [
	{
		title: "Welcome to Nova",
		body: () => [
			make("div", { className: "tour-route", ariaHidden: "true" }, make("span", {}, "You"), make("i"), make("span", { className: "nova" }, "✦ Nova"), make("i"), make("span", {}, "Website")),
			make("p", {}, "Nova opens websites for you. Your browser asks Nova, Nova fetches the site, and it shows up here. The site sees Nova's address instead of yours."),
			make("p", {}, "Here's a quick look around. It takes about a minute."),
		],
	},
	{
		title: "Search or type an address",
		at: () => seen("home-input", "bar-form"),
		body: () => ["Type a site like wikipedia.org, or anything you want to search for. Click the empty box to see your most frequent searches."],
	},
	{
		title: () => noMouse() ? "Press and hold a tab" : "Right-click a tab",
		at: () => seen("tabs") && ($("tab-list").querySelector(".tab.active") ?? $("tabs")),
		body: () => [
			make("div", { className: "tour-click" }, noMouse() ? "" : rightClickPicture(), make("p", {}, "Every tab has a hidden menu. This is where you find:")),
			make("ul", {},
				feature("Mute", "just that tab", "mute"),
				feature("Split view", "two sites side by side"),
				feature("Groups", "keep tabs together and hide them", "new-group"),
				feature("Pin", "comes back next time"),
				feature("Duplicate", "or close all the tabs to the right")),
			make("p", {}, `${noMouse() ? "Holding" : "Right-clicking"} works on groups and bookmarks too.`),
			make("p", {}, `Closed one by accident? ${shortcutFor(actionById("reopen-tab")) ? `Press ${keysFor("reopen-tab")}.` : "Reopen it from the menu."}`),
		],
	},
	{
		title: "Keep your favorite sites",
		at: () => seen("star-btn"),
		body: () => ["Open a site and click the star to bookmark it. It lands in the bar below, where you can right-click it to put it in a folder. The settings have more looks for your home screen."],
	},
	{
		title: "Your data for today",
		at: () => seen("data-left"),
		body: () => ["This is how much you can still load today. Videos use the most, so a lower quality makes it last longer. It fills up again every day. Click it for the details."],
	},
	{
		title: "This is you",
		at: () => seen("profile-btn"),
		body: () => ["Click it to see your account, pick a username and change how your icon looks. You log out here too."],
	},
	{
		title: "Everything else is in here",
		at: () => seen("menu-btn"),
		body: () => [make("ul", {},
			feature("Reader mode", "only the article, without the clutter", "reader"),
			feature("Screenshot", "saves a picture of the site", "screenshot"),
			feature("about:blank", "opens a site without Nova's name on the tab", "blank-tab"),
			feature("Performance", "your ping and how fast sites load", "performance"),
			feature("Downloads", "what you downloaded", "downloads"))],
	},
	{
		title: "The fastest way around",
		body: () => [
			make("p", {}, shortcutFor(actionById("palette")) ? `Press ${keysFor("palette")} anywhere` : "Open the command palette from the menu", " and type what you want: a command, an open tab, a bookmark or a site you visited."),
			make("p", {}, "You can change every shortcut in the settings."),
		],
	},
	{
		title: "Good to know",
		body: () => [
			make("p", {}, "Your history, bookmarks and settings stay on this computer. In the settings you can export them to another computer, or delete them. If others use this computer, log out when you're done: that locks yours away until you're back."),
			make("p", {}, "Don't rely on Nova to be anonymous, and be careful with passwords: sites opened through Nova aren't as separate as in a normal browser."),
		],
	},
];

let tourSteps = [];
let tourAt = 0;

function startTour() {
	if (!activeTab) return;
	document.querySelector("dialog[open]")?.close();
	closeMenu();
	closeGames();
	tourSteps = TOUR.filter((step) => !step.at || step.at());
	tourAt = 0;
	$("tour-dialog").showModal();
	showTourStep();
}

function showTourStep() {
	const step = tourSteps[tourAt], last = tourAt === tourSteps.length - 1;
	$("tour-title").textContent = typeof step.title === "function" ? step.title() : step.title;
	$("tour-body").replaceChildren(...step.body());
	$("tour-count").textContent = `${tourAt + 1} of ${tourSteps.length}`;
	$("tour-back").hidden = !tourAt;
	$("tour-skip").hidden = last;
	$("tour-next").textContent = last ? "Start browsing" : "Next";
	placeTour();
	$("tour-next").focus();
}

// The card goes below what it points at, or above or beside it if there's no room.
function placeTour() {
	if (!$("tour-dialog").open) return;
	const card = $("tour-dialog"), light = $("tour-light");
	const target = tourSteps[tourAt].at?.();
	const { offsetWidth: width, offsetHeight: height } = card;
	const fit = (value, size, room) => Math.max(8, Math.min(value, room - size - 8));
	card.classList.toggle("centered", !target);
	light.hidden = !target;
	let left = (innerWidth - width) / 2, top = (innerHeight - height) / 2;
	if (target) {
		const box = target.getBoundingClientRect(), gap = 16;
		Object.assign(light.style, { left: box.left - 5 + "px", top: box.top - 5 + "px", width: box.width + 10 + "px", height: box.height + 10 + "px" });
		left = box.left + box.width / 2 - width / 2;
		top = box.bottom + gap;
		if (top + height > innerHeight - 8) {
			top = box.top - gap - height;
			if (top < 8) { left = box.right + gap; top = box.top; }
		}
	}
	card.style.left = fit(left, width, innerWidth) + "px";
	card.style.top = fit(top, height, innerHeight) + "px";
}

function moveTour(by) {
	if (tourAt + by >= tourSteps.length) return $("tour-dialog").close();
	tourAt = Math.max(0, tourAt + by);
	showTourStep();
}

$("tour-next").addEventListener("click", () => moveTour(1));
$("tour-back").addEventListener("click", () => moveTour(-1));
$("tour-dialog").addEventListener("keydown", (e) => {
	const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
	if (by && tourAt + by < tourSteps.length) moveTour(by); // the arrows never close it
});
$("tour-dialog").addEventListener("close", () => {
	save(TOUR_KEY, "done");
	if (activeTab?.home && !activeTab.page) $("home-input").focus();
});
addEventListener("resize", placeTour);
$("news-tour").addEventListener("click", startTour);
