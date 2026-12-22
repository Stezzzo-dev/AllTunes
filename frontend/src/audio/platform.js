// iPhone / iPad playback platform helpers.
//
// Safari on iOS treats audio types differently while the page is in the
// background: an HTML <audio> element can keep playing, but Web Audio and
// video can be suspended. These helpers keep the platform checks in one place
// and are safe to call during server-side renders and Node tests.

export function detectIOS(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) return false
  const userAgent = String(nav.userAgent || '')
  if (/iPad|iPhone|iPod/.test(userAgent)) return true
  // iPadOS can report a desktop Mac user agent. Touch support identifies it.
  return nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1
}

// True when the app is opened from the Home Screen. iOS 26 also lets a normal
// Safari tab be saved as a bookmark; navigator.standalone covers older iOS.
export function detectStandalone(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return false
  try {
    if (typeof win.matchMedia === 'function' && win.matchMedia('(display-mode: standalone)').matches) return true
  } catch (error) {
    // matchMedia can be missing in old WebViews.
  }
  return Boolean(win.navigator && win.navigator.standalone === true)
}

// Safari 16.4+ supports navigator.audioSession. "playback" asks iOS to keep
// media audio alive for lock-screen and app-switch playback. Do not create the
// API or change other browsers.
export function enablePlaybackAudioSession(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav) return false
  try {
    if (!nav.audioSession) return false
    nav.audioSession.type = 'playback'
    return nav.audioSession.type === 'playback'
  } catch (error) {
    return false
  }
}

// The iPhone background-audio loop trick keeps the audio session open: a
// looping <audio> element never fires "ended" at the track boundary, so the
// player sees a seek from the end back to the start and switches tracks inside
// that same event. Manual seeks are marked so they are never mistaken for a wrap.
export function isLoopWrapSeek({ fromTime, toTime, duration = 0, manual = false } = {}) {
  if (manual) return false
  const from = Number(fromTime)
  const to = Number(toTime)
  const total = Number(duration)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return false
  if (from <= 0 || to < 0) return false
  const hasDuration = Number.isFinite(total) && total > 0
  // The new position must be close to the start. For short tracks the window
  // shrinks with the duration so a natural wrap from near the end still fits.
  const startWindow = hasDuration ? Math.min(1.5, Math.max(0.25, total * 0.25)) : 1.5
  if (to > startWindow) return false
  // The previous known position must be near the end of the track.
  const endWindow = hasDuration ? Math.min(3, Math.max(0.5, total * 0.2)) : 1.5
  const nearEnd = hasDuration ? from >= total - endWindow : from > 3
  // The jump must be a meaningful backward move relative to the track length.
  const jumpLimit = hasDuration ? Math.min(1.5, total * 0.35) : 1.5
  if (from - to <= jumpLimit) return false
  // The track must have progressed at least halfway before it can wrap.
  return nearEnd && (hasDuration ? from >= total * 0.5 : from > 1)
}
