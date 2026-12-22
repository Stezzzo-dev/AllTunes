// Static discovery content for the Home view.
// Covers are original placeholder artwork stored in /public/art.

export const STARTER_SEARCHES = ['SZA', 'Brent Faiyaz', 'Metro Boomin', 'New music 2026']

export const TRENDING_CHARTS = [
  { id: 'daily', label: 'Daily' },
  { id: 'top', label: 'Top 100' },
]

export const MOODS = [
  {
    id: 'late-night',
    name: 'Late Night',
    desc: 'Smooth R&B and mellow sounds',
    query: 'late night R&B mix',
    tone: 'purple',
    icon: 'moon',
    art: '/art/mood-late-night.jpg',
  },
  {
    id: 'on-repeat',
    name: 'On Repeat',
    desc: 'Tracks worth playing again',
    query: 'popular music hits',
    tone: 'red',
    icon: 'repeat',
    art: '/art/mood-on-repeat.jpg',
  },
  {
    id: 'new-finds',
    name: 'New Finds',
    desc: 'Fresh sounds to discover',
    query: 'new music 2026',
    tone: 'orange',
    icon: 'sparkles',
    art: '/art/mood-new-finds.jpg',
  },
  {
    id: 'focus-mode',
    name: 'Focus Mode',
    desc: 'Beats to lock in with',
    query: 'lofi study beats',
    tone: 'blue',
    icon: 'focus',
    art: '/art/mood-focus.jpg',
  },
]

export const PLAYLISTS = [
  { id: 'late-night-vibes', name: 'Late Night Vibes', count: '12 tracks', query: 'late night R&B', art: '/art/pl-late-night.jpg' },
  { id: 'on-repeat', name: 'On Repeat', count: '48 tracks', query: 'popular music hits', art: '/art/pl-on-repeat.svg' },
  { id: 'chill-mode', name: 'Chill Mode', count: '32 tracks', query: 'chill music mix', art: '/art/pl-chill.svg' },
  { id: 'road-trip', name: 'Road Trip', count: '18 tracks', query: 'road trip music', art: '/art/pl-road-trip.svg' },
]

// Shown in "Recently Played" until the listener plays a track.
// Titles, artists, and covers are original placeholders, not real releases.
export const CURATED_PICKS = [
  { id: 'curated-midnight-bloom', title: 'Midnight Bloom', channel: 'Nova Vale', query: 'late night R&B mix', art: '/art/cover-midnight-bloom.svg' },
  { id: 'curated-static-hearts', title: 'Static Hearts', channel: 'The Ember Club', query: 'indie rock hits', art: '/art/cover-static-hearts.svg' },
  { id: 'curated-red-velvet-sky', title: 'Red Velvet Sky', channel: 'Kairo', query: 'melodic rap mix', art: '/art/cover-red-velvet-sky.svg' },
  { id: 'curated-blue-hour', title: 'Blue Hour', channel: 'Luna Grey', query: 'ambient electronic mix', art: '/art/cover-blue-hour.svg' },
  { id: 'curated-neon-pulse', title: 'Neon Pulse', channel: 'Vexa', query: 'edm dance hits', art: '/art/cover-neon-pulse.svg' },
  { id: 'curated-afterglow', title: 'Afterglow', channel: 'Mira Sol', query: 'feel good pop hits', art: '/art/cover-afterglow.svg' },
]
