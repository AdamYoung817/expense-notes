const CACHE_NAME = 'expense-notes-v1.0.4';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/styles.css?v=1.0.4',
  './js/constants.js?v=1.0.4',
  './js/db.js?v=1.0.4',
  './js/currency.js?v=1.0.4',
  './js/parser.js?v=1.0.4',
  './js/receipts.js?v=1.0.4',
  './js/charts.js?v=1.0.4',
  './js/exporter.js?v=1.0.4',
  './js/drive-sync.js?v=1.0.4',
  './js/app.js?v=1.0.4'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.allSettled(
        APP_SHELL.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((resp) => (resp && resp.ok ? cache.put(url, resp) : null))
            .catch(() => null)
        )
      );
      self.skipWaiting();
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache local storage API or external Google/exchange-rate APIs
  if (
    url.pathname.startsWith('/api/') ||
    url.hostname.includes('googleapis.com') ||
    url.hostname.includes('accounts.google.com') ||
    url.hostname.includes('open.er-api.com')
  ) {
    return;
  }

  // Same-origin app assets: Network-First so refreshes always get fresh updates when online,
  // with instant Cache fallback when offline.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches.match(request).then((cached) => {
            if (cached) return cached;
            if (request.mode === 'navigate') return caches.match('./index.html');
            return undefined;
          })
        )
    );
  }
});
