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
export const PLAYLIST_BACKUP_FORMAT = 'alltunes-playlists'
export const PLAYLIST_BACKUP_VERSION = 1
export const PLAYLIST_BACKUP_LIMITS = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxPlaylists: 1000,
  maxTracks: 20000,
})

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
  if (!storageAvailable()) return false
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch (error) {
    console.warn(`AllTunes: could not save ${label}.`, error)
    return false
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

function nextUniquePlaylistId(usedIds) {
  let id = makePlaylistId()
  while (usedIds.has(id)) id = makePlaylistId()
  return id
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

    let id = typeof raw.id === 'string' && raw.id ? raw.id : nextUniquePlaylistId(usedIds)
    if (usedIds.has(id)) id = nextUniquePlaylistId(usedIds)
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
  return writeJson(PLAYLISTS_KEY, Array.isArray(playlists) ? playlists : [], 'playlists')
}

export function getStoredPlaylistsRaw() {
  if (!storageAvailable()) return null
  try {
    return localStorage.getItem(PLAYLISTS_KEY)
  } catch (error) {
    return null
  }
}

// Save only if another tab has not changed the shared playlist key since this
// tab last read or saved it. A conflict returns the newer raw value unchanged.
export function savePlaylistsIfUnchanged(playlists, expectedRaw) {
  if (!storageAvailable()) return { status: 'failed', raw: null }

  let currentRaw
  try {
    currentRaw = localStorage.getItem(PLAYLISTS_KEY)
  } catch (error) {
    console.warn('AllTunes: could not read playlists.', error)
    return { status: 'failed', raw: null }
  }

  if (currentRaw !== expectedRaw) return { status: 'conflict', raw: currentRaw }

  try {
    const raw = JSON.stringify(Array.isArray(playlists) ? playlists : [])
    localStorage.setItem(PLAYLISTS_KEY, raw)
    return { status: 'saved', raw }
  } catch (error) {
    console.warn('AllTunes: could not save playlists.', error)
    return { status: 'failed', raw: currentRaw }
  }
}

/* ---- Playlist backup and restore ---- */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isSafeUrl(value, allowApiPath = false) {
  if (typeof value !== 'string' || !value.trim()) return true
  const text = value.trim()
  if (allowApiPath && text.startsWith('/api/') && !text.startsWith('//')) return true
  try {
    const parsed = new URL(text)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch (error) {
    return false
  }
}

function isSafeImportedTrack(track) {
  return isSafeUrl(track.url) && isSafeUrl(track.thumbnail) && isSafeUrl(track.audioUrl, true)
}

// Build a backup with the existing playlist schema and a small file wrapper.
// This never reads or writes localStorage and never changes the source list.
export function createPlaylistBackup(playlists, { exportedAt = new Date() } = {}) {
  const date = exportedAt instanceof Date ? exportedAt : new Date(exportedAt)
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid export date.')

  const usedIds = new Set()
  const clean = []
  for (const raw of Array.isArray(playlists) ? playlists : []) {
    if (!isPlainObject(raw)) continue
    const name = normalizePlaylistName(raw.name)
    if (!name) continue

    let id = typeof raw.id === 'string' && raw.id ? raw.id : nextUniquePlaylistId(usedIds)
    if (usedIds.has(id)) id = nextUniquePlaylistId(usedIds)
    usedIds.add(id)

    const tracks = []
    const seenTracks = new Set()
    for (const rawTrack of Array.isArray(raw.tracks) ? raw.tracks : []) {
      const track = toCatalogTrack(rawTrack)
      if (!track || seenTracks.has(track.id)) continue
      seenTracks.add(track.id)
      tracks.push(track)
    }

    clean.push({
      id,
      name,
      tracks,
      createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    })
  }

  return {
    format: PLAYLIST_BACKUP_FORMAT,
    version: PLAYLIST_BACKUP_VERSION,
    exportedAt: date.toISOString(),
    playlists: clean,
  }
}

export function serializePlaylistBackup(playlists, options) {
  return JSON.stringify(createPlaylistBackup(playlists, options), null, 2)
}

// Validate and normalize a backup before any playlist data changes.
// Structural errors reject the whole file. Invalid or unsupported tracks are
// counted so the import preview can show them before the user confirms.
export function parsePlaylistBackup(text, { byteLength } = {}) {
  const fail = error => ({ ok: false, error })
  if (typeof text !== 'string' || !text.trim()) return fail('The backup file is empty.')

  const actualBytes = new TextEncoder().encode(text).byteLength
  const size = Math.max(actualBytes, Number.isFinite(byteLength) ? byteLength : 0)
  if (size > PLAYLIST_BACKUP_LIMITS.maxBytes) return fail('The backup file is larger than 5 MB.')

  let root
  try {
    root = JSON.parse(text)
  } catch (error) {
    return fail('This file is not valid JSON.')
  }

  if (!isPlainObject(root)) return fail('This backup file does not contain playlist data.')
  if (root.format !== PLAYLIST_BACKUP_FORMAT) return fail('This is not an AllTunes playlist backup file.')
  if (root.version !== PLAYLIST_BACKUP_VERSION) return fail('This backup version is not supported.')
  if (typeof root.exportedAt !== 'string' || !Number.isFinite(Date.parse(root.exportedAt))) {
    return fail('This backup has no valid export date.')
  }
  if (!Array.isArray(root.playlists)) return fail('This backup has no playlist list.')
  if (root.playlists.length > PLAYLIST_BACKUP_LIMITS.maxPlaylists) {
    return fail('This backup has too many playlists.')
  }

  const playlists = []
  const usedIds = new Set()
  const summary = {
    playlistCount: 0,
    trackCount: 0,
    removedTracks: 0,
    duplicateTracks: 0,
    duplicateIds: 0,
  }
  let rawTrackCount = 0

  for (let index = 0; index < root.playlists.length; index += 1) {
    const raw = root.playlists[index]
    if (!isPlainObject(raw)) return fail(`Playlist ${index + 1} is not valid.`)

    const name = typeof raw.name === 'string' ? normalizePlaylistName(raw.name) : ''
    if (!name) return fail(`Playlist ${index + 1} needs a name.`)
    if (typeof raw.id !== 'string' || !raw.id.trim()) return fail(`Playlist “${name}” has no valid ID.`)
    if (!Array.isArray(raw.tracks)) return fail(`Playlist “${name}” has no track list.`)
    if (typeof raw.createdAt !== 'number' || !Number.isFinite(raw.createdAt)) {
      return fail(`Playlist “${name}” has no valid creation time.`)
    }

    rawTrackCount += raw.tracks.length
    if (rawTrackCount > PLAYLIST_BACKUP_LIMITS.maxTracks) return fail('This backup has too many tracks.')

    let id = raw.id
    if (usedIds.has(id)) {
      id = nextUniquePlaylistId(usedIds)
      summary.duplicateIds += 1
    }
    usedIds.add(id)

    const tracks = []
    const seenTracks = new Set()
    for (let trackIndex = 0; trackIndex < raw.tracks.length; trackIndex += 1) {
      const track = toCatalogTrack(raw.tracks[trackIndex])
      if (!track) {
        summary.removedTracks += 1
        continue
      }
      if (!isSafeImportedTrack(track)) {
        return fail(`Playlist “${name}” contains an unsafe track link at track ${trackIndex + 1}.`)
      }
      if (seenTracks.has(track.id)) {
        summary.removedTracks += 1
        summary.duplicateTracks += 1
        continue
      }
      seenTracks.add(track.id)
      tracks.push(track)
    }

    playlists.push({ id, name, tracks, createdAt: raw.createdAt })
  }

  summary.playlistCount = playlists.length
  summary.trackCount = playlists.reduce((total, playlist) => total + playlist.tracks.length, 0)
  return { ok: true, playlists, summary }
}

// Merge keeps every current playlist. ID conflicts get a new ID on the
// imported copy only. Replace uses only the imported list after confirmation.
export function planPlaylistImport(existingPlaylists, importedPlaylists, mode = 'merge') {
  if (mode !== 'merge' && mode !== 'replace') return null
  const existing = Array.isArray(existingPlaylists) ? existingPlaylists.filter(isPlainObject) : []
  const imported = Array.isArray(importedPlaylists) ? importedPlaylists.filter(isPlainObject) : []

  if (mode === 'replace') {
    const usedIds = new Set()
    const playlists = []
    let renamedIds = 0
    for (const playlist of imported) {
      let id = playlist.id
      if (typeof id !== 'string' || !id || usedIds.has(id)) {
        id = nextUniquePlaylistId(usedIds)
        renamedIds += 1
      }
      usedIds.add(id)
      playlists.push(id === playlist.id ? playlist : { ...playlist, id })
    }
    return {
      mode,
      playlists,
      addedCount: playlists.length,
      keptCount: 0,
      replacedCount: existing.length,
      renamedIds,
    }
  }

  const usedIds = new Set(existing.map(playlist => playlist.id))
  const added = []
  let renamedIds = 0
  for (const playlist of imported) {
    let id = playlist.id
    if (typeof id !== 'string' || !id || usedIds.has(id)) {
      id = nextUniquePlaylistId(usedIds)
      renamedIds += 1
    }
    usedIds.add(id)
    added.push(id === playlist.id ? playlist : { ...playlist, id })
  }

  return {
    mode,
    playlists: [...existing, ...added],
    addedCount: added.length,
    keptCount: existing.length,
    replacedCount: 0,
    renamedIds,
  }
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
