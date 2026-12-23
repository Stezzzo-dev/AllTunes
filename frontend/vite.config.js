import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

// Fill the default title/description and the social preview origin.
// In development Vite fills both URL placeholders with the dev origin.
// In a production build, __SITE_URL__ is filled when SITE_URL is set, but
// __PAGE_URL__ always stays for Flask: it fills canonical, og:url, and JSON-LD
// URLs per request so deep links keep their own path (and falls back to
// SITE_URL, RENDER_EXTERNAL_URL, or the request host when SITE_URL is empty).
export function allTunesSiteUrlPlugin(configured) {
  const title = 'AllTunes — Music discovery'
  const description = 'AllTunes is a free music website and installable app. Search millions of songs, follow charts and artists, build playlists, and keep music playing in the background.'
  return {
    name: 'alltunes-site-url',
    transformIndexHtml(html, context) {
      const server = context?.server
      const base = configured || (server ? `http://localhost:${server.config.server.port || 5173}` : '')
      let output = html.replaceAll('__PAGE_TITLE__', title).replaceAll('__PAGE_DESCRIPTION__', description)
      if (base) output = output.replaceAll('__SITE_URL__', base)
      // Keep __PAGE_URL__ for Flask in production builds so deep links keep their path.
      if (server) output = output.replaceAll('__PAGE_URL__', `${base}/`)
      return output
    },
  }
}

// Write a small list of every hashed build asset (including lazy-loaded
// chunks) so the service worker can precache them for offline use.
export function allTunesAssetManifestPlugin() {
  return {
    name: 'alltunes-asset-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter(name => name.startsWith('assets/') && /\.(?:js|css|woff2)$/.test(name))
        .sort()
      this.emitFile({
        type: 'asset',
        fileName: 'asset-manifest.json',
        source: JSON.stringify(files),
      })
    },
  }
}

// Put a hash of the build's asset manifest and index.html into sw.js. The
// service worker byte changes on every deployment with new output, so browsers
// install the new worker, precache the new files, and delete the old cache.
export function allTunesServiceWorkerVersionPlugin() {
  let outDir = ''
  return {
    name: 'alltunes-service-worker-version',
    apply: 'build',
    enforce: 'post',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const manifestPath = resolve(outDir, 'asset-manifest.json')
      const indexPath = resolve(outDir, 'index.html')
      const swPath = resolve(outDir, 'sw.js')
      if (!existsSync(manifestPath) || !existsSync(indexPath) || !existsSync(swPath)) return
      const buildId = createHash('sha256')
        .update(readFileSync(manifestPath, 'utf8'))
        .update(readFileSync(indexPath, 'utf8'))
        .digest('hex')
        .slice(0, 12)
      const source = readFileSync(swPath, 'utf8')
      const versioned = source.replaceAll('__ALLTUNES_BUILD_ID__', buildId)
      if (versioned !== source) writeFileSync(swPath, versioned)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const configured = String(
    process.env.SITE_URL || process.env.VITE_SITE_URL || env.SITE_URL || env.VITE_SITE_URL || '',
  ).trim().replace(/\/+$/, '')

  return {
    plugins: [react(), allTunesSiteUrlPlugin(configured), allTunesAssetManifestPlugin(), allTunesServiceWorkerVersionPlugin()],
    server: { port: 5173, proxy: apiProxy },
    preview: { port: 4173, proxy: apiProxy },
  }
})
