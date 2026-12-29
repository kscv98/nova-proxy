// Nova Proxy - draws one version's notes
//
// Used by the versions page and by the "What's new" popup.

"use strict";

const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};

function describe({ number, date, title, notes }, current) {
	const parts = [
		make("p", { className: "version-number" }, `Version ${number}`,
			...(current ? [make("span", { className: "version-now" }, "Current version")] : []),
			make("time", { dateTime: date }, new Date(date).toLocaleDateString([], { dateStyle: "long" }))),
		make("h3", {}, title),
	];
	if (notes.length === 1) parts.push(make("p", {}, notes[0]));
	else if (notes.length) parts.push(make("ul", {}, ...notes.map((note) => make("li", {}, note))));
	return parts;
}
