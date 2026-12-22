// YouTube provider.
// Discovery goes through the Flask backend (YouTube Data API search).
// Playback uses YouTube's official embedded iframe player.
// Audio stays inside the cross-origin player, so the Sound Engine cannot process it.

export const youtubeProvider = {
  id: 'youtube',
  name: 'Videos',
  shortName: 'Video',
  description: 'Search videos and play them in the built-in video player.',
  playbackKind: 'iframe',
  iconKey: 'video',
  searchHeading: 'Search videos for an artist, song, or mood.',
  resultNoun: 'videos',
  capabilities: {
    search: true,
    fullTracks: true,
    requiresLogin: false,
    requiresSubscription: false,
    processableAudio: false,
    favorite: true,
    playlist: true,
    externalLink: true,
    streamingAudio: false,
  },

  async search(query, { apiBase, signal } = {}) {
    let response
    try {
      response = await fetch(`${apiBase}/search?q=${encodeURIComponent(query)}`, { signal })
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw new Error('Could not reach the search service. Check your connection and try again.')
    }

    let data = {}
    try {
      data = await response.json()
    } catch (parseError) {
      data = {}
    }

    if (!response.ok) {
      throw new Error(data.error || data.help || 'Search failed.')
    }

    const items = Array.isArray(data.items) ? data.items : []
    return items.map(item => ({ ...item, providerId: 'youtube' }))
  },
}
