import { memo, useEffect, useState } from 'react'
import { ArrowLeft, Play, ExternalLink, Music2, Disc3, Users, LoaderCircle } from 'lucide-react'
import { getProvider } from '../providers/index.js'
import TrackRow from './TrackRow.jsx'
import Artwork from './Artwork.jsx'

function formatFollowers(count) {
  if (count >= 1000000) return `${(count / 1000000).toFixed(1).replace(/\.0$/, '')}M`
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}K`
  return String(count)
}

function ArtistView({
  artistId,
  providerId = 'ytmusic',
  initialName = '',
  current,
  onBack,
  onPlay,
  onToggleFavorite,
  isFavorite,
  onOpenArtist,
  onOpenAlbum,
  onResolvedName,
}) {
  const provider = getProvider(providerId)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({
    status: 'loading',
    artist: null,
    tracks: [],
    collections: [],
    error: '',
    partial: false,
  })

  useEffect(() => {
    setState({ status: 'loading', artist: null, tracks: [], collections: [], error: '', partial: false })
    if (!provider?.getArtist) {
      setState({
        status: 'error',
        artist: null,
        tracks: [],
        collections: [],
        error: 'Artist pages are not available for this source.',
        partial: false,
      })
      return undefined
    }

    const controller = new AbortController()
    Promise.allSettled([
      provider.getArtist(artistId, { signal: controller.signal }),
      typeof provider.getArtistTracks === 'function'
        ? provider.getArtistTracks(artistId, { signal: controller.signal })
        : Promise.resolve([]),
      typeof provider.getArtistCollections === 'function'
        ? provider.getArtistCollections(artistId, { signal: controller.signal })
        : Promise.resolve([]),
    ]).then(([artistResult, tracksResult, collectionsResult]) => {
      if (controller.signal.aborted) return
      if (artistResult.status === 'rejected') {
        if (artistResult.reason?.name === 'AbortError') return
        setState({
          status: 'error',
          artist: null,
          tracks: [],
          collections: [],
          error: artistResult.reason?.message || 'Could not load this artist.',
          partial: false,
        })
        return
      }
      setState({
        status: 'ready',
        artist: artistResult.value,
        tracks: tracksResult.status === 'fulfilled' ? tracksResult.value : [],
        collections: collectionsResult.status === 'fulfilled' ? collectionsResult.value : [],
        error: '',
        partial: tracksResult.status === 'rejected' || collectionsResult.status === 'rejected',
      })
    })

    return () => controller.abort()
  }, [artistId, provider, attempt])

  const artist = state.artist
  const displayName = artist?.name || initialName || 'Artist'

  // A bare /artist/<id> link gets the real artist name in the title and URL
  // once the profile loads.
  useEffect(() => {
    if (state.status === 'ready' && artist?.name) onResolvedName?.(artist.name)
  }, [state.status, artist, onResolvedName])
  const tracks = state.tracks || []
  const collections = state.collections || []
  const handle = artist?.handle ? `@${String(artist.handle).replace(/^@/, '')}` : ''

  return (
    <section className="page-section detail-page" aria-labelledby="artist-title">
      <button type="button" className="library-back" onClick={onBack}>
        <ArrowLeft size={15} /> Back
      </button>

      {state.status === 'loading' && (
        <div className="status" role="status">
          <LoaderCircle className="spin" size={22} /> Loading artist…
        </div>
      )}

      {state.status === 'error' && (
        <>
          <div className="section-heading page-heading">
            <div>
              <p className="eyebrow">Artist</p>
              <h1 id="artist-title">{displayName}</h1>
            </div>
          </div>
          <div className="error-box" role="alert">
            <div className="error-main">
              <span>{state.error}</span>
              <button type="button" className="error-retry" onClick={() => setAttempt(value => value + 1)}>Try again</button>
            </div>
          </div>
        </>
      )}

      {state.status === 'ready' && artist && (
        <>
          <header className="detail-hero">
            <span className="detail-avatar">
              <Artwork src={artist.avatar} alt="" loading="eager" fallback={<Music2 size={34} />} />
            </span>
            <div className="detail-copy">
              <p className="eyebrow">Artist</p>
              <h1 id="artist-title">{displayName}</h1>
              {handle && <p className="detail-handle">{handle}</p>}
              <p className="detail-meta">
                {artist.followers > 0 && <span><Users size={13} /> {formatFollowers(artist.followers)} listeners</span>}
                {artist.trackCount > 0 && <span>{artist.trackCount.toLocaleString()} tracks</span>}
              </p>
              {artist.bio && <p className="detail-bio">{artist.bio}</p>}
              <div className="detail-actions">
                <button
                  type="button"
                  className="library-action primary"
                  disabled={!tracks.length}
                  onClick={() => tracks.length && onPlay(tracks[0], tracks, 'artist')}
                >
                  <Play size={15} fill="currentColor" /> Play top tracks
                </button>
                {artist.url && (
                  <a className="library-action" href={artist.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={14} /> Open on {provider?.name || 'Music'}
                  </a>
                )}
              </div>
            </div>
          </header>

          {state.partial && (
            <p className="library-hint">
              Some tracks or releases could not be loaded.{' '}
              <button type="button" className="text-link" onClick={() => setAttempt(value => value + 1)}>Try again</button>
            </p>
          )}

          {collections.length > 0 && (
            <section className="section-block" aria-labelledby="artist-collections-title">
              <div className="section-heading compact">
                <h2 id="artist-collections-title">Albums &amp; playlists</h2>
                <span className="section-note">{collections.length} {collections.length === 1 ? 'release' : 'releases'}</span>
              </div>
              <div className="collection-grid">
                {collections.map(item => (
                  <button
                    type="button"
                    className="collection-card"
                    key={item.id}
                    onClick={() => onOpenAlbum(item)}
                    title={`Open ${item.name}`}
                  >
                    <span className="collection-art">
                      <Artwork src={item.thumbnail} alt="" fallback={<Disc3 size={26} />} />
                    </span>
                    <span className="collection-copy">
                      <b>{item.name}</b>
                      <small>{item.typeLabel}{item.trackCount ? ` · ${item.trackCount} tracks` : ''}</small>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="section-block" aria-labelledby="artist-tracks-title">
            <div className="section-heading compact">
              <h2 id="artist-tracks-title">Popular tracks</h2>
              {tracks.length > 0 && <span className="section-note">{tracks.length} tracks</span>}
            </div>
            {tracks.length > 0 ? (
              <div className="track-list">
                {tracks.map((item, index) => (
                  <TrackRow
                    key={item.id}
                    item={item}
                    index={index}
                    current={current}
                    onPlay={() => onPlay(item, tracks, 'artist')}
                    onFavorite={() => onToggleFavorite(item)}
                    liked={isFavorite(item)}
                    onOpenArtist={onOpenArtist}
                  />
                ))}
              </div>
            ) : (
              <p className="library-hint">No playable tracks found for this artist.</p>
            )}
          </section>
        </>
      )}
    </section>
  )
}

export default memo(ArtistView)
