import { Info } from 'lucide-react'
import { getAudioContextInfo } from '../audio/SoundEngine.js'
import { speedLabel, crossfadeLabel } from '../data/playback.js'

function formatDuration(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  const total = Math.round(value)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

function formatBytes(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function formatLabel(fileName, mimeType) {
  const match = typeof fileName === 'string' ? fileName.match(/\.([a-z0-9]+)$/i) : null
  if (match) return match[1].toUpperCase()
  return mimeType || 'Audio file'
}

// Honest playback details. Values come from the provider descriptor, the
// track, the media element state, and the Web Audio context. Nothing is guessed.
export default function PlaybackInfo({ track, provider, playback, sound, activePresetName, duration, volume, soundEngineBypassed = false }) {
  if (!track) return null

  const caps = provider?.capabilities || {}
  const contextInfo = getAudioContextInfo()
  const rows = []

  rows.push(['Track', `${track.title}${track.channel ? ` — ${track.channel}` : ''}`])
  rows.push(['Source', provider?.name || 'Unknown'])

  if (provider?.playbackKind === 'iframe') {
    rows.push(['Playback', 'Embedded video player'])
    rows.push(['Audio quality', 'Controlled by the video player. AllTunes cannot read its codec or bitrate.'])
  } else if (provider?.id === 'ytmusic') {
    rows.push(['Playback', 'Native HTML5 audio through the local relay'])
    rows.push(['Stream', 'Music stream (AAC or WebM) relayed by the local backend. Bitrate is set by the source and not reported by the browser.'])
  } else if (provider?.id === 'local') {
    rows.push(['Playback', 'Native HTML5 audio from this device'])
    const fileParts = [track.fileName, formatLabel(track.fileName, track.mimeType), formatBytes(track.fileSize)].filter(Boolean)
    if (fileParts.length) rows.push(['File', fileParts.join(' · ')])
    if (track.album) rows.push(['Album', track.trackNumber ? `${track.album} · Track ${track.trackNumber}` : track.album])
    rows.push(['Audio quality', 'The original file. The browser decodes it without transcoding.'])
  } else {
    rows.push(['Playback', provider?.playbackKind === 'html5' ? 'Native HTML5 audio' : 'Built-in player'])
  }

  const total = Number.isFinite(duration) && duration > 0 ? duration : Number(track.duration) || 0
  if (total > 0) rows.push(['Duration', formatDuration(total)])

  rows.push(['Sound Engine', caps.processableAudio
    ? (soundEngineBypassed
        ? 'Bypassed on iPhone (background audio)'
        : (sound.enabled ? `On · ${activePresetName}` : 'Off (bypassed)'))
    : 'Not available for this source'])
  rows.push(['Web Audio', soundEngineBypassed
    ? 'Not used on iPhone (direct HTML5 audio)'
    : (contextInfo
        ? `${Math.round(contextInfo.sampleRate / 100) / 10} kHz audio rate · ${contextInfo.state}`
        : 'Not active yet')])
  rows.push(['Playback speed', speedLabel(playback.speed)])
  rows.push(['Crossfade', soundEngineBypassed
    ? 'Off on iPhone (background audio)'
    : (playback.crossfadeSeconds > 0 ? `${crossfadeLabel(playback.crossfadeSeconds)} (native audio only)` : 'Off')])
  rows.push(['Gapless preload', soundEngineBypassed
    ? 'Off on iPhone (track handoff)'
    : (playback.gaplessPreload ? 'On' : 'Off')])
  if (Number.isFinite(volume)) {
    rows.push(['Volume', soundEngineBypassed ? 'iPhone volume buttons' : `${Math.round(volume)}%`])
  }

  return (
    <section className="playback-info" aria-label="Playback info">
      <div className="playback-info-head">
        <span><Info size={13} /> Playback info</span>
        <small>Read only</small>
      </div>
      <dl className="playback-info-list">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="playback-info-note">AllTunes does not transcode, download, or cache streams.</p>
    </section>
  )
}
