import { memo, useEffect, useRef, useState } from 'react'
import {
  Heart, ListMusic, Play, Plus, X, Trash2, Pencil, ArrowLeft, Search, ChevronRight, Music2
} from 'lucide-react'
import TrackRow from './TrackRow.jsx'
import Artwork from './Artwork.jsx'

const TABS = ['liked', 'playlists']

function countLabel(count, singular = 'track', plural = 'tracks') {
  return `${count} ${count === 1 ? singular : plural}`
}

function LibraryView({
  favorites,
  playlists,
  current,
  intent,
  onViewState,
  onPlay,
  onToggleFavorite,
  onCreatePlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
  onRemoveFromPlaylist,
  onAddTrackToPlaylist,
  onPlayPlaylist,
  onPlayFavorites,
  onOpenArtist,
}) {
  const [tab, setTab] = useState('liked')
  const [selectedId, setSelectedId] = useState(null)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [filter, setFilter] = useState('')
  const newNameRef = useRef(null)
  const renameRef = useRef(null)

  // Keep the URL in step with tab, playlist, and create actions so a refresh
  // or shared link opens the same library view. Route-driven intent changes
  // already have the matching URL and do not call this.
  function notifyView(nextTab, playlistId = null, create = false) {
    if (typeof onViewState === 'function') {
      onViewState({ tab: nextTab === 'playlists' ? 'playlists' : 'liked', playlistId, create: Boolean(create) })
    }
  }

  // Navigation requests from the sidebar: open a playlist, go to a tab, or start a new one.
  useEffect(() => {
    if (!intent) return
    setTab(intent.tab === 'playlists' ? 'playlists' : 'liked')
    setSelectedId(intent.playlistId || null)
    setCreating(Boolean(intent.create))
    setNewName('')
    setRenaming(false)
    setConfirmDelete(false)
    if (intent.create) {
      window.setTimeout(() => newNameRef.current?.focus(), 30)
    }
  }, [intent])

  useEffect(() => {
    if (renaming) {
      renameRef.current?.focus()
      renameRef.current?.select()
    }
  }, [renaming])

  function handleTabKey(event) {
    const currentIndex = TABS.indexOf(tab)
    let nextIndex = null

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % TABS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1

    if (nextIndex === null) return
    event.preventDefault()
    const nextTab = TABS[nextIndex]
    setTab(nextTab)
    notifyView(nextTab)
    event.currentTarget.querySelectorAll('[role="tab"]')[nextIndex]?.focus()
  }

  function openCreateForm() {
    setCreating(true)
    setNewName('')
    notifyView('playlists', null, true)
    window.setTimeout(() => newNameRef.current?.focus(), 30)
  }

  function submitNewPlaylist(event) {
    event.preventDefault()
    const id = onCreatePlaylist(newName)
    if (!id) return
    setNewName('')
    setCreating(false)
    setSelectedId(id)
    setRenaming(false)
    setConfirmDelete(false)
    notifyView('playlists', id, false)
  }

  function openPlaylist(id) {
    setSelectedId(id)
    setRenaming(false)
    setConfirmDelete(false)
    notifyView('playlists', id, false)
  }

  function closePlaylist() {
    setSelectedId(null)
    setRenaming(false)
    setConfirmDelete(false)
    notifyView('playlists', null, false)
  }

  function startRename() {
    if (!selected) return
    setRenameValue(selected.name)
    setRenaming(true)
    setConfirmDelete(false)
  }

  function submitRename(event) {
    event.preventDefault()
    if (!selected) return
    if (!onRenamePlaylist(selected.id, renameValue)) return
    setRenaming(false)
  }

  function handleDelete() {
    if (!selected) return
    onDeletePlaylist(selected.id)
    closePlaylist()
  }

  const selected = selectedId ? playlists.find(playlist => playlist.id === selectedId) || null : null
  const normalizedFilter = filter.trim().toLowerCase()
  const visibleFavorites = normalizedFilter
    ? favorites.filter(item => `${item.title} ${item.channel || ''}`.toLowerCase().includes(normalizedFilter))
    : favorites
  const playlistTrackIds = new Set((selected?.tracks || []).map(track => track.id))
  const favoriteCandidates = selected ? favorites.filter(item => !playlistTrackIds.has(item.id)) : []

  const subtitle = selected
    ? `${countLabel(selected.tracks.length)} in this playlist`
    : tab === 'liked'
      ? `${countLabel(favorites.length)} saved on this device`
      : `${countLabel(playlists.length, 'playlist', 'playlists')} saved on this device`

  return (
    <section className="page-section">
      <div className="section-heading page-heading">
        <div>
          <p className="eyebrow">Your collection</p>
          <h1>Your Library<span className="title-period">.</span></h1>
          <p className="muted">{subtitle}</p>
        </div>
      </div>

      {!selected && (
        <div className="library-tabs" role="tablist" aria-label="Library sections" onKeyDown={handleTabKey}>
          <button
            type="button"
            role="tab"
            id="library-tab-liked"
            aria-selected={tab === 'liked'}
            aria-controls="library-panel-liked"
            tabIndex={tab === 'liked' ? 0 : -1}
            className={tab === 'liked' ? 'library-tab active' : 'library-tab'}
            onClick={() => { setTab('liked'); notifyView('liked') }}
          >
            <Heart size={16} /> Liked Songs <small>{favorites.length}</small>
          </button>
          <button
            type="button"
            role="tab"
            id="library-tab-playlists"
            aria-selected={tab === 'playlists'}
            aria-controls="library-panel-playlists"
            tabIndex={tab === 'playlists' ? 0 : -1}
            className={tab === 'playlists' ? 'library-tab active' : 'library-tab'}
            onClick={() => { setTab('playlists'); notifyView('playlists') }}
          >
            <ListMusic size={16} /> Playlists <small>{playlists.length}</small>
          </button>
        </div>
      )}

      {!selected && tab === 'liked' && (
        <div role="tabpanel" id="library-panel-liked" aria-labelledby="library-tab-liked">
          {favorites.length ? (
            <>
              <div className="library-toolbar">
                <label className="library-filter">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={filter}
                    onChange={event => setFilter(event.target.value)}
                    placeholder="Filter liked songs"
                    aria-label="Filter liked songs"
                  />
                  {filter && (
                    <button type="button" onClick={() => setFilter('')} aria-label="Clear filter">
                      <X size={14} />
                    </button>
                  )}
                </label>
                <button type="button" className="library-action primary" onClick={onPlayFavorites}>
                  <Play size={15} fill="currentColor" /> Play all
                </button>
              </div>

              {visibleFavorites.length ? (
                <div className="track-list">
                  {visibleFavorites.map((item, index) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      index={index}
                      current={current}
                      onPlay={() => onPlay(item, visibleFavorites, 'favorites')}
                      onFavorite={() => onToggleFavorite(item)}
                      liked
                      onOpenArtist={onOpenArtist}
                    />
                  ))}
                </div>
              ) : (
                <p className="library-hint">No liked songs match “{filter.trim()}”.</p>
              )}
            </>
          ) : (
            <div className="empty-state">
              <div><Heart size={28} /></div>
              <h3>Your favorites live here</h3>
              <p>Tap the heart on a search result to save it.</p>
            </div>
          )}
        </div>
      )}

      {!selected && tab === 'playlists' && (
        <div role="tabpanel" id="library-panel-playlists" aria-labelledby="library-tab-playlists">
          {creating ? (
            <form className="library-create" onSubmit={submitNewPlaylist}>
              <input
                ref={newNameRef}
                type="text"
                value={newName}
                maxLength={60}
                onChange={event => setNewName(event.target.value)}
                placeholder="Playlist name"
                aria-label="Playlist name"
              />
              <button type="submit" className="library-action primary" disabled={!newName.trim()}>
                <Plus size={15} /> Create
              </button>
              <button type="button" className="library-action" onClick={() => { setCreating(false); setNewName(''); notifyView('playlists') }}>
                Cancel
              </button>
            </form>
          ) : (
            <div className="library-toolbar">
              <p className="library-hint">Group your favorite tracks into playlists.</p>
              <button type="button" className="library-action primary" onClick={openCreateForm}>
                <Plus size={15} /> New playlist
              </button>
            </div>
          )}

          {playlists.length ? (
            <div className="playlist-cards">
              {playlists.map(playlist => (
                <div className="playlist-card" key={playlist.id}>
                  <button type="button" className="playlist-card-open" onClick={() => openPlaylist(playlist.id)} title={`Open ${playlist.name}`}>
                    <span className="playlist-card-art" aria-hidden="true">
                      <Artwork
                        src={playlist.tracks[0]?.thumbnail}
                        alt=""
                        fallback={<ListMusic size={22} />}
                      />
                    </span>
                    <span className="playlist-card-copy">
                      <b>{playlist.name}</b>
                      <small>{countLabel(playlist.tracks.length)}</small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="library-icon-btn"
                    onClick={() => onPlayPlaylist(playlist.id)}
                    disabled={!playlist.tracks.length}
                    title={`Play ${playlist.name}`}
                    aria-label={`Play ${playlist.name}`}
                  >
                    <Play size={17} fill="currentColor" />
                  </button>
                  <button
                    type="button"
                    className="library-icon-btn"
                    onClick={() => openPlaylist(playlist.id)}
                    title={`Open ${playlist.name}`}
                    aria-label={`Open ${playlist.name}`}
                  >
                    <ChevronRight size={18} />
                  </button>
                </div>
              ))}
            </div>
          ) : !creating && (
            <div className="empty-state">
              <div><ListMusic size={28} /></div>
              <h3>No playlists yet</h3>
              <p>Create a playlist, then add songs from liked tracks or the player menu.</p>
            </div>
          )}
        </div>
      )}

      {selected && (
        <div className="playlist-detail">
          <button type="button" className="library-back" onClick={closePlaylist}>
            <ArrowLeft size={15} /> All playlists
          </button>

          <div className="playlist-detail-head">
            <div className="playlist-detail-title">
              {renaming ? (
                <form className="library-create" onSubmit={submitRename}>
                  <input
                    ref={renameRef}
                    type="text"
                    value={renameValue}
                    maxLength={60}
                    onChange={event => setRenameValue(event.target.value)}
                    aria-label="Playlist name"
                  />
                  <button type="submit" className="library-action primary" disabled={!renameValue.trim()}>Save</button>
                  <button type="button" className="library-action" onClick={() => setRenaming(false)}>Cancel</button>
                </form>
              ) : (
                <h2>{selected.name}</h2>
              )}
              <p className="muted">{countLabel(selected.tracks.length)}</p>
            </div>
            <div className="playlist-detail-actions">
              <button
                type="button"
                className="library-action primary"
                onClick={() => onPlayPlaylist(selected.id)}
                disabled={!selected.tracks.length}
              >
                <Play size={15} fill="currentColor" /> Play all
              </button>
              <button type="button" className="library-action" onClick={startRename} disabled={renaming}>
                <Pencil size={14} /> Rename
              </button>
              <button
                type="button"
                className="library-action danger"
                onClick={() => { setConfirmDelete(true); setRenaming(false) }}
                disabled={confirmDelete}
              >
                <Trash2 size={14} /> Delete
              </button>
            </div>
          </div>

          {confirmDelete && (
            <div className="confirm-box" role="alertdialog" aria-label="Delete playlist confirmation">
              <span>Delete “{selected.name}”? This cannot be undone.</span>
              <div className="confirm-actions">
                <button type="button" className="library-action danger" onClick={handleDelete}>Delete playlist</button>
                <button type="button" className="library-action" onClick={() => setConfirmDelete(false)}>Cancel</button>
              </div>
            </div>
          )}

          {selected.tracks.length ? (
            <div className="track-list">
              {selected.tracks.map((item, index) => (
                <TrackRow
                  key={item.id}
                  item={item}
                  index={index}
                  current={current}
                  onPlay={() => onPlay(item, selected.tracks, 'playlist')}
                  onFavorite={() => onToggleFavorite(item)}
                  liked={favorites.some(favorite => favorite.id === item.id)}
                  onRemove={() => onRemoveFromPlaylist(selected.id, item.id)}
                  onOpenArtist={onOpenArtist}
                />
              ))}
            </div>
          ) : (
            <div className="empty-state">
              <div><ListMusic size={28} /></div>
              <h3>This playlist is empty</h3>
              <p>Add songs from Liked Songs below, or use the player menu on any track.</p>
            </div>
          )}

          <section className="playlist-add" aria-labelledby="playlist-add-title">
            <div className="section-heading compact">
              <h2 id="playlist-add-title">Add from Liked Songs</h2>
            </div>
            {favoriteCandidates.length ? (
              <div className="pick-list">
                {favoriteCandidates.map(item => (
                  <div className="pick-row" key={item.id}>
                    <Artwork
                      src={item.thumbnail}
                      alt=""
                      fallback={<span className="pick-art-fallback" aria-hidden="true"><Music2 size={16} /></span>}
                    />
                    <span className="pick-copy"><b>{item.title}</b><small>{item.channel}</small></span>
                    <button type="button" className="library-action" onClick={() => onAddTrackToPlaylist(selected.id, item)}>
                      <Plus size={14} /> Add
                    </button>
                  </div>
                ))}
              </div>
            ) : favorites.length ? (
              <p className="library-hint">All of your liked songs are already in this playlist.</p>
            ) : (
              <p className="library-hint">Like songs first, then add them to this playlist here.</p>
            )}
          </section>
        </div>
      )}
    </section>
  )
}

export default memo(LibraryView)
