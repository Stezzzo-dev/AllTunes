import { memo } from 'react'
import { House, Search, Library, Heart, Plus, Headphones, Settings, ListMusic, BarChart3 } from 'lucide-react'
import { PLAYLISTS } from '../data/home.js'
import Brand from './Brand.jsx'
import Artwork from './Artwork.jsx'

function countLabel(count) {
  return `${count} ${count === 1 ? 'track' : 'tracks'}`
}

function Sidebar({
  activeTab,
  favoritesCount,
  playlists,
  onHome,
  onSearch,
  onLibrary,
  onStats,
  onPlaylist,
  onNewPlaylist,
  onOpenPlaylist,
  onSettings,
}) {
  const userPlaylists = Array.isArray(playlists) ? playlists : []

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <Brand onClick={onHome} />

      <nav className="main-nav" aria-label="Main navigation">
        <button type="button" className={activeTab === 'Home' ? 'nav-item active' : 'nav-item'} onClick={onHome} aria-current={activeTab === 'Home' ? 'page' : undefined}>
          <House size={21} /><span>Home</span>
        </button>
        <button type="button" className={activeTab === 'Search' ? 'nav-item active' : 'nav-item'} onClick={onSearch} aria-current={activeTab === 'Search' ? 'page' : undefined}>
          <Search size={21} /><span>Search</span>
        </button>
        <button
          type="button"
          className={activeTab === 'Library' ? 'nav-item active' : 'nav-item'}
          onClick={onLibrary}
          aria-current={activeTab === 'Library' ? 'page' : undefined}
        >
          <Library size={21} /><span>Your Library</span>
        </button>
        <button
          type="button"
          className={activeTab === 'Stats' ? 'nav-item active' : 'nav-item'}
          onClick={onStats}
          aria-current={activeTab === 'Stats' ? 'page' : undefined}
          title="Listening Stats"
        >
          <BarChart3 size={21} /><span>Listening Stats</span>
        </button>
      </nav>

      <div className="sidebar-section">
        <div className="library-label"><span>YOUR COLLECTION</span></div>
        <button type="button" className="collection-item" onClick={onLibrary}>
          <span className="liked-icon"><Heart size={22} fill="currentColor" /></span>
          <span><b>Liked Songs</b><small>{favoritesCount} saved tracks</small></span>
        </button>
      </div>

      <div className="sidebar-section playlist-section">
        <div className="library-label">
          <span>YOUR PLAYLISTS</span>
          <button type="button" title="Create playlist" aria-label="Create playlist" onClick={onNewPlaylist}>
            <Plus size={19} />
          </button>
        </div>
        {userPlaylists.length ? (
          <div className="playlist-list">
            {userPlaylists.map(playlist => (
              <button
                type="button"
                className="playlist-item"
                key={playlist.id}
                onClick={() => onOpenPlaylist(playlist.id)}
                title={`Open ${playlist.name}`}
              >
                <Artwork
                  className="playlist-art"
                  src={playlist.tracks[0]?.thumbnail}
                  alt=""
                  fallback={<span className="playlist-art playlist-art-fallback" aria-hidden="true"><ListMusic size={18} /></span>}
                />
                <span className="playlist-copy"><b>{playlist.name}</b><small>{countLabel(playlist.tracks.length)}</small></span>
              </button>
            ))}
          </div>
        ) : (
          <p className="sidebar-empty">No playlists yet. Use + to make one.</p>
        )}
      </div>

      <div className="sidebar-section playlist-section">
        <div className="library-label"><span>STATIONS</span></div>
        <div className="playlist-list">
          {PLAYLISTS.map(playlist => (
            <button
              type="button"
              className="playlist-item"
              key={playlist.id}
              onClick={() => onPlaylist(playlist.query)}
              title={`Search ${playlist.name}`}
            >
              <img className="playlist-art" src={playlist.art} alt="" loading="lazy" decoding="async" />
              <span className="playlist-copy"><b>{playlist.name}</b><small>{playlist.count}</small></span>
            </button>
          ))}
        </div>
      </div>

      <div className="sidebar-bottom">
        <button type="button" className="side-note" onClick={onSearch}>
          <span className="side-note-icon"><Headphones size={25} /></span>
          <b>Find your next favorite.</b>
          <span>Search millions of songs and videos.</span>
        </button>
        <div className="user-pill">
          <span className="avatar-wrap">
            <span className="avatar">A</span>
            <i className="online-dot" aria-hidden="true" />
          </span>
          <span className="user-meta"><b>Listener</b><small>Account</small></span>
          <button type="button" className="settings-button" title="Settings" aria-label="Settings" onClick={onSettings}>
            <Settings size={18} />
          </button>
        </div>
      </div>
    </aside>
  )
}

export default memo(Sidebar)
