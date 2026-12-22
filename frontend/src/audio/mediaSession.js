// Media Session controls for the iPhone lock screen, Control Center, headphone
// buttons, Android media notification and supported desktop browsers.
//
// Only native HTML5 audio (Music songs and Local Files) uses these controls.
// Embedded video keeps its provider player and is never advertised as
// background audio.

export const DEFAULT_ARTWORK_PATH = '/icons/icon-512.png'
const PLAYBACK_STATES = ['none', 'paused', 'playing']

function cleanText(value, fallback, limit) {
  const text = typeof value === 'string' ? value.trim() : ''
  return (text || fallback).slice(0, limit)
}

function resolveUrl(value, baseUrl) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw) return ''
  // Blob cover art from a local file is not reliable on a lock screen. Use the
  // app icon fallback instead.
  if (/^blob:/i.test(raw)) return ''
  try {
    return new URL(raw, baseUrl || 'http://localhost/').href
  } catch (error) {
    return ''
  }
}

// Pure metadata builder so the artwork URLs and text can be tested without a
// browser. Artwork URLs must be absolute for the lock screen.
export function buildMediaMetadata(track, provider, { baseUrl = 'http://localhost/', fallbackIcon = DEFAULT_ARTWORK_PATH } = {}) {
  const title = cleanText(track?.title, 'Unknown track', 200)
  const artist = cleanText(track?.channel || track?.artist, provider?.name || 'AllTunes', 160)
  const album = cleanText(track?.album, provider?.name || 'AllTunes', 160)
  const artwork = []
  const thumbnail = resolveUrl(track?.thumbnail, baseUrl)
  if (thumbnail) {
    artwork.push({ src: thumbnail })
  } else {
    const icon = resolveUrl(fallbackIcon, baseUrl)
    if (icon) artwork.push({ src: icon, sizes: '512x512', type: 'image/png' })
  }
  return { title, artist, album, artwork }
}

export function createMediaSessionController({
  mediaSession,
  MediaMetadataClass,
  baseUrl = typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
  fallbackIcon = DEFAULT_ARTWORK_PATH,
} = {}) {
  const api = mediaSession !== undefined
    ? mediaSession
    : (typeof navigator !== 'undefined' && navigator.mediaSession ? navigator.mediaSession : null)
  const MetadataCtor = MediaMetadataClass !== undefined
    ? MediaMetadataClass
    : (typeof window !== 'undefined' && typeof window.MediaMetadata === 'function' ? window.MediaMetadata : null)
  let actions = null

  function registerActions() {
    if (!api || !actions) return
    const entries = {
      play: actions.play,
      pause: actions.pause,
      previoustrack: actions.previousTrack,
      nexttrack: actions.nextTrack,
      seekto: actions.seekTo,
      // iOS shows previous/next track buttons instead of ±10 second buttons
      // when these two actions are explicitly cleared.
      seekbackward: null,
      seekforward: null,
    }
    for (const [action, handler] of Object.entries(entries)) {
      if (handler === undefined) continue
      try {
        api.setActionHandler(
          action,
          typeof handler === 'function'
            ? details => {
                try {
                  handler(details)
                } catch (error) {
                  // A failed control must never break the player.
                }
              }
            : null,
        )
      } catch (error) {
        // This browser does not support this action.
      }
    }
  }

  function setPlaybackState(state) {
    if (!api || !PLAYBACK_STATES.includes(state)) return
    try {
      api.playbackState = state
    } catch (error) {
      // Ignore unsupported state updates.
    }
  }

  function clearPosition() {
    if (!api) return
    try {
      api.setPositionState()
    } catch (error) {
      // Position state is not supported here.
    }
  }

  function setPosition({ duration, position, playbackRate } = {}) {
    if (!api) return
    const total = Number(duration)
    const current = Number(position)
    const rate = Number(playbackRate)
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(current)) {
      clearPosition()
      return
    }
    const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1
    const safePosition = Math.max(0, Math.min(total, current))
    try {
      api.setPositionState({ duration: total, playbackRate: safeRate, position: safePosition })
    } catch (error) {
      try {
        api.setPositionState()
      } catch (clearError) {
        // Position state is not supported here.
      }
    }
  }

  return {
    supported: Boolean(api),

    setTrack(track, provider) {
      if (!api) return
      try {
        const data = buildMediaMetadata(track, provider, { baseUrl, fallbackIcon })
        api.metadata = MetadataCtor ? new MetadataCtor(data) : data
      } catch (error) {
        // Media metadata is optional.
      }
    },

    setPlaybackState,
    setPosition,
    clearPosition,

    setActions(handlers = {}) {
      actions = handlers
      registerActions()
    },

    // iOS ignores handlers registered before the audio element becomes "Now
    // Playing". Call this again on every native "playing" event.
    refreshActions() {
      registerActions()
    },

    clear() {
      if (!api) return
      try {
        api.metadata = null
      } catch (error) {
        // Ignore metadata errors.
      }
      setPlaybackState('none')
      clearPosition()
    },
  }
}
