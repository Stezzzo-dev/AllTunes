// Service worker registration. Call this from production builds only; the Vite
// development server stays free of a cache so hot reload keeps working.
export function registerServiceWorker({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!nav || !win || !('serviceWorker' in nav)) return false

  const start = () => {
    const registration = nav.serviceWorker.register('/sw.js', { scope: '/' })
    if (registration && typeof registration.catch === 'function') {
      registration.catch(error => {
        console.warn('AllTunes: service worker registration failed.', error)
      })
    }
  }

  if (win.document && win.document.readyState === 'complete') start()
  else if (typeof win.addEventListener === 'function') win.addEventListener('load', start, { once: true })
  return true
}
