import { Upload } from 'lucide-react'

// Shared file picker used by the Search local source and the Sound Engine panel.
export default function LocalFilePicker({ label, hint = 'MP3, WAV, OGG, M4A, FLAC', onChange, iconSize = 18 }) {
  return (
    <label className="local-upload">
      <Upload size={iconSize} />
      <span><b>{label}</b><small>{hint}</small></span>
      <input
        type="file"
        accept="audio/*,.mp3,.wav,.ogg,.oga,.m4a,.aac,.flac,.opus,.webm"
        multiple
        onChange={onChange}
      />
    </label>
  )
}
