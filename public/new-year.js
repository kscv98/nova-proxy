// Nova Proxy - New Year
//
// Fireworks and a countdown on the sign-in and home screens. It turns itself on
// from December 28 to January 3 every year, by the visitor's own clock.

"use strict";

{
	const OFF_KEY = "nova:fireworks-off";
	const COLORS = ["#ffd76a", "#ff7ab8", "#8b7bff", "#5ec8ff", "#6ee7a8", "#ff9d5c"];
	const GRAVITY = 90; // pixels per second, per second
	const MOST_SPARKS = 700; // so slow computers keep up
	const DAY = 24 * 60 * 60 * 1000;

	// Which new year we're near, or null the rest of the time.
	function season() {
		const now = new Date(Date.now());
		const month = now.getMonth(), day = now.getDate();
		if (month === 11 && day >= 28) return { year: now.getFullYear() + 1, left: new Date(now.getFullYear() + 1, 0, 1) - now };
		if (month === 0 && day <= 3) return { year: now.getFullYear(), left: 0 };
		return null;
	}

	const canvas = make("canvas", { className: "fireworks", ariaHidden: "true" });
	const title = make("p");
	const units = ["days", "hours", "min", "sec"].map((label) => ({ number: make("b"), label }));
	const boxes = make("div", { className: "countdown" }, ...units.map(({ number, label }) => make("span", {}, number, label)));
	const line = make("div", { className: "new-year" }, title, boxes);
	const toggle = make("button", { type: "button", className: "fireworks-btn" });
	const brush = canvas.getContext("2d");

	// People who asked their computer for less motion start with only the countdown.
	const saved = readSaved(OFF_KEY, null);
	let off = saved ?? matchMedia("(prefers-reduced-motion: reduce)").matches;
	toggle.addEventListener("click", () => {
		off = !off;
		save(OFF_KEY, off);
		tick();
	});

	const between = (a, b) => a + Math.random() * (b - a);
	const pick = (list) => list[Math.floor(Math.random() * list.length)];
	let rockets = [], sparks = [], nextLaunch = 0, finaleUntil = 0;
	let running = false, before = 0, wasLeft = null;

	function launch(width, height) {
		// Up to somewhere in the top half; this speed runs out right there.
		const top = height * between(0.12, 0.5);
		rockets.push({ x: width * between(0.08, 0.92), y: height, vx: between(-25, 25), vy: -Math.sqrt(2 * GRAVITY * 3 * (height - top)), color: pick(COLORS) });
	}

	function burst({ x, y, color }) {
		const second = pick(COLORS), size = between(90, 190), ring = Math.random() < 0.3;
		const count = Math.min(70, MOST_SPARKS - sparks.length);
		for (let i = 0; i < count; i++) {
			const angle = (i / count) * 2 * Math.PI;
			// The square root spreads them evenly over the disc, not bunched in the middle.
			const speed = size * (ring ? 1 : Math.sqrt(Math.random()));
			sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, age: 0, life: between(1.1, 2), color: i % 3 ? color : second });
		}
	}

	function streak(p, seconds) {
		brush.strokeStyle = p.color;
		brush.beginPath();
		brush.moveTo(p.x, p.y);
		brush.lineTo(p.x - p.vx * seconds, p.y - p.vy * seconds);
		brush.stroke();
	}

	function frame(at) {
		const host = running && canvas.parentElement;
		if (!host || host.hidden || document.hidden) return stop();
		requestAnimationFrame(frame);
		// Long gaps (a busy page) count as a short one, so nothing jumps.
		const dt = Math.min(0.05, (at - before) / 1000);
		before = at;

		const width = canvas.clientWidth, height = canvas.clientHeight, sharp = Math.min(devicePixelRatio, 1.5);
		if (canvas.width !== Math.round(width * sharp) || canvas.height !== Math.round(height * sharp)) {
			canvas.width = Math.round(width * sharp);
			canvas.height = Math.round(height * sharp);
		}
		brush.setTransform(sharp, 0, 0, sharp, 0, 0);
		brush.clearRect(0, 0, width, height);
		brush.lineCap = "round";

		const finale = at < finaleUntil;
		if (at >= nextLaunch) {
			launch(width, height);
			nextLaunch = at + (finale ? between(120, 300) : between(900, 2200));
		}

		brush.lineWidth = 2.5;
		rockets = rockets.filter((r) => {
			r.vy += GRAVITY * 3 * dt;
			r.x += r.vx * dt;
			r.y += r.vy * dt;
			if (r.vy > -30) return burst(r), false;
			streak(r, 0.06);
			return true;
		});

		brush.lineWidth = 2;
		sparks = sparks.filter((s) => {
			s.age += dt;
			if (s.age >= s.life) return false;
			const drag = Math.exp(-1.3 * dt); // air slows them down
			s.vx *= drag;
			s.vy = s.vy * drag + GRAVITY * dt;
			s.x += s.vx * dt;
			s.y += s.vy * dt;
			brush.globalAlpha = 1 - (s.age / s.life) ** 2;
			streak(s, 0.07);
			return true;
		});
		brush.globalAlpha = 1;
	}

	function start() {
		if (running) return;
		running = true;
		before = performance.now();
		requestAnimationFrame(frame);
	}

	function stop() {
		running = false;
		rockets = [];
		sparks = [];
		brush.clearRect(0, 0, canvas.width, canvas.height);
	}

	function drawCountdown({ year, left }) {
		const seconds = Math.ceil(left / 1000);
		const last = seconds > 0 && seconds <= 10; // the big 10, 9, 8…
		boxes.hidden = seconds <= 10;
		title.textContent = last ? seconds : seconds ? `Countdown to ${year}` : `Happy New Year ${year}!`;
		line.classList.toggle("now", seconds <= 10);
		const values = [Math.floor(seconds / 86400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
		units.forEach(({ number }, i) => { number.textContent = String(values[i]).padStart(2, "0"); });
	}

	// Every second: move to the screen that's showing and update the countdown.
	// Nothing is drawn while someone is on a site, so it doesn't slow browsing.
	function tick() {
		const now = season();
		if (!now) {
			stop();
			canvas.remove();
			line.remove();
			toggle.remove();
			return;
		}
		const midnight = wasLeft > 0 && wasLeft < DAY && now.left === 0;
		wasLeft = now.left;
		if (midnight) finaleUntil = performance.now() + 20000;

		const host = [$("access"), $("home")].find((screen) => !screen.hidden);
		if (!host || document.hidden) return;
		if (canvas.parentElement !== host) {
			stop();
			host.prepend(canvas, toggle);
			host.querySelector(".title").after(line);
		}
		drawCountdown(now);
		toggle.textContent = off ? "Show fireworks" : "Hide fireworks";
		canvas.hidden = off;
		if (off) stop(); else start();
	}

	setInterval(tick, 1000);
	document.addEventListener("visibilitychange", tick);
	// Show it with the screen, not up to a second later.
	for (const id of ["access", "home"]) new MutationObserver(tick).observe($(id), { attributeFilter: ["hidden"] });
	tick();
}
