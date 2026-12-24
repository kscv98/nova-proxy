import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { PLAY_PAGE_POLICY } from "../security.js";

const code = readFileSync(new URL("../public/games-list.js", import.meta.url), "utf8");
const games = runInNewContext(code + "; NOVA_GAMES");

test("every game is pinned to one exact version and names its licence", () => {
	assert.ok(games.length > 0);
	assert.equal(new Set(games.map((game) => game.id)).size, games.length);
	for (const game of games) {
		assert.match(game.cdn, /^https:\/\/cdn\.jsdelivr\.net\/gh\/[\w.-]+\/[\w.-]+@[0-9a-f]{40}\/$/, game.id);
		assert.ok(game.license && game.author && game.source.startsWith("https://"), game.id);
	}
});

test("games run locked away from Nova", () => {
	assert.match(PLAY_PAGE_POLICY, /^sandbox /);
	assert.doesNotMatch(PLAY_PAGE_POLICY, /allow-same-origin/);
});
