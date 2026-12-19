// Nova Proxy - service worker
//
// A service worker sits between every page in its scope and the network.
// The Scramjet controller's SW half intercepts requests under the proxy
// prefix (/~/sj/...), and hands them to the page-side controller, which
// rewrites them and sends them out through the Wisp transport.
// Anything that isn't a proxy request (our own UI files) goes straight through.

importScripts("/controller/controller.sw.js");

// Browsers shut down an idle service worker after about 30 seconds and start it
// again for the next request. The new one has forgotten every open tab until the
// tabs introduce themselves again, about 0.1 seconds later. Wait for that instead
// of letting the first request through to our server, which answers "Not found".
const PROXY_PREFIX = "/~/sj/";
const REVIVE_MS = 5000;

async function routeWhenReady(event) {
	const giveUpAt = Date.now() + REVIVE_MS;
	while (!$scramjetController.shouldRoute(event)) {
		if (Date.now() > giveUpAt) {
			return new Response("Nova lost track of this page. Reload Nova to continue.", { status: 503 });
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return $scramjetController.route(event);
}

addEventListener("fetch", (event) => {
	const url = new URL(event.request.url);
	if (url.origin === location.origin && url.pathname.startsWith(PROXY_PREFIX)) {
		event.respondWith(routeWhenReady(event));
	}
});
