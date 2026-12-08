/* JDigitalsRental PWA — v3 / V10.7.3
 * Fresh customer HTML when online; safe offline notice instead of stale prices.
 * No Firestore access, background polling, or forced page reloads.
 */
const BASE = new URL('./', self.registration.scope);
const CUSTOMER_PATHS = new Set([
  BASE.pathname,
  new URL('index.html', BASE).pathname
]);

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.allSettled(keys
        .filter(key => key.startsWith('jdr-shell-'))
        .map(key => caches.delete(key)));
    } catch (error) {
      console.warn('JDR legacy shell cache cleanup:', error);
    }
    await self.clients.claim();
  })());
});

function offlinePage() {
  return new Response(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#09172c">
<title>JDigitalsRental — Offline</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#071426;color:#e9f4ff;font:16px/1.6 system-ui,sans-serif}main{width:min(100%,440px);padding:32px 24px;border:1px solid #315982;border-radius:22px;background:#10243e;text-align:center;box-shadow:0 16px 60px #0005}.brand{color:#80cfff;font-weight:800;letter-spacing:1px;font-size:14px}h1{font-size:28px;line-height:1.2;margin:18px 0}p{color:#b9cce3}a{display:block;padding:13px 20px;border-radius:12px;background:#1278dd;color:white;font-weight:700;text-decoration:none;margin-top:24px}small{display:block;color:#9eb5ce;margin-top:16px}
</style>
</head>
<body><main><div class="brand">JDIGITALSRENTAL</div><h1>You're offline</h1><p>Reconnect to the internet to see the latest games, rental prices, availability and member rewards.</p><a href="${BASE.href}">Try again</a><small>Live rental information is not available offline.</small></main></body>
</html>`, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Retry-After': '0'
    }
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== BASE.origin || !CUSTOMER_PATHS.has(url.pathname)) return;

  // Preserve the original URL (including query parameters), credentials and
  // navigation request. Bypass browser HTTP cache for customer HTML only.
  // No cached homepage is served if the network is unavailable.
  event.respondWith((async () => {
    try {
      return await fetch(request, { cache: 'no-store' });
    } catch (error) {
      return offlinePage();
    }
  })());
});
