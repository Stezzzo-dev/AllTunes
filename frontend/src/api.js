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
