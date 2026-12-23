// Backend API base.
//
// In a browser the app uses the same-origin /api path. Vite proxies /api to
// Flask in dev and preview, and a hosted build can reverse-proxy /api to Flask
// over HTTPS. This keeps iPhone access working, because 127.0.0.1 on the phone
// is the phone itself and not the computer that runs the backend.
//
// Node tests (no window) keep the direct local backend URL. Set VITE_API_BASE
// at build time to point at a separate HTTPS backend instead.

const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {}

export const API_BASE = String(
  env.VITE_API_BASE || (typeof window !== 'undefined' ? '/api' : 'http://127.0.0.1:5000/api')
).replace(/\/+$/, '')

export const REQUEST_TIMEOUT_MS = 20000

// Fetch a same-origin JSON API path with one timeout for both the response
// headers and the response body. A slow body must not leave a loading state
// forever. A caller abort still reports AbortError so old requests cannot win.
export async function requestJson(path, {
  base = API_BASE,
  signal,
  timeoutMs = REQUEST_TIMEOUT_MS,
  timeoutMessage = 'The service took too long to answer. Check your connection and try again.',
  networkMessage = 'Could not reach the AllTunes backend. Check that the AllTunes backend is running and reachable, then try again.',
} = {}) {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const forwardAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }

  try {
    let response
    try {
      response = await fetch(`${base}${path}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      })
    } catch (error) {
      if (timedOut) throw new Error(timeoutMessage)
      if (error?.name === 'AbortError') throw error
      throw new Error(networkMessage)
    }

    let data = {}
    try {
      data = await response.json()
    } catch (error) {
      if (timedOut) throw new Error(timeoutMessage)
      if (error?.name === 'AbortError') throw error
      data = {}
    }

    return { response, data }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', forwardAbort)
  }
}
