import { memo } from 'react'
import { X, MoreVertical, Music2, Pause } from 'lucide-react'
import Artwork from './Artwork.jsx'

function QueuePanel({ items, current, onClose, onSelect, onClear, canClear }) {
  return (
    <aside className="queue-panel" aria-label="Play queue">
      <div className="queue-head">
        <h3>Queue</h3>
        <span className="queue-count">{items.length} {items.length === 1 ? 'track' : 'tracks'}</span>
        {onClear && (
          <button
            type="button"
            className="queue-clear"
            onClick={onClear}
            disabled={!canClear}
            title="Remove all upcoming tracks"
          >
            Clear upcoming
          </button>
        )}
        <button type="button" className="queue-close" onClick={onClose} aria-label="Close queue">
          <X size={19} />
        </button>
      </div>

      {items.length ? (
        <div className="queue-list">
          {items.map((item, index) => {
            const isCurrent = current?.id === item.id
            return (
              <button
                type="button"
                className={isCurrent ? 'queue-item queue-current' : 'queue-item'}
                key={`${item.id}-${index}`}
                onClick={() => onSelect(item)}
                title={`Play ${item.title}`}
              >
                <span className="queue-cover">
                  <Artwork
                    src={item.thumbnail}
                    alt=""
                    fallback={<span className="queue-cover-fallback"><Music2 size={18} /></span>}
                  />
                  {isCurrent && (
                    <span className="queue-playing" aria-hidden="true"><Pause size={11} fill="currentColor" /></span>
                  )}
                </span>
                <span className="queue-copy"><b>{item.title}</b><small>{item.channel}</small></span>
                <MoreVertical size={17} className="queue-menu-icon" aria-hidden="true" />
              </button>
            )
          })}
        </div>
      ) : (
        <p className="muted queue-empty">Your queue is empty. Search for music to add tracks.</p>
      )}
    </aside>
  )
}

export default memo(QueuePanel)
