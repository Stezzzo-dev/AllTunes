import { memo } from 'react'
import { Search, Play, Moon, Repeat2, Sparkles, Sparkle, ArrowRight, MoreHorizontal, Music2, LoaderCircle } from 'lucide-react'
import { MOODS, PLAYLISTS, TRENDING_CHARTS } from '../data/home.js'
import TrackRow from './TrackRow.jsx'
import Artwork from './Artwork.jsx'

const MOOD_ICONS = { moon: Moon, repeat: Repeat2, sparkles: Sparkles, focus: Sparkle }

function DiscoveryList({ items, current, onPlay, onToggleFavorite, isFavorite, onOpenArtist, source }) {
  return (
    <div className="track-list">
      {items.map((item, index) => (
        <TrackRow
          key={item.id}
          item={item}
          index={index}
          current={current}
          onPlay={() => onPlay(item, items, source)}
          onFavorite={() => onToggleFavorite(item)}
          liked={isFavorite(item)}
          onOpenArtist={onOpenArtist}
        />
      ))}
    </div>
  )
}

function HomeView({
  onSearch,
  onMoreLikeThis,
  onExplore,
  recentCards,
  onRecentPlay,
  recentIsPersonal,
  trending,
  trendingChart,
  onTrendingChart,
  onRetryTrending,
  picked,
  onRetryPicked,
  onPlay,
  onToggleFavorite,
  isFavorite,
  current,
  onOpenArtist,
}) {
  const trendingItems = trending?.items || []
  const pickedItems = picked?.items || []

  return (
    <>
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="eyebrow">Your sound. Your space.</p>
          <h1 id="hero-title">Find your next<br /><span>favorite.</span></h1>
          <p className="hero-description">Discover music. Find your vibe. Repeat.</p>
          <button type="button" className="primary-btn" onClick={onExplore}>
            <Search size={18} />Explore music
          </button>
        </div>
      </section>

      <section className="mobile-playlists" aria-label="Playlists">
        {PLAYLISTS.map(playlist => (
          <button
            type="button"
            className="playlist-pill"
            key={playlist.id}
            onClick={() => onSearch(playlist.query)}
            title={`Search ${playlist.name}`}
          >
            <img src={playlist.art} alt="" loading="lazy" decoding="async" />
            <span><b>{playlist.name}</b><small>{playlist.count}</small></span>
          </button>
        ))}
      </section>

      <section className="section-block" aria-labelledby="mood-title">
        <div className="section-heading compact">
          <h2 id="mood-title">Pick your mood</h2>
          <button type="button" className="text-link" onClick={onExplore}>View all <ArrowRight size={16} /></button>
        </div>
        <div className="mood-grid">
          {MOODS.map(mood => {
            const Icon = MOOD_ICONS[mood.icon] || Sparkles
            return (
              <button
                type="button"
                className={`mood-card ${mood.tone}`}
                key={mood.id}
                onClick={() => onSearch(mood.query)}
                aria-label={`Search ${mood.name}: ${mood.desc}`}
              >
                <img className="mood-bg" src={mood.art} alt="" loading="lazy" decoding="async" />
                <span className="mood-icon" aria-hidden="true"><Icon size={22} /></span>
                <span className="mood-info"><b>{mood.name}</b><span>{mood.desc}</span></span>
                <span className="mood-play" aria-hidden="true"><Play size={15} fill="currentColor" /></span>
              </button>
            )
          })}
        </div>
      </section>

      <section className="section-block" aria-labelledby="trending-title">
        <div className="section-heading compact discovery-head">
          <h2 id="trending-title">Trending on AllTunes</h2>
          <div className="time-chips" role="group" aria-label="Trending chart">
            {TRENDING_CHARTS.map(chart => (
              <button
                key={chart.id}
                type="button"
                className={trendingChart === chart.id ? 'active' : ''}
                aria-pressed={trendingChart === chart.id}
                onClick={() => onTrendingChart(chart.id)}
              >
                {chart.label}
              </button>
            ))}
          </div>
          {trending?.status === 'ready' && trendingItems.length > 0 && (
            <button
              type="button"
              className="text-link"
              onClick={() => onPlay(trendingItems[0], trendingItems, 'trending')}
            >
              Play all <Play size={14} fill="currentColor" />
            </button>
          )}
        </div>

        {trending?.status === 'loading' && (
          <div className="status" role="status">
            <LoaderCircle className="spin" size={18} /> Loading trending tracks…
          </div>
        )}
        {trending?.status === 'error' && (
          <div className="error-box" role="alert">
            <div className="error-main">
              <span>{trending.error || 'Trending tracks are not available right now.'}</span>
              <button type="button" className="error-retry" onClick={onRetryTrending}>Try again</button>
            </div>
          </div>
        )}
        {trending?.status === 'ready' && trendingItems.length > 0 && (
          <DiscoveryList
            items={trendingItems}
            current={current}
            onPlay={onPlay}
            onToggleFavorite={onToggleFavorite}
            isFavorite={isFavorite}
            onOpenArtist={onOpenArtist}
            source="trending"
          />
        )}
        {trending?.status === 'ready' && trendingItems.length === 0 && (
          <p className="library-hint">No trending tracks right now. Try another chart.</p>
        )}
      </section>

      {picked?.seed && (
        <section className="section-block" aria-labelledby="picked-title">
          <div className="section-heading compact discovery-head">
            <h2 id="picked-title">Picked for you</h2>
            <span className="section-note">Based on {picked.seed} in your library</span>
            <button type="button" className="text-link" onClick={() => (onMoreLikeThis ? onMoreLikeThis() : onSearch(picked.seed))}>
              More like this <ArrowRight size={14} />
            </button>
          </div>

          {picked.status === 'loading' && (
            <div className="status" role="status">
              <LoaderCircle className="spin" size={18} /> Finding tracks for you…
            </div>
          )}
          {picked.status === 'error' && (
            <div className="error-box" role="alert">
              <div className="error-main">
                <span>{picked.error || 'Picked tracks are not available right now.'}</span>
                <button type="button" className="error-retry" onClick={onRetryPicked}>Try again</button>
              </div>
            </div>
          )}
          {picked.status === 'ready' && pickedItems.length > 0 && (
            <DiscoveryList
              items={pickedItems}
              current={current}
              onPlay={onPlay}
              onToggleFavorite={onToggleFavorite}
              isFavorite={isFavorite}
              onOpenArtist={onOpenArtist}
              source="recommended"
            />
          )}
          {picked.status === 'ready' && pickedItems.length === 0 && (
            <p className="library-hint">No more tracks found for this artist right now.</p>
          )}
        </section>
      )}

      <section className="section-block discovery-block" aria-labelledby="recent-title">
        <div className="section-heading compact">
          <h2 id="recent-title">Recently Played</h2>
          <span className="section-note">{recentIsPersonal ? 'From this device + fresh picks' : 'Fresh picks to start'}</span>
          <button type="button" className="text-link" onClick={onExplore}>View all <ArrowRight size={16} /></button>
        </div>
        <div className="recent-grid">
          {recentCards.map(card => (
            <button
              type="button"
              className="recent-card"
              key={card.key}
              onClick={() => onRecentPlay(card)}
              title={`Play ${card.title}`}
            >
              <span className="recent-art">
                <Artwork
                  src={card.image}
                  alt=""
                  fallback={<span className="recent-art-fallback" aria-hidden="true"><Music2 size={26} /></span>}
                />
                <span className="recent-play" aria-hidden="true"><Play size={18} fill="currentColor" /></span>
              </span>
              <span className="recent-meta">
                <b title={card.title}>{card.title}</b>
                <span className="recent-sub">
                  <small title={card.channel}>{card.channel}</small>
                  <MoreHorizontal size={15} className="recent-dots" aria-hidden="true" />
                </span>
              </span>
            </button>
          ))}
        </div>
      </section>
    </>
  )
}

export default memo(HomeView)
