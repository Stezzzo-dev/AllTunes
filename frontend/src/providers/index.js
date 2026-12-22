// Provider registry.
// Discovery and playback are separated through provider descriptors.
// Add future authorized providers here without touching the Sound Engine.

import { youtubeProvider } from './youtube.js'
import { ytmusicProvider } from './ytmusic.js'
import { localProvider } from './local.js'

export const PROVIDERS = {
  ytmusic: ytmusicProvider,
  youtube: youtubeProvider,
  local: localProvider,
}

// Source order in Search. YouTube Music is the default source. YouTube stays
// available for the embedded player, and Local Files plays device audio.
export const PROVIDER_ORDER = ['ytmusic', 'youtube', 'local']
export const DEFAULT_SEARCH_PROVIDER = 'ytmusic'

export function getProvider(id) {
  return PROVIDERS[id] || null
}

// A source without search (Local Files) or an unknown id falls back to the
// default searchable provider.
export function resolveSearchProviderId(id) {
  if (PROVIDERS[id]?.capabilities.search) return id
  return PROVIDER_ORDER.find(providerId => PROVIDERS[providerId]?.capabilities.search) || DEFAULT_SEARCH_PROVIDER
}

// Tracks saved before the provider layer may only have legacy fields.
// Each provider declares its own id prefix. Legacy local tracks are also
// marked by source='local'; anything else without a known owner is YouTube.
export function getTrackProvider(track) {
  if (!track) return null
  if (track.providerId && PROVIDERS[track.providerId]) return PROVIDERS[track.providerId]
  const id = typeof track.id === 'string' ? track.id : ''
  if (id) {
    const matchedId = PROVIDER_ORDER.find(providerId => {
      const prefix = PROVIDERS[providerId]?.idPrefix
      return Boolean(prefix && id.startsWith(prefix))
    })
    if (matchedId) return PROVIDERS[matchedId]
  }
  if (track.source === 'local') return PROVIDERS.local
  return PROVIDERS.youtube
}

export function providerIdForTrack(track) {
  return getTrackProvider(track)?.id || ''
}

// Rebuild a missing playback URL for saved tracks whose provider can derive it.
export function prepareTrack(track) {
  if (!track) return track
  if (track.audioUrl) return track
  const provider = getTrackProvider(track)
  const audioUrl = typeof provider?.resolveAudioUrl === 'function' ? provider.resolveAudioUrl(track) : ''
  return audioUrl ? { ...track, audioUrl } : track
}

// The Sound Engine may only process audio from providers that allow it
// both technically (unprotected HTML5 audio) and by their terms.
export function canProcessTrack(track) {
  const provider = getTrackProvider(track)
  if (!provider?.capabilities.processableAudio) return false
  if (track?.audioUrl) return true
  return Boolean(typeof provider.resolveAudioUrl === 'function' && provider.resolveAudioUrl(track))
}
