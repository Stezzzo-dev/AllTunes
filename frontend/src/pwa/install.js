// Install prompt for Android and desktop browsers that support it.
//
// Chrome and Edge fire beforeinstallprompt when the app meets the install
// criteria. We keep that event until the user presses "Install app" in
// Settings. iPhone Safari does not fire this event; it uses Share > Add to
// Home Screen, which Settings explains separately. Nothing here touches
// playback or the service worker.

let deferredPrompt = null
const listeners = new Set()

function notifyInstallChange() {
  for (const listener of Array.from(listeners)) {
    try {
      listener()
    } catch (error) {
      // One listener must not block the others.
    }
  }
}

export function initInstallPrompt(win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win.addEventListener !== 'function' || win.__alltunesInstallPromptReady) return false
  win.__alltunesInstallPromptReady = true

  win.addEventListener('beforeinstallprompt', event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    deferredPrompt = event
    notifyInstallChange()
  })

  win.addEventListener('appinstalled', () => {
    deferredPrompt = null
    notifyInstallChange()
  })

  return true
}

export function canInstallApp() {
  return Boolean(deferredPrompt)
}

export function subscribeInstall(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function promptInstallApp() {
  const promptEvent = deferredPrompt
  if (!promptEvent) return 'unavailable'
  deferredPrompt = null
  notifyInstallChange()

  try {
    if (typeof promptEvent.prompt === 'function') await promptEvent.prompt()
    const choice = promptEvent.userChoice ? await promptEvent.userChoice : null
    return choice?.outcome === 'accepted' ? 'accepted' : 'dismissed'
  } catch (error) {
    return 'failed'
  }
}

export function resetInstallPromptForTests() {
  deferredPrompt = null
  listeners.clear()
}
