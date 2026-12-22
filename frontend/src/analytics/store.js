// Versioned local storage for listening analytics.
//
// Version 1 keeps three id-based collections:
//   tracks – metadata keyed by track id (shared by plays and events)
//   plays  – one record per playback session; the source of truth for stats
//   events – recent lifecycle events (capped) for the activity feed
//
// The flat, id-based shape can later sync to an account service without a migration.

import { getTrackProvider } from '../providers/index.js'

export const LISTENING_KEY = 'alltunes-listening-v1'
export const LISTENING_VERSION = 1
export const MAX_PLAYS = 1500
export const MAX_EVENTS = 400
export const MAX_PLAY_MS = 24 * 60 * 60 * 1000
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000

export const EVENT_TYPES = [
  'track_started',
  'track_paused',
  'track_resumed',
  'track_completed',
  'track_skipped',
  'track_stopped',
  'track_seeked',
]

export const END_REASONS = ['completed', 'skipped', 'stopped', 'interrupted']

export function createEmptyListening() {
  return { version: LISTENING_VERSION, updatedAt: 0, tracks: {}, plays: [], events: [] }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function cleanString(value, fallback, maxLength) {
  if (typeof value !== 'string') return fallback
  const clean = value.trim().slice(0, maxLength)
  return clean || fallback
}

function cleanImage(value) {
  if (typeof value !== 'string') return ''
  return /^(https?:\/\/|\/)/.test(value) ? value.slice(0, 500) : ''
}

function cleanDuration(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0) return null
  return Math.min(MAX_PLAY_MS, Math.round(value))
}

function normalizeTrack(raw, fallbackId = '') {
  if (!isObject(raw)) return null
  const id = cleanString(raw.id, fallbackId, 160)
  if (!id) return null

  const rawProvider = typeof raw.providerId === 'string' ? raw.providerId.trim().slice(0, 40) : ''
  const providerId = rawProvider || getTrackProvider({ id })?.id || 'youtube'
  return {
    id,
    title: cleanString(raw.title, 'Unknown track', 200),
    artist: cleanString(raw.artist, 'Unknown artist', 160),
    thumbnail: cleanImage(raw.thumbnail),
    providerId,
  }
}

function normalizePlay(raw, nowMs) {
  if (!isObject(raw)) return null
  const id = cleanString(raw.id, '', 120)
  const trackId = cleanString(raw.trackId, '', 160)
  const startedAt = finiteNumber(raw.startedAt, 0)
  if (!id || !trackId || startedAt <= 0 || startedAt > nowMs + FUTURE_TOLERANCE_MS) return null

  const rawEnded = finiteNumber(raw.endedAt, 0)
  const endedAt = rawEnded >= startedAt ? rawEnded : null
  const rawReason = END_REASONS.includes(raw.endReason) ? raw.endReason : null
  const completed = raw.completed === true
  const skipped = !completed && raw.skipped === true
  // "completed" only exists together with a completed flag, and vice versa.
  const endReason = completed ? 'completed' : (rawReason === 'completed' ? null : rawReason)

  return {
    id,
    trackId,
    source: cleanString(raw.source, 'unknown', 40),
    startedAt,
    endedAt,
    listenedMs: cleanDuration(raw.listenedMs) || 0,
    positionMs: cleanDuration(raw.positionMs),
    trackDurationMs: cleanDuration(raw.trackDurationMs),
    completed,
    skipped,
    endReason,
  }
}

function normalizeEvent(raw, nowMs) {
  if (!isObject(raw)) return null
  const id = cleanString(raw.id, '', 120)
  const at = finiteNumber(raw.at, 0)
  if (!id || at <= 0 || at > nowMs + FUTURE_TOLERANCE_MS || !EVENT_TYPES.includes(raw.type)) return null

  return {
    id,
    type: raw.type,
    at,
    playId: cleanString(raw.playId, '', 120) || null,
    trackId: cleanString(raw.trackId, '', 160) || null,
    source: cleanString(raw.source, 'unknown', 40),
    positionMs: cleanDuration(raw.positionMs),
    listenedMs: cleanDuration(raw.listenedMs),
  }
}

// Drop anything that does not match the version 1 schema and keep the newest records.
export function normalizeListeningData(raw, nowMs = Date.now()) {
  if (!isObject(raw) || raw.version !== LISTENING_VERSION) return createEmptyListening()

  const tracks = {}
  if (isObject(raw.tracks)) {
    for (const [key, value] of Object.entries(raw.tracks)) {
      const track = normalizeTrack(value, key)
      if (track) tracks[track.id] = track
    }
  }

  const plays = []
  const seenPlayIds = new Set()
  if (Array.isArray(raw.plays)) {
    for (const item of raw.plays) {
      const play = normalizePlay(item, nowMs)
      if (!play || seenPlayIds.has(play.id)) continue
      seenPlayIds.add(play.id)
      if (!tracks[play.trackId]) {
        tracks[play.trackId] = {
          id: play.trackId,
          title: 'Unknown track',
          artist: 'Unknown artist',
          thumbnail: '',
          providerId: getTrackProvider({ id: play.trackId })?.id || 'youtube',
        }
      }
      // Completion stays as saved. The tracker sets it only from the media
      // element's `ended` event or the YouTube player's own ENDED state.
      plays.push(play)
    }
  }

  const events = []
  const seenEventIds = new Set()
  if (Array.isArray(raw.events)) {
    for (const item of raw.events) {
      const event = normalizeEvent(item, nowMs)
      if (!event || seenEventIds.has(event.id)) continue
      seenEventIds.add(event.id)
      events.push(event)
    }
  }

  const keptPlays = plays.slice(-MAX_PLAYS)
  const keptEvents = events.slice(-MAX_EVENTS)

  // Drop metadata for tracks that no kept play or event can reference.
  const usedTrackIds = new Set()
  for (const play of keptPlays) usedTrackIds.add(play.trackId)
  for (const event of keptEvents) {
    if (event.trackId) usedTrackIds.add(event.trackId)
  }
  const keptTracks = {}
  for (const id of usedTrackIds) {
    if (tracks[id]) keptTracks[id] = tracks[id]
  }

  return {
    version: LISTENING_VERSION,
    updatedAt: finiteNumber(raw.updatedAt, 0),
    tracks: keptTracks,
    plays: keptPlays,
    events: keptEvents,
  }
}

export function loadListeningData() {
  try {
    const raw = localStorage.getItem(LISTENING_KEY)
    if (!raw) return createEmptyListening()
    return normalizeListeningData(JSON.parse(raw))
  } catch (error) {
    return createEmptyListening()
  }
}

export function saveListeningData(data) {
  try {
    localStorage.setItem(LISTENING_KEY, JSON.stringify(data))
    return true
  } catch (error) {
    console.error('Could not save listening stats:', error)
    return false
  }
}
