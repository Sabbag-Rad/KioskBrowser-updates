// Service worker mínimo: permite instalar la PWA. Solo cachea archivos propios (mismo origen);
// jamás intercepta las peticiones a Supabase (otro origen), así que nunca se cachea nada de la base.
const CACHE = 'turneros-admin-v5';
const ARCHIVOS = ['./', 'index.html', 'app.js', 'styles.css', 'config.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'vendor/supabase.js'];

self.addEventListener('install', (e) => {
  // Cada archivo por separado: si falta alguno no se cae la instalación entera.
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.allSettled(ARCHIVOS.map((a) => c.add(a))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Red primero (para ver siempre la versión nueva); si no hay red, la copia local.
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== self.location.origin) return;
  e.respondWith(fetch(r).then((res) => {
    if (res.ok) { const copia = res.clone(); caches.open(CACHE).then((c) => c.put(r, copia)); }
    return res;
  }).catch(() => caches.match(r)));
});
