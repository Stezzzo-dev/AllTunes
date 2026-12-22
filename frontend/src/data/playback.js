// Playback and experience preferences, saved on this device.
// These are separate from the Sound Engine settings so the existing
// alltunes-sound-engine-v1 data stays untouched.

export const PLAYBACK_KEY = 'alltunes-playback-v1'

export const SPEED_MIN = 0.5
export const SPEED_MAX = 2
export const SPEED_STEP = 0.05
export const CROSSFADE_MAX = 12
export const SLEEP_PRESETS = [15, 30, 45, 60]
export const SLEEP_STEP_MINUTES = 5
export const SLEEP_MAX_MINUTES = 720
export const SLEEP_FADE_SECONDS = 30

export const DEFAULT_PLAYBACK = {
  speed: 1,
  crossfadeSeconds: 0,
  gaplessPreload: true,
  dynamicTheme: false,
  sleepFade: true,
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function toNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function sanitizeSpeed(value) {
  const raw = clamp(toNumber(value, DEFAULT_PLAYBACK.speed), SPEED_MIN, SPEED_MAX)
  const stepped = Math.round(raw / SPEED_STEP) * SPEED_STEP
  return Number(clamp(stepped, SPEED_MIN, SPEED_MAX).toFixed(2))
}

export function sanitizeCrossfade(value) {
  return clamp(Math.round(toNumber(value, DEFAULT_PLAYBACK.crossfadeSeconds)), 0, CROSSFADE_MAX)
}

export function sanitizePlayback(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    speed: sanitizeSpeed(source.speed),
    crossfadeSeconds: sanitizeCrossfade(source.crossfadeSeconds),
    gaplessPreload: source.gaplessPreload !== false,
    dynamicTheme: source.dynamicTheme === true,
    sleepFade: source.sleepFade !== false,
  }
}

export function loadPlaybackSettings() {
  try {
    if (typeof localStorage === 'undefined') return sanitizePlayback(null)
    const stored = localStorage.getItem(PLAYBACK_KEY)
    return sanitizePlayback(stored ? JSON.parse(stored) : null)
  } catch (error) {
    return sanitizePlayback(null)
  }
}

export function savePlaybackSettings(settings) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(PLAYBACK_KEY, JSON.stringify(sanitizePlayback(settings)))
  } catch (error) {
    console.warn('AllTunes: could not save playback settings.', error)
  }
}

export function speedLabel(value) {
  return `${sanitizeSpeed(value)}×`
}

export function crossfadeLabel(seconds) {
  const value = sanitizeCrossfade(seconds)
  return value > 0 ? `${value} s` : 'Off'
}

// Picks the next track from the upcoming queue. Shuffle chooses any queued
// track; otherwise the first one is used. An optional `accept` filter limits
// which queued tracks can be chosen (crossfade skips non-HTML5 tracks when
// shuffling). Returns { track, rest } or null when no track matches.
export function pickNextFromQueue(queue, { shuffle = false, random = Math.random, accept = null } = {}) {
  const list = Array.isArray(queue) ? queue : []
  const pool = typeof accept === 'function' ? list.filter(accept) : list
  if (!pool.length) return null
  const raw = Number(random())
  const fraction = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0
  const index = shuffle ? Math.floor(fraction * pool.length) : 0
  const track = pool[index]
  return { track, rest: list.filter(item => item !== track) }
}

// Repeat queue with an empty upcoming queue: wraps back through the session
// list without picking the current track again. Returns { track, cycle } or null.
export function pickRepeatWrap(cycle, currentId, { shuffle = false, random = Math.random } = {}) {
  const list = Array.isArray(cycle) ? cycle : []
  const rest = list.filter(track => track && track.id !== currentId)
  if (!rest.length) return null
  const raw = Number(random())
  const fraction = Number.isFinite(raw) ? Math.min(0.999999, Math.max(0, raw)) : 0
  const index = shuffle ? Math.floor(fraction * rest.length) : 0
  return { track: rest[index], cycle: list }
}

// Countdown shown in the player bar and the sleep timer menu.
export function formatSleepRemaining(ms) {
  const totalSeconds = Math.max(0, Math.ceil((Number.isFinite(ms) ? ms : 0) / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}
