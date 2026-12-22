// URL routes and document metadata for the public AllTunes website.
//
// The website and the installed app share this single-page app. These helpers
// map browser URLs to the existing tabs and detail pages so direct links,
// refresh, and browser Back/Forward work without adding a router package.
// They do not touch playback: the player, queue, and audio element stay as-is.

import { DEFAULT_SEARCH_PROVIDER, getProvider, resolveSearchProviderId } from './providers/index.js'

export const DEFAULT_TITLE = 'AllTunes — Music discovery'
export const DEFAULT_DESCRIPTION =
  'AllTunes is a free music website and installable app. Search millions of songs, follow charts and artists, build playlists, and keep music playing in the background.'

const MAX_ID = 120
const MAX_PLAYLIST_ID = 80
const MAX_TEXT = 120

function cleanText(value, limit = MAX_TEXT) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}

function cleanId(value, limit = MAX_ID) {
  const text = cleanText(value, limit)
  return /^[A-Za-z0-9_-]+$/.test(text) ? text : ''
}

function libraryTabFor(value, playlistId = '', create = false) {
  return value === 'playlists' || playlistId || create ? 'playlists' : 'liked'
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch (error) {
    return ''
  }
}

function normalizePath(locationPath) {
  let path = typeof locationPath === 'string' ? locationPath : '/'
  path = path.split('?')[0].split('#')[0] || '/'
  if (!path.startsWith('/')) path = `/${path}`
  path = path.replace(/\/+$/, '') || '/'
  return path
}

function providerFromParam(value) {
  const candidate = getProvider(cleanId(value))
  if (candidate && (typeof candidate.getArtist === 'function' || typeof candidate.getCollection === 'function')) {
    return candidate.id
  }
  return 'ytmusic'
}

// Parse window.location.pathname + window.location.search into the state the
// app already uses. Unknown paths are marked recognized:false so the caller
// can replace them with the home URL.
export function parseAppLocation(locationPath = '/', search = '') {
  const path = normalizePath(locationPath)
  let params
  try {
    params = new URLSearchParams(String(search || ''))
  } catch (error) {
    params = new URLSearchParams()
  }

  const base = {
    name: 'home',
    activeTab: 'Home',
    searchMode: false,
    recognized: true,
    query: '',
    source: DEFAULT_SEARCH_PROVIDER,
    tab: 'liked',
    playlistId: '',
    create: false,
    detailStack: [],
  }

  if (path === '/' || path === '/index.html') return base

  if (path === '/search') {
    const rawSource = cleanId(params.get('source') || '')
    return {
      ...base,
      name: 'search',
      activeTab: 'Search',
      searchMode: true,
      query: cleanText(params.get('q') || '', MAX_TEXT),
      source: resolveSearchProviderId(rawSource || DEFAULT_SEARCH_PROVIDER),
    }
  }

  if (path === '/library') {
    const playlistId = cleanId(params.get('playlist') || '', MAX_PLAYLIST_ID)
    const create = params.get('create') === '1'
    return { ...base, name: 'library', activeTab: 'Library', tab: libraryTabFor(params.get('tab'), playlistId, create), playlistId, create }
  }

  if (path === '/stats') return { ...base, name: 'stats', activeTab: 'Stats' }

  const segments = path.split('/').slice(1)
  if (segments.length === 2 && (segments[0] === 'artist' || segments[0] === 'album')) {
    const type = segments[0]
    const id = cleanId(safeDecode(segments[1]))
    if (id) {
      const providerId = providerFromParam(params.get('provider') || '')
      const name = cleanText(params.get('name') || '', MAX_TEXT)
      const detail = type === 'artist'
        ? { type: 'artist', artistId: id, name, providerId }
        : { type: 'album', playlistId: id, name, providerId }
      return { ...base, name: type, detailStack: [detail] }
    }
  }

  return { ...base, recognized: false }
}

export function searchPath(term = '', source = DEFAULT_SEARCH_PROVIDER) {
  const params = new URLSearchParams()
  const q = cleanText(term, MAX_TEXT)
  if (q) params.set('q', q)
  const resolved = resolveSearchProviderId(source)
  if (resolved !== DEFAULT_SEARCH_PROVIDER) params.set('source', resolved)
  const query = params.toString()
  return query ? `/search?${query}` : '/search'
}

export function libraryPath(intent = {}) {
  const value = intent && typeof intent === 'object' ? intent : {}
  const playlistId = cleanId(value.playlistId || '', MAX_PLAYLIST_ID)
  const create = Boolean(value.create)
  const tab = libraryTabFor(value.tab, playlistId, create)
  const params = new URLSearchParams()
  if (tab === 'playlists') params.set('tab', 'playlists')
  if (playlistId) params.set('playlist', playlistId)
  if (create) params.set('create', '1')
  const query = params.toString()
  return query ? `/library?${query}` : '/library'
}

export function detailPath(detail) {
  if (!detail || typeof detail !== 'object') return '/'
  const isArtist = detail.type === 'artist'
  const id = cleanId(isArtist ? detail.artistId : detail.playlistId)
  if (!id) return '/'
  const params = new URLSearchParams()
  const providerId = getProvider(detail.providerId)?.id || 'ytmusic'
  if (providerId !== 'ytmusic') params.set('provider', providerId)
  const name = cleanText(detail.name || '', MAX_TEXT)
  if (name) params.set('name', name)
  const query = params.toString()
  return `/${isArtist ? 'artist' : 'album'}/${encodeURIComponent(id)}${query ? `?${query}` : ''}`
}

export function libraryIntentFromRoute(route, nonce = Date.now()) {
  if (!route || route.name !== 'library') return null
  return {
    tab: route.tab === 'playlists' ? 'playlists' : 'liked',
    playlistId: route.playlistId || null,
    create: Boolean(route.create),
    nonce,
  }
}

// Keep only valid entries when the browser restores detail history.
export function sanitizeDetailStack(stack) {
  if (!Array.isArray(stack)) return []
  const clean = []
  for (const item of stack.slice(-8)) {
    if (!item || typeof item !== 'object') continue
    if (item.type === 'artist') {
      const artistId = cleanId(item.artistId)
      if (!artistId) continue
      clean.push({
        type: 'artist',
        artistId,
        name: cleanText(item.name || '', MAX_TEXT),
        providerId: getProvider(item.providerId)?.id || 'ytmusic',
      })
    } else if (item.type === 'album') {
      const playlistId = cleanId(item.playlistId)
      if (!playlistId) continue
      clean.push({
        type: 'album',
        playlistId,
        name: cleanText(item.name || '', MAX_TEXT),
        providerId: getProvider(item.providerId)?.id || 'ytmusic',
      })
    }
  }
  return clean
}

// Build the history entry for a URL change and say whether it must replace
// the current entry. Each entry has a position index, and detail entries keep
// the tab and path they came from so Back/Forward and the in-page Back button
// restore the same view without adding duplicate entries.
export function buildHistoryEntry({
  existing = null,
  currentPath = '/',
  path = '/',
  replace = false,
  detailStack: stack = [],
  tab = 'Home',
} = {}) {
  const previous = existing && existing.alltunes ? existing : null
  const currentIndex = previous && Number.isInteger(previous.index) ? previous.index : 0
  const replaceEntry = replace || currentPath === path
  const isDetail = stack.length > 0
  const state = {
    alltunes: true,
    detailStack: stack,
    index: replaceEntry ? currentIndex : currentIndex + 1,
  }
  if (isDetail) {
    if (!replaceEntry) {
      state.baseTab = tab
      if (previous) {
        state.backPath = currentPath
        state.backIndex = currentIndex
      }
    } else {
      state.baseTab = (previous && previous.detailStack?.length && previous.baseTab) || tab
      if (previous?.backPath) {
        state.backPath = previous.backPath
        state.backIndex = previous.backIndex ?? null
      }
    }
  }
  return { state, replace: replaceEntry }
}

export function metadataForState({ activeTab = 'Home', detailStack = [], searchedQuery = '' } = {}) {
  const detail = Array.isArray(detailStack) && detailStack.length ? detailStack[detailStack.length - 1] : null

  if (detail?.type === 'artist') {
    const name = cleanText(detail.name || '', 80) || 'Artist'
    return {
      title: `${name} — AllTunes`,
      description: `Listen to ${name} on AllTunes. Explore top songs, albums, and more.`,
    }
  }

  if (detail?.type === 'album') {
    const name = cleanText(detail.name || '', 80) || 'Album'
    return {
      title: `${name} — AllTunes`,
      description: `Listen to ${name} on AllTunes. See the full track list and play it in your browser.`,
    }
  }

  if (activeTab === 'Search') {
    const q = cleanText(searchedQuery || '', 60)
    return {
      title: q ? `“${q}” — Search — AllTunes` : 'Search music — AllTunes',
      description: q
        ? `Search results for “${q}” on AllTunes. Find songs, artists, albums, and videos.`
        : 'Search songs, artists, albums, and videos on AllTunes. Play in your browser or install the app.',
    }
  }

  if (activeTab === 'Library') {
    return {
      title: 'Your Library — AllTunes',
      description: 'Your liked songs and playlists on AllTunes, stored on this device.',
    }
  }

  if (activeTab === 'Stats') {
    return {
      title: 'Listening Stats — AllTunes',
      description: 'Your listening time, top artists, and top tracks on AllTunes.',
    }
  }

  return { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION }
}

function setMetaContent(doc, attribute, key, value) {
  if (!value) return
  let node = doc.querySelector(`meta[${attribute}="${key}"]`)
  if (!node) {
    node = doc.createElement('meta')
    node.setAttribute(attribute, key)
    const head = doc.head || doc.documentElement
    if (head) head.appendChild(node)
  }
  node.setAttribute('content', value)
}

function siteOrigin(doc, win) {
  const canonical = doc.querySelector('link[rel="canonical"]')
  const href = canonical?.getAttribute('href') || ''
  try {
    const url = new URL(href)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin
  } catch (error) {
    // A placeholder or relative URL before the server replaces it.
  }
  try {
    const origin = new URL((win && win.location && win.location.href) || 'http://localhost/').origin
    return origin === 'null' ? '' : origin
  } catch (error) {
    return ''
  }
}

// Update the title, description, canonical URL, and social tags for the
// current view. The origin comes from the server-rendered canonical URL so
// shared links keep the public domain even if the site is opened on another
// host name.
export function applyDocumentMetadata(
  meta,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
) {
  if (!doc || !meta) return
  const title = meta.title || DEFAULT_TITLE
  const description = meta.description || DEFAULT_DESCRIPTION
  doc.title = title
  setMetaContent(doc, 'name', 'description', description)
  setMetaContent(doc, 'property', 'og:title', title)
  setMetaContent(doc, 'property', 'og:description', description)
  setMetaContent(doc, 'name', 'twitter:title', title)
  setMetaContent(doc, 'name', 'twitter:description', description)

  const origin = siteOrigin(doc, win)
  const path = (win && win.location && win.location.pathname) || '/'
  const pageUrl = origin ? `${origin}${path === '/' ? '/' : path}` : path
  const canonical = doc.querySelector('link[rel="canonical"]')
  if (canonical) canonical.setAttribute('href', pageUrl)
  setMetaContent(doc, 'property', 'og:url', pageUrl)
}
