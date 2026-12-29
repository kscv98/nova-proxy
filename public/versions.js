// Nova Proxy - the versions page

"use strict";

(async () => {
	try {
		const res = await fetch("/api/versions");
		if (!res.ok) throw new Error(res.status);
		const [current, ...older] = (await res.json()).versions;
		if (!current) return void ($("versions-message").textContent = "This copy of Nova doesn't have its version history.");
		$("versions-message").hidden = true;
		$("current").replaceChildren(...describe(current, true));
		$("current").hidden = false;
		$("older-title").hidden = !older.length;
		$("older").replaceChildren(...older.map((version) => make("article", { className: "version" }, ...describe(version))));
	} catch {
		$("versions-message").textContent = "Couldn't load the versions. Reload the page to try again.";
	}
})();
