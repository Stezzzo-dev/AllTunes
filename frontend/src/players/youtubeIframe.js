// Loader for the official YouTube IFrame Player API.
// The script is fetched only when a YouTube track opens the player.
// No API key is needed for playback, and no extra package is installed.

const API_SCRIPT_ID = 'alltunes-youtube-iframe-api'
const API_SRC = 'https://www.youtube.com/iframe_api'
const LOAD_TIMEOUT_MS = 12000

let apiPromise = null

// YouTube player state codes -> tracker state names.
export function mapYouTubePlayerState(code) {
  switch (code) {
    case 1: return 'playing'
    case 2: return 'paused'
    case 0: return 'ended'
    case 3: return 'buffering'
    case 5: return 'cued'
    case -1: return 'unstarted'
    default: return null
  }
}

export function loadYouTubeIframeApi() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('The YouTube player needs a browser window.'))
  }
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT)
  }
  if (apiPromise) return apiPromise

  apiPromise = new Promise((resolve, reject) => {
    let settled = false
    let timer = null

    const removeScript = () => {
      const existing = document.getElementById(API_SCRIPT_ID)
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
    }

    const finish = error => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (error) {
        apiPromise = null
        removeScript()
        reject(error)
        return
      }
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT)
      } else {
        apiPromise = null
        removeScript()
        reject(new Error('The YouTube player API loaded without a player.'))
      }
    }

    timer = window.setTimeout(() => finish(new Error('The YouTube player API timed out.')), LOAD_TIMEOUT_MS)

    const previousReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previousReady === 'function' && previousReady !== window.onYouTubeIframeAPIReady) {
        try { previousReady() } catch (error) { /* earlier page hook failed */ }
      }
      finish()
    }

    let script = document.getElementById(API_SCRIPT_ID)
    if (!script) {
      script = document.createElement('script')
      script.id = API_SCRIPT_ID
      script.src = API_SRC
      script.async = true
      script.onerror = () => finish(new Error('The YouTube player API could not load.'))
      try {
        document.head.appendChild(script)
      } catch (error) {
        // A strict page policy can block the script node itself. Fail after
        // this turn so `apiPromise` is stored first, then reset it so the
        // Reload button can try again.
        const loadError = error instanceof Error ? error : new Error('The YouTube player API could not load.')
        window.setTimeout(() => finish(loadError), 0)
      }
    }

    // If the API was already present without a hook call, resolve right away.
    if (window.YT && typeof window.YT.Player === 'function') finish()
  })

  return apiPromise
}
