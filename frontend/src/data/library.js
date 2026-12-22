// Local persistence helpers for listener data.
// Every loader tolerates missing, corrupt, or outdated values so one bad entry
// never stops the app from starting. Keys match the existing app storage.

import { getTrackProvider } from '../providers/index.js'

export const FAVORITES_KEY = 'alltunes-favorites'
export const RECENT_KEY = 'alltunes-recent-v1'
export const PLAYLISTS_KEY = 'alltunes-playlists-v1'
export const SEARCH_HISTORY_KEY = 'alltunes-search-history-v1'
export const QUEUE_KEY = 'alltunes-queue-v1'

export const RECENT_LIMIT = 12
export const SEARCH_HISTORY_LIMIT = 8
export const QUEUE_LIMIT = 100
export const PLAYLIST_NAME_LIMIT = 60

function storageAvailable() {
  return typeof localStorage !== 'undefined'
}

function readJson(key, fallback) {
  if (!storageAvailable()) return fallback
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const value = JSON.parse(raw)
    return value === null || value === undefined ? fallback : value
  } catch (error) {
    return fallback
  }
}

function writeJson(key, value, label) {
  if (!storageAvailable()) return
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    console.warn(`AllTunes: could not save ${label}.`, error)
  }
}

// Keeps only serializable catalog tracks. Local files use blob URLs that do not
// survive a reload, so they are never written to long-term storage.
export function toCatalogTrack(item) {
  if (!item || typeof item !== 'object') return null
  const rawId = typeof item.id === 'string' ? item.id.trim() : ''
  // Audius was removed from the app. Drop old saved Audius tracks so they do
  // not open later as broken YouTube entries.
  if (rawId.startsWith('audius-') || item.providerId === 'audius') return null
  const provider = getTrackProvider(item)
  if (!provider || provider.id === 'local') return null

  const id = rawId
  const title = typeof item.title === 'string' ? item.title : ''
  if (!id || !title) return null

  // Direct HTTPS media URLs can be saved. Blob URLs and YouTube watch links are
  // not audio URLs. Providers without a saved URL rebuild it on load.
  let audioUrl = typeof item.audioUrl === 'string' && /^https:\/\//.test(item.audioUrl) ? item.audioUrl : ''
  if (!audioUrl && typeof provider.resolveAudioUrl === 'function') {
    audioUrl = provider.resolveAudioUrl({ ...item, id }) || ''
  }

  const duration = Number(item.duration)
  const artistId = typeof item.artistId === 'string' ? item.artistId.trim() : ''

  return {
    id,
    title,
    channel: typeof item.channel === 'string' ? item.channel : '',
    thumbnail: typeof item.thumbnail === 'string' ? item.thumbnail : '',
    url: typeof item.url === 'string' ? item.url : '',
    providerId: provider.id,
    ...(audioUrl ? { audioUrl } : {}),
    ...(Number.isFinite(duration) && duration > 0 ? { duration: Math.round(duration) } : {}),
    ...(artistId ? { artistId } : {}),
  }
}

/* ---- Favorites ---- */

export function loadFavorites() {
  const stored = readJson(FAVORITES_KEY, [])
  if (!Array.isArray(stored)) return []

  const favorites = []
  const seen = new Set()

  for (const raw of stored) {
    const track = toCatalogTrack(raw)
    if (!track || seen.has(track.id)) continue
    seen.add(track.id)
    favorites.push(track)
  }

  return favorites
}

export function saveFavorites(favorites) {
  writeJson(FAVORITES_KEY, Array.isArray(favorites) ? favorites : [], 'favorites')
}

/* ---- Recently Played ---- */

export function loadRecent() {
  const stored = readJson(RECENT_KEY, [])
  if (!Array.isArray(stored)) return []

  const result = []
  const seen = new Set()

  for (const raw of stored) {
    const track = toCatalogTrack(raw)
    if (!track || seen.has(track.id)) continue
    seen.add(track.id)
    result.push(track)
    if (result.length >= RECENT_LIMIT) break
  }

  return result
}

export function saveRecent(recent) {
  writeJson(RECENT_KEY, Array.isArray(recent) ? recent : [], 'recently played tracks')
}

/* ---- Playlists ---- */

export function normalizePlaylistName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, PLAYLIST_NAME_LIMIT)
}

export function makePlaylistId() {
  return `pl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function loadPlaylists() {
  const stored = readJson(PLAYLISTS_KEY, [])
  if (!Array.isArray(stored)) return []

  const playlists = []
  const usedIds = new Set()

  for (const raw of stored) {
    if (!raw || typeof raw !== 'object') continue
    const name = normalizePlaylistName(raw.name)
    if (!name) continue

    const tracks = []
    const seenTracks = new Set()
    for (const rawTrack of Array.isArray(raw.tracks) ? raw.tracks : []) {
      const track = toCatalogTrack(rawTrack)
      if (!track || seenTracks.has(track.id)) continue
      seenTracks.add(track.id)
      tracks.push(track)
    }

    let id = typeof raw.id === 'string' && raw.id ? raw.id : makePlaylistId()
    while (usedIds.has(id)) id = makePlaylistId()
    usedIds.add(id)

    playlists.push({
      id,
      name,
      tracks,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    })
  }

  return playlists
}

export function savePlaylists(playlists) {
  writeJson(PLAYLISTS_KEY, Array.isArray(playlists) ? playlists : [], 'playlists')
}

/* ---- Search history ---- */

export function loadSearchHistory() {
  const stored = readJson(SEARCH_HISTORY_KEY, [])
  if (!Array.isArray(stored)) return []

  const history = []
  const seen = new Set()

  for (const raw of stored) {
    const clean = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    const key = clean.toLowerCase()
    if (!clean || seen.has(key)) continue
    seen.add(key)
    history.push(clean)
    if (history.length >= SEARCH_HISTORY_LIMIT) break
  }

  return history
}

export function saveSearchHistory(history) {
  writeJson(SEARCH_HISTORY_KEY, Array.isArray(history) ? history : [], 'search history')
}

export function addSearchTerm(history, term) {
  const clean = String(term || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  if (!clean) return history
  const key = clean.toLowerCase()
  const list = Array.isArray(history) ? history : []
  return [clean, ...list.filter(item => String(item).toLowerCase() !== key)].slice(0, SEARCH_HISTORY_LIMIT)
}

/* ---- Queue (current track, upcoming queue, and session list) ---- */

function dedupeTracks(list) {
  const result = []
  const seen = new Set()

  for (const raw of Array.isArray(list) ? list : []) {
    const track = toCatalogTrack(raw)
    if (!track || seen.has(track.id)) continue
    seen.add(track.id)
    result.push(track)
    if (result.length >= QUEUE_LIMIT) break
  }

  return result
}

export function loadQueueState() {
  const empty = { current: null, queue: [], cycle: [] }
  const stored = readJson(QUEUE_KEY, null)
  if (!stored || typeof stored !== 'object') return empty

  const current = toCatalogTrack(stored.current)
  const queue = dedupeTracks(stored.queue).filter(track => !current || track.id !== current.id)

  if (!current) return { current: null, queue, cycle: [] }

  let cycle = dedupeTracks(stored.cycle)
  if (!cycle.some(track => track.id === current.id)) {
    cycle = dedupeTracks([current, ...queue])
  }

  return { current, queue, cycle }
}

export function saveQueueState({ current, queue, cycle }) {
  writeJson(
    QUEUE_KEY,
    {
      current: toCatalogTrack(current),
      queue: dedupeTracks(queue),
      cycle: dedupeTracks(cycle),
    },
    'queue'
  )
}
