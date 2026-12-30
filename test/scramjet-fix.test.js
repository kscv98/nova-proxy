import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { fixScramjet } from "../scramjet-fix.js";

const { code, fixed } = fixScramjet(readFileSync(join(scramjetPath, "scramjet.js"), "utf8"));

test("the fix fits the installed Scramjet", () => {
	assert.ok(fixed, "Scramjet changed: check whether scramjet-fix.js is still needed");
	assert.doesNotThrow(() => new Function(code));
	assert.equal(fixScramjet("something else").fixed, false);
});

// Run the changed function by itself.
const [, source] = /wrappostmessagefn,\{value:(function\(target\)[\s\S]*?\n\}),configurable/.exec(code);
const wrap = new Function("scope", `return ${source.replace(/new \w+\.Array/, "new scope.Array")}`)({ Array });

test("messages to a window always bring an object from the sender, and are otherwise unchanged", () => {
	const sent = [];
	const target = { postMessage: (...args) => sent.push(args) };
	target.window = target;
	const port = {};
	wrap(target).postMessage("text", "https://a.test");
	wrap(target).postMessage("text", { targetOrigin: "https://a.test", transfer: [port] });
	wrap(target).postMessage("text", "*", [port]);
	wrap(target).postMessage("text");
	assert.deepEqual(sent, [["text", "https://a.test", []], ["text", "https://a.test", [port]], ["text", "*", [port]], ["text", "/", []]]);
});

test("workers, ports and a site's own objects are left alone", () => {
	const sent = [];
	const worker = { postMessage(...args) { sent.push([this === worker, ...args]); } };
	wrap(worker).postMessage("text", [1]);
	assert.deepEqual(sent, [[true, "text", [1]]]);
	assert.equal(wrap(null), null);
	assert.equal(wrap(5), 5);
});
