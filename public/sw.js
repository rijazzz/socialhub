// Minimal service worker: makes SocialHub installable on Android. Network-first, no offline caching of data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
