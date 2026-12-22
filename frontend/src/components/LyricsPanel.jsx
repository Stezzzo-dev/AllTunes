import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, MicVocal } from 'lucide-react'
import { fetchLyrics } from '../data/lyrics.js'

const GENERIC_ARTIST = 'local audio file'

export default function LyricsPanel({ track, provider, currentTime, duration, canSeek, onSeek }) {
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ status: 'loading', lines: [], synced: false, error: '', reason: '' })
  const listRef = useRef(null)
  const activeRef = useRef(null)

  const title = track?.title || ''
  const artist = track?.channel || ''
  const roundedDuration = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0
  const localWithoutArtist = provider?.id === 'local' && artist.trim().toLowerCase() === GENERIC_ARTIST

  useEffect(() => {
    setAttempt(0)
  }, [track?.id])

  useEffect(() => {
    if (localWithoutArtist || !title || !artist) {
      setState({ status: 'empty', lines: [], synced: false, error: '', reason: 'missing-info' })
      return undefined
    }

    const controller = new AbortController()
    setState({ status: 'loading', lines: [], synced: false, error: '', reason: '' })

    fetchLyrics({ title, artist, duration: roundedDuration }, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        if (result?.status === 'ready') {
          setState({ status: 'ready', lines: result.lines, synced: result.synced, error: '', reason: '' })
        } else {
          setState({ status: 'empty', lines: [], synced: false, error: '', reason: result?.reason || 'not-found' })
        }
      })
      .catch(error => {
        if (error?.name === 'AbortError' || controller.signal.aborted) return
        setState({
          status: 'error',
          lines: [],
          synced: false,
          error: error?.message || 'Could not load lyrics right now.',
          reason: '',
        })
      })

    return () => controller.abort()
  }, [title, artist, roundedDuration, localWithoutArtist, attempt, track?.id])

  let activeIndex = -1
  if (state.status === 'ready' && state.synced) {
    const time = Number.isFinite(currentTime) ? currentTime : 0
    for (let index = 0; index < state.lines.length; index += 1) {
      const lineTime = state.lines[index].time
      if (lineTime === null) continue
      if (lineTime <= time + 0.15) activeIndex = index
      else break
    }
  }

  // Keep the current line in view without moving the page behind the panel.
  useEffect(() => {
    const container = listRef.current
    const node = activeRef.current
    if (!container || !node) return
    const top = node.offsetTop
    const bottom = top + node.offsetHeight
    if (top < container.scrollTop) container.scrollTop = Math.max(0, top - 10)
    else if (bottom > container.scrollTop + container.clientHeight) {
      container.scrollTop = bottom - container.clientHeight + 10
    }
  }, [activeIndex, state.status])

  return (
    <section className="lyrics-panel" aria-label="Lyrics">
      <div className="lyrics-head">
        <span><MicVocal size={13} /> Lyrics</span>
        {state.status === 'loading' && <small>LRCLIB</small>}
        {state.status === 'ready' && <small>{state.synced ? 'Synced' : 'Plain text'} · LRCLIB</small>}
      </div>

      {state.status === 'loading' && (
        <p className="lyrics-note" role="status"><LoaderCircle className="spin" size={13} /> Looking for lyrics…</p>
      )}

      {state.status === 'error' && (
        <div className="lyrics-error" role="alert">
          <span>{state.error}</span>
          <button type="button" className="text-link" onClick={() => setAttempt(value => value + 1)}>Try again</button>
        </div>
      )}

      {state.status === 'empty' && (
        <p className="lyrics-note">
          {state.reason === 'missing-info'
            ? 'Lyrics need a song title and artist. Local files show lyrics only when their tags include an artist.'
            : state.reason === 'instrumental'
              ? 'This track is marked as instrumental.'
              : 'No lyrics found for this track.'}
        </p>
      )}

      {state.status === 'ready' && state.synced && (
        <div className="lyrics-lines" ref={listRef} role="list" aria-label="Synchronized lyrics">
          {state.lines.map((line, index) => {
            const active = index === activeIndex
            const seekable = Boolean(canSeek && onSeek && line.time !== null)
            return (
              <div key={`${line.time}-${index}`} role="listitem">
                <button
                  ref={active ? activeRef : null}
                  type="button"
                  className={active ? 'lyric-line active' : 'lyric-line'}
                  disabled={!seekable}
                  title={seekable ? 'Jump to this line' : undefined}
                  onClick={() => { if (seekable) onSeek(line.time) }}
                >
                  {line.text}
                </button>
              </div>
            )
          })}
        </div>
      )}

      {state.status === 'ready' && !state.synced && (
        <div className="lyrics-lines is-plain" ref={listRef} aria-label="Lyrics">
          {state.lines.map((line, index) => <p key={index}>{line.text}</p>)}
        </div>
      )}

      {state.status === 'ready' && (
        <p className="lyrics-credit">Lyrics from LRCLIB. Timing may be slightly off.</p>
      )}
    </section>
  )
}
