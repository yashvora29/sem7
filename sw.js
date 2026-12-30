// Keeps the app working without internet. Newest files are used when online.
const SHELL = "saboot-shell", AUDIO = "saboot-audio";
const FILES = ["./", "index.html", "style.css", "app.js", "data.json", "manifest.webmanifest", "baloo2.woff2", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/video/")) return;
  e.respondWith(url.pathname.includes("/audio/") ? audio(e.request, url) : shell(e.request));
});

async function shell(request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}

// Players ask for audio in pieces, so cut the requested piece out of the saved file.
async function audio(request, url) {
  const hit = await (await caches.open(AUDIO)).match(url.origin + url.pathname);
  if (!hit) return fetch(request);
  const m = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("range") || "");
  if (!m) return hit;
  const blob = await hit.blob(), start = Number(m[1]), end = Math.min(m[2] ? Number(m[2]) : blob.size - 1, blob.size - 1);
  if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${blob.size}` } });
  return new Response(blob.slice(start, end + 1), { status: 206, headers: {
    "Content-Type": "audio/mpeg", "Accept-Ranges": "bytes",
    "Content-Range": `bytes ${start}-${end}/${blob.size}`, "Content-Length": String(end - start + 1) } });
}
