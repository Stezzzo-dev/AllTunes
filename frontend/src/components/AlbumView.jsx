import { memo, useEffect, useState } from 'react'
import { ArrowLeft, Play, ExternalLink, Disc3, LoaderCircle } from 'lucide-react'
import { getProvider } from '../providers/index.js'
import TrackRow from './TrackRow.jsx'
import Artwork from './Artwork.jsx'

function AlbumView({
  playlistId,
  providerId = 'ytmusic',
  initialName = '',
  current,
  onBack,
  onPlay,
  onToggleFavorite,
  isFavorite,
  onOpenArtist,
  onResolvedName,
}) {
  const provider = getProvider(providerId)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({
    status: 'loading',
    collection: null,
    tracks: [],
    totalTracks: 0,
    limited: false,
    error: '',
  })

  useEffect(() => {
    setState({ status: 'loading', collection: null, tracks: [], totalTracks: 0, limited: false, error: '' })
    if (!provider?.getCollection) {
      setState({
        status: 'error',
        collection: null,
        tracks: [],
        totalTracks: 0,
        limited: false,
        error: 'Album pages are not available for this source.',
      })
      return undefined
    }

    const controller = new AbortController()
    provider.getCollection(playlistId, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        if (!result?.collection) {
          setState({
            status: 'error',
            collection: null,
            tracks: [],
            totalTracks: 0,
            limited: false,
            error: 'This album or playlist is not available.',
          })
          return
        }
        setState({
          status: 'ready',
          collection: result.collection,
          tracks: result.tracks || [],
          totalTracks: result.totalTracks || result.tracks?.length || 0,
          limited: Boolean(result.limited),
          error: '',
        })
      })
      .catch(error => {
        if (error?.name === 'AbortError' || controller.signal.aborted) return
        setState({
          status: 'error',
          collection: null,
          tracks: [],
          totalTracks: 0,
          limited: false,
          error: error?.message || 'Could not load this album or playlist.',
        })
      })

    return () => controller.abort()
  }, [playlistId, provider, attempt])

  const collection = state.collection
  const tracks = state.tracks || []
  const name = collection?.name || initialName || 'Album'

  // A bare /album/<id> link gets the real title in the title tag and URL once
  // the album or playlist loads.
  useEffect(() => {
    if (state.status === 'ready' && collection?.name) onResolvedName?.(collection.name)
  }, [state.status, collection, onResolvedName])

  return (
    <section className="page-section detail-page" aria-labelledby="album-title">
      <button type="button" className="library-back" onClick={onBack}>
        <ArrowLeft size={15} /> Back
      </button>

      {state.status === 'loading' && (
        <div className="status" role="status">
          <LoaderCircle className="spin" size={22} /> Loading album…
        </div>
      )}

      {state.status === 'error' && (
        <>
          <div className="section-heading page-heading">
            <div>
              <p className="eyebrow">Album</p>
              <h1 id="album-title">{name}</h1>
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

      {state.status === 'ready' && collection && (
        <>
          <header className="detail-hero">
            <span className="detail-avatar detail-cover">
              <Artwork src={collection.thumbnail} alt="" loading="eager" fallback={<Disc3 size={34} />} />
            </span>
            <div className="detail-copy">
              <p className="eyebrow">{collection.typeLabel}</p>
              <h1 id="album-title">{collection.name}</h1>
              {collection.artistId && typeof onOpenArtist === 'function' ? (
                <button
                  type="button"
                  className="detail-artist-link"
                  onClick={() => onOpenArtist({ artistId: collection.artistId, name: collection.channel, providerId: collection.providerId || providerId })}
                >
                  {collection.channel}
                </button>
              ) : (
                <p className="detail-handle">{collection.channel}</p>
              )}
              <p className="detail-meta">
                <span>{collection.typeLabel}</span>
                <span>{state.totalTracks} {state.totalTracks === 1 ? 'track' : 'tracks'}</span>
              </p>
              {collection.description && <p className="detail-bio detail-description">{collection.description}</p>}
              <div className="detail-actions">
                <button
                  type="button"
                  className="library-action primary"
                  disabled={!tracks.length}
                  onClick={() => tracks.length && onPlay(tracks[0], tracks, 'album')}
                >
                  <Play size={15} fill="currentColor" /> Play {collection.typeLabel.toLowerCase()}
                </button>
                {collection.url && (
                  <a className="library-action" href={collection.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={14} /> Open on {provider?.name || 'Music'}
                  </a>
                )}
              </div>
            </div>
          </header>

          {state.limited && (
            <p className="library-hint">
              Showing the first {tracks.length} of {state.totalTracks} tracks. Open the full {collection.typeLabel.toLowerCase()} with the link above.
            </p>
          )}

          {tracks.length > 0 ? (
            <div className="track-list">
              {tracks.map((item, index) => (
                <TrackRow
                  key={item.id}
                  item={item}
                  index={index}
                  current={current}
                  onPlay={() => onPlay(item, tracks, 'album')}
                  onFavorite={() => onToggleFavorite(item)}
                  liked={isFavorite(item)}
                  onOpenArtist={onOpenArtist}
                />
              ))}
            </div>
          ) : (
            <p className="library-hint">No playable tracks are listed in this {collection.typeLabel.toLowerCase()}.</p>
          )}
        </>
      )}
    </section>
  )
}

export default memo(AlbumView)
