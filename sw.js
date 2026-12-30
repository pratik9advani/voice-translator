// App files are cached on install. Language files are put in "models-1" by app.js. Everything is then served from the phone.
const SHELL = "shell-1";
const FILES = ["./", "index.html", "style.css", "app.js", "asr-worker.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png",
  "vendor/tinyasr.wasm", "vendor/tinyasr-relaxed.wasm", "vendor/translator-worker.js",
  "vendor/bergamot-translator-worker.js", "vendor/bergamot-translator-worker.wasm"];
self.addEventListener("install", e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("shell-") && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => (await (await caches.open(SHELL)).match(e.request, { ignoreSearch: true })) || fetch(e.request))());
});
