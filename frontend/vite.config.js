import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// The frontend calls /api on its own origin. Forward those requests to Flask
// in dev and preview so the same code works on a phone or a hosted HTTPS site
// without hard-coding 127.0.0.1 in the browser.
const apiProxy = {
  '/api': {
    target: 'http://127.0.0.1:5000',
    changeOrigin: false,
  },
}

// Fill the default title/description and canonical and social preview URLs.
// A production Docker build can leave SITE_URL empty: Flask fills the URL
// placeholders at request time from SITE_URL or the incoming host name, and
// replaces the default title/description for artist, album, and search links.
function allTunesSiteUrlPlugin(configured) {
  const title = 'AllTunes — Music discovery'
  const description = 'AllTunes is a free music website and installable app. Search millions of songs, follow charts and artists, build playlists, and keep music playing in the background.'
  return {
    name: 'alltunes-site-url',
    transformIndexHtml(html, context) {
      const base = configured || (context.server ? `http://localhost:${context.server.config.server.port || 5173}` : '')
      let output = html.replaceAll('__PAGE_TITLE__', title).replaceAll('__PAGE_DESCRIPTION__', description)
      if (base) output = output.replaceAll('__SITE_URL__', base).replaceAll('__PAGE_URL__', `${base}/`)
      return output
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const configured = String(
    process.env.SITE_URL || process.env.VITE_SITE_URL || env.SITE_URL || env.VITE_SITE_URL || '',
  ).trim().replace(/\/+$/, '')

  return {
    plugins: [react(), allTunesSiteUrlPlugin(configured)],
    server: { port: 5173, proxy: apiProxy },
    preview: { port: 4173, proxy: apiProxy },
  }
})
