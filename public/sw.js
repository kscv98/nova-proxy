// Nova Proxy - service worker
//
// A service worker sits between every page in its scope and the network.
// The Scramjet controller's SW half intercepts requests under the proxy
// prefix (/~/sj/...), and hands them to the page-side controller, which
// rewrites them and sends them out through the Wisp transport.
// Anything that isn't a proxy request (our own UI files) goes straight through.

importScripts("/controller/controller.sw.js");

addEventListener("fetch", (event) => {
	if ($scramjetController.shouldRoute(event)) {
		event.respondWith($scramjetController.route(event));
	}
});
