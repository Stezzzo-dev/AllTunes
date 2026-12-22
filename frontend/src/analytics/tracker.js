// Listening event tracker.
//
// HTML5 audio providers (local files and YouTube Music): time comes from the media
// element itself. Only forward `currentTime` steps count, so pausing,
// buffering, seeking, and a hidden tab without audio never add listening time.
//
// YouTube: time comes from the official IFrame player state. The tracker counts
// wall-clock time only while that player reports PLAYING. UNSTARTED, CUED,
// BUFFERING, PAUSED, and ENDED stop the clock. Completion is recorded only from
// the player's ENDED state. When the player cannot report its state, no time is
// added.
//
// Every play is one record in `plays`. Lifecycle events (`events`) carry a
// consistent schema and point to the play with `playId`.

import {
  createEmptyListening,
  LISTENING_VERSION,
  MAX_PLAYS,
  MAX_EVENTS,
  MAX_PLAY_MS,
  EVENT_TYPES,
} from './store.js'
import { getProvider, getTrackProvider } from '../providers/index.js'

const MAX_LOCAL_STEP_MS = 2000
// Extra wall-clock slack allowed when matching a large forward media step to
// suspended background playback instead of an unmarked seek.
const LOCAL_BACKGROUND_TOLERANCE_MS = 1500
// A single PLAYING step longer than this is treated as a frozen or suspended
// tab. That gap is dropped instead of counting made-up time.
const MAX_PLAYER_GAP_MS = 2 * 60 * 1000
const FLUSH_INTERVAL_MS = 5000
const PLAYER_STATES = ['unstarted', 'cued', 'buffering', 'playing', 'paused', 'ended']

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function clampMs(value) {
  return Math.max(0, Math.min(MAX_PLAY_MS, Math.round(value)))
}

function cloneData(data) {
  return {
    version: LISTENING_VERSION,
    updatedAt: data.updatedAt || 0,
    tracks: { ...data.tracks },
    plays: data.plays.map(play => ({ ...play })),
    events: data.events.map(event => ({ ...event })),
  }
}

function resolveProviderId(track, providerId) {
  if (typeof providerId === 'string' && providerId) return providerId
  return getTrackProvider(track)?.id || 'youtube'
}

// HTML5 providers report progress through the media element. Other providers
// (YouTube) report state through their own player API.
function resolvePlaybackKind(track, providerId) {
  const provider = getProvider(providerId) || getProvider(track.providerId)
  if (provider?.playbackKind) return provider.playbackKind
  if (track.playbackKind === 'html5' || track.playbackKind === 'iframe') return track.playbackKind
  return 'iframe'
}

function trackMeta(track, providerId) {
  const id = String(track.id)
  const isLocal = providerId === 'local'

  return {
    id,
    title: String(track.title || 'Unknown track').slice(0, 200),
    artist: String(track.channel || track.artist || (isLocal ? 'Local audio file' : 'Unknown artist')).slice(0, 160),
    thumbnail: typeof track.thumbnail === 'string' && /^(https?:\/\/|\/)/.test(track.thumbnail) ? track.thumbnail : '',
    providerId,
  }
}

export function createListeningTracker({
  data,
  now = () => Date.now(),
  onChange = () => {},
} = {}) {
  const initial = data && data.version === LISTENING_VERSION ? data : createEmptyListening()
  const state = cloneData(initial)
  let active = null
  let lastEmitAt = 0

  function emit() {
    const at = now()
    lastEmitAt = at
    state.updatedAt = at
    if (active) syncActive()
    onChange(cloneData(state))
  }

  function maybeEmit() {
    if (now() - lastEmitAt >= FLUSH_INTERVAL_MS) emit()
  }

  function syncActive() {
    if (!active) return
    active.play.listenedMs = clampMs(active.listenedMs)
    if (active.playbackKind === 'html5') {
      active.play.positionMs = clampMs(active.lastPositionMs || 0)
    } else if (active.playerPositionMs != null) {
      active.play.positionMs = clampMs(active.playerPositionMs)
    }
    if (active.trackDurationMs) active.play.trackDurationMs = active.trackDurationMs
  }

  function eventPositionMs() {
    if (!active) return null
    if (active.playbackKind === 'html5') return clampMs(active.lastPositionMs || 0)
    return active.playerPositionMs == null ? null : clampMs(active.playerPositionMs)
  }

  function pushEvent(type, at = now()) {
    if (!active || !EVENT_TYPES.includes(type)) return
    state.events.push({
      id: makeId('evt'),
      type,
      at,
      playId: active.id,
      trackId: active.track.id,
      source: active.source,
      positionMs: eventPositionMs(),
      listenedMs: clampMs(active.listenedMs),
    })
    if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS)
  }

  // YouTube time is counted only while the official player reports PLAYING.
  function accumulatePlayer() {
    if (!active || active.playbackKind === 'html5') return
    if (active.state !== 'playing' || active.playingSince === null) return

    const at = now()
    const gap = at - active.playingSince
    if (gap > 0 && gap <= MAX_PLAYER_GAP_MS) {
      active.listenedMs = Math.min(MAX_PLAY_MS, active.listenedMs + gap)
    }
    active.playingSince = at
  }

  function finalize(reason, options = {}) {
    if (!active) return
    if (active.playbackKind !== 'html5') accumulatePlayer()

    const finished = active
    const at = now()
    const play = finished.play
    const allowed = ['completed', 'skipped', 'stopped', 'interrupted']
    let endReason = allowed.includes(reason) ? reason : 'stopped'

    if (endReason === 'completed') {
      const verified =
        (finished.playbackKind === 'html5' && options.localEnded === true) ||
        (finished.playbackKind !== 'html5' && options.playerEnded === true)
      if (!verified) endReason = 'stopped'
    }

    play.endedAt = Math.max(at, play.startedAt)
    play.endReason = endReason
    play.completed = endReason === 'completed'
    play.skipped = endReason === 'skipped'
    syncActive()

    const eventType = endReason === 'completed'
      ? 'track_completed'
      : endReason === 'skipped'
        ? 'track_skipped'
        : 'track_stopped'
    pushEvent(eventType, play.endedAt)

    active = null
    emit()
  }

  function startTrack(track, options = {}) {
    if (!track || track.id == null || track.id === '') return null

    if (active) {
      const sameTrack = active.track.id === String(track.id)
      finalize(sameTrack ? 'stopped' : 'skipped')
    }

    const at = now()
    const metaProviderId = resolveProviderId(track, options.providerId)
    const playbackKind = resolvePlaybackKind(track, metaProviderId)
    const meta = trackMeta(track, metaProviderId)
    const isMedia = playbackKind === 'html5'
    state.tracks[meta.id] = { ...meta }

    const source = typeof options.source === 'string' && options.source
      ? options.source.slice(0, 40)
      : 'unknown'
    const play = {
      id: makeId('play'),
      trackId: meta.id,
      source,
      startedAt: at,
      endedAt: null,
      listenedMs: 0,
      positionMs: isMedia ? 0 : null,
      trackDurationMs: null,
      completed: false,
      skipped: false,
      endReason: null,
    }

    state.plays.push(play)
    if (state.plays.length > MAX_PLAYS) state.plays.splice(0, state.plays.length - MAX_PLAYS)

    active = {
      id: play.id,
      play,
      track: meta,
      source,
      providerId: meta.providerId,
      playbackKind,
      startedAt: at,
      listenedMs: 0,
      lastPositionMs: 0,
      lastLocalWallAt: at,
      playerPositionMs: null,
      state: isMedia ? 'playing' : 'unstarted',
      playingSince: null,
      pausedNotified: false,
      seekPending: false,
      trackDurationMs: null,
    }

    pushEvent('track_started', at)
    emit()
    return play.id
  }

  // Media element progress (local files and native streams). `currentTime`
  // jumps (seeks) are never added to time.
  function noteLocalProgress(info = {}) {
    if (!active || active.playbackKind !== 'html5') return
    const { currentTime, duration, paused, seeking, playbackRate } = info

    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
      active.trackDurationMs = clampMs(duration * 1000)
      active.play.trackDurationMs = active.trackDurationMs
    }

    if (active.seekPending || seeking) return
    if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) return

    const at = now()
    const positionMs = Math.max(0, Math.min(MAX_PLAY_MS, currentTime * 1000))

    if (!paused) {
      const step = positionMs - active.lastPositionMs
      // Listening time is wall-clock time. At 1.5x speed, 1.5 media seconds
      // count as 1 second of listening.
      const rate = typeof playbackRate === 'number' && Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1
      if (step > 0) {
        const listeningMs = step / rate
        if (step <= MAX_LOCAL_STEP_MS) {
          active.listenedMs = Math.min(MAX_PLAY_MS, active.listenedMs + listeningMs)
        } else if (active.lastLocalWallAt > 0) {
          // iOS can suspend page scripts while native audio keeps playing in
          // the background. Credit a large forward step only when wall-clock
          // time roughly matches it; a seek arrives with little or no gap.
          const wallGap = Math.max(0, at - active.lastLocalWallAt)
          if (wallGap + LOCAL_BACKGROUND_TOLERANCE_MS >= listeningMs) {
            active.listenedMs = Math.min(MAX_PLAY_MS, active.listenedMs + listeningMs)
          }
        }
      }
    }

    active.lastPositionMs = positionMs
    active.lastLocalWallAt = at
    active.play.positionMs = clampMs(positionMs)
    active.play.listenedMs = clampMs(active.listenedMs)
    maybeEmit()
  }

  function pause(info) {
    if (!active || active.playbackKind !== 'html5') return
    if (active.state === 'paused') return

    if (info) {
      noteLocalProgress({
        currentTime: info.currentTime,
        duration: info.duration,
        paused: false,
        seeking: Boolean(info.seeking),
        playbackRate: info.playbackRate,
      })
    }

    active.state = 'paused'
    syncActive()
    pushEvent('track_paused', now())
    emit()
  }

  function resume() {
    if (!active || active.playbackKind !== 'html5' || active.state !== 'paused') return
    active.state = 'playing'
    active.lastLocalWallAt = now()
    pushEvent('track_resumed', active.lastLocalWallAt)
    emit()
  }

  // Only call this from a real media `ended` event.
  function complete(info) {
    if (!active || active.playbackKind !== 'html5') return
    if (info) {
      noteLocalProgress({
        currentTime: info.currentTime,
        duration: info.duration,
        paused: false,
        seeking: Boolean(info.seeking),
        playbackRate: info.playbackRate,
      })
    }
    finalize('completed', { localEnded: true })
  }

  // Official YouTube IFrame player states: unstarted, cued, buffering,
  // playing, paused, ended. Repeated states do not add duplicate events.
  function notePlayerState(nextState, info = {}) {
    if (!active || active.playbackKind === 'html5') return
    if (!PLAYER_STATES.includes(nextState)) return

    if (typeof info.positionSec === 'number' && Number.isFinite(info.positionSec) && info.positionSec >= 0) {
      active.playerPositionMs = clampMs(info.positionSec * 1000)
    }
    if (typeof info.durationSec === 'number' && Number.isFinite(info.durationSec) && info.durationSec > 0) {
      active.trackDurationMs = clampMs(info.durationSec * 1000)
    }

    if (nextState === 'ended') {
      if (active.state === 'ended') return
      accumulatePlayer()
      active.state = 'ended'
      finalize('completed', { playerEnded: true })
      return
    }

    if (nextState === active.state) {
      syncActive()
      maybeEmit()
      return
    }

    if (active.state === 'playing') accumulatePlayer()
    active.state = nextState

    if (nextState === 'playing') {
      active.playingSince = now()
      if (active.pausedNotified) {
        active.pausedNotified = false
        syncActive()
        pushEvent('track_resumed', active.playingSince)
        emit()
        return
      }
      syncActive()
      maybeEmit()
      return
    }

    active.playingSince = null

    if (nextState === 'paused') {
      if (!active.pausedNotified) {
        active.pausedNotified = true
        syncActive()
        pushEvent('track_paused', now())
        emit()
        return
      }
      syncActive()
      maybeEmit()
      return
    }

    // unstarted, cued, buffering: stop the clock, but these are not user pauses.
    syncActive()
    maybeEmit()
  }

  // PlayerBar seeks sent to the official YouTube player. Wall-clock listening
  // time is not changed by a seek; the event records where the listener jumped.
  function notePlayerSeek(positionSec) {
    if (!active || active.playbackKind === 'html5') return
    if (typeof positionSec !== 'number' || !Number.isFinite(positionSec) || positionSec < 0) return
    active.playerPositionMs = clampMs(positionSec * 1000)
    syncActive()
    pushEvent('track_seeked', now())
    emit()
  }

  function beginSeek() {
    if (!active || active.playbackKind !== 'html5') return
    active.seekPending = true
  }

  function endSeek(positionSec) {
    if (!active || active.playbackKind !== 'html5') return
    active.seekPending = false

    if (typeof positionSec === 'number' && Number.isFinite(positionSec)) {
      active.lastPositionMs = Math.max(0, Math.min(MAX_PLAY_MS, positionSec * 1000))
      active.play.positionMs = clampMs(active.lastPositionMs)
    }
    active.lastLocalWallAt = now()

    pushEvent('track_seeked', active.lastLocalWallAt)
    emit()
  }

  // Called about once a second while a YouTube track is current. The clock only
  // moves while the official player reports PLAYING.
  function tick() {
    if (!active || active.playbackKind === 'html5') return
    accumulatePlayer()
    syncActive()
    maybeEmit()
  }

  function endActive(reason = 'stopped', media = null) {
    if (!active) return
    if (active.playbackKind === 'html5' && media && typeof media.currentTime === 'number') {
      noteLocalProgress({
        currentTime: media.currentTime,
        duration: media.duration,
        paused: false,
        seeking: Boolean(media.seeking),
        playbackRate: media.playbackRate,
      })
    }
    finalize(reason)
  }

  // Flush the active session before a reload or close. The play is closed so a
  // restored page never counts the same time twice.
  function interrupt(media) {
    if (!active) return
    if (active.playbackKind === 'html5' && media && typeof media.currentTime === 'number') {
      noteLocalProgress({
        currentTime: media.currentTime,
        duration: media.duration,
        paused: Boolean(media.paused),
        seeking: Boolean(media.seeking),
        playbackRate: media.playbackRate,
      })
    }
    finalize('interrupted')
  }

  function flush() {
    if (active && active.playbackKind !== 'html5') {
      accumulatePlayer()
      syncActive()
    }
    emit()
  }

  return {
    startTrack,
    noteLocalProgress,
    pause,
    resume,
    complete,
    notePlayerState,
    notePlayerSeek,
    beginSeek,
    endSeek,
    tick,
    endActive,
    interrupt,
    flush,
    hasActive: () => Boolean(active),
    getActiveTrackId: () => (active ? active.track.id : null),
    getData: () => cloneData(state),
  }
}
