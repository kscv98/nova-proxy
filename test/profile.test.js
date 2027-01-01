import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const node = { addEventListener() {}, append() {}, style: {}, dataset: {} };
const readProfile = new Function("$", "make", "addEventListener", readFileSync(new URL("../public/profile.js", import.meta.url), "utf8") + "; return readProfile;")(() => node, () => ({ ...node, dataset: {}, style: {} }), () => {});

test("a profile from an edited file can't bring in anything unsafe", () => {
	assert.deepEqual(readProfile({ name: "  Percy\n ", color: "red;} body{", emoji: "<b>", image: 'data:image/jpeg;base64,AA"),url(https://spy.test/' }), { name: "Percy", color: "", emoji: "", image: "" });
	assert.deepEqual(readProfile({ name: {}, image: "https://spy.test/a.jpg" }), { name: "", color: "", emoji: "", image: "" });
	assert.equal(readProfile({ name: "x".repeat(99) }).name.length, 24);
	assert.equal(readProfile({ color: "#0288d1", emoji: "🦊", image: "data:image/jpeg;base64,AAAA" }).emoji, "🦊");
	assert.deepEqual(readProfile(null), { name: "", color: "", emoji: "", image: "" });
});
