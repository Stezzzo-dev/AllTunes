import { memo } from 'react'
import { Play, Heart, ExternalLink, X } from 'lucide-react'
import { getTrackProvider } from '../providers/index.js'
import Artwork from './Artwork.jsx'

function formatDuration(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  const total = Math.round(value)
  const minutes = Math.floor(total / 60)
  return `${minutes}:${String(total % 60).padStart(2, '0')}`
}

function TrackRow({ item, index, current, onPlay, onFavorite, liked, onRemove, onOpenArtist }) {
  const isCurrent = current?.id === item.id
  const rowClass = `track-row${isCurrent ? ' is-playing' : ''}${onRemove ? ' has-remove' : ''}`
  const provider = getTrackProvider(item)
  const providerName = provider?.name || 'AllTunes'
  const caps = provider?.capabilities || {}
  const sourceLabel = provider?.shortName || providerName
  const canFavorite = caps.favorite === true && typeof onFavorite === 'function'
  const canOpen = caps.externalLink !== false && Boolean(item.url)
  const openLabel = caps.externalLink ? `Open on ${providerName}` : 'Open audio file'
  const artistLink = typeof onOpenArtist === 'function' && caps.artists === true && Boolean(item.artistId)
  const durationLabel = formatDuration(item.duration)
  const playLabel = `Play ${item.title}`

  return (
    <div className={rowClass}>
      <button type="button" className="row-number" onClick={onPlay} aria-label={playLabel}>
        {isCurrent ? <span className="playing-bars" aria-hidden="true">▮▮</span> : (
          <>
            <span className="index-num">{index + 1}</span>
            <Play className="row-play" size={17} fill="currentColor" />
          </>
        )}
      </button>

      <div className="track-main">
        <button type="button" className="track-cover" onClick={onPlay} aria-label={playLabel} tabIndex={-1}>
          <Artwork
            src={item.thumbnail}
            alt=""
            fallback={<span className="track-art-fallback" aria-hidden="true">♪</span>}
          />
        </button>
        <span className="track-text">
          <button type="button" className="track-title" onClick={onPlay} title={item.title}>{item.title}</button>
          {artistLink ? (
            <button
              type="button"
              className="artist-link"
              onClick={() => onOpenArtist(item)}
              title={`Open ${item.channel || 'artist'}`}
            >
              {item.channel || 'Unknown artist'}
            </button>
          ) : (
            <small title={item.channel}>{item.channel}</small>
          )}
        </span>
      </div>

      <span className="track-source">{sourceLabel}</span>
      <span className="track-duration" aria-label={durationLabel ? `Duration ${durationLabel}` : undefined}>{durationLabel}</span>

      {canFavorite ? (
        <button
          type="button"
          className={liked ? 'row-like liked' : 'row-like'}
          onClick={onFavorite}
          aria-label={liked ? 'Remove favorite' : 'Add favorite'}
          aria-pressed={Boolean(liked)}
        >
          <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
        </button>
      ) : <span className="row-slot" aria-hidden="true" />}

      {canOpen ? (
        <a className="row-open" href={item.url} target="_blank" rel="noreferrer" title={openLabel} aria-label={openLabel}>
          <ExternalLink size={16} />
        </a>
      ) : <span className="row-slot" aria-hidden="true" />}

      {onRemove && (
        <button
          type="button"
          className="row-remove"
          onClick={onRemove}
          aria-label={`Remove ${item.title} from playlist`}
          title="Remove from playlist"
        >
          <X size={16} />
        </button>
      )}
    </div>
  )
}

export default memo(TrackRow)
