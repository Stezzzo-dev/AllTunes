import { useEffect, useMemo, useState } from 'react'
import {
  BarChart3, Clock3, Music2, Users, Play, Pause, CheckCircle2, SkipForward,
  Square, FastForward, Headphones, Disc3,
} from 'lucide-react'
import {
  PERIODS, periodLabel, summarizeListening, formatListeningTime, formatTrackTime, formatRelativeTime,
} from '../analytics/summary.js'
import { getProvider } from '../providers/index.js'

const EVENT_ICONS = {
  track_started: Play,
  track_paused: Pause,
  track_resumed: Play,
  track_completed: CheckCircle2,
  track_skipped: SkipForward,
  track_stopped: Square,
  track_seeked: FastForward,
}

const EVENT_LABELS = {
  track_started: 'Started',
  track_paused: 'Paused',
  track_resumed: 'Resumed',
  track_completed: 'Completed',
  track_skipped: 'Skipped',
  track_stopped: 'Stopped',
  track_seeked: 'Seeked',
}

const EVENT_CLASSES = {
  track_completed: 'is-complete',
  track_paused: 'is-quiet',
  track_skipped: 'is-quiet',
  track_stopped: 'is-quiet',
  track_seeked: 'is-quiet',
}

const PLAYED_EVENTS = ['track_completed', 'track_skipped', 'track_stopped']

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

function initials(name) {
  const parts = String(name || '')
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)

  if (!parts.length) return '?'
  const first = parts[0][0] || ''
  const second = parts.length > 1 ? parts[1][0] : ''
  return `${first}${second}`.toUpperCase()
}

export default function StatsView({ listening, storageWarning = false, onExplore }) {
  const [period, setPeriod] = useState('all')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [selectedBucketKey, setSelectedBucketKey] = useState(null)

  // Refresh relative times and period boundaries while the page stays open.
  useEffect(() => {
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [listening, period])

  const summary = useMemo(() => summarizeListening(listening, period, nowMs), [listening, period, nowMs])

  const { totals, topTracks, topArtists, activity, recentActivity } = summary
  const label = periodLabel(period)
  const maxArtistPlays = topArtists.reduce((max, artist) => Math.max(max, artist.plays), 0) || 1
  const selectedBucket = activity.buckets.find(bucket => bucket.key === selectedBucketKey) || null
  const chartTrimmed = summary.hasPeriodData && !activity.hasData && activity.trimmed

  return (
    <section className="page-section stats-page" aria-labelledby="stats-title">
      <div className="section-heading page-heading stats-heading">
        <div>
          <p className="eyebrow"><BarChart3 size={14} /> Listening intelligence</p>
          <h1 id="stats-title">Listening Stats<span className="title-period">.</span></h1>
          <p className="muted">A look at your listening habits on this device.</p>
        </div>
      </div>

      {storageWarning && (
        <p className="stats-storage-warning" role="alert">
          Listening history could not be saved on this device. Browser storage may be full or blocked, so new
          listening activity can be lost when this tab closes.
        </p>
      )}

      {!summary.hasHistory ? (
        <div className="stats-empty">
          <div className="stats-empty-icon" aria-hidden="true"><Headphones size={30} /></div>
          <h2>Your listening story starts here</h2>
          <p>Play a song from search or a local file. Your listening time, top songs, and top artists will appear on this page.</p>
          <button type="button" className="primary-btn" onClick={onExplore}>
            <Play size={17} fill="currentColor" /> Find music
          </button>
        </div>
      ) : (
        <>
          <div className="stats-toolbar">
            <div className="stats-filters" role="group" aria-label="Time range">
              {PERIODS.map(option => (
                <button
                  key={option.id}
                  type="button"
                  className={period === option.id ? 'stats-filter active' : 'stats-filter'}
                  aria-pressed={period === option.id}
                  onClick={() => { setPeriod(option.id); setSelectedBucketKey(null) }}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <span className="stats-toolbar-note">Saved on this device</span>
          </div>

          <div className="stats-cards">
            <article className="stat-card">
              <span className="stat-icon" aria-hidden="true"><Clock3 size={18} /></span>
              <span className="stat-label">Total listening time</span>
              <strong className="stat-value">{formatListeningTime(totals.listenedMs)}</strong>
              <span className="stat-sub">{label}</span>
            </article>
            <article className="stat-card">
              <span className="stat-icon" aria-hidden="true"><Play size={18} /></span>
              <span className="stat-label">Tracks played</span>
              <strong className="stat-value">{totals.plays}</strong>
              <span className="stat-sub">Playback sessions started</span>
            </article>
            <article className="stat-card">
              <span className="stat-icon" aria-hidden="true"><Music2 size={18} /></span>
              <span className="stat-label">Unique tracks played</span>
              <strong className="stat-value">{totals.uniqueTracks}</strong>
              <span className="stat-sub">Different songs or files</span>
            </article>
            <article className="stat-card">
              <span className="stat-icon" aria-hidden="true"><Users size={18} /></span>
              <span className="stat-label">Unique artists played</span>
              <strong className="stat-value">{totals.uniqueArtists}</strong>
              <span className="stat-sub">Artists and channels</span>
            </article>
          </div>

          {!summary.hasPeriodData && (
            <p className="stats-period-empty" role="status">
              No plays in this time range yet. Pick another filter to see your listening history.
            </p>
          )}

          <div className="stats-grid">
            <section className="stats-panel stats-panel-activity" aria-labelledby="stats-activity-title">
              <div className="stats-panel-head">
                <div>
                  <p className="eyebrow">Over time</p>
                  <h2 id="stats-activity-title">{activity.title}</h2>
                </div>
                <span className="stats-panel-note">{activity.note}</span>
              </div>

              {activity.hasData ? (
                <div
                  className="activity-chart"
                  role="group"
                  aria-label={`Listening activity for ${label}: ${formatListeningTime(totals.listenedMs)} across ${plural(activity.buckets.length, activity.unit)}.`}
                >
                  <div className="activity-bars">
                    {activity.buckets.map(bucket => {
                      const percent = activity.maxMs > 0 ? (bucket.listenedMs / activity.maxMs) * 100 : 0
                      const height = bucket.listenedMs > 0 ? Math.max(5, Math.round(percent)) : 0
                      const bucketLabel = `${bucket.fullLabel}: ${formatListeningTime(bucket.listenedMs)} · ${plural(bucket.plays, 'play')}`
                      const selected = selectedBucketKey === bucket.key
                      return (
                        <button
                          type="button"
                          className={selected ? 'activity-col is-selected' : 'activity-col'}
                          key={bucket.key}
                          title={bucketLabel}
                          aria-label={bucketLabel}
                          aria-pressed={selected}
                          onClick={() => setSelectedBucketKey(bucket.key)}
                          onFocus={() => setSelectedBucketKey(bucket.key)}
                        >
                          <span
                            className={bucket.listenedMs > 0 ? 'activity-bar' : 'activity-bar is-empty'}
                            style={{ height: `${height}%` }}
                          />
                        </button>
                      )
                    })}
                  </div>
                  <div className="activity-axis" aria-hidden="true">
                    {activity.buckets.map(bucket => (
                      <span className="activity-tick" key={bucket.key}>{bucket.showLabel ? bucket.label : ''}</span>
                    ))}
                  </div>
                  <p className={selectedBucket ? 'activity-readout' : 'activity-readout is-hint'} aria-live="polite">
                    {selectedBucket
                      ? `${selectedBucket.fullLabel} — ${formatListeningTime(selectedBucket.listenedMs)} · ${plural(selectedBucket.plays, 'play')}`
                      : 'Tap or focus a bar to see its time and plays.'}
                  </p>
                </div>
              ) : (
                <p className="stats-empty-line">
                  {chartTrimmed
                    ? 'Your saved plays in this range are older than the 12-month chart window. The totals above still include them.'
                    : 'No listening activity in this period yet. Play a track to see your rhythm here.'}
                </p>
              )}
            </section>

            <section className="stats-panel" aria-labelledby="stats-tracks-title">
              <div className="stats-panel-head">
                <div>
                  <p className="eyebrow">On repeat</p>
                  <h2 id="stats-tracks-title">Most played songs</h2>
                </div>
                <span className="stats-panel-note">{label}</span>
              </div>

              {topTracks.length ? (
                <ol className="stats-track-list">
                  {topTracks.map((track, index) => {
                    const provider = getProvider(track.providerId)
                    const sourceNote = provider?.playbackKind === 'html5'
                      ? (provider.capabilities.externalLink ? ` · ${provider.name}` : ' · Local file')
                      : ''
                    return (
                    <li className="stats-track-row" key={track.trackId}>
                      <span className="stats-rank">{index + 1}</span>
                      <span className="stats-art" aria-hidden="true">
                        {track.thumbnail
                          ? <img src={track.thumbnail} alt="" loading="lazy" />
                          : <Music2 size={18} />}
                      </span>
                      <span className="stats-track-copy">
                        <b title={track.title}>{track.title}</b>
                        <small title={track.artist}>
                          {track.artist}{sourceNote}
                        </small>
                      </span>
                      <span className="stats-track-meta">
                        <b>{plural(track.plays, 'play')}</b>
                        <small>{formatTrackTime(track.listenedMs)}</small>
                      </span>
                    </li>
                    )
                  })}
                </ol>
              ) : (
                <p className="stats-empty-line">No songs played in this period yet.</p>
              )}
            </section>

            <section className="stats-panel" aria-labelledby="stats-artists-title">
              <div className="stats-panel-head">
                <div>
                  <p className="eyebrow">Most heard</p>
                  <h2 id="stats-artists-title">Top artists</h2>
                </div>
                <span className="stats-panel-note">{label}</span>
              </div>

              {topArtists.length ? (
                <ol className="stats-artist-list">
                  {topArtists.map((artist, index) => (
                    <li className="stats-artist-row" key={artist.artist}>
                      <span className="stats-rank">{index + 1}</span>
                      <span className="stats-artist-avatar" aria-hidden="true">{initials(artist.artist)}</span>
                      <span className="stats-artist-copy">
                        <b title={artist.artist}>{artist.artist}</b>
                        <small>{plural(artist.plays, 'play')} · {plural(artist.tracks, 'track')}</small>
                        <span className="stats-meter" aria-hidden="true">
                          <i style={{ width: `${Math.max(6, Math.round((artist.plays / maxArtistPlays) * 100))}%` }} />
                        </span>
                      </span>
                      <span className="stats-artist-time">{formatTrackTime(artist.listenedMs)}</span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="stats-empty-line">No artists in this period yet.</p>
              )}
            </section>

            <section className="stats-panel stats-panel-genres" aria-labelledby="stats-genres-title">
              <div className="stats-genres-row">
                <span className="stats-genres-icon" aria-hidden="true"><Disc3 size={20} /></span>
                <div className="stats-genres-copy">
                  <h2 id="stats-genres-title">Top genres</h2>
                  <p>
                    Genre data is not available yet. AllTunes does not guess genres from song titles or channel names.
                    Top genres will show here when reliable metadata is available.
                  </p>
                </div>
              </div>
            </section>

            <section className="stats-panel stats-panel-recent" aria-labelledby="stats-recent-title">
              <div className="stats-panel-head">
                <div>
                  <p className="eyebrow">Latest</p>
                  <h2 id="stats-recent-title">Recent listening activity</h2>
                </div>
                <span className="stats-panel-note">{recentActivity.length ? `Last ${recentActivity.length}` : label}</span>
              </div>

              {recentActivity.length ? (
                <ul className="stats-recent-list">
                  {recentActivity.map(event => {
                    const Icon = EVENT_ICONS[event.type] || Play
                    const showPlayed = PLAYED_EVENTS.includes(event.type) && event.listenedMs > 0
                    return (
                      <li className="stats-recent-row" key={event.id}>
                        <span className={`stats-event-icon ${EVENT_CLASSES[event.type] || ''}`} aria-hidden="true">
                          <Icon size={14} />
                        </span>
                        <span className="stats-recent-copy">
                          <b title={`${EVENT_LABELS[event.type] || 'Activity'}: ${event.title}`}>
                            {EVENT_LABELS[event.type] || 'Activity'} · {event.title}
                          </b>
                          <small>{event.artist} · {formatRelativeTime(event.at, summary.now)}</small>
                        </span>
                        {showPlayed && (
                          <span className="stats-recent-time">{formatTrackTime(event.listenedMs)} played</span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="stats-empty-line">No listening activity recorded in this period yet.</p>
              )}
            </section>
          </div>

          <p className="stats-footnote">
            Local files and songs use the browser audio events, so paused time and seeks are excluded, and
            completion is confirmed by the audio element's ended event. Video time comes from the embedded player: it
            counts only while the player reports PLAYING, and pause, resume, seeking, and completion follow the player's own
            states. When the player cannot report its state (for example, when the player controls are blocked), video
            time is not counted. Listening history stays in this browser on this device, which keeps the latest
            1,500 plays; the All time chart covers the last 12 months.
          </p>
        </>
      )}
    </section>
  )
}
