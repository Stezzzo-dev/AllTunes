import { memo } from 'react'
import { Compass, Search, Upload, LoaderCircle, Music2, MonitorPlay, Play, Disc3, AudioLines } from 'lucide-react'
import { PROVIDERS, PROVIDER_ORDER, DEFAULT_SEARCH_PROVIDER } from '../providers/index.js'
import TrackRow from './TrackRow.jsx'
import LocalFilePicker from './LocalFilePicker.jsx'
import Artwork from './Artwork.jsx'

const SOURCE_ICONS = { video: MonitorPlay, upload: Upload, ytmusic: AudioLines }

function SearchView({
  source,
  onSourceChange,
  results,
  loading,
  error,
  apiReady,
  audioError,
  current,
  searchHistory,
  searchedQuery,
  onSearch,
  onRetry,
  onClearHistory,
  onPlay,
  onToggleFavorite,
  isFavorite,
  onLocalFiles,
  starterSearches,
  artists = [],
  albums = [],
  onOpenArtist,
  onOpenAlbum,
  localTracks = [],
  localLoading = false,
  nativeBackgroundMode = false,
}) {
  const providerOrder = PROVIDER_ORDER

  function handleTabKey(event) {
    const currentIndex = providerOrder.indexOf(source)
    let nextIndex = null

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % providerOrder.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + providerOrder.length) % providerOrder.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = providerOrder.length - 1

    if (nextIndex === null) return

    event.preventDefault()
    onSourceChange(providerOrder[nextIndex])
    const tabs = event.currentTarget.querySelectorAll('[role="tab"]')
    tabs[nextIndex]?.focus()
  }

  const activeProvider = PROVIDERS[source] || PROVIDERS[DEFAULT_SEARCH_PROVIDER]
  const searchEnabled = Boolean(activeProvider.capabilities.search)
  const isIframeProvider = activeProvider.playbackKind === 'iframe'
  const nativeHeading = activeProvider.id === 'local'
    ? 'Play audio files from this device with native iPhone audio.'
    : (activeProvider.id === 'ytmusic'
        ? 'Search songs and play them with native iPhone audio for background playback.'
        : 'Search and play audio with native iPhone audio.')
  const headingCopy = nativeBackgroundMode && activeProvider.capabilities.processableAudio
    ? nativeHeading
    : (activeProvider.searchHeading || 'Search for an artist, song, or mood.')
  const starters = activeProvider.starterSearches || starterSearches
  const resultLabel = activeProvider.resultNoun || 'results'
  const showEmpty = !loading && !error && Boolean(searchedQuery) && !results.length && !artists.length && !albums.length
  const showExtras = !loading && (artists.length > 0 || albums.length > 0)

  return (
    <section className="page-section">
      <div className="section-heading page-heading">
        <div>
          <p className="eyebrow"><Compass size={14} /> Music discovery</p>
          <h1>Find your sound<span className="title-period">.</span></h1>
          <p className="muted">{headingCopy}</p>
        </div>
      </div>

      <div className="source-switch" role="tablist" aria-label="Music source" onKeyDown={handleTabKey}>
        {providerOrder.map(id => {
          const provider = PROVIDERS[id]
          const active = source === id
          const Icon = SOURCE_ICONS[provider.iconKey] || Search
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`source-tab-${id}`}
              aria-selected={active}
              aria-controls="source-panel"
              tabIndex={active ? 0 : -1}
              className={active ? 'source-chip active' : 'source-chip'}
              onClick={() => onSourceChange(id)}
            >
              <Icon size={16} />
              <span>
                <b>{provider.name}</b>
                <small>{provider.capabilities.processableAudio
                  ? (nativeBackgroundMode ? 'Background audio' : 'Sound Engine active')
                  : 'Sound Engine not available'}</small>
              </span>
            </button>
          )
        })}
      </div>

      <div role="tabpanel" id="source-panel" aria-labelledby={`source-tab-${activeProvider.id}`} aria-busy={searchEnabled ? loading : undefined}>
        {activeProvider.playbackKind === 'html5' && activeProvider.capabilities.streamingAudio && (
          <p className="sound-note ytmusic-note">
            {nativeBackgroundMode
              ? 'Songs play as native HTML5 audio through the local backend. On iPhone, the Sound Engine is bypassed for native audio so playback can continue in the background. If a track cannot stream, AllTunes shows the reason and offers a button to play it in the video player.'
              : 'Songs play as HTML5 audio through the local backend and the Sound Engine. If a track cannot stream, AllTunes shows the reason and offers a button to play it in the video player.'}
          </p>
        )}
        {isIframeProvider && (
          <p className="sound-note">
            Video results and playback are provided by YouTube. By using this source, you agree to the{' '}
            <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a> and the{' '}
            <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a>.
          </p>
        )}
        {!searchEnabled ? (
          <div className="local-source-panel">
            <LocalFilePicker label="Choose audio files" onChange={onLocalFiles} />
            <p className="sound-note">
              {nativeBackgroundMode
                ? 'Local files are native HTML5 audio. On iPhone, the Sound Engine is bypassed so playback can continue in the background; playback speed, sleep timer, and the PlayerBar still work.'
                : 'Local files are HTML5 audio. They play through the AllTunes Sound Engine, so bass, EQ, clear voice, and master volume apply in real time.'}
            </p>
            {audioError && <p className="engine-warning" role="alert">{audioError}</p>}

            {localLoading && (
              <div className="status" role="status">
                <LoaderCircle className="spin" size={18} /> Reading tags and duration…
              </div>
            )}

            {localTracks.length > 0 && (
              <div className="local-library">
                <div className="results-head">
                  <div><p className="eyebrow">This visit</p><h2>Local library</h2></div>
                  <span>{localTracks.length} {localTracks.length === 1 ? 'file' : 'files'}</span>
                </div>
                <button
                  type="button"
                  className="library-action primary local-play-all"
                  onClick={() => onPlay(localTracks[0], localTracks, 'local')}
                >
                  <Play size={14} fill="currentColor" /> Play all
                </button>
                <div className="track-list">
                  {localTracks.map((item, index) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      index={index}
                      current={current}
                      onPlay={() => onPlay(item, localTracks, 'local')}
                      liked={false}
                    />
                  ))}
                </div>
                <p className="library-hint">
                  Local files stay on this device. Tags and duration show for this visit only, because browsers cannot reopen a file without your permission.
                </p>
              </div>
            )}
          </div>
        ) : (
          <>
            {showEmpty && (
              <div className="empty-results" role="status">
                <strong>No results for “{searchedQuery}”.</strong>
                <span>Try another spelling, or pick an idea below.</span>
              </div>
            )}

            {loading && (
              <div className="status" role="status" aria-live="polite">
                <LoaderCircle className="spin" size={24} />{results.length ? 'Updating results…' : `Finding ${resultLabel}…`}
              </div>
            )}

            {error && (
              <div className="error-box" role="alert">
                <div className="error-main">
                  <span>{error}</span>
                  {onRetry && (
                    <button type="button" className="error-retry" onClick={onRetry}>Try again</button>
                  )}
                </div>
                {isIframeProvider && apiReady === false && (
                  <p>Check that the Flask backend is running and its search API key is set in <code>backend/.env</code>.</p>
                )}
              </div>
            )}

            {showExtras && (
              <div className="search-extras">
                {artists.length > 0 && (
                  <section className="search-extra" aria-labelledby="search-artists-title">
                    <div className="results-head">
                      <div><p className="eyebrow">{activeProvider.name}</p><h2 id="search-artists-title">Artists</h2></div>
                      <span>{artists.length} {artists.length === 1 ? 'artist' : 'artists'}</span>
                    </div>
                    <div className="artist-grid">
                      {artists.map(artist => (
                        <button
                          type="button"
                          className="artist-card"
                          key={artist.id}
                          onClick={() => onOpenArtist({ artistId: artist.artistId, name: artist.name, providerId: artist.providerId || activeProvider.id })}
                          title={`Open ${artist.name}`}
                        >
                          <span className="artist-avatar">
                            <Artwork src={artist.avatar} alt="" fallback={<Music2 size={20} />} />
                          </span>
                          <span className="artist-copy">
                            <b>{artist.name}</b>
                            <small>
                              {artist.handle ? `@${String(artist.handle).replace(/^@/, '')}` : 'Artist'}
                              {artist.followers > 0 ? ` · ${artist.followers.toLocaleString()} listeners` : ''}
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {albums.length > 0 && (
                  <section className="search-extra" aria-labelledby="search-albums-title">
                    <div className="results-head">
                      <div><p className="eyebrow">{activeProvider.name}</p><h2 id="search-albums-title">Albums &amp; playlists</h2></div>
                      <span>{albums.length} {albums.length === 1 ? 'release' : 'releases'}</span>
                    </div>
                    <div className="album-grid">
                      {albums.map(album => (
                        <button
                          type="button"
                          className="collection-card"
                          key={album.id}
                          onClick={() => onOpenAlbum({ playlistId: album.playlistId, name: album.name, providerId: album.providerId || activeProvider.id })}
                          title={`Open ${album.name}`}
                        >
                          <span className="collection-art">
                            <Artwork src={album.thumbnail} alt="" fallback={<Disc3 size={24} />} />
                          </span>
                          <span className="collection-copy">
                            <b>{album.name}</b>
                            <small>
                              {album.typeLabel}{album.channel ? ` · ${album.channel}` : ''}{album.trackCount ? ` · ${album.trackCount} tracks` : ''}
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {!!searchHistory?.length && !loading && !results.length && !showExtras && (
              <div className="suggestions">
                <div className="suggestions-head">
                  <h3>Recent searches</h3>
                  <button type="button" className="text-link" onClick={onClearHistory}>Clear</button>
                </div>
                <div className="chips">
                  {searchHistory.map(term => (
                    <button key={term} type="button" onClick={() => onSearch(term)}>{term}</button>
                  ))}
                </div>
              </div>
            )}

            {!results.length && !loading && (
              <div className="suggestions">
                <h3>Start with a vibe</h3>
                <div className="chips">
                  {starters.map(term => (
                    <button key={term} type="button" onClick={() => onSearch(term)}>{term}<span>↗</span></button>
                  ))}
                </div>
              </div>
            )}

            {!!results.length && (
              <>
                <div className="results-head">
                  <div><p className="eyebrow">Your search</p><h2>{activeProvider.capabilities.artists ? 'Tracks' : 'Results'}</h2></div>
                  <span>{loading ? 'Searching…' : `${results.length} ${resultLabel}`}</span>
                </div>
                <div className={loading ? 'track-list is-loading' : 'track-list'}>
                  {results.map((item, index) => (
                    <TrackRow
                      key={item.id}
                      item={item}
                      index={index}
                      current={current}
                      onPlay={() => onPlay(item, results, 'search')}
                      onFavorite={() => onToggleFavorite(item)}
                      liked={isFavorite(item)}
                      onOpenArtist={onOpenArtist}
                    />
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}

export default memo(SearchView)
