// Pure selectors for the listening dashboard. Future features (weekly recaps,
// monthly recaps, daily mixes, achievements) can reuse these functions.

export const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: 'all', label: 'All time' },
]

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function periodLabel(id) {
  return PERIODS.find(period => period.id === id)?.label || 'All time'
}

export function startOfLocalDay(ms) {
  const date = new Date(ms)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

export function periodStart(period, nowMs = Date.now()) {
  if (period === 'today') return startOfLocalDay(nowMs)

  if (period === '7d' || period === '30d') {
    const days = period === '7d' ? 7 : 30
    const date = new Date(startOfLocalDay(nowMs))
    date.setDate(date.getDate() - (days - 1))
    return date.getTime()
  }

  return 0
}

export function formatListeningTime(ms) {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0
  const totalSeconds = Math.round(safe / 1000)
  if (totalSeconds === 0) return safe > 0 ? '<1s' : '0m'
  if (totalSeconds < 60) return `${totalSeconds}s`

  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes < 60) return `${totalMinutes}m`

  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`
}

export function formatTrackTime(ms) {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0
  const totalSeconds = Math.round(safe / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`

  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`

  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours}h ${rest}m` : `${hours}h`
}

export function formatRelativeTime(at, nowMs = Date.now()) {
  const diff = Math.max(0, nowMs - at)
  if (diff < 60000) return 'Just now'

  const minutes = Math.floor(diff / 60000)
  if (minutes < 60) return `${minutes}m ago`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`

  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days}d ago`

  const date = new Date(at)
  return `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`
}

function hourLabel(hour) {
  if (hour === 0) return '12a'
  if (hour < 12) return `${hour}a`
  if (hour === 12) return '12p'
  return `${hour - 12}p`
}

function hourFullLabel(hour) {
  if (hour === 0) return '12 AM'
  if (hour < 12) return `${hour} AM`
  if (hour === 12) return '12 PM'
  return `${hour - 12} PM`
}

function dayKey(ms) {
  const date = new Date(ms)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function monthKey(ms) {
  const date = new Date(ms)
  return `${date.getFullYear()}-${date.getMonth()}`
}

function buildDailyBuckets(plays, period, nowMs) {
  const days = period === '7d' ? 7 : 30
  const start = new Date(periodStart(period, nowMs))
  const buckets = []
  const byKey = new Map()

  for (let index = 0; index < days; index += 1) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index)
    const key = dayKey(date.getTime())
    const bucket = {
      key,
      label: period === '7d' ? WEEKDAYS_SHORT[date.getDay()] : String(date.getDate()),
      fullLabel: `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`,
      showLabel: period === '7d' ? true : (index % 5 === 0 || index === days - 1),
      listenedMs: 0,
      plays: 0,
    }
    buckets.push(bucket)
    byKey.set(key, bucket)
  }

  for (const play of plays) {
    const bucket = byKey.get(dayKey(play.startedAt))
    if (!bucket) continue
    bucket.listenedMs += play.listenedMs
    bucket.plays += 1
  }

  return buckets
}

function buildHourlyBuckets(plays, nowMs) {
  const dayStart = startOfLocalDay(nowMs)
  const buckets = Array.from({ length: 24 }, (_, hour) => ({
    key: `h${hour}`,
    label: hourLabel(hour),
    fullLabel: hourFullLabel(hour),
    showLabel: hour % 6 === 0,
    listenedMs: 0,
    plays: 0,
  }))

  for (const play of plays) {
    if (play.startedAt < dayStart) continue
    const hour = new Date(play.startedAt).getHours()
    const bucket = buckets[hour]
    if (!bucket) continue
    bucket.listenedMs += play.listenedMs
    bucket.plays += 1
  }

  return buckets
}

function buildMonthlyBuckets(plays, nowMs) {
  const nowDate = new Date(nowMs)
  const empty = plays.length === 0
  const earliest = empty ? nowMs : Math.min(...plays.map(play => play.startedAt))
  const earliestDate = new Date(earliest)

  const fullSpan = (nowDate.getFullYear() - earliestDate.getFullYear()) * 12 + (nowDate.getMonth() - earliestDate.getMonth()) + 1
  const span = Math.max(1, Math.min(12, fullSpan || 1))
  const trimmed = fullSpan > 12

  const buckets = []
  for (let offset = span - 1; offset >= 0; offset -= 1) {
    const date = new Date(nowDate.getFullYear(), nowDate.getMonth() - offset, 1)
    const index = buckets.length
    buckets.push({
      key: monthKey(date.getTime()),
      label: MONTHS_SHORT[date.getMonth()],
      fullLabel: `${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`,
      showLabel: index % 2 === 0 || index === span - 1,
      listenedMs: 0,
      plays: 0,
    })
  }

  const byKey = new Map(buckets.map(bucket => [bucket.key, bucket]))
  for (const play of plays) {
    const bucket = byKey.get(monthKey(play.startedAt))
    if (!bucket) continue
    bucket.listenedMs += play.listenedMs
    bucket.plays += 1
  }

  return { buckets, trimmed }
}

function buildActivity(plays, period, nowMs) {
  let buckets
  let title = 'Listening activity'
  let note = ''
  let unit = 'day'
  let trimmed = false

  if (period === 'today') {
    buckets = buildHourlyBuckets(plays, nowMs)
    note = 'By hour · today'
    unit = 'hour'
  } else if (period === '7d' || period === '30d') {
    buckets = buildDailyBuckets(plays, period, nowMs)
    note = period === '7d' ? 'Daily · last 7 days' : 'Daily · last 30 days'
    unit = 'day'
  } else {
    const monthly = buildMonthlyBuckets(plays, nowMs)
    buckets = monthly.buckets
    trimmed = monthly.trimmed
    note = trimmed ? 'Monthly · last 12 months' : 'Monthly · all time'
    unit = 'month'
  }

  const maxMs = buckets.reduce((max, bucket) => Math.max(max, bucket.listenedMs), 0)

  return {
    title,
    note,
    unit,
    trimmed,
    buckets,
    maxMs,
    hasData: buckets.some(bucket => bucket.listenedMs > 0 || bucket.plays > 0),
  }
}

function sortByPlaysThenTime(a, b) {
  if (b.plays !== a.plays) return b.plays - a.plays
  if (b.listenedMs !== a.listenedMs) return b.listenedMs - a.listenedMs
  return String(a.title || a.artist || '').localeCompare(String(b.title || b.artist || ''))
}

export function summarizeListening(data, period = 'all', nowMs = Date.now()) {
  const safe = data && data.version === 1 ? data : null
  const tracks = safe?.tracks || {}
  const playsAll = Array.isArray(safe?.plays) ? safe.plays : []
  const eventsAll = Array.isArray(safe?.events) ? safe.events : []
  const startAt = periodStart(period, nowMs)

  const plays = playsAll.filter(play => play && Number.isFinite(play.startedAt) && play.startedAt >= startAt)

  let listenedMs = 0
  let completed = 0
  const trackIds = new Set()
  const artistNames = new Set()
  const trackMap = new Map()
  const artistMap = new Map()

  for (const play of plays) {
    const meta = tracks[play.trackId] || {
      id: play.trackId,
      title: 'Unknown track',
      artist: 'Unknown artist',
      thumbnail: '',
      providerId: 'youtube',
    }
    const time = Math.max(0, Number.isFinite(play.listenedMs) ? play.listenedMs : 0)
    const artist = meta.artist || 'Unknown artist'

    listenedMs += time
    if (play.completed) completed += 1
    trackIds.add(play.trackId)
    artistNames.add(artist)

    let track = trackMap.get(play.trackId)
    if (!track) {
      track = {
        trackId: play.trackId,
        title: meta.title || 'Unknown track',
        artist,
        thumbnail: meta.thumbnail || '',
        providerId: meta.providerId || 'youtube',
        plays: 0,
        listenedMs: 0,
        lastPlayedAt: 0,
      }
      trackMap.set(play.trackId, track)
    }
    track.plays += 1
    track.listenedMs += time
    track.lastPlayedAt = Math.max(track.lastPlayedAt, play.startedAt)

    let artistEntry = artistMap.get(artist)
    if (!artistEntry) {
      artistEntry = { artist, plays: 0, listenedMs: 0, trackIds: new Set() }
      artistMap.set(artist, artistEntry)
    }
    artistEntry.plays += 1
    artistEntry.listenedMs += time
    artistEntry.trackIds.add(play.trackId)
  }

  const topTracks = Array.from(trackMap.values())
    .sort(sortByPlaysThenTime)
    .slice(0, 5)

  const topArtists = Array.from(artistMap.values())
    .map(entry => ({
      artist: entry.artist,
      plays: entry.plays,
      listenedMs: entry.listenedMs,
      tracks: entry.trackIds.size,
    }))
    .sort(sortByPlaysThenTime)
    .slice(0, 5)

  const activity = buildActivity(plays, period, nowMs)

  const recentActivity = eventsAll
    .filter(event => event && Number.isFinite(event.at) && event.at >= startAt && event.type !== 'track_seeked')
    .sort((a, b) => b.at - a.at)
    .slice(0, 8)
    .map(event => {
      const meta = tracks[event.trackId]
      return {
        id: event.id,
        type: event.type,
        at: event.at,
        playId: event.playId,
        trackId: event.trackId,
        listenedMs: event.listenedMs,
        positionMs: event.positionMs,
        title: meta?.title || 'Unknown track',
        artist: meta?.artist || 'Unknown artist',
        thumbnail: meta?.thumbnail || '',
        providerId: meta?.providerId || 'youtube',
      }
    })

  return {
    period,
    now: nowMs,
    startAt,
    hasHistory: playsAll.length > 0,
    hasPeriodData: plays.length > 0,
    totals: {
      listenedMs,
      plays: plays.length,
      uniqueTracks: trackIds.size,
      uniqueArtists: artistNames.size,
      completed,
    },
    topTracks,
    topArtists,
    activity,
    recentActivity,
    // Genre metadata is not available from the current providers. The dashboard
    // shows an honest note instead of guessing. Add real genres here when a
    // provider supplies them.
    genres: [],
  }
}
