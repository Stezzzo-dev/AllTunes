// AllTunes service worker.
// Caches the app shell and versioned build assets for fast launches and a clear
// offline message. It never intercepts API calls, audio/video requests or
// cross-origin requests. Range requests stay untouched so stream seeking works.

const CACHE_PREFIX = 'alltunes-shell-'
// Vite replaces this placeholder with a hash of the build's asset manifest.
const BUILD_ID = '__ALLTUNES_BUILD_ID__'
const CACHE_NAME = `${CACHE_PREFIX}v3-${BUILD_ID}`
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

// Cache the hashed JS/CSS files referenced by the current index.html and the
// build's asset manifest (which includes lazy-loaded chunks and fonts) so the
// installed app can still open every view when the device is offline after a
// first visit.
async function precacheBuildAssets() {
  try {
    const response = await fetch('/index.html', { cache: 'no-store' })
    if (!response.ok) return
    const html = await response.text()
    const assets = new Set(Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), match => match[1]))
    try {
      const manifestResponse = await fetch('/asset-manifest.json', { cache: 'no-store' })
      if (manifestResponse.ok) {
        const files = await manifestResponse.json()
        if (Array.isArray(files)) {
          for (const file of files) {
            if (typeof file === 'string' && file.startsWith('assets/')) assets.add(`/${file}`)
          }
        }
      }
    } catch (manifestError) {
      // Older builds have no manifest; the shell assets still cache below.
    }
    if (!assets.size) return
    const cache = await caches.open(CACHE_NAME)
    await cache.addAll(Array.from(assets))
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
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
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
    event.respondWith(handleNavigation(event))
    return
  }

  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/art/') ||
    url.pathname === '/manifest.webmanifest' ||
    url.pathname === '/favicon.svg'
  ) {
    event.respondWith(cacheFirst(request))
  }
})

// Show the cached app shell immediately on repeat visits and refresh it in the
// background. A changed sw.js (new BUILD_ID) installs fresh assets and removes
// the previous cache, so stale JavaScript or CSS is not kept indefinitely.
async function handleNavigation(event) {
  const request = event.request
  const cache = await caches.open(CACHE_NAME)
  let cached = null
  try {
    cached = (await cache.match('/index.html')) || (await cache.match('/'))
  } catch (error) {
    cached = null
  }
  const offlineResponse = () => new Response('AllTunes is offline. Connect to the internet and try again.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  })
  const refresh = fetch(request).then(response => {
    if (response && response.ok) {
      cache.put('/index.html', response.clone()).catch(() => {})
      return response
    }
    // A gateway error from Funnel means Flask is not answering. Use the cached
    // shell so the app can show its own retry messages instead of a bare 502.
    if (response && (response.status === 502 || response.status === 503 || response.status === 504) && cached) {
      return cached
    }
    return response
  }).catch(() => cached || offlineResponse())

  if (cached) {
    // Keep the worker alive long enough to update /index.html for the next visit.
    event.waitUntil(refresh.then(() => undefined).catch(() => undefined))
    return cached
  }
  return refresh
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
