import { useEffect, useRef, useState } from 'react'
import { ListMusic, Plus, Check, X } from 'lucide-react'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Compact dialog that adds the current track to a playlist or creates a new
// playlist for it. Keeps the player bar menu small and easy to use on mobile.
export default function PlaylistPicker({ track, playlists, onAddToPlaylist, onCreatePlaylist, onClose, returnFocusRef }) {
  const [name, setName] = useState('')
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const inputRef = useRef(null)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  })

  // Move focus into the dialog, trap Tab inside it, close on Escape,
  // lock page scroll, and return focus to the trigger when it closes.
  useEffect(() => {
    const previous = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
        return
      }

      if (event.key !== 'Tab' || !panelRef.current) return

      const focusable = Array.from(panelRef.current.querySelectorAll(FOCUSABLE))
        .filter(node => node.offsetParent !== null || node === document.activeElement)
      if (!focusable.length) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = previousOverflow
      const target = returnFocusRef?.current || previous
      if (target && typeof target.focus === 'function') target.focus()
    }
  }, [returnFocusRef])

  const cleanName = name.trim()

  function handleCreate(event) {
    event.preventDefault()
    if (!cleanName) return
    onCreatePlaylist(cleanName, track)
    setName('')
    inputRef.current?.focus()
  }

  return (
    <div
      className="playlist-picker-overlay"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <section ref={panelRef} className="playlist-picker" role="dialog" aria-modal="true" aria-labelledby="playlist-picker-title">
        <header className="playlist-picker-head">
          <div>
            <p className="eyebrow">Save to playlist</p>
            <h2 id="playlist-picker-title">Add to playlist</h2>
            <span className="playlist-picker-track">{track.title}</span>
          </div>
          <button ref={closeRef} type="button" className="settings-close" onClick={onClose} aria-label="Close add to playlist">
            <X size={19} />
          </button>
        </header>

        <form className="playlist-picker-create" onSubmit={handleCreate}>
          <input
            ref={inputRef}
            type="text"
            value={name}
            maxLength={60}
            onChange={event => setName(event.target.value)}
            placeholder="New playlist name"
            aria-label="New playlist name"
          />
          <button type="submit" className="settings-action" disabled={!cleanName}>
            <Plus size={15} /> Create
          </button>
        </form>

        {playlists.length ? (
          <div className="playlist-picker-list">
            {playlists.map(playlist => {
              const has = playlist.tracks.some(item => item.id === track.id)
              return (
                <button
                  key={playlist.id}
                  type="button"
                  className="playlist-picker-item"
                  disabled={has}
                  onClick={() => onAddToPlaylist(playlist.id, track)}
                  title={has ? `Already in ${playlist.name}` : `Add to ${playlist.name}`}
                >
                  <span className="playlist-picker-icon" aria-hidden="true"><ListMusic size={18} /></span>
                  <span className="playlist-picker-copy">
                    <b>{playlist.name}</b>
                    <small>{playlist.tracks.length} {playlist.tracks.length === 1 ? 'track' : 'tracks'}</small>
                  </span>
                  {has ? (
                    <span className="playlist-picker-added"><Check size={14} /> Added</span>
                  ) : (
                    <Plus size={17} className="playlist-picker-plus" aria-hidden="true" />
                  )}
                </button>
              )
            })}
          </div>
        ) : (
          <p className="muted playlist-picker-empty">No playlists yet. Type a name above to create one.</p>
        )}
      </section>
    </div>
  )
}
