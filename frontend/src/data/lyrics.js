// Synchronized lyrics from LRCLIB (https://lrclib.net), a free, key-less,
// community lyrics database with CORS enabled.
// Lyrics load only when the listener opens the lyrics panel. Results are
// cached in memory for this session, so a replay does not ask again.

const LYRICS_API = 'https://lrclib.net/api'
const REQUEST_TIMEOUT_MS = 12000
const cache = new Map()

const NOISE_PATTERN = /\s*[([][^)\]]*(official|video|audio|lyrics?|visuali[sz]er|music video|mv|remaster(ed)?|hd|4k)[^)\]]*[)\]]/gi
const SUFFIX_PATTERN = /\s*[|–—-]\s*(official.*|lyrics?.*|audio.*|video.*|visuali[sz]er.*)$/i
const LEADING_STAMPS = /^(?:\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\])+/
const STAMP_PATTERN = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g
const WORD_TAG_PATTERN = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g

// Removes common video noise such as "(Official Video)" from a title.
export function cleanLyricsText(value) {
  return String(value || '')
    .replace(NOISE_PATTERN, ' ')
    .replace(SUFFIX_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function fractionToSeconds(fraction) {
  if (!fraction) return 0
  const value = Number(fraction)
  if (!Number.isFinite(value)) return 0
  if (fraction.length === 3) return value / 1000
  return value / 100
}

// Parses line-synced LRC text into [{ time, text }], sorted by time.
// Lines without timestamps (metadata tags, plain text) are dropped.
export function parseLrc(lrc) {
  if (typeof lrc !== 'string' || !lrc.trim()) return []
  const lines = []

  for (const rawLine of lrc.split(/\r?\n/)) {
    const lead = rawLine.match(LEADING_STAMPS)
    if (!lead) continue

    const text = rawLine.slice(lead[0].length).replace(WORD_TAG_PATTERN, '').trim()
    if (!text) continue

    const times = []
    for (const match of lead[0].matchAll(STAMP_PATTERN)) {
      times.push(Number(match[1]) * 60 + Number(match[2]) + fractionToSeconds(match[3]))
    }
    for (const time of times) lines.push({ time, text })
  }

  return lines
    .filter(line => Number.isFinite(line.time) && line.time >= 0)
    .sort((a, b) => a.time - b.time)
}

function plainLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => ({ time: null, text: line }))
}

function buildResult(hit) {
  if (!hit || typeof hit !== 'object') return null
  const meta = {
    trackName: typeof hit.trackName === 'string' ? hit.trackName : '',
    artistName: typeof hit.artistName === 'string' ? hit.artistName : '',
    albumName: typeof hit.albumName === 'string' ? hit.albumName : '',
  }

  const synced = typeof hit.syncedLyrics === 'string' ? parseLrc(hit.syncedLyrics) : []
  if (synced.length) return { status: 'ready', synced: true, lines: synced, instrumental: false, ...meta }

  const plain = typeof hit.plainLyrics === 'string' ? plainLines(hit.plainLyrics) : []
  if (plain.length) return { status: 'ready', synced: false, lines: plain, instrumental: false, ...meta }

  if (hit.instrumental === true) return { status: 'empty', reason: 'instrumental' }
  return null
}

async function requestJson(url, signal) {
  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }

  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
    let data = null
    try {
      data = await response.json()
    } catch (error) {
      data = null
    }
    if (response.status === 404) return { status: 404, data: null }
    if (!response.ok) {
      const error = new Error(response.status === 429
        ? 'The lyrics service is busy. Wait a moment and try again.'
        : 'Could not load lyrics right now. Try again.')
      error.friendly = true
      throw error
    }
    return { status: response.status, data }
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (signal?.aborted) {
        const abort = new Error('Aborted')
        abort.name = 'AbortError'
        throw abort
      }
      if (timedOut) {
        const timeoutError = new Error('The lyrics service took too long to answer. Try again.')
        timeoutError.friendly = true
        throw timeoutError
      }
    }
    if (error?.friendly) throw error
    throw new Error('Could not reach the lyrics service. Check your connection and try again.')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', onAbort)
  }
}

function cacheKey(title, artist) {
  return `${cleanLyricsText(title).toLowerCase()}|${cleanLyricsText(artist).toLowerCase()}`
}

function remember(key, result) {
  cache.set(key, result)
  if (cache.size > 60) {
    const oldest = cache.keys().next().value
    cache.delete(oldest)
  }
  return result
}

// Looks up lyrics by title and artist. An exact lookup with duration runs
// first; a fuzzy search picks the hit whose length is closest to the playing
// track. Returns { status: 'ready' | 'empty', ... } or throws on a service error.
export async function fetchLyrics({ title, artist, duration }, { signal } = {}) {
  const cleanTitle = cleanLyricsText(title)
  const cleanArtist = cleanLyricsText(artist)
  if (!cleanTitle) return { status: 'empty', reason: 'missing-info' }

  const key = cacheKey(cleanTitle, cleanArtist)
  if (cache.has(key)) return cache.get(key)

  const seconds = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0
  let result = null

  if (cleanArtist) {
    const params = new URLSearchParams({ track_name: cleanTitle, artist_name: cleanArtist })
    if (seconds > 0) params.set('duration', String(seconds))
    try {
      const exact = await requestJson(`${LYRICS_API}/get?${params.toString()}`, signal)
      if (exact.status === 200) result = buildResult(exact.data)
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      // Exact lookup failed. Try the fuzzy search endpoint before giving up.
    }
  }

  if (!result) {
    const params = new URLSearchParams({ track_name: cleanTitle })
    if (cleanArtist) params.set('artist_name', cleanArtist)
    const search = await requestJson(`${LYRICS_API}/search?${params.toString()}`, signal)
    const hits = Array.isArray(search.data) ? search.data.filter(Boolean) : []
    const synced = hits.filter(hit => typeof hit.syncedLyrics === 'string' && hit.syncedLyrics.trim())
    const plain = hits.filter(hit => typeof hit.plainLyrics === 'string' && hit.plainLyrics.trim())
    const pool = synced.length ? synced : plain
    let best = pool[0] || null
    if (seconds > 0 && pool.length > 1) {
      best = pool.reduce((closest, hit) => {
        const distance = Math.abs((Number(hit.duration) || 0) - seconds)
        const closestDistance = Math.abs((Number(closest.duration) || 0) - seconds)
        return distance < closestDistance ? hit : closest
      }, pool[0])
    }
    if (best) result = buildResult(best)
  }

  if (!result) return remember(key, { status: 'empty', reason: 'not-found' })
  return remember(key, result)
}

export function clearLyricsCache() {
  cache.clear()
}
