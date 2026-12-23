// Service worker registration and update lifecycle.
//
// A new worker installs and precaches its build in the background, then waits.
// The app shows a small notice and asks the worker to activate only at a safe
// point. Activation is deferred while audio/video is playing or Local Files are
// loaded. When a refresh is needed, the page reloads after the new worker takes
// control so old and new frontend files are never mixed.

export const UPDATE_CHECK_INTERVAL_MS = 60000

const listeners = new Set()
let runtime = null
let registration = null
let waitingWorker = null
let reloadNeeded = false
let applying = false
let dismissed = false
let reloadRequested = false
let reloading = false
let playbackActive = false
let localFilesActive = false
let checking = false
let controllerSeen = false
let started = false
let updateTimer = null
let applyTimer = null
let cleanups = []
let watchedWorkers = new WeakSet()
let lastState = null

function blockedReason() {
  if (playbackActive) return 'playback'
  if (localFilesActive) return 'local-files'
  return ''
}

function snapshot() {
  const ready = Boolean(waitingWorker || reloadNeeded)
  return {
    ready,
    waiting: Boolean(waitingWorker),
    reloadNeeded,
    applying,
    dismissed,
    blockedReason: ready ? blockedReason() : '',
  }
}

function emit() {
  const next = snapshot()
  if (
    lastState &&
    lastState.ready === next.ready &&
    lastState.waiting === next.waiting &&
    lastState.reloadNeeded === next.reloadNeeded &&
    lastState.applying === next.applying &&
    lastState.dismissed === next.dismissed &&
    lastState.blockedReason === next.blockedReason
  ) return
  lastState = next
  for (const listener of Array.from(listeners)) {
    try {
      listener(next)
    } catch (error) {
      // One listener must not block the others.
    }
  }
}

function isHidden() {
  return Boolean(runtime?.win?.document && runtime.win.document.visibilityState === 'hidden')
}

function listen(target, type, handler, options) {
  if (!target || typeof target.addEventListener !== 'function') return false
  target.addEventListener(type, handler, options)
  cleanups.push(() => {
    try {
      target.removeEventListener(type, handler, options)
    } catch (error) {
      // The target may already be gone.
    }
  })
  return true
}

function clearApplyTimer() {
  if (applyTimer === null) return
  const win = runtime?.win
  try {
    if (win && typeof win.clearTimeout === 'function') win.clearTimeout(applyTimer)
    else if (typeof clearTimeout === 'function') clearTimeout(applyTimer)
  } catch (error) {
    // The timer already fired or the window is gone.
  }
  applyTimer = null
}

function reloadNow() {
  if (reloading) return false
  const location = runtime?.win?.location
  if (!location || typeof location.reload !== 'function') return false
  reloading = true
  try {
    location.reload()
    return true
  } catch (error) {
    reloading = false
    return false
  }
}

function activateWaiting() {
  if (!waitingWorker || applying) return false
  applying = true
  emit()
  try {
    waitingWorker.postMessage({ type: 'SKIP_WAITING' })
  } catch (error) {
    applying = false
    reloadRequested = false
    emit()
    return false
  }
  const win = runtime?.win
  if (win && typeof win.setTimeout === 'function') {
    applyTimer = win.setTimeout(() => {
      applyTimer = null
      if (!applying) return
      // The worker did not take control. Return to the ready state so the
      // notice offers the update again instead of hanging on "Installing…".
      applying = false
      reloadRequested = false
      emit()
    }, 10000)
  }
  return true
}

// Hidden, idle pages update silently. Visible pages show the notice instead of
// reloading in front of the user.
function maybeAutoApply() {
  if (!waitingWorker && !reloadNeeded) return
  if (blockedReason() || !isHidden()) return
  reloadRequested = true
  if (reloadNeeded) {
    reloadNow()
    return
  }
  activateWaiting()
}

function markWaiting(worker) {
  if (!worker || waitingWorker === worker) return
  waitingWorker = worker
  reloadNeeded = false
  applying = false
  dismissed = false
  reloadRequested = false
  clearApplyTimer()
  emit()
  maybeAutoApply()
}

function watchWorker(worker) {
  if (!worker || watchedWorkers.has(worker)) return
  watchedWorkers.add(worker)
  const onStateChange = () => {
    if (worker.state === 'installed') {
      if (runtime?.nav?.serviceWorker?.controller) {
        markWaiting(registration?.waiting || worker)
      }
    } else if (worker.state === 'redundant') {
      if (waitingWorker === worker) {
        waitingWorker = null
        applying = false
        reloadRequested = false
        clearApplyTimer()
        emit()
      }
    }
  }
  listen(worker, 'statechange', onStateChange)
  if (worker.state === 'installed') onStateChange()
}

function inspectRegistration(reg) {
  if (!reg) return
  if (reg.installing) watchWorker(reg.installing)
  if (reg.waiting) {
    watchWorker(reg.waiting)
    if (runtime?.nav?.serviceWorker?.controller) markWaiting(reg.waiting)
  }
}

function handleControllerChange() {
  if (!controllerSeen) {
    // The first worker claimed this page after its first install. No refresh
    // and no update notice are needed.
    controllerSeen = true
    return
  }
  clearApplyTimer()
  waitingWorker = null
  reloadNeeded = true
  applying = false
  dismissed = false
  const shouldReload = !blockedReason() && (reloadRequested || isHidden())
  if (!blockedReason() && isHidden()) reloadRequested = true
  emit()
  if (shouldReload) reloadNow()
}

export function getUpdateState() {
  return snapshot()
}

export function subscribeUpdate(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  try {
    listener(snapshot())
  } catch (error) {
    // A subscriber must not block registration.
  }
  return () => listeners.delete(listener)
}

export function setUpdateSafety({ playbackActive: nextPlayback = false, localFilesActive: nextLocalFiles = false } = {}) {
  const playback = Boolean(nextPlayback)
  const localFiles = Boolean(nextLocalFiles)
  if (playbackActive === playback && localFilesActive === localFiles) return
  playbackActive = playback
  localFilesActive = localFiles
  if (!waitingWorker && !reloadNeeded) return
  emit()
  if (blockedReason()) return
  if (reloadRequested && reloadNeeded) {
    reloadNow()
    return
  }
  if (reloadRequested && waitingWorker) {
    activateWaiting()
    return
  }
  maybeAutoApply()
}

export function applyUpdate() {
  if (applying || blockedReason() || (!waitingWorker && !reloadNeeded)) return false
  dismissed = false
  reloadRequested = true
  if (reloadNeeded) {
    emit()
    return reloadNow()
  }
  return activateWaiting()
}

export function dismissUpdate() {
  if (dismissed || (!waitingWorker && !reloadNeeded)) return
  dismissed = true
  emit()
}

export function checkForUpdate() {
  if (!runtime || !registration || checking) return Promise.resolve(false)
  if (runtime.nav.onLine === false) return Promise.resolve(false)
  checking = true
  let request
  try {
    request = registration.update()
  } catch (error) {
    request = Promise.resolve()
  }
  return Promise.resolve(request)
    .catch(() => undefined)
    .then(() => {
      inspectRegistration(registration)
      return true
    })
    .finally(() => {
      checking = false
    })
}

function startChecks() {
  const win = runtime?.win
  if (!win) return
  if (win.document && typeof win.document.addEventListener === 'function') {
    listen(win.document, 'visibilitychange', () => {
      checkForUpdate()
      maybeAutoApply()
    })
  }
  if (typeof win.addEventListener === 'function') {
    listen(win, 'online', () => {
      checkForUpdate()
    })
    listen(win, 'pageshow', event => {
      if (event?.persisted) checkForUpdate()
    })
  }
  if (typeof win.setInterval === 'function') {
    updateTimer = win.setInterval(() => {
      checkForUpdate()
    }, UPDATE_CHECK_INTERVAL_MS)
  }
}

function bindRegistration(reg) {
  registration = reg
  const onUpdateFound = () => inspectRegistration(reg)
  if (!listen(reg, 'updatefound', onUpdateFound) && reg) {
    reg.onupdatefound = onUpdateFound
  }
  inspectRegistration(reg)
  checkForUpdate()
}

// Service worker registration. Call this from production builds only; the Vite
// development server stays free of a cache so hot reload keeps working.
export function registerServiceWorker({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!nav || !win || !('serviceWorker' in nav)) return false
  if (started) return true
  started = true
  runtime = { nav, win }
  controllerSeen = Boolean(nav.serviceWorker.controller)

  if (typeof nav.serviceWorker.addEventListener === 'function') {
    listen(nav.serviceWorker, 'controllerchange', handleControllerChange)
  }

  const start = () => {
    let request
    try {
      request = nav.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
    } catch (error) {
      console.warn('AllTunes: service worker registration failed.', error)
      return
    }
    startChecks()
    Promise.resolve(request)
      .then(reg => {
        if (!runtime || !reg) return
        bindRegistration(reg)
      })
      .catch(error => {
        console.warn('AllTunes: service worker registration failed.', error)
      })
  }

  if (win.document && win.document.readyState === 'complete') start()
  else if (typeof win.addEventListener === 'function') listen(win, 'load', start, { once: true })
  return true
}

export function resetUpdateManagerForTests() {
  for (const cleanup of cleanups) {
    try {
      cleanup()
    } catch (error) {
      // Ignore cleanup errors in test resets.
    }
  }
  cleanups = []
  if (updateTimer !== null) {
    const win = runtime?.win
    try {
      if (win && typeof win.clearInterval === 'function') win.clearInterval(updateTimer)
    } catch (error) {
      // Ignore cleanup errors in test resets.
    }
  }
  updateTimer = null
  clearApplyTimer()
  listeners.clear()
  runtime = null
  registration = null
  waitingWorker = null
  reloadNeeded = false
  applying = false
  dismissed = false
  reloadRequested = false
  reloading = false
  playbackActive = false
  localFilesActive = false
  checking = false
  controllerSeen = false
  started = false
  watchedWorkers = new WeakSet()
  lastState = null
}
