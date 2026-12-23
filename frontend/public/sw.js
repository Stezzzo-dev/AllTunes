// AllTunes service worker.
// Caches the app shell and versioned build assets for fast launches and a clear
// offline message. It never intercepts API calls, audio/video requests or
// cross-origin requests. Range requests stay untouched so stream seeking works.
//
// Updates are installed in the background and wait until the page asks for
// activation. The old page keeps its matching cache while a new worker is
// waiting, so a mixture of two frontend versions is never served.

const CACHE_PREFIX = 'alltunes-shell-'
// Vite replaces this placeholder with a hash of the build's asset manifest and index.html.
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

// Cache every hashed asset referenced by this build, including lazy chunks and
// fonts. A failed download fails the install so the previous complete cache
// stays active and the browser retries on a later update check.
async function precacheBuildAssets() {
  const response = await fetch('/index.html', { cache: 'no-store' })
  if (!response.ok) throw new Error(`Could not fetch index.html (${response.status}).`)
  const html = await response.text()
  const assets = new Set(Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), match => match[1]))
  const manifestResponse = await fetch('/asset-manifest.json', { cache: 'no-store' })
  if (!manifestResponse.ok) throw new Error(`Could not fetch asset manifest (${manifestResponse.status}).`)
  const files = await manifestResponse.json()
  if (!Array.isArray(files)) throw new Error('The asset manifest is not a list.')
  for (const file of files) {
    if (typeof file === 'string' && file.startsWith('assets/')) assets.add(`/${file}`)
  }
  if (!assets.size) throw new Error('The build lists no assets to cache.')
  const cache = await caches.open(CACHE_NAME)
  await cache.addAll(Array.from(assets))
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const hadCache = await caches.has(CACHE_NAME)
    const cache = await caches.open(CACHE_NAME)
    try {
      await cache.addAll(APP_SHELL)
      await precacheBuildAssets()
    } catch (error) {
      // Do not leave a partial cache behind when this install fails. Keep an
      // existing cache with the same build ID because an active worker may use it.
      if (!hadCache) await caches.delete(CACHE_NAME).catch(() => {})
      throw error
    }
  })())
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

// A page can ask a waiting worker to activate after the update manager checks
// playback, Local Files, and visibility. Workers never activate on their own
// while an older client is still open.
self.addEventListener('message', event => {
  const data = event.data || {}
  if (data.type !== 'SKIP_WAITING') return
  const activation = self.skipWaiting()
  if (typeof event.waitUntil === 'function') event.waitUntil(activation)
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

// Use this build's cached shell while it is controlled by this worker. A new
// deployment installs a separate worker and cache; the old shell is not
// overwritten with HTML that points at a newer, incompatible build.
async function handleNavigation(event) {
  const cache = await caches.open(CACHE_NAME)
  let cached = null
  try {
    cached = (await cache.match('/index.html')) || (await cache.match('/'))
  } catch (error) {
    cached = null
  }
  if (cached) return cached

  try {
    const response = await fetch(event.request)
    if (response && response.ok) {
      cache.put('/index.html', response.clone()).catch(() => {})
      return response
    }
    return response
  } catch (error) {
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
