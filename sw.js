// App-shell cache so the app opens with no internet. Model weights are cached
// separately by the speech engine (Cache Storage "transformers-cache").
const CACHE = 'urdu-stt-1.3.1-835196e4';
const ASSETS = [
 "./",
 "./app.js",
 "./fonts/noto-nastaliq-urdu-arabic-400-normal.woff2",
 "./icons/icon-192.png",
 "./icons/icon-48.png",
 "./icons/icon-512.png",
 "./index.html",
 "./lib/ort-wasm-simd-threaded.asyncify.mjs",
 "./lib/ort-wasm-simd-threaded.asyncify.wasm",
 "./lib/transformers.js",
 "./manifest.webmanifest",
 "./recorder-worklet.js",
 "./register-sw.js",
 "./styles.css",
 "./worker.js"
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('urdu-stt-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return; // models etc: untouched
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    // Big library files: cache first. App files: network first, so updates show
    // up on the next load; the cache is the offline fallback.
    if (hit && (/\/(lib|fonts|icons)\//.test(req.url) || !navigator.onLine)) return isolate(hit);
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return isolate(res);
    } catch {
      if (hit) return isolate(hit);
      if (req.mode === 'navigate') { const idx = await cache.match('./index.html'); if (idx) return isolate(idx); }
      return Response.error();
    }
  })());
});
