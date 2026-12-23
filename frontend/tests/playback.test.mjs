// Regression tests for the playback paths added in Phase 2/3.
// Run with: npm test (inside frontend/). No network, no extra packages.
//
// Covered: playback settings and labels, queue / shuffle / repeat picks used by
// Next and crossfade handoff, LRC parsing, artwork palette and CSS variables,
// local tag parsing, catalog persistence, listening time at higher speeds and
// the crossfade handoff, and the Sound Engine gain fallback.

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  DEFAULT_PLAYBACK,
  PLAYBACK_KEY,
  sanitizePlayback,
  sanitizeSpeed,
  sanitizeCrossfade,
  loadPlaybackSettings,
  savePlaybackSettings,
  speedLabel,
  crossfadeLabel,
  formatSleepRemaining,
  pickNextFromQueue,
  pickRepeatWrap,
  AUTOPLAY_BLOCKED_MESSAGE,
  audioErrorMessage,
  classifyPlayFailure,
  playFailureMessage,
} from '../src/data/playback.js'
import { cleanLyricsText, parseLrc } from '../src/data/lyrics.js'
import { paletteFromPixels, applyDynamicTheme, clearDynamicTheme } from '../src/theme/artwork.js'
import { parseFileName, readLocalMetadata } from '../src/data/localMetadata.js'
import {
  toCatalogTrack, loadFavorites, saveFavorites, FAVORITES_KEY,
  loadPlaylists, savePlaylists, getStoredPlaylistsRaw, savePlaylistsIfUnchanged, PLAYLISTS_KEY,
  createPlaylistBackup, serializePlaylistBackup, parsePlaylistBackup, planPlaylistImport,
  PLAYLIST_BACKUP_FORMAT, PLAYLIST_BACKUP_VERSION, PLAYLIST_BACKUP_LIMITS,
  loadQueueState, saveQueueState, QUEUE_KEY,
  RECENT_KEY, SEARCH_HISTORY_KEY,
} from '../src/data/library.js'
import { createListeningTracker } from '../src/analytics/tracker.js'
import { createEmptyListening } from '../src/analytics/store.js'
import { setAudioElementGain } from '../src/audio/SoundEngine.js'
import { detectIOS, detectStandalone, enablePlaybackAudioSession, isLoopWrapSeek } from '../src/audio/platform.js'
import { createProgressStore } from '../src/audio/progressStore.js'
import { buildMediaMetadata, createMediaSessionController, DEFAULT_ARTWORK_PATH } from '../src/audio/mediaSession.js'
import {
  DEFAULT_SEARCH_PROVIDER,
  PROVIDER_ORDER,
  getProvider,
  resolveSearchProviderId,
  getTrackProvider,
  prepareTrack,
  canProcessTrack,
} from '../src/providers/index.js'
import {
  DEFAULT_TITLE,
  applyDocumentMetadata,
  buildHistoryEntry,
  detailPath,
  libraryIntentFromRoute,
  libraryPath,
  metadataForState,
  parseAppLocation,
  sanitizeDetailStack,
  searchPath,
} from '../src/routing.js'
import {
  canInstallApp,
  initInstallPrompt,
  promptInstallApp,
  resetInstallPromptForTests,
  subscribeInstall,
} from '../src/pwa/install.js'
import {
  UPDATE_CHECK_INTERVAL_MS,
  applyUpdate,
  checkForUpdate,
  dismissUpdate,
  getUpdateState,
  registerServiceWorker,
  resetUpdateManagerForTests,
  setUpdateSafety,
  subscribeUpdate,
} from '../src/pwa/register.js'

function withLocalStorage(run) {
  const store = new Map()
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key),
  }
  try {
    return run(store)
  } finally {
    delete globalThis.localStorage
  }
}

/* ---- Playback settings ---- */

test('playback defaults and sanitize clamp values', () => {
  assert.deepEqual(sanitizePlayback(null), DEFAULT_PLAYBACK)
  assert.equal(sanitizeSpeed(9), 2)
  assert.equal(sanitizeSpeed(0.1), 0.5)
  assert.equal(sanitizeSpeed(1.234), 1.25)
  assert.equal(sanitizeSpeed('bad'), 1)
  assert.equal(sanitizeCrossfade(99), 12)
  assert.equal(sanitizeCrossfade(-3), 0)
  assert.equal(sanitizeCrossfade(4.6), 5)

  const off = sanitizePlayback({ gaplessPreload: false, dynamicTheme: 'yes', sleepFade: 0 })
  assert.equal(off.gaplessPreload, false) // only explicit false turns it off
  assert.equal(off.dynamicTheme, false) // only explicit true turns it on
  assert.equal(off.sleepFade, true) // 0 is not false
  assert.equal(sanitizePlayback({ sleepFade: false }).sleepFade, false)
  assert.equal(sanitizePlayback({ gaplessPreload: 0 }).gaplessPreload, true)
  assert.equal(sanitizePlayback({ dynamicTheme: true }).dynamicTheme, true)
})

test('playback settings save and load, and labels', () => {
  withLocalStorage(store => {
    assert.deepEqual(loadPlaybackSettings(), DEFAULT_PLAYBACK)
    savePlaybackSettings({ speed: 1.5, crossfadeSeconds: 4, gaplessPreload: false, dynamicTheme: true, sleepFade: false })
    assert.ok(store.has(PLAYBACK_KEY))
    assert.deepEqual(loadPlaybackSettings(), { speed: 1.5, crossfadeSeconds: 4, gaplessPreload: false, dynamicTheme: true, sleepFade: false })
    store.set(PLAYBACK_KEY, '{broken')
    assert.deepEqual(loadPlaybackSettings(), DEFAULT_PLAYBACK)
  })
  assert.equal(speedLabel(1), '1×')
  assert.equal(speedLabel(1.5), '1.5×')
  assert.equal(crossfadeLabel(0), 'Off')
  assert.equal(crossfadeLabel(6), '6 s')
  assert.equal(formatSleepRemaining(65000), '1:05')
  assert.equal(formatSleepRemaining(3661000), '1:01:01')
  assert.equal(formatSleepRemaining(-5), '0:00')
})

/* ---- Queue, shuffle and repeat picks ---- */

const q = [
  { id: 'a', title: 'A' },
  { id: 'b', title: 'B' },
  { id: 'c', title: 'C' },
]

test('queue pick without shuffle takes the first track and keeps order', () => {
  const pick = pickNextFromQueue(q)
  assert.equal(pick.track.id, 'a')
  assert.deepEqual(pick.rest.map(t => t.id), ['b', 'c'])
  assert.equal(pickNextFromQueue([]), null)
  // A random function that would pick the last item has no effect without shuffle.
  assert.equal(pickNextFromQueue(q, { random: () => 0.99 }).track.id, 'a')
})

test('queue pick with shuffle uses the random index and removes only the pick', () => {
  assert.equal(pickNextFromQueue(q, { shuffle: true, random: () => 0 }).track.id, 'a')
  assert.equal(pickNextFromQueue(q, { shuffle: true, random: () => 0.5 }).track.id, 'b')
  assert.equal(pickNextFromQueue(q, { shuffle: true, random: () => 0.99 }).track.id, 'c')
  // random() === 1 must not go out of bounds.
  assert.equal(pickNextFromQueue(q, { shuffle: true, random: () => 1 }).track.id, 'c')
  const pick = pickNextFromQueue(q, { shuffle: true, random: () => 0.4 })
  assert.equal(pick.track.id, 'b')
  assert.deepEqual(pick.rest.map(t => t.id), ['a', 'c'])
})

test('queue pick with accept filter skips tracks the crossfade cannot take', () => {
  const mixed = [{ id: 'yt' }, { id: 'aud1' }, { id: 'aud2' }]
  const accept = track => track.id.startsWith('aud')
  // Without shuffle the caller does not pass a filter: the first queued track wins.
  assert.equal(pickNextFromQueue(mixed).track.id, 'yt')
  // With shuffle, crossfade only chooses HTML5 candidates.
  assert.equal(pickNextFromQueue(mixed, { shuffle: true, random: () => 0, accept }).track.id, 'aud1')
  assert.equal(pickNextFromQueue(mixed, { accept }).track.id, 'aud1')
  assert.equal(pickNextFromQueue(mixed, { shuffle: true, random: () => 0.6, accept }).track.id, 'aud2')
  const pick = pickNextFromQueue(mixed, { shuffle: true, random: () => 0, accept })
  assert.deepEqual(pick.rest.map(t => t.id), ['yt', 'aud2'])
  assert.equal(pickNextFromQueue([{ id: 'yt' }], { shuffle: true, accept }), null)
})

test('repeat wrap never picks the current track', () => {
  const current = { id: 'b' }
  const wrap = pickRepeatWrap(q, current.id)
  assert.equal(wrap.track.id, 'a')
  assert.equal(wrap.cycle.length, 3)
  assert.equal(pickRepeatWrap(q, 'b', { shuffle: true, random: () => 0.99 }).track.id, 'c')
  assert.equal(pickRepeatWrap(q, 'b', { shuffle: true, random: () => 0.5 }).track.id, 'c')
  assert.equal(pickRepeatWrap(q, 'b', { shuffle: true, random: () => 0 }).track.id, 'a')
  assert.equal(pickRepeatWrap([current], 'b'), null)
  assert.equal(pickRepeatWrap([], 'b'), null)
})

/* ---- Lyrics parsing ---- */

test('LRC parser keeps timestamped lines, sorts them, and drops metadata', () => {
  const lrc = [
    '[ar:Radiohead]',
    '[ti:Creep]',
    '[00:12.50] When you were here before',
    '[00:20.00][01:10.00] Chorus line',
    '[00:25.123]<00:25.123>Word <00:26.000>tags',
    'plain text without stamp',
    '[01:02.00]',
  ].join('\n')
  assert.deepEqual(parseLrc(lrc), [
    { time: 12.5, text: 'When you were here before' },
    { time: 20, text: 'Chorus line' },
    { time: 25.123, text: 'Word tags' },
    { time: 70, text: 'Chorus line' },
  ])
  assert.deepEqual(parseLrc(''), [])
  assert.deepEqual(parseLrc(null), [])
})

test('lyrics title cleanup strips common video noise', () => {
  assert.equal(cleanLyricsText('Creep (Official Video)'), 'Creep')
  assert.equal(cleanLyricsText('Song [Official Audio]'), 'Song')
  assert.equal(cleanLyricsText('Artist - Song | Official Video'), 'Artist - Song')
  assert.equal(cleanLyricsText('Plain Title'), 'Plain Title')
})

/* ---- Artwork palette and CSS variables ---- */

test('artwork palette picks vivid colors and ignores grey', () => {
  const pixels = []
  for (let i = 0; i < 100; i += 1) pixels.push([230, 30, 60, 255])
  for (let i = 0; i < 40; i += 1) pixels.push([20, 120, 240, 255])
  for (let i = 0; i < 80; i += 1) pixels.push([128, 128, 128, 255])
  const palette = paletteFromPixels(pixels)
  assert.ok(palette)
  assert.match(palette.primary, /^#[0-9a-f]{6}$/)
  assert.match(palette.secondary, /^#[0-9a-f]{6}$/)
  assert.notEqual(palette.primary, palette.secondary)
  assert.equal(paletteFromPixels([[128, 128, 128, 255], [0, 0, 0, 255], [255, 255, 255, 255]]), null)
  assert.equal(paletteFromPixels([]), null)
})

test('dynamic artwork theme sets inline variables and clears them again', () => {
  const set = new Map()
  globalThis.document = {
    documentElement: {
      style: {
        setProperty: (name, value) => set.set(name, value),
        removeProperty: name => set.delete(name),
      },
      dataset: {},
    },
  }
  try {
    const palette = { primary: '#aa3344', secondary: '#2244cc', glow: '255, 60, 90' }
    assert.equal(applyDynamicTheme(palette), true)
    assert.equal(globalThis.document.documentElement.dataset.dynamicTheme, 'on')
    assert.equal(set.get('--accent-primary'), '#aa3344')
    assert.ok(set.has('--glow-rgb'))
    clearDynamicTheme()
    assert.equal(set.size, 0)
    assert.equal(globalThis.document.documentElement.dataset.dynamicTheme, undefined)
  } finally {
    delete globalThis.document
  }
})

/* ---- Local metadata ---- */

function fakeFile(name, buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  return {
    name,
    size: bytes.length,
    type: 'audio/mpeg',
    slice(start = 0, end = bytes.length) {
      const s = Math.max(0, Math.min(bytes.length, start))
      const e = Math.max(s, Math.min(bytes.length, end))
      return { async arrayBuffer() { return bytes.slice(s, e).buffer } }
    },
  }
}

function syncsafe(value) {
  return [(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]
}

function id3Frame(id, body) {
  const head = new Uint8Array(10)
  for (let i = 0; i < 4; i += 1) head[i] = id.charCodeAt(i)
  const size = body.length
  head[4] = (size >>> 24) & 0xff
  head[5] = (size >>> 16) & 0xff
  head[6] = (size >>> 8) & 0xff
  head[7] = size & 0xff
  return [...head, ...body]
}

const textBody = (text, encoding = 3) => [encoding, ...new TextEncoder().encode(text)]

test('file names become artist and title', () => {
  assert.deepEqual(parseFileName('Artist Name - Song Title.mp3'), { title: 'Song Title', artist: 'Artist Name', album: '', trackNumber: 0 })
  assert.deepEqual(parseFileName('03 - Artist - Title.flac'), { title: 'Title', artist: 'Artist', album: '', trackNumber: 3 })
  assert.deepEqual(parseFileName('just_a_song.wav'), { title: 'just a song', artist: '', album: '', trackNumber: 0 })
  assert.deepEqual(parseFileName(''), { title: 'Local audio', artist: '', album: '', trackNumber: 0 })
})

test('ID3v2.3 tags and cover art are read from MP3 headers', async () => {
  const enc = new TextEncoder()
  const apic = [0, ...enc.encode('image/jpeg'), 0, 3, ...enc.encode('front'), 0, 255, 216, 255, 224, 0, 16]
  const frames = [
    ...id3Frame('TIT2', textBody('Test Song')),
    ...id3Frame('TPE1', textBody('Test Artist')),
    ...id3Frame('TALB', textBody('Test Album')),
    ...id3Frame('TRCK', textBody('4/12')),
    ...id3Frame('APIC', apic),
  ]
  const header = [0x49, 0x44, 0x33, 3, 0, 0, ...syncsafe(frames.length)]
  const meta = await readLocalMetadata(fakeFile('whatever.mp3', new Uint8Array([...header, ...frames])))
  assert.equal(meta.title, 'Test Song')
  assert.equal(meta.artist, 'Test Artist')
  assert.equal(meta.album, 'Test Album')
  assert.equal(meta.trackNumber, 4)
  assert.equal(meta.picture.mime, 'image/jpeg')
  assert.deepEqual([...meta.picture.data], [255, 216, 255, 224, 0, 16])
})

test('FLAC Vorbis comments and picture are read', async () => {
  const enc = new TextEncoder()
  const u32be = value => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
  const u32le = value => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
  const streaminfo = new Uint8Array(34)
  const comments = ['TITLE=Flac Song', 'ARTIST=Flac Artist', 'ALBUM=Flac Album', 'TRACKNUMBER=7']
  const vorbisBody = [
    ...u32le(4), ...enc.encode('test'), ...u32le(comments.length),
    ...comments.flatMap(entry => [...u32le(enc.encode(entry).length), ...enc.encode(entry)]),
  ]
  const picData = [9, 8, 7, 6]
  const pictureBody = [
    ...u32be(3), ...u32be(9), ...enc.encode('image/png'), ...u32be(0),
    ...u32be(10), ...u32be(10), ...u32be(24), ...u32be(0), ...u32be(picData.length), ...picData,
  ]
  const block = (type, last, body) => {
    const len = body.length
    return [(last ? 0x80 : 0) | type, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff, ...body]
  }
  const bytes = new Uint8Array([
    ...enc.encode('fLaC'),
    ...block(0, false, streaminfo),
    ...block(4, false, vorbisBody),
    ...block(6, true, pictureBody),
  ])
  const meta = await readLocalMetadata(fakeFile('track.flac', bytes))
  assert.equal(meta.title, 'Flac Song')
  assert.equal(meta.artist, 'Flac Artist')
  assert.equal(meta.album, 'Flac Album')
  assert.equal(meta.trackNumber, 7)
  assert.equal(meta.picture.mime, 'image/png')
  assert.deepEqual([...meta.picture.data], picData)
})

test('ID3v1 and file name fill missing fields', async () => {
  const tail = new Uint8Array(128)
  tail.set(new TextEncoder().encode('TAG'), 0)
  tail.set(new TextEncoder().encode('Old Title'), 3)
  tail.set(new TextEncoder().encode('Old Artist'), 33)
  tail.set(new TextEncoder().encode('Old Album'), 63)
  const plain = new Uint8Array(300)
  plain.set(new Uint8Array([1, 2, 3, 4]), 0)
  plain.set(tail, plain.length - 128)
  const meta = await readLocalMetadata(fakeFile('file.mp3', plain))
  assert.equal(meta.title, 'Old Title')
  assert.equal(meta.artist, 'Old Artist')
  assert.equal(meta.album, 'Old Album')

  const fallback = await readLocalMetadata(fakeFile('Band - Tune.ogg', new Uint8Array([79, 103, 103, 83, 0, 0, 0, 0])))
  assert.equal(fallback.title, 'Tune')
  assert.equal(fallback.artist, 'Band')
})

/* ---- Provider registry and catalog persistence ---- */

test('provider routing and stream URL rebuild', () => {
  assert.equal(getTrackProvider({ id: 'ytmusic-9RfVp-GhKfs' }).id, 'ytmusic')
  assert.equal(getTrackProvider({ id: 'local-1', source: 'local' }).id, 'local')
  assert.equal(getTrackProvider({ id: 'dQw4w9WgXcQ' }).id, 'youtube')
  const rebuilt = prepareTrack({ id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead' })
  assert.equal(rebuilt.audioUrl, 'http://127.0.0.1:5000/api/ytmusic/audio/9RfVp-GhKfs')
  assert.equal(canProcessTrack(rebuilt), true)
  assert.equal(canProcessTrack({ id: 'dQw4w9WgXcQ', title: 'Video' }), false)
  assert.equal(canProcessTrack({ id: 'local-1', source: 'local', audioUrl: 'blob:x' }), true)
})

test('favorites keep new catalog fields and rebuild the stream URL', () => {
  withLocalStorage(store => {
    const saved = toCatalogTrack({
      id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', providerId: 'ytmusic',
      duration: 45.33, artistId: 'UCr_iyUANcn9OX_yy9piYoLw', thumbnail: 'https://x/y.jpg', url: 'https://music.youtube.com/watch?v=9RfVp-GhKfs',
    })
    assert.equal(saved.audioUrl, 'http://127.0.0.1:5000/api/ytmusic/audio/9RfVp-GhKfs')
    assert.equal(saved.duration, 45)
    assert.equal(saved.artistId, 'UCr_iyUANcn9OX_yy9piYoLw')
    // Local files use blob URLs that do not survive a reload.
    assert.equal(toCatalogTrack({ id: 'local-1', title: 'File', source: 'local', audioUrl: 'blob:x' }), null)
    // Saved tracks from the removed Audius provider are dropped.
    assert.equal(toCatalogTrack({ id: 'audius-YZv07', title: 'Lofi', channel: 'sorrydeath', providerId: 'audius' }), null)

    store.set(FAVORITES_KEY, JSON.stringify([
      { id: 'audius-YZv07', title: 'Lofi', channel: 'sorrydeath', duration: 45 },
      { id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', duration: 45, artistId: 'UCr_iyUANcn9OX_yy9piYoLw' },
    ]))
    const favorites = loadFavorites()
    assert.equal(favorites.length, 1)
    assert.equal(favorites[0].id, 'ytmusic-9RfVp-GhKfs')
    assert.ok(favorites[0].audioUrl.endsWith('/api/ytmusic/audio/9RfVp-GhKfs'))
    assert.equal(favorites[0].artistId, 'UCr_iyUANcn9OX_yy9piYoLw')
  })
})

/* ---- Analytics: speed and crossfade handoff ---- */

test('listening time counts wall-clock time at higher playback speed', () => {
  const tracker = createListeningTracker({ data: createEmptyListening() })
  const track = { id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', providerId: 'ytmusic' }
  tracker.startTrack(track, { source: 'queue', providerId: 'ytmusic' })
  tracker.noteLocalProgress({ currentTime: 0.5, duration: 45, paused: false, seeking: false, playbackRate: 2 })
  tracker.noteLocalProgress({ currentTime: 1, duration: 45, paused: false, seeking: false, playbackRate: 2 })
  // 1.0 media seconds at 2x = 0.5 s of listening time.
  assert.equal(tracker.getData().plays[0].listenedMs, 500)
  tracker.noteLocalProgress({ currentTime: 1.5, duration: 45, paused: false, seeking: false })
  assert.equal(tracker.getData().plays[0].listenedMs, 1000)
  // A seek-sized jump is not counted as listening time.
  tracker.noteLocalProgress({ currentTime: 30, duration: 45, paused: false, seeking: false, playbackRate: 1 })
  tracker.complete({ currentTime: 45, duration: 45, seeking: false, playbackRate: 1 })
  const play = tracker.getData().plays[0]
  assert.equal(play.listenedMs, 1000)
  assert.equal(play.completed, true)
  assert.equal(play.endReason, 'completed')
})

test('background playback gaps count listening time without counting seeks', () => {
  let clock = 1000000
  const tracker = createListeningTracker({ data: createEmptyListening(), now: () => clock })
  const track = { id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', providerId: 'ytmusic' }
  tracker.startTrack(track, { source: 'queue', providerId: 'ytmusic' })
  tracker.noteLocalProgress({ currentTime: 1, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 1000)

  // iOS can suspend page scripts for 10 s while native audio keeps playing.
  clock += 10000
  tracker.noteLocalProgress({ currentTime: 11, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 11000)

  // A large forward jump with no matching wall-clock gap is a seek, not listening.
  tracker.noteLocalProgress({ currentTime: 120, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 11000)
  assert.equal(tracker.getData().plays[0].positionMs, 120000)

  // Normal progress after the seek counts again.
  clock += 500
  tracker.noteLocalProgress({ currentTime: 120.5, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 11500)

  // Background progress at 2x counts wall-clock time, not media time.
  clock += 5000
  tracker.noteLocalProgress({ currentTime: 130.5, duration: 240, paused: false, seeking: false, playbackRate: 2 })
  assert.equal(tracker.getData().plays[0].listenedMs, 16500)

  // Seek events reset the wall-clock mark and never add time.
  tracker.beginSeek()
  tracker.endSeek(200)
  clock += 300
  tracker.noteLocalProgress({ currentTime: 201, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 17500)

  // A forward jump that fires timeupdate without a seeking event and only a
  // small wall gap is still rejected.
  clock += 100
  tracker.noteLocalProgress({ currentTime: 230, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 17500)

  // A pause after a background gap credits the elapsed media time first.
  clock += 2000
  tracker.pause({ currentTime: 232, duration: 240, paused: false, seeking: false, playbackRate: 1 })
  assert.equal(tracker.getData().plays[0].listenedMs, 19500)
})

test('crossfade handoff counts the last played slice and starts the next play', () => {
  const tracker = createListeningTracker({ data: createEmptyListening() })
  const outgoing = { id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', providerId: 'ytmusic' }
  const incoming = { id: 'ytmusic-OMVgjD4Amxs', title: 'Next', channel: 'Artist', providerId: 'ytmusic' }
  tracker.startTrack(outgoing, { source: 'queue', providerId: 'ytmusic' })
  tracker.noteLocalProgress({ currentTime: 39.5, duration: 45.33, paused: false, seeking: false, playbackRate: 1 })
  tracker.noteLocalProgress({ currentTime: 40.5, duration: 45.33, paused: false, seeking: false, playbackRate: 1 })
  // The handoff passes the real media position (not the track duration).
  // 40.5 -> 41.2 adds 0.7 s instead of being dropped as a jump.
  tracker.complete({ currentTime: 41.2, duration: 45.33, paused: false, seeking: false, playbackRate: 1 })
  const first = tracker.getData().plays[0]
  assert.equal(first.completed, true)
  assert.equal(first.listenedMs, 1700)
  assert.equal(tracker.hasActive(), false)

  tracker.startTrack(incoming, { source: 'queue', providerId: 'ytmusic' })
  const plays = tracker.getData().plays
  assert.equal(plays.length, 2)
  assert.equal(plays[1].trackId, 'ytmusic-OMVgjD4Amxs')
  assert.equal(plays[1].source, 'queue')
  assert.equal(tracker.getActiveTrackId(), 'ytmusic-OMVgjD4Amxs')
})

/* ---- Sound Engine gain fallback ---- */

test('per-element gain falls back to element volume without Web Audio', () => {
  const element = { volume: 1 }
  setAudioElementGain(element, 0.25)
  assert.equal(element.volume, 0.25)
  setAudioElementGain(element, 5)
  assert.equal(element.volume, 1)
  setAudioElementGain(element, 'bad')
  assert.equal(element.volume, 1)
  setAudioElementGain(null, 0.5) // does not throw
})

/* ---- Music provider ---- */

test('provider order and search resolution make Music the default', () => {
  assert.equal(DEFAULT_SEARCH_PROVIDER, 'ytmusic')
  assert.deepEqual(PROVIDER_ORDER, ['ytmusic', 'youtube', 'local'])
  assert.equal(getProvider('audius'), null)
  assert.equal(resolveSearchProviderId('ytmusic'), 'ytmusic')
  assert.equal(resolveSearchProviderId('youtube'), 'youtube')
  assert.equal(resolveSearchProviderId('local'), 'ytmusic')
  assert.equal(resolveSearchProviderId('unknown'), 'ytmusic')

  const provider = getProvider('ytmusic')
  assert.equal(provider.id, 'ytmusic')
  assert.equal(provider.name, 'Music')
  assert.equal(provider.shortName, 'Music')
  assert.equal(getProvider('youtube').name, 'Videos')
  assert.equal(getProvider('youtube').shortName, 'Video')
  assert.equal(getProvider('local').name, 'Local Files')
  assert.equal(provider.experimental, undefined)
  assert.equal(provider.playbackKind, 'html5')
  assert.equal(provider.capabilities.search, true)
  assert.equal(provider.capabilities.processableAudio, true)
  assert.equal(provider.capabilities.streamingAudio, true)
  assert.equal(provider.capabilities.artists, true)
  assert.equal(provider.capabilities.albums, true)
  assert.equal(provider.capabilities.trending, true)
})

test('Music trending maps backend items', async () => {
  const provider = getProvider('ytmusic')
  const originalFetch = globalThis.fetch
  try {
    const requestedUrls = []
    globalThis.fetch = async url => {
      requestedUrls.push(String(url))
      return {
        ok: true,
        json: async () => ({
          items: [{
            videoId: '9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', duration: 238,
            thumbnail: 'https://i.ytimg.com/vi/9RfVp-GhKfs/hqdefault.jpg?sqp=abc&rs=def',
          }],
        }),
      }
    }
    const items = await provider.trending({ chart: 'top', limit: 4 })
    assert.equal(requestedUrls[0], 'http://127.0.0.1:5000/api/ytmusic/trending?chart=top&limit=4')
    assert.equal(items.length, 1)
    assert.equal(items[0].id, 'ytmusic-9RfVp-GhKfs')
    assert.equal(items[0].audioUrl, 'http://127.0.0.1:5000/api/ytmusic/audio/9RfVp-GhKfs')
    assert.equal(items[0].providerId, 'ytmusic')
    assert.equal(items[0].thumbnail, 'https://i.ytimg.com/vi/9RfVp-GhKfs/mqdefault.jpg?sqp=abc&rs=def')
    await provider.trending({ chart: 'weird', limit: 999 })
    assert.equal(requestedUrls[1], 'http://127.0.0.1:5000/api/ytmusic/trending?chart=daily&limit=20')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Music tracks resolve to the backend audio relay and can be processed', () => {
  const saved = { id: 'ytmusic-9RfVp-GhKfs', title: 'Creep', channel: 'Radiohead', artistId: 'UCr_iyUANcn9OX_yy9piYoLw' }
  assert.equal(getTrackProvider(saved).id, 'ytmusic')

  const prepared = prepareTrack(saved)
  assert.equal(prepared.audioUrl, 'http://127.0.0.1:5000/api/ytmusic/audio/9RfVp-GhKfs')
  assert.equal(canProcessTrack(prepared), true)
  assert.equal(canProcessTrack(saved), true)

  const provider = getProvider('ytmusic')
  assert.equal(provider.resolveAudioUrl({ id: 'ytmusic-abcdefghijk' }), 'http://127.0.0.1:5000/api/ytmusic/audio/abcdefghijk')
  assert.equal(provider.resolveAudioUrl({ id: 'ytmusic-bad id' }), '')
  assert.equal(provider.resolveAudioUrl({ id: 'other-123' }), '')

  // Saved catalog tracks keep the ytmusic owner and rebuild the relay URL.
  const catalog = toCatalogTrack(saved)
  assert.equal(catalog.providerId, 'ytmusic')
  assert.equal(catalog.audioUrl, 'http://127.0.0.1:5000/api/ytmusic/audio/9RfVp-GhKfs')
})

test('Music fallback maps a track to the embedded video player', () => {
  const provider = getProvider('ytmusic')
  const track = {
    id: 'ytmusic-9RfVp-GhKfs',
    title: 'Creep',
    channel: 'Radiohead',
    thumbnail: 'https://example.com/a.jpg',
    url: 'https://music.youtube.com/watch?v=9RfVp-GhKfs',
    providerId: 'ytmusic',
  }
  const embedded = provider.toEmbeddedTrack(track)
  assert.equal(embedded.id, '9RfVp-GhKfs')
  assert.equal(embedded.providerId, 'youtube')
  assert.equal(embedded.title, 'Creep')
  assert.equal(getTrackProvider(embedded).id, 'youtube')
  assert.equal(getTrackProvider(embedded).playbackKind, 'iframe')
  assert.equal(provider.toEmbeddedTrack({ id: 'other-123', title: 'Not YouTube Music' }), null)
  assert.equal(provider.toEmbeddedTrack({ id: 'ytmusic-short', providerId: 'ytmusic' }), null)
})

test('Music stream failure message comes from the backend', async () => {
  const provider = getProvider('ytmusic')
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: false,
      json: async () => ({ error: 'AllTunes could not stream this track: Sign in to confirm you are not a bot.' }),
    })
    const blocked = await provider.describeStreamError({ id: 'ytmusic-9RfVp-GhKfs' })
    assert.match(blocked, /AllTunes could not stream this track/)
    assert.doesNotMatch(blocked, /YouTube/)
    assert.match(blocked, /not a bot/)

    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, mimeType: 'audio/mp4; codecs="mp4a.40.2"' }),
    })
    const resolved = await provider.describeStreamError({ id: 'ytmusic-9RfVp-GhKfs' })
    assert.match(resolved, /an AAC stream/)
    assert.match(resolved, /browser could not play it/)
    assert.match(resolved, /Try the video player instead/)

    let probeCalls = 0
    globalThis.fetch = async (url, options = {}) => {
      probeCalls += 1
      assert.match(String(url), /\/api\/ytmusic\/audio\/9RfVp-GhKfs$/)
      assert.equal(options.headers.Range, 'bytes=0-0')
      return {
        ok: false,
        status: 502,
        json: async () => ({ error: 'The audio server refused the stream (HTTP 403). Try the video player instead.' }),
      }
    }
    const relayBlocked = await provider.describeStreamError({ id: 'ytmusic-9RfVp-GhKfs' })
    assert.match(relayBlocked, /refused the stream \(HTTP 403\)/)
    assert.equal(probeCalls, 1)

    globalThis.fetch = async () => { throw new Error('offline') }
    const offline = await provider.describeStreamError({ id: 'ytmusic-9RfVp-GhKfs' })
    assert.match(offline, /Could not reach the AllTunes backend/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

/* ---- iPhone PWA and background audio ---- */

test('iPhone detection and standalone mode', () => {
  assert.equal(detectIOS(null), false)
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' }), true)
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' }), true)
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 }), true)
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 }), false)
  assert.equal(detectIOS({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }), false)

  assert.equal(detectStandalone(null), false)
  assert.equal(detectStandalone({ matchMedia: query => ({ matches: query === '(display-mode: standalone)' }) }), true)
  assert.equal(detectStandalone({ matchMedia: () => ({ matches: false }), navigator: { standalone: true } }), true)
  assert.equal(detectStandalone({ matchMedia: () => ({ matches: false }), navigator: {} }), false)
  assert.equal(detectStandalone({ matchMedia: () => { throw new Error('no matchMedia') }, navigator: { standalone: false } }), false)
})

test('playback audio session is enabled only when supported', () => {
  let type = 'auto'
  const nav = { audioSession: { get type() { return type }, set type(value) { type = value } } }
  assert.equal(enablePlaybackAudioSession(nav), true)
  assert.equal(type, 'playback')
  assert.equal(enablePlaybackAudioSession(null), false)
  assert.equal(enablePlaybackAudioSession({}), false)
  assert.equal(enablePlaybackAudioSession({ audioSession: { set type(value) { throw new Error('locked') } } }), false)
})

test('iOS loop wrap detection separates track end from manual seeks', () => {
  assert.equal(isLoopWrapSeek({ fromTime: 237.4, toTime: 0.05, duration: 238 }), true)
  assert.equal(isLoopWrapSeek({ fromTime: 2.8, toTime: 0, duration: 3 }), true)
  assert.equal(isLoopWrapSeek({ fromTime: 237.4, toTime: 0.05, duration: 238, manual: true }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 30, toTime: 60, duration: 238 }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 0.5, toTime: 0.05, duration: 238 }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 237.4, toTime: 1.6, duration: 238 }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 120, toTime: 20, duration: 238 }), false)
  assert.equal(isLoopWrapSeek({ fromTime: Number.NaN, toTime: 0, duration: 238 }), false)
  assert.equal(isLoopWrapSeek(), false)

  // Short local files (under 2 s) must also detect the loop wrap.
  for (const total of [0.4, 0.8, 1.2, 1.5, 1.8]) {
    assert.equal(isLoopWrapSeek({ fromTime: total - 0.05, toTime: 0.01, duration: total }), true, `${total}s track wrap`)
  }
  assert.equal(isLoopWrapSeek({ fromTime: 0.95, toTime: 0.01, duration: 1.2, manual: true }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 0.2, toTime: 0.3, duration: 1.2 }), false)
  // A mid-track jump back to the start is not a wrap.
  assert.equal(isLoopWrapSeek({ fromTime: 5, toTime: 0.2, duration: 10 }), false)
  assert.equal(isLoopWrapSeek({ fromTime: 8.6, toTime: 0.1, duration: 10 }), true)
})

test('Media Session metadata uses absolute artwork and icon fallback', () => {
  const track = { title: ' Creep ', channel: 'Radiohead', album: 'Pablo Honey', thumbnail: 'https://i.ytimg.com/vi/9RfVp-GhKfs/hq.jpg' }
  const meta = buildMediaMetadata(track, { name: 'Music' }, { baseUrl: 'http://127.0.0.1:4173/' })
  assert.equal(meta.title, 'Creep')
  assert.equal(meta.artist, 'Radiohead')
  assert.equal(meta.album, 'Pablo Honey')
  assert.deepEqual(meta.artwork, [{ src: 'https://i.ytimg.com/vi/9RfVp-GhKfs/hq.jpg' }])

  const relative = buildMediaMetadata({ title: 'Local', channel: 'Me', thumbnail: '/cover.jpg' }, null, { baseUrl: 'http://127.0.0.1:4173/app/' })
  assert.deepEqual(relative.artwork, [{ src: 'http://127.0.0.1:4173/cover.jpg' }])
  assert.equal(relative.album, 'AllTunes')

  const fallback = buildMediaMetadata({ title: 'Local file', thumbnail: 'blob:http://127.0.0.1:4173/abc' }, { name: 'Local Files' }, { baseUrl: 'http://127.0.0.1:4173/' })
  assert.equal(fallback.artist, 'Local Files')
  assert.deepEqual(fallback.artwork, [{ src: 'http://127.0.0.1:4173/icons/icon-512.png', sizes: '512x512', type: 'image/png' }])
  assert.equal(fallback.artwork[0].src.endsWith(DEFAULT_ARTWORK_PATH), true)

  const empty = buildMediaMetadata(null, { name: 'Music' }, { baseUrl: 'http://127.0.0.1:4173/' })
  assert.equal(empty.title, 'Unknown track')
  assert.equal(empty.artist, 'Music')
  assert.equal(empty.artwork.length, 1)
})

class FakeMediaMetadata {
  constructor(data) { Object.assign(this, data) }
}

function createFakeMediaSession() {
  const handlers = new Map()
  const calls = { positions: [], states: [], metadata: [], registrations: 0 }
  let metadataValue = null
  return {
    handlers,
    calls,
    setActionHandler(action, handler) {
      calls.registrations += 1
      if (typeof handler === 'function') handlers.set(action, handler)
      else handlers.delete(action)
    },
    setPositionState(state) { calls.positions.push(state) },
    set playbackState(value) { calls.states.push(value) },
    get playbackState() { return calls.states[calls.states.length - 1] },
    set metadata(value) { metadataValue = value; calls.metadata.push(value) },
    get metadata() { return metadataValue },
  }
}

test('Media Session controller registers, refreshes, and clears controls', () => {
  const api = createFakeMediaSession()
  const controller = createMediaSessionController({
    mediaSession: api,
    MediaMetadataClass: FakeMediaMetadata,
    baseUrl: 'http://127.0.0.1:4173/',
  })
  assert.equal(controller.supported, true)

  const invoked = []
  controller.setActions({
    play: () => invoked.push('play'),
    pause: () => invoked.push('pause'),
    previousTrack: () => invoked.push('previous'),
    nextTrack: () => invoked.push('next'),
    seekTo: details => invoked.push(`seek:${details.seekTime}`),
  })
  assert.equal(api.handlers.has('play'), true)
  assert.equal(api.handlers.has('pause'), true)
  assert.equal(api.handlers.has('previoustrack'), true)
  assert.equal(api.handlers.has('nexttrack'), true)
  assert.equal(api.handlers.has('seekto'), true)
  // Explicitly cleared so iOS shows previous/next instead of skip buttons.
  assert.equal(api.handlers.has('seekbackward'), false)
  assert.equal(api.handlers.has('seekforward'), false)
  api.handlers.get('play')()
  api.handlers.get('pause')()
  api.handlers.get('previoustrack')()
  api.handlers.get('nexttrack')()
  api.handlers.get('seekto')({ seekTime: 42 })
  assert.deepEqual(invoked, ['play', 'pause', 'previous', 'next', 'seek:42'])

  const beforeRefresh = api.calls.registrations
  controller.refreshActions()
  assert.ok(api.calls.registrations > beforeRefresh)
  assert.equal(api.handlers.has('seekbackward'), false)

  // A broken handler must not break the player.
  controller.setActions({ play: () => { throw new Error('boom') } })
  assert.doesNotThrow(() => api.handlers.get('play')())

  controller.setTrack({ title: 'Creep', channel: 'Radiohead', thumbnail: 'https://example.com/a.jpg' }, { name: 'Music' })
  assert.ok(api.metadata instanceof FakeMediaMetadata)
  assert.equal(api.metadata.title, 'Creep')
  assert.equal(api.metadata.artist, 'Radiohead')
  assert.equal(api.metadata.artwork[0].src, 'https://example.com/a.jpg')

  controller.setPlaybackState('playing')
  controller.setPlaybackState('paused')
  controller.setPlaybackState('not-a-state')
  assert.equal(api.playbackState, 'paused')

  controller.setPosition({ duration: 200, position: 250, playbackRate: 1.5 })
  assert.deepEqual(api.calls.positions.at(-1), { duration: 200, playbackRate: 1.5, position: 200 })
  controller.setPosition({ duration: 200, position: -3, playbackRate: 0 })
  assert.deepEqual(api.calls.positions.at(-1), { duration: 200, playbackRate: 1, position: 0 })
  controller.setPosition({ duration: 0, position: 5 })
  assert.equal(api.calls.positions.at(-1), undefined)
  controller.setPosition({ duration: Number.NaN, position: 5 })
  assert.equal(api.calls.positions.at(-1), undefined)

  controller.clear()
  assert.equal(api.metadata, null)
  assert.equal(api.playbackState, 'none')
  assert.equal(api.calls.positions.at(-1), undefined)

  const unsupported = createMediaSessionController({ mediaSession: null, MediaMetadataClass: null })
  assert.equal(unsupported.supported, false)
  assert.doesNotThrow(() => {
    unsupported.setTrack({ title: 'x' })
    unsupported.setPlaybackState('playing')
    unsupported.setPosition({ duration: 10, position: 1 })
    unsupported.clear()
    unsupported.setActions({ play: () => {} })
    unsupported.refreshActions()
  })
})

test('progress store notifies only subscribers when values change', () => {
  const store = createProgressStore()
  let calls = 0
  const off = store.subscribe(() => { calls += 1 })
  assert.deepEqual(store.getSnapshot(), { current: 0, duration: 0 })
  store.setCurrent(12.5)
  assert.deepEqual(store.getSnapshot(), { current: 12.5, duration: 0 })
  assert.equal(calls, 1)
  store.setCurrent(12.5)
  assert.equal(calls, 1, 'same value does not notify')
  store.setDuration(210)
  assert.deepEqual(store.getSnapshot(), { current: 12.5, duration: 210 })
  assert.equal(calls, 2)
  store.setCurrent(Number.NaN)
  store.setDuration(-5)
  assert.deepEqual(store.getSnapshot(), { current: 12.5, duration: 210 }, 'invalid values keep the last good value')
  assert.equal(calls, 2)
  store.update(old => (Math.abs(old.current - 13) < 0.05 ? old : { ...old, current: 13 }))
  assert.equal(store.getSnapshot().current, 13)
  const before = calls
  store.update(old => old)
  assert.equal(calls, before, 'a no-op updater does not notify')
  // A broken subscriber must not stop other subscribers or throw.
  const offBroken = store.subscribe(() => { throw new Error('boom') })
  let second = 0
  const offSecond = store.subscribe(() => { second += 1 })
  assert.doesNotThrow(() => store.setCurrent(20))
  assert.equal(second, 1)
  off()
  offBroken()
  offSecond()
  assert.equal(store.listenerCount, 0)
  store.reset()
  assert.deepEqual(store.getSnapshot(), { current: 0, duration: 0 })
})

test('playback progress stays out of the root app and secondary views load on demand', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/App.jsx', import.meta.url)), 'utf8')
  const bar = readFileSync(fileURLToPath(new URL('../src/components/PlayerBar.jsx', import.meta.url)), 'utf8')
  const stage = readFileSync(fileURLToPath(new URL('../src/components/PlayerStage.jsx', import.meta.url)), 'utf8')
  const artwork = readFileSync(fileURLToPath(new URL('../src/components/Artwork.jsx', import.meta.url)), 'utf8')
  const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8')

  // Four time updates per second must not re-render the app and its lists.
  assert.match(app, /createProgressStore\(\)/)
  assert.match(app, /progressStore=\{audioProgressRef\.current\}/)
  assert.match(app, /youtubeProgressStore=\{youtubeProgressRef\.current\}/)
  assert.doesNotMatch(app, /setAudioTime|setAudioDuration|setYoutubeProgress/)
  assert.match(bar, /useProgress\(progressStore\)/)
  assert.match(bar, /useProgress\(youtubeProgressStore\)/)
  assert.match(stage, /useProgress\(progressStore\)/)

  // Secondary views are split out of the first bundle and prefetched when idle.
  assert.match(app, /const LibraryView = lazy\(loadLibraryView\)/)
  assert.match(app, /const SettingsPanel = lazy\(loadSettingsPanel\)/)
  assert.match(app, /requestIdleCallback\(load/)
  assert.match(app, /<Suspense fallback=\{<div className="status" role="status">/)
  assert.match(stage, /lazy\(\(\) => import\('\.\/YouTubePlayer\.jsx'\)\)/)
  assert.match(stage, /lazy\(\(\) => import\('\.\/LyricsPanel\.jsx'\)\)/)

  // Stream errors have a retry control and artwork has a graceful fallback.
  assert.match(bar, /aria-label="Retry audio"/)
  assert.match(stage, /Retry audio/)
  assert.match(app, /function retryAudio\(\)/)
  assert.match(app, /armAudioLoadTimer\(\)/)
  assert.match(css, /\.player-retry-btn/)
  assert.match(artwork, /onError=\{\(\) => setFailed\(true\)\}/)
  assert.match(artwork, /if \(!src \|\| failed\) return fallback/)
})

test('native songs keep one audio element and open Now Playing only on demand', () => {
  const stage = readFileSync(fileURLToPath(new URL('../src/components/PlayerStage.jsx', import.meta.url)), 'utf8')
  const app = readFileSync(fileURLToPath(new URL('../src/App.jsx', import.meta.url)), 'utf8')
  const bar = readFileSync(fileURLToPath(new URL('../src/components/PlayerBar.jsx', import.meta.url)), 'utf8')
  const css = readFileSync(fileURLToPath(new URL('../src/styles.css', import.meta.url)), 'utf8')

  // One native audio element stays mounted inside the stage for both desktop
  // and iPhone, and the full view starts closed so no song popup appears.
  assert.equal((stage.match(/<audio\b/g) || []).length, 1)
  assert.match(stage, /nowPlayingOpen \? 'player-stage stage-open' : 'player-stage stage-closed'/)
  assert.match(stage, /loop=\{nativeBackgroundAudio\}/)
  assert.match(stage, /onSeeking=\{onSeeking\}/)
  assert.match(stage, /onTimeUpdate=\{onTimeUpdate\}/)
  assert.match(css, /\.player-stage\.stage-closed \{ display: none; \}/)

  // The PlayerBar is the single playback interface and opens the full view.
  assert.match(app, /const \[nowPlayingOpen, setNowPlayingOpen\] = useState\(false\)/)
  assert.match(app, /nowPlayingOpen=\{nowPlayingOpen\}/)
  assert.match(bar, /className="now-meta now-meta-btn"/)
  assert.match(bar, /aria-label="Play in video player"/)

  // Messages raised inside Now Playing stay above the full view layer.
  assert.match(css, /\.player-toast \{[\s\S]*?z-index: 70;/)
  assert.match(css, /\.player-caption\.player-caption-error \{[\s\S]*?position: absolute;/)
})

test('PWA manifest, icons, and service worker are wired for iPhone', () => {
  const publicDir = fileURLToPath(new URL('../public/', import.meta.url))
  const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8')
  const manifest = JSON.parse(readFileSync(`${publicDir}manifest.webmanifest`, 'utf8'))
  const sw = readFileSync(`${publicDir}sw.js`, 'utf8')

  assert.equal(manifest.name, 'AllTunes')
  assert.equal(manifest.short_name, 'AllTunes')
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/')
  assert.equal(manifest.scope, '/')
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512', '512x512'])
  assert.ok(manifest.icons.some(icon => icon.purpose === 'maskable'))
  for (const icon of manifest.icons) {
    assert.equal(existsSync(`${publicDir}${icon.src.replace(/^\//, '')}`), true, `${icon.src} exists`)
  }

  for (const [name, size] of [
    ['apple-touch-icon.png', 180],
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
  ]) {
    const png = readFileSync(`${publicDir}icons/${name}`)
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name} is a PNG`)
    assert.equal(png.readUInt32BE(16), size, `${name} width`)
    assert.equal(png.readUInt32BE(20), size, `${name} height`)
  }

  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/)
  assert.match(html, /rel="apple-touch-icon" sizes="180x180" href="\/icons\/apple-touch-icon\.png"/)
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /rel="preconnect" href="https:\/\/yt3\.googleusercontent\.com"/)

  assert.match(sw, /CACHE_PREFIX = 'alltunes-shell-'/)
  assert.match(sw, /__ALLTUNES_BUILD_ID__/)
  assert.match(sw, /v3-\$\{BUILD_ID\}/)
  assert.match(sw, /asset-manifest\.json/)
  assert.match(sw, /manifestResponse\.ok/)
  assert.match(sw, /url\.pathname\.startsWith\('\/api\/'\)/)
  assert.match(sw, /request\.headers\.has\('range'\)/)
  assert.match(sw, /request\.destination === 'audio'/)
  assert.match(sw, /request\.destination === 'video'/)
  assert.match(sw, /url\.origin !== self\.location\.origin/)
  assert.match(sw, /precacheBuildAssets/)
  assert.match(sw, /\/assets\//)
  assert.match(sw, /\/art\//)
  assert.match(sw, /handleNavigation\(event\)/)
  assert.doesNotMatch(sw, /event\.waitUntil\(refresh/)
  // A new worker waits for the page to ask it to activate; it never activates
  // during install while an older page may still be open.
  const installBlock = sw.slice(sw.indexOf("addEventListener('install'"), sw.indexOf("addEventListener('activate'"))
  assert.ok(installBlock.length > 0, 'install listener exists')
  assert.doesNotMatch(installBlock, /skipWaiting/, 'install does not activate immediately')
  assert.match(sw, /addEventListener\('message'/)
  assert.match(sw, /data\.type !== 'SKIP_WAITING'/)
  assert.match(sw, /self\.skipWaiting\(\)/)
  assert.match(sw, /key\.startsWith\(CACHE_PREFIX\) && key !== CACHE_NAME/)
  assert.match(sw, /precacheBuildAssets\(\)[\s\S]*?await cache\.addAll/)
  assert.match(sw, /if \(!hadCache\) await caches\.delete\(CACHE_NAME\)/)
  assert.match(sw, /if \(cached\) return cached/)
  assert.match(sw, /cache\.put\('\/index\.html', response\.clone\(\)\)\.catch/)
  assert.doesNotMatch(sw, /cache\.put\('\/index\.html'[\s\S]{0,80}handleNavigation/)
  for (const asset of ['favicon.svg', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']) {
    assert.equal(existsSync(`${publicDir}${asset}`), true, `${asset} exists`)
    assert.match(sw, new RegExp(`'/${asset.replace(/\./g, '\\.')}'`))
  }
})

/* ---- Website routes, metadata, and install prompt ---- */

test('website routes parse and build direct links', () => {
  assert.equal(parseAppLocation('/', '').activeTab, 'Home')
  assert.equal(parseAppLocation('/index.html', '').name, 'home')

  const search = parseAppLocation('/search', '?q=Creep%20Cover&source=youtube')
  assert.equal(search.name, 'search')
  assert.equal(search.activeTab, 'Search')
  assert.equal(search.searchMode, true)
  assert.equal(search.query, 'Creep Cover')
  assert.equal(search.source, 'youtube')
  assert.equal(search.recognized, true)
  assert.equal(parseAppLocation('/search', '?q=x&source=local').source, 'ytmusic')
  assert.equal(parseAppLocation('/search', '?source=unknown').source, 'ytmusic')
  assert.equal(searchPath('Creep', 'youtube'), '/search?q=Creep&source=youtube')
  assert.equal(searchPath('Creep', 'ytmusic'), '/search?q=Creep')
  assert.equal(searchPath('', 'ytmusic'), '/search')
  assert.equal(searchPath('', 'youtube'), '/search?source=youtube')

  const library = parseAppLocation('/library/', '?tab=playlists&playlist=pl-abc&create=1')
  assert.equal(library.name, 'library')
  assert.equal(library.activeTab, 'Library')
  assert.equal(library.tab, 'playlists')
  assert.equal(library.playlistId, 'pl-abc')
  assert.equal(library.create, true)
  assert.deepEqual(libraryIntentFromRoute(library, 7), { tab: 'playlists', playlistId: 'pl-abc', create: true, nonce: 7 })
  assert.equal(libraryPath({ tab: 'playlists', playlistId: 'pl-abc', create: true }), '/library?tab=playlists&playlist=pl-abc&create=1')
  assert.equal(libraryPath({ tab: 'liked' }), '/library')
  assert.equal(libraryIntentFromRoute(parseAppLocation('/', ''), 7), null)

  assert.equal(parseAppLocation('/stats', '').activeTab, 'Stats')

  const artist = parseAppLocation('/artist/UCr_iyUANcn9OX_yy9piYoLw', '?provider=ytmusic&name=Radiohead')
  assert.equal(artist.name, 'artist')
  assert.equal(artist.activeTab, 'Home')
  assert.deepEqual(artist.detailStack, [{ type: 'artist', artistId: 'UCr_iyUANcn9OX_yy9piYoLw', name: 'Radiohead', providerId: 'ytmusic' }])
  assert.equal(detailPath(artist.detailStack[0]), '/artist/UCr_iyUANcn9OX_yy9piYoLw?name=Radiohead')

  const album = parseAppLocation('/album/MPREb_123', '?name=Pablo%20Honey&provider=ytmusic')
  assert.equal(album.name, 'album')
  assert.deepEqual(album.detailStack, [{ type: 'album', playlistId: 'MPREb_123', name: 'Pablo Honey', providerId: 'ytmusic' }])
  assert.equal(detailPath(album.detailStack[0]), '/album/MPREb_123?name=Pablo+Honey')
  assert.equal(detailPath({ type: 'artist', artistId: 'bad id' }), '/')

  assert.equal(parseAppLocation('/unknown/page', '').recognized, false)
  assert.equal(parseAppLocation('/artist/%2e%2e', '').recognized, false)
  assert.equal(parseAppLocation('/artist', '').recognized, false)
  assert.equal(parseAppLocation('/search', '?q=x').recognized, true)

  const stack = sanitizeDetailStack([
    { type: 'artist', artistId: 'UC1', name: '  A  ', providerId: 'made-up' },
    { type: 'album', playlistId: 'MPREb_1', name: 'B', providerId: 'ytmusic' },
    null,
    { type: 'artist', artistId: '../x' },
  ])
  assert.equal(stack.length, 2)
  assert.equal(stack[0].name, 'A')
  assert.equal(stack[0].providerId, 'ytmusic')
  assert.equal(sanitizeDetailStack('bad').length, 0)
})

test('history entries track detail origin without adding duplicates', () => {
  const home = { alltunes: true, detailStack: [], baseTab: null, index: 0 }
  const searchPathName = '/search?q=Creep+Radiohead'
  const artistStack = [{ type: 'artist', artistId: 'UC1', name: 'Radiohead', providerId: 'ytmusic' }]
  const openArtist = buildHistoryEntry({
    existing: home,
    currentPath: searchPathName,
    path: '/artist/UC1?name=Radiohead',
    detailStack: artistStack,
    tab: 'Search',
  })
  assert.equal(openArtist.replace, false)
  assert.deepEqual(openArtist.state, {
    alltunes: true,
    detailStack: artistStack,
    index: 1,
    baseTab: 'Search',
    backPath: searchPathName,
    backIndex: 0,
  })

  // Resolving a missing name replaces the URL but keeps the origin data.
  const resolved = buildHistoryEntry({
    existing: openArtist.state,
    currentPath: '/artist/UC1',
    path: '/artist/UC1?name=Radiohead',
    replace: true,
    detailStack: artistStack,
    tab: 'Search',
  })
  assert.equal(resolved.replace, true)
  assert.equal(resolved.state.index, 1)
  assert.equal(resolved.state.baseTab, 'Search')
  assert.equal(resolved.state.backPath, searchPathName)
  assert.equal(resolved.state.backIndex, 0)

  const albumStack = [...artistStack, { type: 'album', playlistId: 'MPREb_1', name: 'The Bends', providerId: 'ytmusic' }]
  const openAlbum = buildHistoryEntry({
    existing: resolved.state,
    currentPath: '/artist/UC1?name=Radiohead',
    path: '/album/MPREb_1?name=The+Bends',
    detailStack: albumStack,
    tab: 'Search',
  })
  assert.equal(openAlbum.state.index, 2)
  assert.equal(openAlbum.state.baseTab, 'Search')
  assert.equal(openAlbum.state.backPath, '/artist/UC1?name=Radiohead')
  assert.equal(openAlbum.state.backIndex, 1)

  // Same-URL updates replace; navigating to a new tab starts a fresh entry
  // without detail origin fields.
  assert.equal(buildHistoryEntry({ existing: home, currentPath: '/', path: '/', detailStack: [] }).replace, true)
  const stats = buildHistoryEntry({ existing: home, currentPath: '/', path: '/stats', detailStack: [] })
  assert.equal(stats.state.index, 1)
  assert.equal('baseTab' in stats.state, false)
  assert.equal('backPath' in stats.state, false)
})

test('document metadata follows the route and keeps the public origin', () => {
  assert.equal(metadataForState({ activeTab: 'Home' }).title, DEFAULT_TITLE)
  assert.equal(metadataForState({ activeTab: 'Search', searchedQuery: 'Creep' }).title, '“Creep” — Search — AllTunes')
  assert.equal(metadataForState({ activeTab: 'Search' }).title, 'Search music — AllTunes')
  assert.equal(metadataForState({ activeTab: 'Library' }).title, 'Your Library — AllTunes')
  assert.equal(metadataForState({ activeTab: 'Stats' }).title, 'Listening Stats — AllTunes')
  assert.equal(
    metadataForState({ activeTab: 'Home', detailStack: [{ type: 'artist', artistId: 'UC1', name: 'Radiohead' }] }).title,
    'Radiohead — AllTunes',
  )

  const nodes = new Map()
  const makeMeta = () => {
    const attrs = {}
    return {
      attrs,
      setAttribute(key, value) { attrs[key] = value },
      getAttribute(key) { return attrs[key] || null },
    }
  }
  const canonical = makeMeta()
  canonical.setAttribute('href', 'https://tunes.example/')
  const doc = {
    title: '',
    querySelector(selector) {
      if (selector === 'link[rel="canonical"]') return canonical
      const match = /^meta\[(name|property)="([^"]+)"\]$/.exec(selector)
      return match ? (nodes.get(selector) || null) : null
    },
    createElement() { return makeMeta() },
    head: {
      appendChild(node) {
        const attr = node.attrs.name ? 'name' : 'property'
        nodes.set(`meta[${attr}="${node.attrs[attr]}"]`, node)
      },
    },
  }

  const meta = metadataForState({ activeTab: 'Search', searchedQuery: 'Creep' })
  applyDocumentMetadata(meta, doc, { location: { href: 'https://preview.local/search?q=Creep', pathname: '/search' } })
  assert.equal(doc.title, '“Creep” — Search — AllTunes')
  // The canonical origin from the server-rendered page wins over the preview host.
  assert.equal(canonical.getAttribute('href'), 'https://tunes.example/search')
  assert.equal(nodes.get('meta[property="og:url"]').attrs.content, 'https://tunes.example/search')
  assert.equal(nodes.get('meta[property="og:title"]').attrs.content, doc.title)
  assert.equal(nodes.get('meta[name="description"]').attrs.content, meta.description)
  assert.equal(nodes.get('meta[name="twitter:title"]').attrs.content, doc.title)
})

test('Android and desktop install prompt is captured and used once', async () => {
  resetInstallPromptForTests()
  assert.equal(canInstallApp(), false)
  assert.equal(await promptInstallApp(), 'unavailable')

  const listeners = new Map()
  const win = { addEventListener(type, handler) { listeners.set(type, handler) } }
  assert.equal(initInstallPrompt(win), true)
  assert.equal(initInstallPrompt(win), false)

  let changes = 0
  const unsubscribe = subscribeInstall(() => { changes += 1 })
  let prevented = false
  let prompted = 0
  const event = {
    preventDefault() { prevented = true },
    prompt() { prompted += 1 },
    userChoice: Promise.resolve({ outcome: 'accepted' }),
  }
  listeners.get('beforeinstallprompt')(event)
  assert.equal(prevented, true)
  assert.equal(canInstallApp(), true)
  assert.equal(changes, 1)

  assert.equal(await promptInstallApp(), 'accepted')
  assert.equal(prompted, 1)
  assert.equal(canInstallApp(), false)
  assert.equal(changes, 2)
  assert.equal(await promptInstallApp(), 'unavailable')

  listeners.get('appinstalled')()
  unsubscribe()
  resetInstallPromptForTests()
})

test('website metadata, social preview, and production hosting are wired', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const html = readFileSync(`${root}frontend/index.html`, 'utf8')
  const main = readFileSync(`${root}frontend/src/main.jsx`, 'utf8')
  const app = readFileSync(`${root}frontend/src/App.jsx`, 'utf8')
  const server = readFileSync(`${root}backend/app.py`, 'utf8')
  const dockerfile = readFileSync(`${root}Dockerfile`, 'utf8')
  const envExample = readFileSync(`${root}backend/.env.example`, 'utf8')

  for (const snippet of [
    'rel="canonical" href="__PAGE_URL__"',
    'content="__PAGE_DESCRIPTION__"',
    'property="og:type" content="website"',
    'property="og:title" content="__PAGE_TITLE__"',
    'property="og:url" content="__PAGE_URL__"',
    'property="og:image" content="__SITE_URL__/og-image.png"',
    'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:title" content="__PAGE_TITLE__"',
    'name="twitter:image" content="__SITE_URL__/og-image.png"',
    '<title>__PAGE_TITLE__</title>',
    'application/ld+json',
  ]) {
    assert.ok(html.includes(snippet), `index.html has ${snippet}`)
  }

  const og = readFileSync(`${root}frontend/public/og-image.png`)
  assert.equal(og.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(og.readUInt32BE(16), 1200)
  assert.equal(og.readUInt32BE(20), 630)

  for (const snippet of [
    'parseAppLocation(window.location.pathname, window.location.search)',
    "window.addEventListener('popstate', handlePopState)",
    'window.history.pushState(state, \'\', path)',
    'applyDocumentMetadata(metadataForState({ activeTab, detailStack, searchedQuery }))',
    'showInstallAction={installReady && !standalone}',
  ]) {
    assert.ok(app.includes(snippet), `App.jsx has ${snippet}`)
  }
  assert.ok(main.includes('initInstallPrompt()'))

  for (const snippet of [
    'app.wsgi_app = ProxyFix',
    'send_file(',
    'Service-Worker-Allowed',
    '.replace("__SITE_URL__"',
    '.replace("__PAGE_URL__"',
    '.replace("__PAGE_TITLE__"',
    '.replace("__PAGE_DESCRIPTION__"',
    'def _spa_page_metadata(',
    'RENDER_EXTERNAL_URL',
    'application/manifest+json',
    'def serve_frontend(',
    '_player_auth_headers(',
    '_TimeoutSession(',
    'class _ResponseCache',
    'requests_session=session',
  ]) {
    assert.ok(server.includes(snippet), `backend/app.py has ${snippet}`)
  }
  assert.ok(dockerfile.includes('npm run build'))
  assert.ok(dockerfile.includes('gunicorn'))
  assert.ok(existsSync(`${root}render.yaml`))
  assert.ok(existsSync(`${root}.dockerignore`))
  assert.ok(existsSync(`${root}DEPLOYMENT.md`))
  assert.equal(envExample.startsWith('[TEMPLATE]'), false)
})

test('production build keeps __PAGE_URL__ for Flask deep-link metadata', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const outDir = `${root}frontend/.test-build-meta`
  rmSync(outDir, { recursive: true, force: true })
  try {
    const build = spawnSync(process.execPath, [
      `${root}frontend/node_modules/vite/bin/vite.js`,
      'build',
      '--outDir', outDir,
      '--emptyOutDir',
    ], {
      cwd: `${root}frontend`,
      env: { ...process.env, SITE_URL: 'https://tunes.example' },
      encoding: 'utf8',
    })
    assert.equal(build.status, 0, build.stderr || build.stdout)
    const built = readFileSync(`${outDir}/index.html`, 'utf8')
    const builtSw = readFileSync(`${outDir}/sw.js`, 'utf8')
    const manifestText = readFileSync(`${outDir}/asset-manifest.json`, 'utf8')
    const buildId = createHash('sha256').update(manifestText).update(built).digest('hex').slice(0, 12)
    assert.ok(built.includes('https://tunes.example/og-image.png'), 'build fills the social image origin')
    const builtCssPath = built.match(/href="(\/assets\/index-[^"]+\.css)"/)?.[1]
    assert.ok(builtCssPath, 'build links the hashed stylesheet')
    const builtCss = readFileSync(`${outDir}${builtCssPath}`, 'utf8')
    assert.match(builtCss, /dm-sans-latin-var-[^)'"]+\.woff2/, 'stylesheet references the hashed DM Sans font')
    assert.match(builtCss, /space-grotesk-latin-var-[^)'"]+\.woff2/, 'stylesheet references the hashed Space Grotesk font')
    assert.equal(built.includes('fonts.googleapis.com'), false, 'build has no render-blocking Google Fonts CSS import')
    assert.ok(builtSw.includes(`const BUILD_ID = '${buildId}'`), 'service worker embeds the asset manifest build id')
    assert.match(builtSw, /v3-\$\{BUILD_ID\}/, 'service worker cache name includes the build id')
    assert.equal(builtSw.includes('__ALLTUNES_BUILD_ID__'), false, 'build replaces the service worker build id placeholder')
    assert.ok(built.includes('<link rel="canonical" href="__PAGE_URL__" />'), 'canonical URL stays for Flask')
    assert.ok(built.includes('<meta property="og:url" content="__PAGE_URL__" />'), 'og:url stays for Flask')
    assert.ok(built.includes('"url": "__PAGE_URL__"'), 'JSON-LD URL stays for Flask')
    assert.equal(built.includes('href="https://tunes.example/"'), false, 'deep links are not frozen to the root URL')
    // The build lists every hashed asset (including lazy chunks) so the service
    // worker can cache them for offline use.
    const manifest = JSON.parse(readFileSync(`${outDir}/asset-manifest.json`, 'utf8'))
    assert.ok(Array.isArray(manifest) && manifest.length >= 2, 'asset manifest lists build files')
    for (const file of manifest) {
      assert.match(file, /^assets\//)
      assert.equal(existsSync(`${outDir}/${file}`), true, `${file} exists in the build`)
    }
    assert.ok(manifest.some(file => file.startsWith('assets/LibraryView-')), 'lazy LibraryView chunk is listed')
    assert.ok(manifest.some(file => file.startsWith('assets/YouTubePlayer-')), 'lazy YouTubePlayer chunk is listed')
    assert.ok(manifest.some(file => file.startsWith('assets/dm-sans-latin-var-') && file.endsWith('.woff2')), 'self-hosted DM Sans is listed')
    assert.ok(manifest.some(file => file.startsWith('assets/space-grotesk-latin-var-') && file.endsWith('.woff2')), 'self-hosted Space Grotesk is listed')
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
})

/* ---- Phase 7: playlist protection and automatic update lifecycle ---- */

test('playlist storage keeps the existing key and data across reloads', () => {
  withLocalStorage(store => {
    const original = [
      {
        id: 'pl-1', name: 'Road Trip', createdAt: 1700000000000, tracks: [
          { id: 'yt-a', title: 'Song A', channel: 'Artist A', providerId: 'youtube', url: 'https://www.youtube.com/watch?v=yt-a' },
          { id: 'yt-b', title: 'Song B', channel: 'Artist B', providerId: 'youtube', thumbnail: 'https://i.ytimg.com/vi/yt-b/hq.jpg' },
        ],
      },
      { id: 'pl-2', name: 'Empty', createdAt: 1700000000001, tracks: [] },
    ]
    const favoriteRaw = JSON.stringify([{ id: 'yt-fav', title: 'Favorite', providerId: 'youtube' }])
    const queueRaw = JSON.stringify({
      current: { id: 'yt-a', title: 'Song A', providerId: 'youtube' },
      queue: [{ id: 'yt-b', title: 'Song B', providerId: 'youtube' }],
      cycle: [],
    })
    store.set(FAVORITES_KEY, favoriteRaw)
    store.set(RECENT_KEY, JSON.stringify([{ id: 'yt-recent', title: 'Recent', providerId: 'youtube' }]))
    store.set(QUEUE_KEY, queueRaw)
    store.set(SEARCH_HISTORY_KEY, JSON.stringify(['radiohead']))
    store.set(PLAYLISTS_KEY, JSON.stringify(original))

    const loaded = loadPlaylists()
    assert.equal(loaded.length, 2)
    assert.equal(loaded[0].id, 'pl-1')
    assert.equal(loaded[0].name, 'Road Trip')
    assert.equal(loaded[0].createdAt, 1700000000000)
    assert.deepEqual(loaded[0].tracks.map(track => track.id), ['yt-a', 'yt-b'])
    assert.equal(loaded[0].tracks[0].title, 'Song A')

    // Reading is side-effect free: loading a new build before an edit leaves
    // the stored playlist JSON exactly as the previous build saved it.
    assert.equal(store.get(PLAYLISTS_KEY), JSON.stringify(original))

    savePlaylists(loaded)
    const afterDeploy = loadPlaylists()
    assert.deepEqual(
      afterDeploy.map(playlist => ({
        id: playlist.id,
        name: playlist.name,
        createdAt: playlist.createdAt,
        tracks: playlist.tracks.map(track => track.id),
      })),
      [
        { id: 'pl-1', name: 'Road Trip', createdAt: 1700000000000, tracks: ['yt-a', 'yt-b'] },
        { id: 'pl-2', name: 'Empty', createdAt: 1700000000001, tracks: [] },
      ],
    )
    // Saving playlists does not touch favorites, queue, recent, or history.
    assert.equal(store.get(FAVORITES_KEY), favoriteRaw)
    assert.equal(store.get(QUEUE_KEY), queueRaw)
    assert.equal(store.get(RECENT_KEY), JSON.stringify([{ id: 'yt-recent', title: 'Recent', providerId: 'youtube' }]))
    assert.equal(store.get(SEARCH_HISTORY_KEY), JSON.stringify(['radiohead']))
    assert.equal(loadFavorites()[0].id, 'yt-fav')
    assert.equal(loadQueueState().current.id, 'yt-a')
  })
})

test('playlist migration keeps valid tracks and the existing key only', () => withLocalStorage(store => {
  store.set(PLAYLISTS_KEY, JSON.stringify([
    {
      id: 'legacy', name: '  Old   Mix  ', createdAt: 1690000000000, tracks: [
        { id: 'audius-1', title: 'Removed provider song', providerId: 'audius' },
        { id: 'yt-ok', title: 'Still Here', providerId: 'youtube' },
        { id: 'yt-ok', title: 'Duplicate' },
      ],
    },
  ]))
  const loaded = loadPlaylists()
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].name, 'Old Mix')
  assert.deepEqual(loaded[0].tracks.map(track => track.id), ['yt-ok'])
  // The existing key is the only playlist storage; no backup or extra keys.
  assert.deepEqual([...store.keys()], [PLAYLISTS_KEY])
}))

test('App saves playlists on edits, not on mount, and protects other local stores', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/App.jsx', import.meta.url)), 'utf8')
  assert.doesNotMatch(app, /useEffect\(\(\) => savePlaylists\(playlists\)/)
  assert.match(app, /function usePersistOnChange/)
  assert.match(app, /usePersistOnChange\(saveFavorites, favorites\)/)
  assert.match(app, /usePersistOnChange\(saveRecent, recent\)/)
  assert.match(app, /usePersistOnChange\(saveSearchHistory, searchHistory\)/)
  assert.match(app, /usePersistOnChange\(state => saveQueueState/)
  assert.match(app, /addEventListener\('storage', handleStorage\)/)
  assert.match(app, /function commitPlaylists\(next\) \{[\s\S]*?const result = savePlaylistsIfUnchanged\(next, playlistsRawRef\.current\)[\s\S]*?if \(result\.status !== 'saved'\)[\s\S]*?return \{ ok: false, reason: 'failed' \}[\s\S]*?playlistsRawRef\.current = result\.raw[\s\S]*?playlistsRef\.current = next[\s\S]*?setPlaylists\(next\)[\s\S]*?return \{ ok: true, reason: '' \}/)
  assert.match(app, /serializePlaylistBackup\(playlistsRef\.current\)/)
  assert.match(app, /planPlaylistImport\(playlistsRef\.current, imported, mode\)/)
  assert.match(app, /function createPlaylist[\s\S]*?if \(!commitPlaylists\(next\)\.ok\) return null/)
  assert.match(app, /function renamePlaylist[\s\S]*?return commitPlaylists\(next\)\.ok/)
  assert.match(app, /function deletePlaylist[\s\S]*?return commitPlaylists\(next\)\.ok/)
  assert.match(app, /function addTrackToPlaylist[\s\S]*?return commitPlaylists\(next\)\.ok/)
  assert.match(app, /function removeTrackFromPlaylist[\s\S]*?return commitPlaylists\(next\)\.ok/)
  assert.match(app, /function importPlaylists[\s\S]*?const saved = commitPlaylists\(plan\.playlists\)[\s\S]*?if \(!saved\.ok\)/)
  assert.match(app, /onExportPlaylists=\{actions\.exportPlaylists\}/)
  assert.match(app, /onImportPlaylists=\{actions\.importPlaylists\}/)
  assert.match(app, /subscribeUpdate\(setAppUpdate\)/)
  assert.match(app, /setUpdateSafety\(\{[\s\S]*?playbackActive:[\s\S]*?localFilesActive:/)
  assert.match(app, /className="update-banner"/)
  assert.match(app, /Update now/)
  assert.match(app, />Later</)
})

function makeEventTarget() {
  const handlers = new Map()
  return {
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, new Set())
      handlers.get(type).add(handler)
    },
    removeEventListener(type, handler) {
      handlers.get(type)?.delete(handler)
    },
    emit(type, event = {}) {
      for (const handler of [...(handlers.get(type) || [])]) handler(event)
    },
  }
}

function makeFakeWorker() {
  return Object.assign(makeEventTarget(), {
    state: 'installing',
    messages: [],
    postMessage(message) { this.messages.push(message) },
  })
}

async function flushUpdateTasks() {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function createUpdateHarness({ controlled = false, hidden = false } = {}) {
  resetUpdateManagerForTests()
  const reg = makeEventTarget()
  Object.assign(reg, {
    installing: null,
    waiting: null,
    updateCalls: 0,
    update() {
      this.updateCalls += 1
      return Promise.resolve()
    },
  })
  const sw = makeEventTarget()
  Object.assign(sw, { controller: controlled ? {} : null, register: async () => reg })
  const nav = { onLine: true, serviceWorker: sw }
  const doc = makeEventTarget()
  Object.assign(doc, { readyState: 'complete', visibilityState: hidden ? 'hidden' : 'visible' })
  const winEvents = makeEventTarget()
  const h = {
    reg, sw, nav, doc, winEvents,
    reloads: 0, applyTimers: [], intervalMs: null, intervalCb: null, intervalCleared: 0,
    win: null,
  }
  h.win = Object.assign({}, winEvents, {
    document: doc,
    location: { reload() { h.reloads += 1 } },
    setInterval(fn, ms) { h.intervalMs = ms; h.intervalCb = fn; return 1 },
    clearInterval() { h.intervalCleared += 1 },
    setTimeout(fn) { h.applyTimers.push(fn); return h.applyTimers.length },
    clearTimeout() {},
  })
  h.start = async () => {
    assert.equal(registerServiceWorker({ nav, win: h.win }), true)
    await flushUpdateTasks()
  }
  h.installFirstWorker = () => {
    const worker = makeFakeWorker()
    reg.installing = worker
    reg.emit('updatefound')
    worker.state = 'installed'
    reg.installing = null
    reg.waiting = null
    worker.emit('statechange')
    sw.controller = {}
    sw.emit('controllerchange')
    return worker
  }
  h.installWaitingWorker = () => {
    const worker = makeFakeWorker()
    reg.installing = worker
    reg.emit('updatefound')
    reg.waiting = worker
    reg.installing = null
    worker.state = 'installed'
    worker.emit('statechange')
    return worker
  }
  h.controllerChanges = () => {
    sw.controller = {}
    sw.emit('controllerchange')
  }
  return h
}

test('update manager waits for activation and never reloads a visible idle page', async () => {
  try {
    const h = createUpdateHarness()
    await h.start()
    assert.ok(h.reg.updateCalls >= 1, 'registration checks for an update once')
    h.installFirstWorker()
    assert.equal(getUpdateState().ready, false, 'the first install claims quietly')
    assert.equal(h.reloads, 0)

    const states = []
    const unsubscribe = subscribeUpdate(state => states.push(state))
    const waiting = h.installWaitingWorker()
    assert.deepEqual(getUpdateState(), {
      ready: true, waiting: true, reloadNeeded: false, applying: false, dismissed: false, blockedReason: '',
    })
    assert.equal(waiting.messages.length, 0, 'a waiting worker is not activated on its own')
    assert.equal(h.reloads, 0)
    assert.ok(states.some(state => state.ready === true))
    unsubscribe()
  } finally {
    resetUpdateManagerForTests()
  }
})

test('playback blocks activation; a manual update activates once and reloads once', async () => {
  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    const waiting = h.installWaitingWorker()
    setUpdateSafety({ playbackActive: true })
    assert.equal(getUpdateState().blockedReason, 'playback')
    assert.equal(applyUpdate(), false)
    assert.equal(waiting.messages.length, 0)
    h.doc.emit('visibilitychange')
    await flushUpdateTasks()
    assert.equal(waiting.messages.length, 0, 'hidden pages still wait while playback is active')

    setUpdateSafety({ playbackActive: false })
    assert.equal(getUpdateState().blockedReason, '')
    assert.equal(waiting.messages.length, 0, 'a visible idle page waits for the user')
    assert.equal(applyUpdate(), true)
    assert.deepEqual(waiting.messages[0], { type: 'SKIP_WAITING' })
    assert.equal(getUpdateState().applying, true)
    h.controllerChanges()
    assert.equal(getUpdateState().waiting, false)
    assert.equal(getUpdateState().reloadNeeded, true)
    assert.equal(getUpdateState().applying, false)
    assert.equal(h.reloads, 1, 'the new controller reloads the page once')
  } finally {
    resetUpdateManagerForTests()
  }
})

test('Local Files block a hidden update until the session ends', async () => {
  try {
    const h = createUpdateHarness({ controlled: true, hidden: true })
    await h.start()
    setUpdateSafety({ localFilesActive: true })
    const waiting = h.installWaitingWorker()
    assert.equal(getUpdateState().blockedReason, 'local-files')
    assert.equal(waiting.messages.length, 0)
    h.doc.emit('visibilitychange')
    await flushUpdateTasks()
    assert.equal(waiting.messages.length, 0)

    setUpdateSafety({ localFilesActive: false })
    assert.equal(waiting.messages.length, 1, 'a hidden idle page activates automatically')
    assert.equal(waiting.messages[0].type, 'SKIP_WAITING')
    h.controllerChanges()
    assert.equal(h.reloads, 1)
  } finally {
    resetUpdateManagerForTests()
  }
})

test('hidden idle pages activate automatically and defer the reload if playback starts', async () => {
  try {
    const h = createUpdateHarness({ controlled: true, hidden: true })
    await h.start()
    const waiting = h.installWaitingWorker()
    assert.equal(waiting.messages.length, 1)
    assert.equal(waiting.messages[0].type, 'SKIP_WAITING')
    assert.equal(getUpdateState().applying, true)
    h.doc.emit('visibilitychange')
    await flushUpdateTasks()
    assert.equal(waiting.messages.length, 1, 'activation is not requested twice')

    setUpdateSafety({ playbackActive: true })
    h.controllerChanges()
    assert.equal(h.reloads, 0, 'controller change must not reload during playback')
    assert.equal(getUpdateState().reloadNeeded, true)
    assert.equal(getUpdateState().waiting, false)
    assert.equal(getUpdateState().blockedReason, 'playback')

    setUpdateSafety({ playbackActive: false })
    assert.equal(h.reloads, 1, 'the requested reload happens when playback stops')
  } finally {
    resetUpdateManagerForTests()
  }
})

test('a controller change from another tab asks for a reload instead of interrupting', async () => {
  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    h.installWaitingWorker()
    setUpdateSafety({ playbackActive: true })
    h.controllerChanges()
    assert.equal(h.reloads, 0)
    assert.equal(getUpdateState().reloadNeeded, true)
    assert.equal(getUpdateState().waiting, false)
    assert.equal(getUpdateState().blockedReason, 'playback')
    assert.equal(applyUpdate(), false)

    setUpdateSafety({ playbackActive: false })
    assert.equal(h.reloads, 0, 'a visible page offers Reload instead of reloading')
    assert.equal(getUpdateState().blockedReason, '')
    const label = getUpdateState().reloadNeeded ? 'Reload' : 'Update now'
    assert.equal(label, 'Reload')
    assert.equal(applyUpdate(), true)
    assert.equal(h.reloads, 1)
  } finally {
    resetUpdateManagerForTests()
  }
})

test('Later suppresses the notice for that worker and a newer worker resets it', async () => {
  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    const first = h.installWaitingWorker()
    dismissUpdate()
    assert.equal(getUpdateState().dismissed, true)
    assert.equal(getUpdateState().ready, true)
    await checkForUpdate()
    await flushUpdateTasks()
    assert.equal(getUpdateState().dismissed, true, 'later checks do not prompt again')

    first.state = 'redundant'
    first.emit('statechange')
    assert.equal(getUpdateState().ready, false)
    h.reg.waiting = null
    h.installWaitingWorker()
    assert.equal(getUpdateState().ready, true)
    assert.equal(getUpdateState().dismissed, false, 'a newer worker shows a fresh notice')
  } finally {
    resetUpdateManagerForTests()
  }

  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    h.installWaitingWorker()
    dismissUpdate()
    assert.equal(getUpdateState().dismissed, true)
    h.controllerChanges()
    assert.equal(getUpdateState().reloadNeeded, true)
    assert.equal(getUpdateState().dismissed, false, 'a forced controller change asks for reload again')
    assert.equal(h.reloads, 0)
  } finally {
    resetUpdateManagerForTests()
  }
})

test('update checks run on interval, visibility, online, and survive failures', async () => {
  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    assert.equal(UPDATE_CHECK_INTERVAL_MS, 60000)
    assert.equal(h.intervalMs, 60000)
    const initial = h.reg.updateCalls
    assert.ok(initial >= 1)
    h.intervalCb()
    await flushUpdateTasks()
    assert.equal(h.reg.updateCalls, initial + 1)
    h.doc.emit('visibilitychange')
    await flushUpdateTasks()
    assert.equal(h.reg.updateCalls, initial + 2)
    h.winEvents.emit('online')
    await flushUpdateTasks()
    assert.equal(h.reg.updateCalls, initial + 3)

    h.nav.onLine = false
    assert.equal(await checkForUpdate(), false)
    assert.equal(h.reg.updateCalls, initial + 3)
    h.nav.onLine = true
    assert.equal(await checkForUpdate(), true)
    assert.equal(h.reg.updateCalls, initial + 4)

    h.reg.update = () => Promise.reject(new Error('offline'))
    assert.equal(await checkForUpdate(), true)
    assert.equal(await checkForUpdate(), true, 'a failed update check does not block later checks')
  } finally {
    resetUpdateManagerForTests()
  }
})

test('an update that never activates returns to ready instead of hanging', async () => {
  try {
    const h = createUpdateHarness({ controlled: true })
    await h.start()
    const waiting = h.installWaitingWorker()
    assert.equal(applyUpdate(), true)
    assert.equal(getUpdateState().applying, true)
    assert.equal(h.applyTimers.length, 1)
    h.applyTimers[0]()
    assert.equal(getUpdateState().applying, false)
    assert.equal(getUpdateState().reloadNeeded, false)
    assert.equal(getUpdateState().waiting, true)
    assert.equal(getUpdateState().ready, true)
    assert.equal(applyUpdate(), true)
    assert.equal(waiting.messages.length, 2)
  } finally {
    resetUpdateManagerForTests()
  }
})

/* ---- Phase 8: playlist backup and restore ---- */

const BACKUP_DATE = new Date('2026-12-23T12:00:00.000Z')

function samplePlaylist(id = 'pl-1', name = 'Road Trip') {
  return {
    id,
    name,
    createdAt: 1700000000000,
    tracks: [
      {
        id: 'ytmusic-9RfVp-GhKfs',
        title: 'Creep',
        channel: 'Radiohead',
        thumbnail: 'https://i.ytimg.com/vi/9RfVp-GhKfs/mqdefault.jpg',
        url: 'https://music.youtube.com/watch?v=9RfVp-GhKfs',
        providerId: 'ytmusic',
        duration: 238,
        artistId: 'UCr_iyUANcn9OX_yy9piYoLw',
      },
      {
        id: 'dQw4w9WgXcQ',
        title: 'Video Song',
        channel: 'Video Channel',
        thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        providerId: 'youtube',
      },
    ],
  }
}

test('playlist export uses the existing schema inside a versioned file', () => withLocalStorage(store => {
  const raw = [
    {
      id: 'pl-export-1',
      name: '  Road   Trip  ',
      createdAt: 1700000000000,
      extraField: 'drop me',
      tracks: [
        {
          id: 'ytmusic-9RfVp-GhKfs',
          title: 'Creep',
          channel: 'Radiohead',
          thumbnail: 'https://i.ytimg.com/vi/9RfVp-GhKfs/mqdefault.jpg',
          url: 'https://music.youtube.com/watch?v=9RfVp-GhKfs',
          providerId: 'ytmusic',
          audioUrl: 'https://media.example/creep.m4a',
          duration: 45.6,
          artistId: 'UC123',
          videoId: '9RfVp-GhKfs',
          album: 'Pablo Honey',
          source: 'cloud',
        },
        {
          id: 'dQw4w9WgXcQ',
          title: 'Video',
          channel: 'Channel',
          providerId: 'youtube',
          thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg',
          url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        },
      ],
    },
    { id: 'pl-empty', name: 'Empty', createdAt: 1700000000001, tracks: [] },
  ]

  const keepRaw = JSON.stringify([{ id: 'keep', name: 'Keep', createdAt: 1, tracks: [] }])
  const favoriteRaw = JSON.stringify([{ id: 'fav', title: 'Favorite', providerId: 'youtube' }])
  store.set(PLAYLISTS_KEY, keepRaw)
  store.set(FAVORITES_KEY, favoriteRaw)

  const backup = createPlaylistBackup(raw, { exportedAt: BACKUP_DATE })
  assert.deepEqual(Object.keys(backup), ['format', 'version', 'exportedAt', 'playlists'])
  assert.equal(backup.format, PLAYLIST_BACKUP_FORMAT)
  assert.equal(backup.version, PLAYLIST_BACKUP_VERSION)
  assert.equal(backup.format, 'alltunes-playlists')
  assert.equal(backup.version, 1)
  assert.equal(backup.exportedAt, '2026-12-23T12:00:00.000Z')
  assert.equal(backup.playlists.length, 2)
  assert.equal(backup.playlists[0].name, 'Road Trip')
  assert.deepEqual(Object.keys(backup.playlists[0]), ['id', 'name', 'tracks', 'createdAt'])
  assert.equal('extraField' in backup.playlists[0], false)
  assert.deepEqual(backup.playlists[0].tracks[0], {
    id: 'ytmusic-9RfVp-GhKfs',
    title: 'Creep',
    channel: 'Radiohead',
    thumbnail: 'https://i.ytimg.com/vi/9RfVp-GhKfs/mqdefault.jpg',
    url: 'https://music.youtube.com/watch?v=9RfVp-GhKfs',
    providerId: 'ytmusic',
    audioUrl: 'https://media.example/creep.m4a',
    duration: 46,
    artistId: 'UC123',
  })
  assert.equal('videoId' in backup.playlists[0].tracks[0], false)
  assert.equal('album' in backup.playlists[0].tracks[0], false)
  assert.equal('source' in backup.playlists[0].tracks[0], false)
  assert.deepEqual(backup.playlists[1].tracks, [])

  const serialized = serializePlaylistBackup(raw, { exportedAt: BACKUP_DATE })
  assert.deepEqual(JSON.parse(serialized), backup)
  assert.equal(store.get(PLAYLISTS_KEY), keepRaw)
  assert.equal(store.get(FAVORITES_KEY), favoriteRaw)
  assert.deepEqual([...store.keys()], [PLAYLISTS_KEY, FAVORITES_KEY])
}))

test('playlist backup round-trips through validation and the existing storage key', () => withLocalStorage(store => {
  const source = [
    samplePlaylist('pl-music', 'Music Mix'),
    { id: 'pl-empty', name: 'Empty', createdAt: 1700000000001, tracks: [] },
    {
      id: 'pl-unicode',
      name: 'Café — 日本語',
      createdAt: 1700000000002,
      tracks: [{
        id: 'yt-abc',
        title: 'Song “One”',
        channel: 'Artist',
        providerId: 'youtube',
        url: 'https://www.youtube.com/watch?v=yt-abc',
      }],
    },
  ]

  const json = serializePlaylistBackup(source, { exportedAt: BACKUP_DATE })
  const result = parsePlaylistBackup(json)
  assert.equal(result.ok, true)
  assert.deepEqual(result.summary, {
    playlistCount: 3,
    trackCount: 3,
    removedTracks: 0,
    duplicateTracks: 0,
    duplicateIds: 0,
  })
  assert.deepEqual(result.playlists, JSON.parse(json).playlists)
  assert.equal(savePlaylists(result.playlists), true)
  assert.equal(store.get(PLAYLISTS_KEY), JSON.stringify(result.playlists))
  assert.deepEqual(loadPlaylists(), result.playlists)
}))

test('playlist import rejects invalid files and unsafe links before data changes', () => withLocalStorage(store => {
  const base = createPlaylistBackup([
    { id: 'pl-1', name: 'OK', createdAt: 1, tracks: [] },
  ], { exportedAt: BACKUP_DATE })
  const raw = JSON.stringify(base)
  const keepRaw = JSON.stringify([{ id: 'keep', name: 'Keep', createdAt: 1, tracks: [] }])
  store.set(PLAYLISTS_KEY, keepRaw)
  const before = [...store.entries()]

  const invalid = [
    ['', /empty/],
    ['{bad json', /not valid JSON/],
    [JSON.stringify({ ...base, format: 'other' }), /not an AllTunes/],
    [JSON.stringify({ ...base, version: 2 }), /version is not supported/],
    [JSON.stringify({ ...base, exportedAt: 'not-a-date' }), /export date/],
    [JSON.stringify({ ...base, playlists: {} }), /no playlist list/],
    [JSON.stringify({ ...base, playlists: [null] }), /Playlist 1 is not valid/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], name: '   ' }] }), /needs a name/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], id: '' }] }), /no valid ID/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], tracks: null }] }), /no track list/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], createdAt: null }] }), /creation time/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], tracks: [{ id: 'yt-1', title: 'Bad', providerId: 'youtube', url: 'javascript:alert(1)' }] }] }), /unsafe track link/],
    [JSON.stringify({ ...base, playlists: [{ ...base.playlists[0], tracks: [{ id: 'yt-1', title: 'Bad', providerId: 'youtube', thumbnail: 'data:image/png;base64,AAA' }] }] }), /unsafe track link/],
  ]

  for (const [text, pattern] of invalid) {
    const result = parsePlaylistBackup(text)
    assert.equal(result.ok, false, `should reject: ${text.slice(0, 80)}`)
    assert.equal(typeof result.error, 'string')
    assert.match(result.error, pattern)
  }

  const tooBig = parsePlaylistBackup(raw, { byteLength: PLAYLIST_BACKUP_LIMITS.maxBytes + 1 })
  assert.equal(tooBig.ok, false)
  assert.match(tooBig.error, /larger than 5 MB/)

  const tooBigWithFakeSmallSize = parsePlaylistBackup(
    `${raw}${' '.repeat(PLAYLIST_BACKUP_LIMITS.maxBytes)}`,
    { byteLength: 1 },
  )
  assert.equal(tooBigWithFakeSmallSize.ok, false, 'a small byteLength cannot bypass the real file size')
  assert.match(tooBigWithFakeSmallSize.error, /larger than 5 MB/)

  const tooManyPlaylists = parsePlaylistBackup(JSON.stringify({
    ...base,
    playlists: Array.from({ length: PLAYLIST_BACKUP_LIMITS.maxPlaylists + 1 }, (_, index) => ({
      ...base.playlists[0], id: `pl-${index}`,
    })),
  }))
  assert.equal(tooManyPlaylists.ok, false)
  assert.match(tooManyPlaylists.error, /too many playlists/)

  const tooManyTracks = parsePlaylistBackup(JSON.stringify({
    ...base,
    playlists: [{
      ...base.playlists[0],
      tracks: Array.from({ length: PLAYLIST_BACKUP_LIMITS.maxTracks + 1 }, () => ({ id: 'yt-x', title: 'X' })),
    }],
  }))
  assert.equal(tooManyTracks.ok, false)
  assert.match(tooManyTracks.error, /too many tracks/)

  assert.deepEqual([...store.entries()], before)
}))

test('playlist validation counts skipped tracks and regenerates duplicate IDs', () => {
  const backup = {
    format: PLAYLIST_BACKUP_FORMAT,
    version: PLAYLIST_BACKUP_VERSION,
    exportedAt: BACKUP_DATE.toISOString(),
    playlists: [
      {
        id: 'pl-dup',
        name: '  Old   Mix  ',
        createdAt: 123,
        tracks: [
          { id: 'audius-1', title: 'Removed provider', providerId: 'audius' },
          { id: 'local-1', title: 'Local file', providerId: 'local', source: 'local', audioUrl: 'blob:x' },
          { id: 'yt-ok', title: 'Still Here', providerId: 'youtube' },
          { id: 'yt-ok', title: 'Duplicate', providerId: 'youtube' },
          { id: 'yt-no-title', providerId: 'youtube' },
        ],
      },
      {
        id: 'pl-dup',
        name: 'Second Copy',
        createdAt: 456,
        tracks: [{ id: 'yt-two', title: 'Two', providerId: 'youtube' }],
      },
    ],
  }

  const result = parsePlaylistBackup(JSON.stringify(backup))
  assert.equal(result.ok, true)
  assert.equal(result.playlists.length, 2)
  assert.equal(result.playlists[0].name, 'Old Mix')
  assert.deepEqual(result.playlists[0].tracks.map(track => track.id), ['yt-ok'])
  assert.equal(result.playlists[0].id, 'pl-dup')
  assert.equal(result.playlists[0].createdAt, 123)
  assert.notEqual(result.playlists[1].id, 'pl-dup')
  assert.match(result.playlists[1].id, /^pl-/)
  assert.equal(result.playlists[1].name, 'Second Copy')
  assert.equal(result.playlists[1].createdAt, 456)
  assert.deepEqual(result.summary, {
    playlistCount: 2,
    trackCount: 2,
    removedTracks: 4,
    duplicateTracks: 1,
    duplicateIds: 1,
  })
})

test('merge keeps existing playlists unchanged and renames only colliding imports', () => {
  const existing = [{
    id: 'pl-same',
    name: 'Mine',
    createdAt: 10,
    tracks: [{ id: 'yt-mine', title: 'Mine', channel: '', thumbnail: '', url: '', providerId: 'youtube' }],
  }]
  const imported = [
    { id: 'pl-same', name: 'Backup Same', createdAt: 20, tracks: [{ id: 'yt-back', title: 'Back', channel: '', thumbnail: '', url: '', providerId: 'youtube' }] },
    { id: 'pl-new', name: 'New', createdAt: 30, tracks: [] },
    { id: 'pl-new', name: 'New Duplicate', createdAt: 40, tracks: [] },
  ]
  const existingBefore = JSON.parse(JSON.stringify(existing))
  const importedBefore = JSON.parse(JSON.stringify(imported))

  const plan = planPlaylistImport(existing, imported, 'merge')
  assert.ok(plan)
  assert.equal(plan.mode, 'merge')
  assert.equal(plan.keptCount, 1)
  assert.equal(plan.addedCount, 3)
  assert.equal(plan.replacedCount, 0)
  assert.equal(plan.renamedIds, 2)
  assert.equal(plan.playlists.length, 4)
  assert.strictEqual(plan.playlists[0], existing[0])
  assert.deepEqual(plan.playlists[0], existingBefore[0])
  assert.equal(plan.playlists[1].name, 'Backup Same')
  assert.notEqual(plan.playlists[1].id, 'pl-same')
  assert.match(plan.playlists[1].id, /^pl-/)
  assert.strictEqual(plan.playlists[2], imported[1])
  assert.equal(plan.playlists[3].name, 'New Duplicate')
  assert.notEqual(plan.playlists[3].id, 'pl-new')
  assert.equal(new Set(plan.playlists.map(playlist => playlist.id)).size, 4)
  assert.deepEqual(existing, existingBefore)
  assert.deepEqual(imported, importedBefore)
})

test('replace uses only the imported list in order and leaves the source untouched', () => {
  const existing = [samplePlaylist('pl-old', 'Old')]
  const imported = [samplePlaylist('pl-a', 'A'), { id: 'pl-b', name: 'B', createdAt: 22, tracks: [] }]
  const existingBefore = JSON.parse(JSON.stringify(existing))
  const importedBefore = JSON.parse(JSON.stringify(imported))

  const plan = planPlaylistImport(existing, imported, 'replace')
  assert.ok(plan)
  assert.equal(plan.mode, 'replace')
  assert.equal(plan.addedCount, 2)
  assert.equal(plan.keptCount, 0)
  assert.equal(plan.replacedCount, 1)
  assert.equal(plan.renamedIds, 0)
  assert.deepEqual(plan.playlists, imported)
  assert.strictEqual(plan.playlists[0], imported[0])
  assert.deepEqual(existing, existingBefore)
  assert.deepEqual(imported, importedBefore)

  const empty = planPlaylistImport(existing, [], 'replace')
  assert.deepEqual(empty.playlists, [])
  assert.equal(empty.addedCount, 0)
  assert.equal(empty.replacedCount, 1)
  assert.equal(planPlaylistImport(existing, imported, 'invalid'), null)
})

test('savePlaylists reports success and failure without changing stored data', () => {
  withLocalStorage(store => {
    assert.equal(savePlaylists([{ id: 'pl-save', name: 'Saved', createdAt: 1, tracks: [] }]), true)
    assert.equal(JSON.parse(store.get(PLAYLISTS_KEY))[0].id, 'pl-save')
  })

  const before = JSON.stringify([{ id: 'keep', name: 'Keep', createdAt: 1, tracks: [] }])
  const store = new Map([[PLAYLISTS_KEY, before]])
  const originalWarn = console.warn
  globalThis.localStorage = {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: () => { throw new Error('quota exceeded') },
    removeItem: key => store.delete(key),
  }
  console.warn = () => {}
  try {
    assert.equal(savePlaylists([{ id: 'pl-new', name: 'New', createdAt: 2, tracks: [] }]), false)
    assert.equal(store.get(PLAYLISTS_KEY), before)
    const guarded = savePlaylistsIfUnchanged([{ id: 'pl-new', name: 'New', createdAt: 2, tracks: [] }], before)
    assert.deepEqual(guarded, { status: 'failed', raw: before })
    assert.equal(store.get(PLAYLISTS_KEY), before)
  } finally {
    console.warn = originalWarn
    delete globalThis.localStorage
  }
})

test('playlist save guard keeps newer data from another tab', () => withLocalStorage(store => {
  const first = [{ id: 'pl-1', name: 'First', createdAt: 1, tracks: [] }]
  store.set(PLAYLISTS_KEY, JSON.stringify(first))
  assert.equal(getStoredPlaylistsRaw(), JSON.stringify(first))

  const newer = [{ id: 'pl-2', name: 'Newer Tab', createdAt: 2, tracks: [] }]
  store.set(PLAYLISTS_KEY, JSON.stringify(newer))
  const conflict = savePlaylistsIfUnchanged([{ id: 'pl-stale', name: 'Stale Tab', createdAt: 3, tracks: [] }], JSON.stringify(first))
  assert.equal(conflict.status, 'conflict')
  assert.equal(conflict.raw, JSON.stringify(newer))
  assert.equal(store.get(PLAYLISTS_KEY), JSON.stringify(newer), 'a conflict does not overwrite stored playlists')

  const currentRaw = getStoredPlaylistsRaw()
  const merged = [...newer, { id: 'pl-3', name: 'Added After Sync', createdAt: 4, tracks: [] }]
  const saved = savePlaylistsIfUnchanged(merged, currentRaw)
  assert.equal(saved.status, 'saved')
  assert.equal(saved.raw, JSON.stringify(merged))
  assert.equal(store.get(PLAYLISTS_KEY), JSON.stringify(merged))
}))

test('a failed service worker install removes a new partial cache and keeps the old cache', async () => {
  const swSource = readFileSync(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8')
  const newCacheName = 'alltunes-shell-v3-__ALLTUNES_BUILD_ID__'
  const oldCacheName = 'alltunes-shell-v3-previous'

  async function runInstall({ existingCache = false } = {}) {
    const stores = new Map([[oldCacheName, new Map()]])
    if (existingCache) stores.set(newCacheName, new Map([['/existing', true]]))
    const deleted = []
    const caches = {
      async has(name) { return stores.has(name) },
      async open(name) {
        if (!stores.has(name)) stores.set(name, new Map())
        const entries = stores.get(name)
        return {
          async addAll(urls) {
            for (const url of urls) {
              if (String(url) === '/assets/fail.js') throw new Error('asset download failed')
              entries.set(String(url), true)
            }
          },
        }
      },
      async delete(name) {
        deleted.push(name)
        return stores.delete(name)
      },
    }
    let installHandler = null
    const self = {
      location: { origin: 'https://tunes.example' },
      addEventListener(type, handler) {
        if (type === 'install') installHandler = handler
      },
    }
    const fetch = async url => {
      if (url === '/index.html') return new Response('<script src="/assets/index.js"></script>', { status: 200 })
      if (url === '/asset-manifest.json') return new Response(JSON.stringify(['assets/fail.js']), { status: 200 })
      throw new Error(`Unexpected fetch ${url}`)
    }
    vm.runInNewContext(swSource, { self, caches, fetch, Response, URL, console })
    assert.equal(typeof installHandler, 'function', 'service worker registers an install handler')
    let waitPromise = null
    installHandler({ waitUntil(promise) { waitPromise = promise } })
    await assert.rejects(waitPromise, /asset download failed/)
    return { stores, deleted }
  }

  const fresh = await runInstall()
  assert.ok(fresh.deleted.includes(newCacheName), 'failed install deletes its partial new cache')
  assert.equal(fresh.stores.has(newCacheName), false)
  assert.equal(fresh.stores.has(oldCacheName), true, 'the active old cache stays intact')

  const existing = await runInstall({ existingCache: true })
  assert.equal(existing.deleted.length, 0, 'a cache already used by an active worker is not deleted')
  assert.equal(existing.stores.has(newCacheName), true)
})

test('loadPlaylists keeps one playlist per duplicate stored ID', () => withLocalStorage(store => {
  store.set(PLAYLISTS_KEY, JSON.stringify([
    { id: 'pl-dup', name: 'First', createdAt: 10, tracks: [] },
    { id: 'pl-dup', name: 'Second', createdAt: 20, tracks: [] },
  ]))
  const loaded = loadPlaylists()
  assert.equal(loaded.length, 2)
  assert.equal(loaded[0].id, 'pl-dup')
  assert.equal(loaded[0].name, 'First')
  assert.notEqual(loaded[1].id, 'pl-dup')
  assert.equal(loaded[1].name, 'Second')
  assert.match(loaded[1].id, /^pl-/)
}))

test('playlist backup UI shows validation details before merge or replace', () => {
  const view = readFileSync(fileURLToPath(new URL('../src/components/LibraryView.jsx', import.meta.url)), 'utf8')
  assert.match(view, /parsePlaylistBackup\(await file\.text\(\), \{ byteLength: file\.size \}\)/)
  assert.match(view, /type="file"[\s\S]*?accept="\.json,application\/json"/)
  assert.match(view, /Import preview/)
  assert.match(view, /<b>Merge<\/b>/)
  assert.match(view, /<b>Replace<\/b>/)
  assert.match(view, /onImportPlaylists\(importPreview\.playlists, importMode\)/)
  assert.match(view, /This cannot be undone\./)
  assert.match(view, /role="alert"/)
  assert.match(view, /onExportPlaylists/)
})

/* ---- Phase 11: mobile playback and queue reliability ---- */

test('play failures ignore interruptions and name autoplay blocks correctly', () => {
  const provider = {
    name: 'Music',
    playbackKind: 'html5',
    capabilities: { streamingAudio: true },
    toEmbeddedTrack() {},
  }
  assert.equal(classifyPlayFailure({ name: 'AbortError' }), 'interrupted')
  assert.equal(classifyPlayFailure({ name: 'NotAllowedError' }), 'blocked')
  assert.equal(classifyPlayFailure(new Error('decode')), 'failed')
  assert.equal(playFailureMessage({ name: 'NotAllowedError' }, provider), AUTOPLAY_BLOCKED_MESSAGE)
  assert.match(playFailureMessage(new Error('decode'), provider), /could not stream this track/)
  assert.match(audioErrorMessage({ name: 'Local', playbackKind: 'html5' }), /could not be played in the browser/)
})

test('player clears loading on play rejection and ignores stale play and probe errors', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/App.jsx', import.meta.url)), 'utf8')
  const playFailure = app.match(/function handleAudioPlayFailure[\s\S]*?\n  }/)?.[0] || ''
  assert.match(playFailure, /classifyPlayFailure\(error\)/)
  assert.match(playFailure, /kind === 'interrupted'/)
  assert.match(playFailure, /clearAudioLoadTimer\(\)\s*setAudioLoading\(false\)\s*setAudioPlaying\(false\)/)
  assert.match(playFailure, /setAudioError\(playFailureMessage/)
  assert.doesNotMatch(playFailure, /setStreamBlocked\(false\)/)
  assert.match(app, /function handleAudioBuffering\(event\)[\s\S]*?if \(audio && audio\.paused\) return/)
  assert.match(app, /handleAudioPlayFailure\(error, track\.id\)/)
  assert.match(app, /handleAudioPlayFailure\(error, current\.id\)/)
  assert.match(app, /audioErrorProbeRef\.current \+= 1/)
  assert.match(app, /const probeToken = audioErrorProbeRef\.current \+ 1[\s\S]*?if \(probeToken !== audioErrorProbeRef\.current\) return/)
  assert.match(app, /getTrackProvider\(current\)\?\.capabilities\?\.streamingAudio && audio\.readyState < 3/)
})

test('repeat queue restarts a one-track session at the natural end', () => {
  const app = readFileSync(fileURLToPath(new URL('../src/App.jsx', import.meta.url)), 'utf8')
  assert.match(app, /function handleAudioEnded\(\)[\s\S]*?if \(repeatOn && current\) \{\s*\/\/ Repeat queue with only this track in the session\.\s*restartCurrent\(\)/)
  assert.match(app, /function handleNativeTrackWrap\(audio, fromTime\)[\s\S]*?if \(repeatOn && current\) \{\s*\/\/ Repeat queue with only this track in the session: the looping native/)
})
