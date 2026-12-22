// YouTube Music provider (Innertube through the Flask backend).
// Metadata comes from ytmusicapi on the backend. Without an auth file the
// backend uses an unauthenticated public session. Playback goes through the
// backend audio relay (/api/ytmusic/audio/<videoId>): YouTube's CDN does not
// send CORS headers for localhost, and the relay adds them, so the stream can
// run through the Sound Engine, crossfade, speed, and sleep timer.
// When a stream fails, the app shows the reason and can switch to the
// embedded YouTube player for the same video.

import { API_BASE as BACKEND_API_BASE } from '../api.js'

const WEB_BASE = 'https://music.youtube.com'
const TRACK_ID_PREFIX = 'ytmusic-'
const ARTIST_ID_PREFIX = 'ytmusic-artist-'
const COLLECTION_ID_PREFIX = 'ytmusic-collection-'
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/
const ARTIST_CACHE_MS = 60000

const artistCache = new Map()

function cleanText(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function abortError() {
  const error = new Error('Aborted')
  error.name = 'AbortError'
  return error
}

function videoIdFromTrack(track) {
  if (!track || typeof track !== 'object') return ''
  const direct = cleanText(track.videoId, '')
  if (direct && VIDEO_ID_PATTERN.test(direct)) return direct
  const id = typeof track.id === 'string' ? track.id : ''
  if (!id.startsWith(TRACK_ID_PREFIX)) return ''
  const candidate = id.slice(TRACK_ID_PREFIX.length)
  return VIDEO_ID_PATTERN.test(candidate) ? candidate : ''
}

function relayUrl(videoId) {
  return videoId ? `${BACKEND_API_BASE}/ytmusic/audio/${encodeURIComponent(videoId)}` : ''
}

function mapTrack(raw) {
  if (!raw || typeof raw !== 'object') return null
  const videoId = cleanText(String(raw.videoId || ''), '')
  if (!VIDEO_ID_PATTERN.test(videoId)) return null
  const duration = Number(raw.duration)
  return {
    id: `${TRACK_ID_PREFIX}${videoId}`,
    videoId,
    title: cleanText(raw.title, 'Untitled track'),
    channel: cleanText(raw.channel, 'AllTunes'),
    thumbnail: cleanText(raw.thumbnail, ''),
    url: cleanText(raw.url, `${WEB_BASE}/watch?v=${videoId}`),
    audioUrl: relayUrl(videoId),
    providerId: 'ytmusic',
    ...(Number.isFinite(duration) && duration > 0 ? { duration: Math.round(duration) } : {}),
    ...(cleanText(raw.artistId, '') ? { artistId: cleanText(raw.artistId, '') } : {}),
    ...(cleanText(raw.album, '') ? { album: cleanText(raw.album, '') } : {}),
  }
}

function mapArtist(raw) {
  if (!raw || typeof raw !== 'object') return null
  const artistId = cleanText(String(raw.artistId || ''), '')
  if (!artistId) return null
  const followers = Number(raw.followers)
  const trackCount = Number(raw.trackCount)
  return {
    id: `${ARTIST_ID_PREFIX}${artistId}`,
    providerId: 'ytmusic',
    artistId,
    name: cleanText(raw.name, 'Artist'),
    handle: '',
    avatar: cleanText(raw.avatar, ''),
    cover: '',
    bio: cleanText(raw.bio, '').slice(0, 400),
    followers: Number.isFinite(followers) && followers > 0 ? Math.round(followers) : 0,
    trackCount: Number.isFinite(trackCount) && trackCount > 0 ? Math.round(trackCount) : 0,
    url: cleanText(raw.url, ''),
  }
}

function mapCollection(raw) {
  if (!raw || typeof raw !== 'object') return null
  const playlistId = cleanText(String(raw.playlistId || ''), '')
  if (!playlistId) return null
  const trackCount = Number(raw.trackCount)
  const isAlbum = raw.isAlbum === true
  return {
    id: `${COLLECTION_ID_PREFIX}${playlistId}`,
    providerId: 'ytmusic',
    playlistId,
    isAlbum,
    typeLabel: cleanText(raw.typeLabel, isAlbum ? 'Album' : 'Playlist'),
    name: cleanText(raw.name, 'Untitled collection'),
    channel: cleanText(raw.channel, 'AllTunes'),
    artistId: cleanText(raw.artistId, ''),
    thumbnail: cleanText(raw.thumbnail, ''),
    trackCount: Number.isFinite(trackCount) && trackCount > 0 ? Math.round(trackCount) : null,
    description: cleanText(raw.description, '').slice(0, 400),
    url: cleanText(raw.url, ''),
  }
}

const REQUEST_TIMEOUT_MS = 20000

async function requestYtMusic(path, { signal, fallbackMessage = 'Request failed.', timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  // A slow or stuck request must not leave a loading state forever. The
  // timeout aborts only this request; a caller abort still reports AbortError
  // so an older search never replaces a newer one.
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
  let response
  try {
    response = await fetch(`${BACKEND_API_BASE}${path}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    })
  } catch (error) {
    if (error?.name === 'AbortError') {
      if (timedOut) throw new Error('The music service took too long to answer. Check your connection and try again.')
      throw error
    }
    throw new Error('Could not reach the AllTunes backend. Check that the AllTunes backend is running and reachable, then try again.')
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', forwardAbort)
  }

  let data = {}
  try {
    data = await response.json()
  } catch (parseError) {
    data = {}
  }

  if (!response.ok) {
    throw new Error(cleanText(data.error, fallbackMessage))
  }

  return data
}

// ArtistView asks for the artist, top tracks, and releases at the same time.
// One backend call feeds all three, and the result is cached briefly.
function waitFor(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function loadArtistBundle(artistId, signal) {
  const key = cleanText(String(artistId || ''), '')
  if (!key) return Promise.reject(new Error('This artist is not available.'))
  const cached = artistCache.get(key)
  if (cached && Date.now() - cached.at < ARTIST_CACHE_MS) return waitFor(cached.promise, signal)

  const promise = requestYtMusic(`/ytmusic/artist/${encodeURIComponent(key)}`, {
    fallbackMessage: 'Could not load this artist. Try again.',
  })
    .then(data => ({
      artist: mapArtist(data.artist),
      tracks: (Array.isArray(data.tracks) ? data.tracks : []).map(mapTrack).filter(Boolean),
      collections: (Array.isArray(data.collections) ? data.collections : []).map(mapCollection).filter(Boolean),
    }))
    .catch(error => {
      artistCache.delete(key)
      throw error
    })

  artistCache.set(key, { at: Date.now(), promise })
  return waitFor(promise, signal)
}

export const ytmusicProvider = {
  id: 'ytmusic',
  name: 'Music',
  shortName: 'Music',
  description: 'Search songs and play them through the Sound Engine.',
  playbackKind: 'html5',
  idPrefix: TRACK_ID_PREFIX,
  iconKey: 'ytmusic',
  searchHeading: 'Search songs, artists, albums, and playlists you can play with the Sound Engine.',
  resultNoun: 'songs',
  capabilities: {
    search: true,
    fullTracks: true,
    requiresLogin: false,
    requiresSubscription: false,
    processableAudio: true,
    favorite: true,
    playlist: true,
    externalLink: true,
    streamingAudio: true,
    artists: true,
    albums: true,
    trending: true,
  },
  starterSearches: ['Radiohead', 'lofi', 'jazz', 'synthwave'],

  // Saved tracks keep their id, so the relay URL can always be rebuilt.
  resolveAudioUrl(track) {
    return relayUrl(videoIdFromTrack(track))
  },

  async search(query, { signal } = {}) {
    const data = await requestYtMusic(`/ytmusic/search?q=${encodeURIComponent(query)}&type=songs`, {
      signal,
      fallbackMessage: 'Search failed. Try again.',
    })
    return (Array.isArray(data.items) ? data.items : []).map(mapTrack).filter(Boolean)
  },

  async trending({ chart = 'daily', limit = 8, signal } = {}) {
    const count = Math.max(1, Math.min(20, Number(limit) || 8))
    const period = chart === 'top' ? 'top' : 'daily'
    const data = await requestYtMusic(`/ytmusic/trending?chart=${period}&limit=${count}`, {
      signal,
      fallbackMessage: 'Could not load trending songs. Try again.',
    })
    return (Array.isArray(data.items) ? data.items : []).map(mapTrack).filter(Boolean)
  },

  async searchArtists(query, { signal } = {}) {
    const data = await requestYtMusic(`/ytmusic/search?q=${encodeURIComponent(query)}&type=artists`, {
      signal,
      fallbackMessage: 'Artist search failed. Try again.',
    })
    return (Array.isArray(data.items) ? data.items : []).map(mapArtist).filter(Boolean)
  },

  async searchCollections(query, { signal } = {}) {
    const data = await requestYtMusic(`/ytmusic/search?q=${encodeURIComponent(query)}&type=collections`, {
      signal,
      fallbackMessage: 'Album and playlist search failed. Try again.',
    })
    return (Array.isArray(data.items) ? data.items : []).map(mapCollection).filter(Boolean)
  },

  async getArtist(artistId, { signal } = {}) {
    const bundle = await loadArtistBundle(artistId, signal)
    if (!bundle.artist) throw new Error('This artist is not available.')
    return bundle.artist
  },

  async getArtistTracks(artistId, { signal } = {}) {
    const bundle = await loadArtistBundle(artistId, signal)
    return bundle.tracks
  },

  async getArtistCollections(artistId, { signal } = {}) {
    const bundle = await loadArtistBundle(artistId, signal)
    return bundle.collections
  },

  async getCollection(collectionId, { signal } = {}) {
    if (!collectionId) throw new Error('This album or playlist is not available.')
    const data = await requestYtMusic(`/ytmusic/collection/${encodeURIComponent(collectionId)}`, {
      signal,
      fallbackMessage: 'Could not load this album or playlist. Try again.',
    })
    const collection = mapCollection(data.collection)
    if (!collection) throw new Error('This album or playlist is not available.')
    const tracks = (Array.isArray(data.tracks) ? data.tracks : []).map(mapTrack).filter(Boolean)
    const totalTracks = Number(data.totalTracks) > 0 ? Number(data.totalTracks) : tracks.length
    return {
      collection,
      tracks,
      totalTracks,
      limited: Boolean(data.limited) || totalTracks > tracks.length,
    }
  },

  // Used by the player when an HTML5 stream fails. It asks the backend for
  // the exact block reason so the UI can show it and offer the embedded player.
  async describeStreamError(track, { signal } = {}) {
    const videoId = videoIdFromTrack(track)
    if (!videoId) return 'AllTunes could not stream this track. Try the video player instead.'
    try {
      // Ask the relay first. A refused stream or a blocked track answers with
      // the exact backend reason. A tiny range keeps this probe cheap.
      const probe = await fetch(`${BACKEND_API_BASE}/ytmusic/audio/${encodeURIComponent(videoId)}`, {
        signal,
        headers: { Range: 'bytes=0-0' },
      })
      if (!probe.ok) {
        let problem = {}
        try {
          problem = await probe.json()
        } catch (parseError) {
          problem = {}
        }
        const reason = cleanText(problem.error, '')
        if (reason) return reason.endsWith('.') ? reason : `${reason}.`
        return `The audio relay answered HTTP ${probe.status}. Try the video player instead.`
      }
      try {
        if (probe.body && typeof probe.body.cancel === 'function') await probe.body.cancel()
      } catch (cancelError) { /* the probe body is only one byte */ }
      const response = await fetch(`${BACKEND_API_BASE}/ytmusic/stream/${encodeURIComponent(videoId)}`, {
        signal,
        headers: { Accept: 'application/json' },
      })
      let data = {}
      try {
        data = await response.json()
      } catch (parseError) {
        data = {}
      }
      if (!response.ok) {
        const message = cleanText(data.error, 'AllTunes could not stream this track.')
        return message.endsWith('.') ? message : `${message}.`
      }
      const isAac = String(data.mimeType || '').includes('mp4')
      const codec = isAac ? 'an AAC' : 'a WebM'
      return `AllTunes resolved ${codec} stream, but the browser could not play it. Try the video player instead.`
    } catch (error) {
      return 'Could not reach the AllTunes backend to explain the stream error. Check that Flask is running, or use the video player.'
    }
  },

  // Converts a YouTube Music track into an embedded YouTube iframe track for
  // the same video. The embedded YouTube player is the fallback path.
  toEmbeddedTrack(track) {
    const videoId = videoIdFromTrack(track)
    if (!videoId) return null
    return {
      id: videoId,
      title: cleanText(track.title, 'Untitled video'),
      channel: cleanText(track.channel, 'AllTunes'),
      thumbnail: cleanText(track.thumbnail, ''),
      url: cleanText(track.url, `https://www.youtube.com/watch?v=${videoId}`),
      providerId: 'youtube',
    }
  },
}
