// Local files provider.
// Files are read straight from the user's device as HTML5 audio (blob URLs).
// This audio is not protected, so it can run through the AllTunes Sound Engine.
// Optional tags (read by data/localMetadata.js) fill the title, artist, album,
// track number, cover, and duration.

const AUDIO_FILE_PATTERN = /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i

export function isSupportedAudioFile(file) {
  if (!file) return false
  return Boolean((file.type && file.type.startsWith('audio/')) || AUDIO_FILE_PATTERN.test(file.name || ''))
}

function clean(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export const localProvider = {
  id: 'local',
  name: 'Local Files',
  description: 'Play audio files from this device with the Sound Engine.',
  playbackKind: 'html5',
  idPrefix: 'local-',
  shortName: 'Local',
  iconKey: 'upload',
  searchHeading: 'Play audio files from this device with the Sound Engine.',
  resultNoun: 'files',
  capabilities: {
    search: false,
    fullTracks: true,
    requiresLogin: false,
    requiresSubscription: false,
    processableAudio: true,
    favorite: false,
    playlist: false,
    externalLink: false,
    streamingAudio: false,
  },
  isSupportedFile: isSupportedAudioFile,

  // createUrl(file) must return a playable URL and register it for cleanup.
  // metadataList (optional) holds one metadata object per file, in the same order.
  createTracks(files, createUrl, metadataList = []) {
    const list = Array.isArray(files) ? files : []
    const tracks = []

    list.forEach((file, index) => {
      if (!isSupportedAudioFile(file)) return
      const meta = metadataList[index] || {}
      const url = createUrl(file)
      const duration = Number(meta.duration)
      const trackNumber = Number(meta.trackNumber)
      const fileSize = Number(file.size)
      const fallbackTitle = file.name.replace(/\.[^.]+$/, '') || 'Local audio'
      const title = clean(meta.title) || fallbackTitle
      const artist = clean(meta.artist)
      const album = clean(meta.album)
      const pictureUrl = clean(meta.pictureUrl)

      tracks.push({
        id: `local-${Date.now()}-${index}-${file.name}`,
        title,
        channel: artist || 'Local audio file',
        thumbnail: pictureUrl,
        url,
        audioUrl: url,
        providerId: 'local',
        source: 'local',
        duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
        fileName: file.name,
        mimeType: file.type || '',
        ...(album ? { album } : {}),
        ...(Number.isFinite(trackNumber) && trackNumber > 0 ? { trackNumber } : {}),
        ...(Number.isFinite(fileSize) && fileSize > 0 ? { fileSize } : {}),
      })
    })

    return tracks
  },
}
