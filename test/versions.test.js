import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { parseVersions, readVersions } from "../versions.js";

test("every commit is a version, newest first, with whole notes and no email addresses", () => {
	const log = [
		"2030-01-02T10:00:00Z\x1fSecond\n- One point that\n  goes on\n- Another\n\nCo-Authored-By: A <a@b.test>\n",
		"2030-01-01T10:00:00Z\x1fFirst\n",
	].join("\0") + "\0";
	assert.deepEqual(parseVersions(log), [
		{ number: "1.1", date: "2030-01-02T10:00:00Z", title: "Second", notes: ["One point that goes on", "Another"] },
		{ number: "1.0", date: "2030-01-01T10:00:00Z", title: "First", notes: [] },
	]);
	assert.deepEqual(parseVersions(""), []);
	const numbers = parseVersions("d\x1ft\0".repeat(21)).map((version) => version.number);
	assert.deepEqual([numbers[20], numbers[11], numbers[10], numbers[0]], ["1.0", "1.9", "2.0", "3.0"]);
});

test("no git history gives an empty list instead of stopping the server", async () => {
	assert.deepEqual(await readVersions(tmpdir()), []);
});
