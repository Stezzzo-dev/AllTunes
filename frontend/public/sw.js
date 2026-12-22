// AllTunes service worker.
// Caches the app shell and versioned build assets for fast launches and a clear
// offline message. It never intercepts API calls, audio/video requests or
// cross-origin requests. Range requests stay untouched so stream seeking works.

const CACHE_NAME = 'alltunes-shell-v1'
const APP_SHELL = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
]

// Cache the hashed JS/CSS files referenced by the current index.html so the
// installed app can still open when the device is offline after the first visit.
async function precacheBuildAssets() {
  try {
    const response = await fetch('/index.html', { cache: 'no-store' })
    if (!response.ok) return
    const html = await response.text()
    const assets = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), match => match[1])
    if (!assets.length) return
    const cache = await caches.open(CACHE_NAME)
    await cache.addAll(Array.from(new Set(assets)))
  } catch (error) {
    // The app shell is still valid; assets are cached on the next online visit.
  }
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => precacheBuildAssets())
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Never cache API responses, byte-range audio or media elements.
  if (
    url.pathname.startsWith('/api/') ||
    request.headers.has('range') ||
    request.destination === 'audio' ||
    request.destination === 'video'
  ) return

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request))
    return
  }

  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.svg'
  ) {
    event.respondWith(cacheFirst(request))
  }
})

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME)
  try {
    const response = await fetch(request)
    if (response && response.ok) {
      const copy = response.clone()
      cache.put('/index.html', copy).catch(() => {})
    }
    return response
  } catch (error) {
    const cached = (await cache.match('/index.html')) || (await cache.match('/'))
    if (cached) return cached
    return new Response('AllTunes is offline. Connect to the internet and try again.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME)
  const cached = await cache.match(request)
  if (cached) return cached
  const response = await fetch(request)
  if (response && response.ok && response.type === 'basic') {
    cache.put(request, response.clone()).catch(() => {})
  }
  return response
}
