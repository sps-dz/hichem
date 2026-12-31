// === SERVICE WORKER v6 ===
// v6: passage en stratégie "réseau d'abord" pour éviter le bug d'affichage
// où une ancienne version mise en cache (CSS/JS) s'affichait tant que le
// cache n'était pas invalidé manuellement. Le nom de cache est aussi changé
// pour purger automatiquement l'ancien cache v5 chez tous les utilisateurs.
const CACHE_NAME = 'sponsor-crm-cache-v44';
const urlsToCache = [
  './',
  './index.html',
  './assets/css/style.css',
  './assets/js/theme.js',
  './assets/js/state.js',
  './assets/js/firebase-init.js',
  './assets/js/utils.js',
  './assets/js/calculations.js',
  './assets/js/core.js',
  './assets/js/auth.js',
  './assets/js/data-service.js',
  './assets/js/ui-render.js',
  './assets/js/ui-handlers.js',
  './assets/js/nav-groups.js',
  './assets/js/client-space.js',
  './assets/js/meta-live.js',
  './assets/js/meta-mail.js',
  './assets/js/sponsors-claude.js',
  './assets/js/staff-keys.js',
  './assets/js/app.js',
  './assets/js/demo.js',
  './assets/js/security.js',
  './assets/js/messaging.js',
  './assets/js/invoice-flow.js',
  './assets/js/invoice-assets.js',
  './assets/js/payroll.js',
  './assets/js/audit.js',
  './assets/js/backup.js',
  './assets/js/ext.js',
  './assets/js/team.js',
  './assets/js/hr.js',
  './assets/js/accounting.js',
  './assets/js/operations.js',
  './assets/js/crm.js',
  './assets/js/quick-client.js',
  './assets/js/instagram-links.js',
  './assets/js/stamps.js',
  './assets/js/clientcare.js',
  './assets/js/integrity.js',
  './assets/js/myfinance.js',
  './assets/js/finance-help.js',
  './assets/css/tailwind.static.css',
  './assets/js/primes.js',
  './assets/js/guards.js',
  './assets/js/daily.js',
  './assets/js/clientprofit.js',
  './assets/js/studio.js',
  './assets/js/studio-site-sync.js',
  './assets/js/studio-crm-link.js',
  './assets/js/finance-core.js',
  './assets/js/studio-platform.js',
  './assets/js/control.js',
  './assets/js/open-sponsor.js',
  './assets/js/nos-comptes.js',
  './assets/js/business-rules.js',
  './assets/js/claude-chat.js',
  './assets/js/claude-chat-crm.js'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(urlsToCache).catch(() => {}))
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  // Ne pas intercepter les requêtes Firebase ou CDN
  if (event.request.url.includes('firebase') || event.request.url.includes('googleapis') || event.request.url.includes('cdn')) {
    return;
  }
  // v22 : seulement les fichiers du site lui-même (GET, même origine), et jamais la
  // plateforme studio/ ni les appels à ses fonctions : aucune réponse d'un autre
  // site (ni jeton dans une URL) ne finit dans le cache.
  const reqUrl = new URL(event.request.url);
  if (event.request.method !== 'GET' || reqUrl.origin !== self.location.origin || reqUrl.pathname.includes('/studio/')) {
    return;
  }
  // Réseau d'abord : on essaie toujours d'avoir la dernière version en ligne,
  // et on ne retombe sur le cache que si le réseau est indisponible (offline).
  // Le cache est aussi remis à jour à chaque requête réussie.
  event.respondWith(
    fetch(event.request)
      .then(response => {
        const responseClone = response.clone();
        caches.open(CACHE_NAME).then(cache => cache.put(event.request, responseClone)).catch(() => {});
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
