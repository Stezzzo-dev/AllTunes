import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ListMusic, LoaderCircle } from 'lucide-react'
import {
  PRESETS, DEFAULT_STATE,
  matchPreset, loadSettings, saveSettings, applyEngineState,
  attachAudioElement, setAudioElementGain, resumeAudio, getAudioContext
} from './audio/SoundEngine.js'
import { detectIOS, detectStandalone, enablePlaybackAudioSession, isLoopWrapSeek } from './audio/platform.js'
import { createMediaSessionController } from './audio/mediaSession.js'
import { createProgressStore } from './audio/progressStore.js'
import { API_BASE } from './api.js'
import {
  applyDocumentMetadata, buildHistoryEntry, detailPath, libraryIntentFromRoute, libraryPath,
  metadataForState, parseAppLocation, sanitizeDetailStack, searchPath,
} from './routing.js'
import { canInstallApp, promptInstallApp, subscribeInstall } from './pwa/install.js'
import {
  applyUpdate, dismissUpdate, getUpdateState, setUpdateSafety, subscribeUpdate,
} from './pwa/register.js'
import { PROVIDERS, PROVIDER_ORDER, DEFAULT_SEARCH_PROVIDER, resolveSearchProviderId, getTrackProvider, canProcessTrack, prepareTrack } from './providers/index.js'
import { STARTER_SEARCHES, CURATED_PICKS } from './data/home.js'
import Sidebar from './components/Sidebar.jsx'
import TopBar from './components/TopBar.jsx'
import HomeView from './components/HomeView.jsx'
import SearchView from './components/SearchView.jsx'
import QueuePanel from './components/QueuePanel.jsx'
import PlayerStage from './components/PlayerStage.jsx'
import PlayerBar from './components/PlayerBar.jsx'

// Secondary views and panels load on demand so the first visit downloads less
// JavaScript. They are prefetched when the browser is idle so opening them is
// still instant after the first paint.
const loadLibraryView = () => import('./components/LibraryView.jsx')
const loadStatsView = () => import('./components/StatsView.jsx')
const loadArtistView = () => import('./components/ArtistView.jsx')
const loadAlbumView = () => import('./components/AlbumView.jsx')
const loadSettingsPanel = () => import('./components/SettingsPanel.jsx')
const loadSoundEnginePanel = () => import('./components/SoundEnginePanel.jsx')
const LibraryView = lazy(loadLibraryView)
const StatsView = lazy(loadStatsView)
const ArtistView = lazy(loadArtistView)
const AlbumView = lazy(loadAlbumView)
const SettingsPanel = lazy(loadSettingsPanel)
const SoundEnginePanel = lazy(loadSoundEnginePanel)
import { applyTheme, loadTheme, saveTheme } from './theme/themes.js'
import { extractArtworkPalette, applyDynamicTheme, clearDynamicTheme } from './theme/artwork.js'
import {
  loadPlaybackSettings,
  savePlaybackSettings,
  pickNextFromQueue,
  pickRepeatWrap,
  audioErrorMessage,
  classifyPlayFailure,
  playFailureMessage,
  SLEEP_FADE_SECONDS,
} from './data/playback.js'
import { readLocalMetadata, readAudioDuration } from './data/localMetadata.js'
import {
  RECENT_LIMIT,
  loadFavorites, saveFavorites,
  loadRecent, saveRecent,
  loadPlaylists, getStoredPlaylistsRaw, savePlaylistsIfUnchanged,
  PLAYLISTS_KEY, serializePlaylistBackup, planPlaylistImport,
  loadSearchHistory, saveSearchHistory, addSearchTerm,
  loadQueueState, saveQueueState,
  toCatalogTrack, normalizePlaylistName, makePlaylistId,
} from './data/library.js'
import { loadListeningData, saveListeningData } from './analytics/store.js'
import { createListeningTracker } from './analytics/tracker.js'
import './styles.css'

// iPhone and iPad keep direct HTML5 audio alive in the background. Desktop
// browsers keep the full Web Audio Sound Engine.
const NATIVE_BACKGROUND_AUDIO = detectIOS()
const INTERRUPTION_MESSAGE = 'Audio was interrupted by the system or another app. Press Play to continue.'

// Home discovery follows provider capabilities instead of hard-coded provider ids.
const HOME_TRENDING_PROVIDER = PROVIDER_ORDER
  .map(id => PROVIDERS[id])
  .find(provider => provider?.capabilities?.trending && typeof provider.trending === 'function') || null
const DISCOVERY_PROVIDER = PROVIDER_ORDER
  .map(id => PROVIDERS[id])
  .find(provider => provider?.capabilities?.search && typeof provider.search === 'function') || PROVIDERS[DEFAULT_SEARCH_PROVIDER]

// The queue starts open on desktop and closed on tablet and mobile,
// where it opens as an overlay from the queue toggle.
function initialQueueVisibility() {
  if (typeof window === 'undefined') return true
  return window.innerWidth > 1280
}

// Search extras (artists and albums) for providers that support them.
// A failed extra lookup never hides track results; an aborted search does.
async function searchExtras(provider, query, signal) {
  const wantsArtists = Boolean(provider?.capabilities?.artists && typeof provider.searchArtists === 'function')
  const wantsAlbums = Boolean(provider?.capabilities?.albums && typeof provider.searchCollections === 'function')
  if (!wantsArtists && !wantsAlbums) return { artists: [], albums: [] }
  const ignoreFailure = error => {
    if (error?.name === 'AbortError') throw error
    return []
  }
  const [artists, albums] = await Promise.all([
    wantsArtists ? provider.searchArtists(query, { signal }).catch(ignoreFailure) : [],
    wantsAlbums ? provider.searchCollections(query, { signal }).catch(ignoreFailure) : [],
  ])
  return {
    artists: Array.isArray(artists) ? artists : [],
    albums: Array.isArray(albums) ? albums : [],
  }
}

// Save local data only after the user changes it. The loaded value is never
// written back on mount, so a new build cannot overwrite existing user data
// with normalized defaults before the user makes an edit.
function usePersistOnChange(save, value) {
  const lastRef = useRef(null)
  const hasValueRef = useRef(false)
  useEffect(() => {
    let serialized
    try {
      serialized = JSON.stringify(value)
    } catch (error) {
      serialized = String(value)
    }
    if (!hasValueRef.current) {
      hasValueRef.current = true
      lastRef.current = serialized
      return
    }
    if (serialized === lastRef.current) return
    lastRef.current = serialized
    save(value)
  }, [value])
}

export default function App() {
  // Restore the saved queue before the first render so the queue panel,
  // player bar, and Previous/Next start from the same session data.
  const savedQueueRef = useRef(null)
  if (savedQueueRef.current === null) savedQueueRef.current = loadQueueState()

  // Listening history loads once. The tracker owns the live copy and saves a new
  // snapshot after each lifecycle event, plus every few seconds while playing.
  const initialListeningRef = useRef(null)
  if (initialListeningRef.current === null) initialListeningRef.current = loadListeningData()

  // The first URL decides the opening view, so refresh and shared links land
  // on the same tab, search, library playlist, or artist/album page.
  const initialRouteRef = useRef(null)
  if (initialRouteRef.current === null) {
    initialRouteRef.current = typeof window !== 'undefined'
      ? parseAppLocation(window.location.pathname, window.location.search)
      : parseAppLocation('/', '')
  }
  const initialRoute = initialRouteRef.current

  const [query, setQuery] = useState(initialRoute.name === 'search' ? initialRoute.query : '')
  const [results, setResults] = useState([])
  const [searchedQuery, setSearchedQuery] = useState('')
  const [current, setCurrent] = useState(savedQueueRef.current.current)
  const [queue, setQueue] = useState(savedQueueRef.current.queue)
  const [favorites, setFavorites] = useState(loadFavorites)
  const [recent, setRecent] = useState(loadRecent)
  const [playlists, setPlaylists] = useState(loadPlaylists)
  const [searchHistory, setSearchHistory] = useState(loadSearchHistory)
  const [activeTab, setActiveTab] = useState(initialRoute.activeTab)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [errorRetryable, setErrorRetryable] = useState(false)
  const [apiReady, setApiReady] = useState(null)
  const [sound, setSound] = useState(() => loadSettings())
  const [showSound, setShowSound] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [installReady, setInstallReady] = useState(() => canInstallApp())
  const [appUpdate, setAppUpdate] = useState(() => getUpdateState())
  const [standalone, setStandalone] = useState(() => detectStandalone())
  const [themeId, setThemeId] = useState(loadTheme)
  const [audioPlaying, setAudioPlaying] = useState(false)
  const [audioError, setAudioError] = useState('')
  const [streamBlocked, setStreamBlocked] = useState(false)
  const [audioLoading, setAudioLoading] = useState(false)
  const [showQueue, setShowQueue] = useState(initialQueueVisibility)
  const [source, setSource] = useState(initialRoute.name === 'search' ? initialRoute.source : DEFAULT_SEARCH_PROVIDER)
  const [searchMode, setSearchMode] = useState(initialRoute.searchMode)
  const [shuffleOn, setShuffleOn] = useState(false)
  const [repeatOn, setRepeatOn] = useState(false)
  const [toast, setToast] = useState('')
  const [libraryIntent, setLibraryIntent] = useState(() => libraryIntentFromRoute(initialRoute, Date.now()))
  const [listening, setListening] = useState(initialListeningRef.current)
  const [listeningSaveError, setListeningSaveError] = useState(false)
  const [youtubePlaying, setYoutubePlaying] = useState(false)
  const [playToken, setPlayToken] = useState(0)
  const [videoMode, setVideoMode] = useState('mini')
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const [videoVisible, setVideoVisible] = useState(true)
  const [youtubeReady, setYoutubeReady] = useState(false)
  const [youtubeError, setYoutubeError] = useState(null)
  const [youtubeVolume, setYouTubeVolume] = useState(() => sound.volume)
  const [playback, setPlayback] = useState(loadPlaybackSettings)
  const [detailStack, setDetailStack] = useState(initialRoute.detailStack)
  const [searchArtists, setSearchArtists] = useState([])
  const [searchAlbums, setSearchAlbums] = useState([])
  const [localLibrary, setLocalLibrary] = useState([])
  const [localLoading, setLocalLoading] = useState(false)
  const [trendingChart, setTrendingChart] = useState('daily')
  const [trendingReload, setTrendingReload] = useState(0)
  const [trending, setTrending] = useState({ status: 'idle', items: [], error: '' })
  const [pickedReload, setPickedReload] = useState(0)
  const [picked, setPicked] = useState({ status: 'idle', items: [], seed: '' })
  const [sleepTimer, setSleepTimer] = useState({ mode: 'off', minutes: null, deadline: null })
  const [sleepRemainingMs, setSleepRemainingMs] = useState(0)

  // The first track with artist info in Recently Played or Liked Songs seeds
  // "Picked for you". Nothing leaves this device except the artist name search.
  const pickedSeed = recent.find(track => track.artistId) || favorites.find(track => track.artistId) || null
  const pickedSeedKey = pickedSeed ? `${pickedSeed.artistId}|${pickedSeed.channel}` : ''

  const trackerRef = useRef(null)
  if (trackerRef.current === null) {
    trackerRef.current = createListeningTracker({
      data: initialListeningRef.current,
      onChange: snapshot => {
        const saved = saveListeningData(snapshot)
        setListeningSaveError(!saved)
        setListening(snapshot)
      },
    })
  }

  const searchRef = useRef(null)
  const audioRef = useRef(null)
  const stageRef = useRef(null)
  const audioProgressRef = useRef(null)
  if (audioProgressRef.current === null) audioProgressRef.current = createProgressStore()
  const youtubeProgressRef = useRef(null)
  if (youtubeProgressRef.current === null) youtubeProgressRef.current = createProgressStore()
  const audioLoadTimerRef = useRef(null)
  const localUrlsRef = useRef(new Set())
  const queueCycleRef = useRef(savedQueueRef.current.cycle)
  const playlistsRef = useRef(playlists)
  playlistsRef.current = playlists
  const playlistsRawRef = useRef(undefined)
  if (playlistsRawRef.current === undefined) playlistsRawRef.current = getStoredPlaylistsRaw()
  const searchAbortRef = useRef(null)
  const toastTimerRef = useRef(null)
  const lastPlaySourceRef = useRef('unknown')
  const ignoreNextPauseRef = useRef(false)
  const ignorePauseUntilRef = useRef(0)

  const youtubeControlsRef = useRef(null)
  const videoShellRef = useRef(null)
  const pendingSeekRef = useRef(null)
  const youtubeSeekTimerRef = useRef(null)
  const localCoverUrlsRef = useRef(new Set())
  const preloadRef = useRef(null)
  const crossfadeRef = useRef(null)
  const mainGainRef = useRef(1)
  const sleepGainRef = useRef(1)
  const playbackRef = useRef(playback)
  const volumeRef = useRef({ youtube: 80, html5: 80 })
  const liveRef = useRef({})
  const currentRef = useRef(null)
  const soundRef = useRef(sound)
  const webAudioPathRef = useRef(false)
  const mediaSessionRef = useRef(null)
  if (mediaSessionRef.current === null) {
    mediaSessionRef.current = createMediaSessionController({
      mediaSession: typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null,
      MediaMetadataClass: typeof window !== 'undefined' && typeof window.MediaMetadata === 'function' ? window.MediaMetadata : null,
      baseUrl: typeof window !== 'undefined' ? window.location.href : 'http://localhost/',
    })
  }
  const mediaActionsRef = useRef({})
  const searchedQueryRef = useRef('')
  searchedQueryRef.current = searchedQuery
  const sourceRef = useRef(source)
  sourceRef.current = source
  const initialSearchStartedRef = useRef(false)
  const iosHandoffRef = useRef(null)
  const audioErrorProbeRef = useRef(0)

  // URL routing: keep browser Back/Forward in sync with the existing tabs and
  // detail pages, and update the title and social metadata for the current
  // view. Playback state and the audio element are not touched.
  useEffect(() => {
    const initial = initialRouteRef.current
    if (typeof window !== 'undefined') {
      const existing = window.history.state
      if (!initial.recognized) {
        writeHistory('/', { replace: true, detailStack: [] })
      } else if (!existing || !existing.alltunes) {
        // Seed the first entry so later Back/Forward and the in-page Back
        // button can tell a shared direct link from an in-app navigation.
        window.history.replaceState(
          {
            alltunes: true,
            detailStack: initial.detailStack,
            index: 0,
            ...(initial.detailStack.length ? { baseTab: initial.activeTab } : {}),
          },
          '',
          window.location.href,
        )
      }
    }
    if (initial.name === 'search' && initial.query && !initialSearchStartedRef.current) {
      initialSearchStartedRef.current = true
      search(initial.query, { sourceId: initial.source, keepUrl: true })
    }
  }, [])

  useEffect(() => {
    applyDocumentMetadata(metadataForState({ activeTab, detailStack, searchedQuery }))
  }, [activeTab, detailStack, searchedQuery])

  useEffect(() => {
    function handlePopState(event) {
      if (typeof window === 'undefined') return
      const route = parseAppLocation(window.location.pathname, window.location.search)
      const historyState = event.state && event.state.alltunes ? event.state : null
      const stack = historyState ? sanitizeDetailStack(historyState.detailStack) : route.detailStack
      // Detail pages opened from Search, Library, or Stats stay on that tab
      // in the sidebar after browser Back/Forward.
      const resolvedTab = stack.length && ['Home', 'Search', 'Library', 'Stats'].includes(historyState?.baseTab)
        ? historyState.baseTab
        : route.activeTab
      setActiveTab(resolvedTab)
      setSearchMode(route.searchMode || (stack.length > 0 && resolvedTab === 'Search'))
      setDetailStack(stack)
      setLibraryIntent(libraryIntentFromRoute(route, Date.now()))
      setError('')
      if (route.name === 'search') {
        setQuery(route.query)
        if (route.query) {
          if (route.query !== searchedQueryRef.current || route.source !== sourceRef.current) {
            search(route.query, { sourceId: route.source, keepUrl: true })
          }
        } else {
          searchedQueryRef.current = ''
          setSearchedQuery('')
          setResults([])
          setSearchArtists([])
          setSearchAlbums([])
          setErrorRetryable(false)
        }
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => subscribeInstall(() => {
    setInstallReady(canInstallApp())
    setStandalone(detectStandalone())
  }), [])

  // The update manager lives outside React so the service worker can finish
  // installing even when no component is mounted. Only small notices reach state.
  useEffect(() => subscribeUpdate(setAppUpdate), [])
  const lastAudioTimeRef = useRef(0)
  const manualSeekRef = useRef(false)
  const manualSeekTimerRef = useRef(null)
  const wrapSeekPendingRef = useRef(0)
  const mediaPositionSyncAtRef = useRef(0)

  useEffect(() => {
    fetch(`${API_BASE}/health`)
      .then(response => response.json())
      .then(data => setApiReady(data.youtube_configured))
      .catch(() => setApiReady(false))
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    let cancelled = false
    let idleId = null
    let timerId = null
    const load = () => {
      if (cancelled) return
      Promise.allSettled([
        loadLibraryView(), loadStatsView(), loadArtistView(), loadAlbumView(),
        loadSettingsPanel(), loadSoundEnginePanel(),
      ])
    }
    const schedule = () => {
      if (cancelled) return
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(load, { timeout: 5000 })
      } else {
        timerId = window.setTimeout(load, 2000)
      }
    }
    const start = () => {
      // Wait until after the load event so the first paint keeps full priority.
      timerId = window.setTimeout(schedule, 1500)
    }
    if (document.readyState === 'complete') start()
    else window.addEventListener('load', start, { once: true })
    return () => {
      cancelled = true
      window.removeEventListener('load', start)
      if (timerId) window.clearTimeout(timerId)
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId)
    }
  }, [])

  useEffect(() => {
    function handleOffline() {
      showToast('You are offline. Some features need an internet connection.')
    }
    function handleOnline() {
      showToast('Back online.')
      fetch(`${API_BASE}/health`)
        .then(response => response.json())
        .then(data => setApiReady(Boolean(data.youtube_configured)))
        .catch(() => {})
    }
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) handleOffline()
    return () => {
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [])

  usePersistOnChange(saveFavorites, favorites)
  usePersistOnChange(saveRecent, recent)
  usePersistOnChange(saveSearchHistory, searchHistory)
  const savedQueueSlice = useMemo(() => ({ current, queue }), [current, queue])
  // Local files use blob URLs, so the storage helper keeps only catalog tracks.
  usePersistOnChange(state => saveQueueState({ ...state, cycle: queueCycleRef.current }), savedQueueSlice)

  // Another tab can change the shared playlist key. Follow the stored value
  // without writing it back, and keep the latest raw value for conflict checks.
  useEffect(() => {
    function handleStorage(event) {
      if (event.key !== null && event.key !== PLAYLISTS_KEY) return
      let localArea = null
      try {
        localArea = window.localStorage
      } catch (error) {
        localArea = null
      }
      if (event.storageArea && localArea && event.storageArea !== localArea) return
      const synced = loadPlaylists()
      playlistsRef.current = synced
      setPlaylists(synced)
      playlistsRawRef.current = getStoredPlaylistsRaw()
      showToast('Playlists updated in another tab.')
    }
    window.addEventListener('storage', handleStorage)
    return () => window.removeEventListener('storage', handleStorage)
  }, [])

  // Do not reload in the middle of playback, while audio is loading, or while
  // session-only Local Files are loaded. Playlists are saved synchronously on
  // each edit and are safe across a later refresh.
  const localFilesLoaded = localLibrary.length > 0 || current?.source === 'local' || queue.some(track => track?.source === 'local')
  useEffect(() => {
    setUpdateSafety({
      playbackActive: Boolean(audioPlaying || audioLoading || youtubePlaying),
      localFilesActive: localFilesLoaded,
    })
  }, [audioPlaying, audioLoading, youtubePlaying, localFilesLoaded])

  // Keep the dashboard snapshot fresh when the user switches pages mid-play.
  useEffect(() => {
    if (trackerRef.current.hasActive()) trackerRef.current.flush()
  }, [activeTab])

  // Stop counting when the tab is hidden. Flush the active play before a reload
  // or close so the restored page starts clean and never counts time twice.
  useEffect(() => {
    function handleVisibilityChange() {
      // YouTube time follows the player's own PLAYING state. When the tab
      // becomes visible again, save the latest snapshot right away.
      if (document.visibilityState === 'visible' && trackerRef.current.hasActive()) {
        trackerRef.current.flush()
      }
    }

    function handlePageHide() {
      const audio = audioRef.current
      trackerRef.current.interrupt(audio ? {
        currentTime: audio.currentTime,
        duration: audio.duration,
        paused: audio.paused,
        seeking: audio.seeking,
        playbackRate: audio.playbackRate,
      } : null)
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('pagehide', handlePageHide)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('pagehide', handlePageHide)
    }
  }, [])

  // Close any active play if the app itself unmounts while media is running.
  useEffect(() => () => {
    trackerRef.current.interrupt(null)
  }, [])

  // Leave the full-screen video view when the browser exits fullscreen (Esc).
  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement) {
        setVideoMode(mode => (mode === 'full' ? 'mini' : mode))
      }
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange)
  }, [])

  // Escape returns from the in-page full-screen video view to listening mode.
  useEffect(() => {
    if (videoMode !== 'full' || !current) return undefined

    function handleKeyDown(event) {
      if (event.key !== 'Escape') return
      if (document.fullscreenElement && document.fullscreenElement !== videoShellRef.current) return
      returnToListening()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [videoMode, current])

  useEffect(() => {
    saveSettings(sound)
    applyEngineState(sound)
  }, [sound])

  useEffect(() => {
    savePlaybackSettings(playback)
  }, [playback])

  // Apply the selected color theme right away and keep it for the next visit.
  useEffect(() => {
    saveTheme(themeId)
    applyTheme(themeId)
  }, [themeId])

  // Artwork-driven accents. They sit on top of the selected base theme and are
  // removed when the cover has no readable color or the option is off.
  useEffect(() => {
    let cancelled = false
    if (!playback.dynamicTheme || !current?.thumbnail) {
      clearDynamicTheme()
      return undefined
    }
    extractArtworkPalette(current.thumbnail)
      .then(palette => {
        if (cancelled) return
        if (palette) applyDynamicTheme(palette)
        else clearDynamicTheme()
      })
      .catch(() => {
        if (!cancelled) clearDynamicTheme()
      })
    return () => { cancelled = true }
  }, [current?.id, current?.thumbnail, playback.dynamicTheme, themeId])

  useEffect(() => () => {
    searchAbortRef.current?.abort()
    clearTimeout(toastTimerRef.current)
    clearTimeout(youtubeSeekTimerRef.current)
    if (manualSeekTimerRef.current) window.clearTimeout(manualSeekTimerRef.current)
    clearAudioLoadTimer()
    endCrossfade()
    stopPreload()
    clearDynamicTheme()
    localUrlsRef.current.forEach(url => URL.revokeObjectURL(url))
    localUrlsRef.current.clear()
    localCoverUrlsRef.current.forEach(url => URL.revokeObjectURL(url))
    localCoverUrlsRef.current.clear()
  }, [])

  // Release local file URLs when a track leaves the player and the queue.
  useEffect(() => {
    const live = new Set()

    if (current?.source === 'local' && current.audioUrl) live.add(current.audioUrl)

    for (const track of queue) {
      if (track?.source === 'local' && track.audioUrl) live.add(track.audioUrl)
    }

    // Keep every file from the current play session alive so Repeat queue
    // can wrap back to earlier tracks without using a revoked blob URL.
    for (const track of queueCycleRef.current) {
      if (track?.source === 'local' && track.audioUrl) live.add(track.audioUrl)
    }

    // The local library can hold files from several picker batches. Keep each
    // listed file's URL alive until it leaves the library (or the app closes).
    for (const track of localLibrary) {
      if (track?.source === 'local' && track.audioUrl) live.add(track.audioUrl)
    }

    for (const url of Array.from(localUrlsRef.current)) {
      if (!live.has(url)) {
        URL.revokeObjectURL(url)
        localUrlsRef.current.delete(url)
      }
    }
  }, [current, queue, localLibrary])

  const currentProvider = getTrackProvider(current)
  const currentSourceName = currentProvider?.name || ''
  const engineAppliesToCurrent = canProcessTrack(current)
  const html5Current = Boolean(current && currentProvider?.playbackKind === 'html5' && current.audioUrl)
  const webAudioPathActive = Boolean(engineAppliesToCurrent && !NATIVE_BACKGROUND_AUDIO)
  const soundEngineBypassed = Boolean(NATIVE_BACKGROUND_AUDIO && engineAppliesToCurrent)
  const activePresetName = sound.presetId === 'custom'
    ? 'Custom'
    : (PRESETS[sound.presetId]?.name || 'Custom')

  playbackRef.current = playback
  volumeRef.current = { youtube: youtubeVolume, html5: sound.volume }
  liveRef.current = { html5Current, youtubeCurrent: Boolean(current && !html5Current) }
  currentRef.current = current
  soundRef.current = sound
  webAudioPathRef.current = webAudioPathActive
  mediaActionsRef.current = {
    play: () => playNativeForMediaSession(),
    pause: () => pauseNativeForMediaSession(),
    previousTrack: () => previous(),
    nextTrack: () => next(),
    seekTo: details => seekNativeForMediaSession(details),
  }

  // Register lock-screen and headset controls once. The wrappers read the
  // latest player functions from mediaActionsRef.
  useEffect(() => {
    mediaSessionRef.current.setActions({
      play: () => mediaActionsRef.current.play?.(),
      pause: () => mediaActionsRef.current.pause?.(),
      previousTrack: () => mediaActionsRef.current.previousTrack?.(),
      nextTrack: () => mediaActionsRef.current.nextTrack?.(),
      seekTo: details => mediaActionsRef.current.seekTo?.(details),
    })
    return () => { mediaSessionRef.current?.clear() }
  }, [])

  // The full Now Playing view belongs to native audio only. Close it when
  // playback moves to an embedded video or the player is cleared.
  useEffect(() => {
    if (!current || !html5Current) setNowPlayingOpen(false)
  }, [current?.id, html5Current])

  // Escape closes the full Now Playing view; playback keeps going.
  useEffect(() => {
    if (!nowPlayingOpen) return undefined

    function handleKeyDown(event) {
      if (event.key === 'Escape') setNowPlayingOpen(false)
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [nowPlayingOpen])

  // Lock page scroll while the full Now Playing view covers the app.
  useEffect(() => {
    if (!nowPlayingOpen) return undefined
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [nowPlayingOpen])

  // Media Session metadata, state, and position follow the native audio track.
  // Embedded video is not advertised as background audio.
  useEffect(() => {
    const session = mediaSessionRef.current
    if (!current || !html5Current) {
      session.clear()
      return
    }
    session.setTrack(current, currentProvider)
    session.refreshActions()
    const audio = audioRef.current
    const duration = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(current.duration) || 0
    const position = audio && Number.isFinite(audio.currentTime) ? audio.currentTime : 0
    session.setPosition({ duration, position, playbackRate: audio?.playbackRate || playback?.speed || 1 })
  }, [current?.id, html5Current])

  useEffect(() => {
    if (!html5Current) return
    mediaSessionRef.current.setPlaybackState(audioPlaying ? 'playing' : 'paused')
    syncMediaPositionState(true)
  }, [audioPlaying, html5Current, current?.id])

  useEffect(() => {
    if (html5Current) syncMediaPositionState(true)
  }, [playback.speed, html5Current, current?.id])

  // The master volume slider drives the element directly when the Sound Engine
  // is bypassed (iPhone direct audio).
  useEffect(() => {
    if (!html5Current || webAudioPathActive) return
    applyMainGain()
  }, [sound.volume, html5Current, current?.id])

  // When the app returns to the foreground, trust the real audio element state
  // and refresh the lock-screen controls. Flush listening time when hidden.
  useEffect(() => {
    function handleVisibilityResync() {
      if (document.visibilityState === 'hidden') {
        if (trackerRef.current.hasActive()) trackerRef.current.flush()
        return
      }
      resyncNativePlayback()
    }
    function handlePageShow() { resyncNativePlayback() }
    document.addEventListener('visibilitychange', handleVisibilityResync)
    window.addEventListener('focus', handleVisibilityResync)
    window.addEventListener('pageshow', handlePageShow)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityResync)
      window.removeEventListener('focus', handleVisibilityResync)
      window.removeEventListener('pageshow', handlePageShow)
    }
  }, [html5Current, current?.id])

  // Trending charts for the Home view come from the provider that offers them.
  // Other routes do not request the chart, so search and library loads do not
  // compete with an unseen Home request.
  useEffect(() => {
    if (activeTab !== 'Home') return undefined
    if (!HOME_TRENDING_PROVIDER) {
      setTrending({ status: 'error', items: [], error: 'Trending music is not available from the current providers.' })
      return undefined
    }
    const controller = new AbortController()
    setTrending(old => ({ status: 'loading', items: old.items || [], error: '' }))
    HOME_TRENDING_PROVIDER.trending({ chart: trendingChart, limit: 8, signal: controller.signal })
      .then(items => {
        if (controller.signal.aborted) return
        setTrending({ status: 'ready', items: Array.isArray(items) ? items : [], error: '' })
      })
      .catch(error => {
        if (error?.name === 'AbortError' || controller.signal.aborted) return
        setTrending({ status: 'error', items: [], error: error?.message || 'Could not load trending tracks.' })
      })
    return () => controller.abort()
  }, [activeTab, trendingChart, trendingReload])

  // "Picked for you": more tracks from the most recent artist in the library.
  useEffect(() => {
    if (!pickedSeed || !pickedSeed.artistId) {
      setPicked({ status: 'idle', items: [], seed: '' })
      return undefined
    }
    const seedName = pickedSeed.channel || ''
    const controller = new AbortController()
    setPicked({ status: 'loading', items: [], seed: seedName })
    DISCOVERY_PROVIDER.search(seedName, { signal: controller.signal })
      .then(items => {
        if (controller.signal.aborted) return
        const list = (Array.isArray(items) ? items : []).filter(item => item.id !== pickedSeed.id).slice(0, 5)
        setPicked({ status: 'ready', items: list, seed: seedName })
      })
      .catch(error => {
        if (error?.name === 'AbortError' || controller.signal.aborted) return
        setPicked({ status: 'error', items: [], seed: seedName, error: error?.message || 'Could not load picked tracks.' })
      })
    return () => controller.abort()
  }, [pickedSeedKey, pickedReload])

  // Warm the backend's short stream URL cache for the next remote track. This
  // fetches JSON only (no audio bytes). It matters on iPhone, where the next
  // track loads on the same <audio> element when the current one ends, and
  // desktop gapless preload is off. Desktop preload already resolves the next
  // track, so skip the extra request there.
  useEffect(() => {
    if (!html5Current || !queue.length) return undefined
    if (!NATIVE_BACKGROUND_AUDIO && playbackRef.current?.gaplessPreload) return undefined
    const next = prepareTrack(queue[0])
    if (!next || getTrackProvider(next)?.id !== 'ytmusic') return undefined
    const videoId = String(next.videoId || String(next.id || '').replace(/^ytmusic-/, ''))
    if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return undefined
    const controller = new AbortController()
    fetch(`${API_BASE}/ytmusic/stream/${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    }).catch(() => {})
    return () => controller.abort()
  }, [current?.id, html5Current, queue])

  // Gapless preload: buffer the next native track before the current one ends.
  // On iPhone the next track loads on the same playing <audio> element instead.
  useEffect(() => {
    stopPreload()
    if (NATIVE_BACKGROUND_AUDIO || !playback.gaplessPreload || !html5Current || !queue.length) return undefined
    const nextTrack = prepareTrack(queue[0])
    if (!nextTrack || getTrackProvider(nextTrack)?.playbackKind !== 'html5' || !nextTrack.audioUrl) return undefined
    try {
      const preload = new Audio()
      preload.crossOrigin = 'anonymous'
      preload.preload = 'auto'
      preload.src = nextTrack.audioUrl
      preload.load()
      preloadRef.current = preload
    } catch (error) {
      preloadRef.current = null
    }
    return () => stopPreload()
  }, [current?.id, queue, playback.gaplessPreload, html5Current])

  // Playback speed for native audio.
  useEffect(() => {
    if (html5Current) applyPlaybackRate(audioRef.current)
  }, [playback.speed, current?.id, html5Current])

  // Playback speed for the YouTube player.
  useEffect(() => {
    if (html5Current || !current) return
    const controls = youtubeControlsRef.current
    if (controls?.setPlaybackRate) controls.setPlaybackRate(playback.speed)
  }, [playback.speed, youtubeReady, current?.id, html5Current])

  // Sleep timer countdown, volume fade, and stop.
  useEffect(() => {
    if (sleepTimer.mode !== 'minutes' || !sleepTimer.deadline) {
      setSleepRemainingMs(0)
      return undefined
    }
    const tick = () => {
      const remaining = Math.max(0, sleepTimer.deadline - Date.now())
      setSleepRemainingMs(remaining)
      const live = liveRef.current || {}
      const fadeOn = playbackRef.current.sleepFade !== false
      const factor = fadeOn && remaining < SLEEP_FADE_SECONDS * 1000
        ? Math.max(0, remaining / (SLEEP_FADE_SECONDS * 1000))
        : 1
      sleepGainRef.current = factor
      if (live.html5Current) {
        applyMainGain()
        const fade = crossfadeRef.current
        if (fade) setAudioElementGain(fade.clone, Math.max(0, 1 - mainGainRef.current) * factor)
      } else if (live.youtubeCurrent) {
        const controls = youtubeControlsRef.current
        if (controls?.setVolume) {
          try { controls.setVolume(Math.round(volumeRef.current.youtube * factor)) } catch (error) { /* player is not ready */ }
        }
      }
      if (remaining <= 0) stopPlaybackForSleep()
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [sleepTimer.mode, sleepTimer.deadline])

  // While a YouTube track is open, tick so the tracker flushes time only during
  // PLAYING state reported by the official YouTube player.
  useEffect(() => {
    if (!current || html5Current) return undefined
    const timer = window.setInterval(() => trackerRef.current.tick(), 1000)
    return () => window.clearInterval(timer)
  }, [current, html5Current])

  // Native HTML5 audio setup. Desktop browsers route processable audio through
  // the Sound Engine. iPhone and iPad use the direct <audio> output so iOS can
  // keep the media session alive for lock-screen and app-switch playback.
  useEffect(() => {
    audioProgressRef.current.reset()
    clearAudioLoadTimer()

    const audio = audioRef.current

    if (!current || !html5Current || !audio) {
      setAudioLoading(false)
      return
    }

    const provider = getTrackProvider(current)
    const streaming = Boolean(provider?.capabilities.streamingAudio)
    setAudioLoading(streaming)
    setAudioError('')
    setStreamBlocked(false)
    if (streaming) armAudioLoadTimer()

    let cancelled = false
    let context = null
    let handleContextState = null
    lastAudioTimeRef.current = 0
    manualSeekRef.current = false
    wrapSeekPendingRef.current = 0
    if (manualSeekTimerRef.current) {
      window.clearTimeout(manualSeekTimerRef.current)
      manualSeekTimerRef.current = null
    }

    const handoff = NATIVE_BACKGROUND_AUDIO && iosHandoffRef.current === current.id
    if (handoff) iosHandoffRef.current = null

    if (NATIVE_BACKGROUND_AUDIO) {
      // Direct <audio> output keeps the native media type iOS needs for
      // background playback. The handoff path already set src and called play().
      enablePlaybackAudioSession()
      if (!handoff) {
        try {
          audio.src = current.audioUrl
          audio.load()
        } catch (error) {
          if (!cancelled) setAudioError('This audio file could not be loaded in the browser.')
        }
      }
    } else if (engineAppliesToCurrent) {
      // Only providers whose audio is allowed and unprotected go through the Sound Engine.
      const engine = attachAudioElement(audio)
      if (!engine) {
        setAudioError('This browser cannot process HTML5 audio with Web Audio.')
      }

      resumeAudio()
        .then(running => {
          if (!running && !cancelled) setAudioError('Tap play to allow audio output in this browser.')
        })
        .catch(() => {
          if (!cancelled) setAudioError('Tap play to allow audio output in this browser.')
        })

      // Audio focus changes from the operating system suspend or interrupt Web Audio.
      context = getAudioContext()
      if (context) {
        handleContextState = () => {
          if (cancelled) return
          if (context.state === 'running') {
            setAudioError(oldError => (oldError === INTERRUPTION_MESSAGE ? '' : oldError))
            if (!audio.paused) {
              setAudioPlaying(true)
              mediaSessionRef.current.setPlaybackState('playing')
              syncMediaPositionState(true)
            }
          } else {
            setAudioPlaying(false)
            mediaSessionRef.current.setPlaybackState('paused')
            if (context.state === 'interrupted') setAudioError(INTERRUPTION_MESSAGE)
          }
        }
        context.addEventListener('statechange', handleContextState)
      }
    }

    // Track fades (crossfade fade-in, sleep timer fade-out) and playback speed.
    setAudioElementGain(audio, elementGain())
    applyPlaybackRate(audio)

    if (!handoff || audio.paused) {
      const attempt = audio.play()
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch(error => {
          if (!cancelled) handleAudioPlayFailure(error, current.id)
        })
      }
    }

    return () => {
      cancelled = true
      clearAudioLoadTimer()
      if (context && handleContextState) context.removeEventListener('statechange', handleContextState)
      // A handoff already switched this element to the next native track.
      if (iosHandoffRef.current) return
      if (!audio.paused) ignoreNextPauseRef.current = true
      try { audio.pause() } catch (cleanupError) { /* element already removed */ }
    }
  }, [current])

  // ---- Native audio helpers: preload, fades, crossfade, speed, sleep timer ----

  function stopPreload() {
    const preload = preloadRef.current
    preloadRef.current = null
    if (!preload) return
    try {
      preload.removeAttribute('src')
      preload.load()
    } catch (error) {
      // The preload element is already gone.
    }
  }

  function clearAudioLoadTimer() {
    if (audioLoadTimerRef.current) {
      window.clearTimeout(audioLoadTimerRef.current)
      audioLoadTimerRef.current = null
    }
  }

  // A stalled request must never leave the player loading forever. After 20
  // seconds without playback, stop the spinner, explain the delay, and offer
  // Retry and (for remote tracks) the video fallback.
  function armAudioLoadTimer() {
    clearAudioLoadTimer()
    if (typeof window === 'undefined') return
    audioLoadTimerRef.current = window.setTimeout(() => {
      audioLoadTimerRef.current = null
      const provider = getTrackProvider(currentRef.current)
      const audio = audioRef.current
      if (!provider?.capabilities?.streamingAudio) return
      if (audio && !audio.paused && audio.readyState >= 3) return
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false
      setAudioLoading(false)
      setAudioPlaying(false)
      setAudioError(offline
        ? 'You are offline. Reconnect to the internet, then press Retry.'
        : 'This track is taking too long to load. Check your connection and press Retry.')
      if (!offline && typeof provider.toEmbeddedTrack === 'function') setStreamBlocked(true)
      mediaSessionRef.current.setPlaybackState('paused')
    }, 20000)
  }

  // A rejected play() must never leave the player stuck in Loading. AbortError
  // only means a pause, track switch, or system interruption cancelled the
  // pending play. NotAllowedError is the browser autoplay policy, not a stream
  // failure, so clear the load timer and explain what the listener can do.
  function handleAudioPlayFailure(error, expectedId = currentRef.current?.id) {
    const kind = classifyPlayFailure(error)
    if (kind === 'interrupted') return false
    if (expectedId && currentRef.current?.id !== expectedId) return false
    const audio = audioRef.current
    if (audio && !audio.paused && !audio.ended) return false
    clearAudioLoadTimer()
    setAudioLoading(false)
    setAudioPlaying(false)
    if (liveRef.current?.html5Current) mediaSessionRef.current.setPlaybackState('paused')
    // Keep the streamBlocked flag from the media error event so the embedded
    // video fallback stays available after a failed play() promise.
    setAudioError(playFailureMessage(error, getTrackProvider(currentRef.current)))
    return true
  }

  function retryAudio() {
    const audio = audioRef.current
    const track = currentRef.current
    const provider = getTrackProvider(track)
    if (!audio || !track || !liveRef.current?.html5Current) return
    endCrossfade()
    clearAudioLoadTimer()
    audioErrorProbeRef.current += 1
    iosHandoffRef.current = null
    enablePlaybackAudioSession()
    setAudioError('')
    setStreamBlocked(false)
    setAudioPlaying(false)
    const streaming = Boolean(provider?.capabilities?.streamingAudio)
    setAudioLoading(streaming)
    if (webAudioPathRef.current) resumeAudio().catch(() => {})
    try {
      if (track.audioUrl) audio.src = track.audioUrl
      audio.load()
      audio.loop = NATIVE_BACKGROUND_AUDIO
    } catch (error) {
      setAudioError('This audio could not be loaded. Try the video player or another track.')
      setAudioLoading(false)
      return
    }
    applyPlaybackRate(audio)
    setAudioElementGain(audio, elementGain())
    if (streaming) armAudioLoadTimer()
    const attempt = audio.play()
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(error => { handleAudioPlayFailure(error, track.id) })
    }
  }

  function directOutputVolume() {
    if (webAudioPathRef.current) return 1
    const value = Number(soundRef.current?.volume)
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value / 100)) : 0.8
  }

  function elementGain(main = mainGainRef.current, sleep = sleepGainRef.current) {
    return Math.max(0, Math.min(1, directOutputVolume() * main * sleep))
  }

  function applyMainGain() {
    const audio = audioRef.current
    if (audio) setAudioElementGain(audio, elementGain())
  }

  function markManualSeek() {
    manualSeekRef.current = true
    if (manualSeekTimerRef.current) window.clearTimeout(manualSeekTimerRef.current)
    manualSeekTimerRef.current = window.setTimeout(() => {
      manualSeekTimerRef.current = null
      manualSeekRef.current = false
    }, 1500)
  }

  function syncMediaPositionState(force = true) {
    if (!liveRef.current?.html5Current) return
    const audio = audioRef.current
    if (!audio) return
    const now = Date.now()
    if (!force && now - mediaPositionSyncAtRef.current < 900) return
    mediaPositionSyncAtRef.current = now
    const track = currentRef.current
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(track?.duration) || 0
    const position = Number.isFinite(audio.currentTime) ? Math.max(0, audio.currentTime) : 0
    mediaSessionRef.current.setPosition({
      duration,
      position,
      playbackRate: audio.playbackRate || playbackRef.current?.speed || 1,
    })
  }

  function playNativeForMediaSession() {
    if (!liveRef.current?.html5Current) return
    const audio = audioRef.current
    if (!audio) return
    enablePlaybackAudioSession()
    if (webAudioPathRef.current) resumeAudio().catch(() => {})
    audioErrorProbeRef.current += 1
    setAudioError('')
    if (getTrackProvider(currentRef.current)?.capabilities?.streamingAudio && audio.readyState < 3) {
      setAudioLoading(true)
      armAudioLoadTimer()
    }
    const fade = crossfadeRef.current
    if (fade?.clone?.paused && fade.startedAt) {
      try { fade.clone.play().catch(() => {}) } catch (error) { /* clone is done */ }
    }
    const attempt = audio.play()
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(error => { handleAudioPlayFailure(error) })
    }
  }

  function pauseNativeForMediaSession() {
    if (!liveRef.current?.html5Current) return
    const fade = crossfadeRef.current
    if (fade?.clone) { try { fade.clone.pause() } catch (error) { /* clone is done */ } }
    const audio = audioRef.current
    if (audio && !audio.paused) audio.pause()
  }

  function seekNativeForMediaSession(details) {
    if (!liveRef.current?.html5Current) return
    const audio = audioRef.current
    if (!audio) return
    const requested = Number(details?.seekTime)
    if (!Number.isFinite(requested)) return
    const track = currentRef.current
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(track?.duration) || requested
    const target = Math.max(0, Math.min(duration, requested))
    markManualSeek()
    try {
      if (details?.fastSeek && typeof audio.fastSeek === 'function') audio.fastSeek(target)
      else audio.currentTime = target
    } catch (error) {
      try { audio.currentTime = target } catch (innerError) { /* stream is not seekable */ }
    }
    audioProgressRef.current.setCurrent(target)
    syncMediaPositionState(true)
  }

  function resyncNativePlayback() {
    if (!html5Current) return
    const audio = audioRef.current
    if (!audio) return
    enablePlaybackAudioSession()
    // Credit forward media progress made while scripts were suspended.
    if (trackerRef.current.hasActive()) {
      trackerRef.current.noteLocalProgress({
        currentTime: audio.currentTime,
        duration: audio.duration,
        paused: audio.paused,
        seeking: audio.seeking,
        playbackRate: audio.playbackRate,
      })
    }
    const playing = !audio.paused && !audio.ended
    setAudioPlaying(playing)
    if (playing && audio.readyState >= 2) setAudioLoading(false)
    mediaSessionRef.current.setPlaybackState(playing ? 'playing' : 'paused')
    mediaSessionRef.current.refreshActions()
    syncMediaPositionState(true)
  }

  function applyPlaybackRate(audio) {
    if (!audio) return
    const rate = playbackRef.current?.speed || 1
    try {
      audio.defaultPlaybackRate = rate
      audio.playbackRate = rate
      audio.preservesPitch = true
      audio.webkitPreservesPitch = true
    } catch (error) {
      // Playback rate is not available on this element.
    }
  }

  function releaseClone(clone) {
    if (!clone) return
    try { clone.pause() } catch (error) { /* already paused */ }
    try {
      clone.removeAttribute('src')
      clone.load()
    } catch (error) {
      // The clone is already gone.
    }
  }

  // Stops a running crossfade and restores the main element to full gain.
  // With a fade argument, only that crossfade is ended; stale timers do nothing.
  function endCrossfade(fade = null) {
    if (fade && crossfadeRef.current !== fade) return
    const active = fade || crossfadeRef.current
    crossfadeRef.current = null
    mainGainRef.current = 1
    if (active) {
      if (active.timerId) window.clearInterval(active.timerId)
      releaseClone(active.clone)
    }
    applyMainGain()
  }

  // Starts the outgoing track on a second audio element at the same spot, then
  // moves the main element to the next track. The clone fades out while the
  // main element fades in, for the chosen crossfade length.
  function startCrossfade(nextTrack, restQueue) {
    if (NATIVE_BACKGROUND_AUDIO) return
    const audio = audioRef.current
    if (!audio || !current || !nextTrack?.audioUrl) return
    const clone = new Audio()
    clone.crossOrigin = 'anonymous'
    clone.preload = 'auto'
    const fade = {
      clone,
      toId: nextTrack.id,
      nextTrack,
      remainingQueue: Array.isArray(restQueue) ? restQueue : queue.slice(1),
      durationMs: Math.max(500, playback.crossfadeSeconds * 1000),
      startedAt: 0,
      timerId: null,
      cloneStarted: false,
    }
    crossfadeRef.current = fade

    try {
      attachAudioElement(clone)
    } catch (error) {
      // The fade still works through element.volume.
    }
    setAudioElementGain(clone, elementGain(1, sleepGainRef.current))

    const beginClone = () => {
      if (crossfadeRef.current !== fade || fade.cloneStarted) return
      fade.cloneStarted = true
      try {
        const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0
        clone.currentTime = duration > 0 ? Math.min(audio.currentTime, Math.max(0, duration - 0.05)) : audio.currentTime
        clone.playbackRate = audio.playbackRate
      } catch (error) {
        // Start the clone from the beginning if the stream cannot seek.
      }
      const attempt = clone.play()
      if (attempt && typeof attempt.catch === 'function') {
        attempt.catch(() => { if (crossfadeRef.current === fade) endCrossfade(fade) })
      }
    }

    const handoff = () => {
      if (crossfadeRef.current !== fade) return
      ignoreNextPauseRef.current = true
      ignorePauseUntilRef.current = Date.now() + 1000
      try { audio.pause() } catch (error) { /* already paused */ }
      mainGainRef.current = 0
      // Count listening time up to the handoff point. Passing the track
      // duration here would drop the last few seconds as a seek-sized jump.
      trackerRef.current.complete({
        currentTime: audio.currentTime,
        duration: audio.duration,
        paused: false,
        seeking: false,
        playbackRate: audio.playbackRate,
      })
      beginTrack(nextTrack, 'queue')
      setAudioError('')
      setCurrent(nextTrack)
      setQueue(fade.remainingQueue)
      markPlayed(nextTrack)
    }

    clone.addEventListener('loadedmetadata', beginClone, { once: true })
    clone.addEventListener('playing', handoff, { once: true })
    clone.addEventListener('ended', () => endCrossfade(fade), { once: true })
    clone.addEventListener('error', () => endCrossfade(fade), { once: true })

    clone.src = current.audioUrl
    clone.load()
    if (clone.readyState >= 1) beginClone()
  }

  // Called from the main audio's play event when it starts the next track.
  function maybeStartFadeIn() {
    const fade = crossfadeRef.current
    if (!fade || fade.startedAt || !current || fade.toId !== current.id) return
    fade.startedAt = Date.now()
    const tick = () => {
      if (crossfadeRef.current !== fade) return
      const progress = Math.min(1, Math.max(0, (Date.now() - fade.startedAt) / fade.durationMs))
      mainGainRef.current = progress
      const sleep = sleepGainRef.current
      setAudioElementGain(audioRef.current, elementGain(progress, sleep))
      setAudioElementGain(fade.clone, elementGain(Math.max(0, 1 - progress), sleep))
      if (progress >= 1) endCrossfade(fade)
    }
    fade.timerId = window.setInterval(tick, 50)
    tick()
  }

  // Starts a crossfade shortly before a native track ends.
  function maybeStartCrossfade(audio) {
    if (NATIVE_BACKGROUND_AUDIO) return
    const seconds = playback.crossfadeSeconds
    if (!seconds || seconds <= 0 || crossfadeRef.current) return
    if (!current || !html5Current || !audio || audio.paused || audio.seeking) return
    if (sleepTimer.mode === 'afterTrack') return
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return
    if (audio.currentTime < 1) return
    const remaining = audio.duration - audio.currentTime
    if (remaining > seconds || remaining <= 0.25) return
    if (!queue.length || !current.audioUrl) return
    // Shuffle picks any queued HTML5 track; otherwise the first queued track is next.
    const accept = shuffleOn
      ? candidate => {
          const prepared = prepareTrack(candidate)
          return Boolean(prepared && getTrackProvider(prepared)?.playbackKind === 'html5' && prepared.audioUrl)
        }
      : null
    const pick = pickNextFromQueue(queue, { shuffle: shuffleOn, accept })
    if (!pick) return
    const nextTrack = prepareTrack(pick.track)
    if (!nextTrack || getTrackProvider(nextTrack)?.playbackKind !== 'html5' || !nextTrack.audioUrl) return
    startCrossfade(nextTrack, pick.rest)
  }

  function resetSleepGain() {
    sleepGainRef.current = 1
    applyMainGain()
    const fade = crossfadeRef.current
    if (fade) setAudioElementGain(fade.clone, Math.max(0, 1 - mainGainRef.current))
    const controls = youtubeControlsRef.current
    if (controls?.setVolume) {
      try { controls.setVolume(Math.round(volumeRef.current.youtube)) } catch (error) { /* player is not ready */ }
    }
  }

  function startSleepMinutes(minutes) {
    const value = Math.round(Number(minutes))
    if (!Number.isFinite(value) || value <= 0) return
    resetSleepGain()
    setSleepTimer({ mode: 'minutes', minutes: value, deadline: Date.now() + value * 60000 })
  }

  function startSleepAfterTrack() {
    resetSleepGain()
    setSleepTimer({ mode: 'afterTrack', minutes: null, deadline: null })
  }

  function changeSleepFade(enabled) {
    setPlayback(old => ({ ...old, sleepFade: Boolean(enabled) }))
    resetSleepGain()
  }

  function cancelSleepTimer() {
    setSleepTimer({ mode: 'off', minutes: null, deadline: null })
    setSleepRemainingMs(0)
    resetSleepGain()
  }

  function stopPlaybackForSleep() {
    const live = liveRef.current || {}
    if (live.html5Current) {
      const fade = crossfadeRef.current
      if (fade?.clone) { try { fade.clone.pause() } catch (error) { /* clone is done */ } }
      const audio = audioRef.current
      if (audio && !audio.paused) { try { audio.pause() } catch (error) { /* already paused */ } }
    } else if (live.youtubeCurrent) {
      const controls = youtubeControlsRef.current
      if (controls?.pause) { try { controls.pause() } catch (error) { /* player is not ready */ } }
    }
    setSleepTimer({ mode: 'off', minutes: null, deadline: null })
    setSleepRemainingMs(0)
    resetSleepGain()
    showToast('Sleep timer ended. Playback paused.')
  }

  async function search(term = query, options = {}) {
    const clean = term.trim()

    if (!clean) {
      setError('Type an artist, song, or genre to search.')
      setErrorRetryable(false)
      setActiveTab('Search')
      setSearchMode(true)
      setDetailStack([])
      writeHistory(searchPath('', sourceRef.current), { detailStack: [] })
      return
    }

    // A new search cancels the older request so slow responses cannot win.
    searchAbortRef.current?.abort()
    const controller = new AbortController()
    searchAbortRef.current = controller

    const requested = options.sourceId || sourceRef.current
    const targetId = resolveSearchProviderId(requested)
    const provider = PROVIDERS[targetId]
    searchedQueryRef.current = clean
    sourceRef.current = targetId

    setQuery(clean)
    setSearchMode(true)
    setActiveTab('Search')
    setDetailStack([])
    setLoading(true)
    setError('')
    setErrorRetryable(false)
    setSearchedQuery(clean)
    setSearchArtists([])
    setSearchAlbums([])
    setSource(targetId)
    if (!options.keepUrl) writeHistory(searchPath(clean, targetId), { detailStack: [] })

    let resultsShown = false
    try {
      const items = await provider.search(clean, { apiBase: API_BASE, signal: controller.signal })
      if (controller.signal.aborted) return
      resultsShown = true
      // Show song results right away. Artists and releases fill in when ready,
      // so a slow extra lookup never delays the tracks the listener asked for.
      setResults(items)
      setLoading(false)
      // Only successful searches enter the history.
      setSearchHistory(old => addSearchTerm(old, clean))
      searchExtras(provider, clean, controller.signal)
        .then(extras => {
          if (controller.signal.aborted) return
          setSearchArtists(extras.artists)
          setSearchAlbums(extras.albums)
        })
        .catch(() => {})
        .finally(() => {
          if (searchAbortRef.current === controller) searchAbortRef.current = null
        })
    } catch (e) {
      if (e?.name === 'AbortError' || controller.signal.aborted) return
      setError(e.message || 'Could not search right now.')
      setErrorRetryable(true)
      setResults([])
      setSearchArtists([])
      setSearchAlbums([])
    } finally {
      if (searchAbortRef.current === controller && !resultsShown) {
        searchAbortRef.current = null
        setLoading(false)
      }
      // After results are shown, the controller stays current until the extras
      // settle, so a new search can abort pending artist and album requests.
    }
  }

  // Switching source starts a clean search for that provider; the old request is cancelled.
  function changeSource(id) {
    if (!PROVIDERS[id] || id === source) return
    searchAbortRef.current?.abort()
    searchAbortRef.current = null
    sourceRef.current = id
    searchedQueryRef.current = ''
    setLoading(false)
    setSource(id)
    setError('')
    setErrorRetryable(false)
    setSearchedQuery('')
    setResults([])
    setSearchArtists([])
    setSearchAlbums([])
    if (activeTab === 'Search' || searchMode) {
      writeHistory(searchPath('', id), { replace: true, detailStack: [] })
    }
  }

  // Fallback for a YouTube Music stream that cannot play:
  // play the same video in the embedded YouTube player. The rest of the
  // queue and the session list stay as they are.
  function playInEmbedded(track) {
    if (!track) return
    const provider = getTrackProvider(track)
    const embedded = typeof provider?.toEmbeddedTrack === 'function' ? provider.toEmbeddedTrack(track) : null
    if (!embedded) return
    iosHandoffRef.current = null
    endCrossfade()
    const cycle = Array.isArray(queueCycleRef.current) ? queueCycleRef.current : []
    queueCycleRef.current = cycle.some(item => item.id === track.id)
      ? cycle.map(item => (item.id === track.id ? embedded : item))
      : [embedded, ...cycle]
    setStreamBlocked(false)
    setAudioError('')
    beginTrack(embedded, lastPlaySourceRef.current || 'queue')
    setCurrent(embedded)
    markPlayed(embedded)
  }

  function markPlayed(item) {
    const saved = toCatalogTrack(item)
    if (!saved) return
    setRecent(old => [saved, ...old.filter(track => track.id !== saved.id)].slice(0, RECENT_LIMIT))
  }

  function beginTrack(item, source = 'unknown') {
    if (!item) return
    audioErrorProbeRef.current += 1
    const cleanSource = source || 'unknown'
    lastPlaySourceRef.current = cleanSource
    lastAudioTimeRef.current = 0
    manualSeekRef.current = false
    wrapSeekPendingRef.current = 0
    if (manualSeekTimerRef.current) {
      window.clearTimeout(manualSeekTimerRef.current)
      manualSeekTimerRef.current = null
    }
    const tracker = trackerRef.current
    const audio = audioRef.current

    // Capture the last played slice before the current local file is replaced.
    if (tracker.hasActive() && audio && html5Current) {
      tracker.noteLocalProgress({
        currentTime: audio.currentTime,
        duration: audio.duration,
        paused: false,
        seeking: audio.seeking,
        playbackRate: audio.playbackRate,
      })
    }

    tracker.startTrack(item, { source: cleanSource, providerId: getTrackProvider(item)?.id })
    clearPendingSeek()
    setYoutubePlaying(false)
    setYoutubeReady(false)
    setYoutubeError(null)
    youtubeProgressRef.current.reset()
    youtubeControlsRef.current = null
    setPlayToken(value => value + 1)
    setAudioLoading(false)
    clearAudioLoadTimer()
    setStreamBlocked(false)

    // Every new YouTube track opens the visible video window.
    setVideoVisible(true)
    if (getTrackProvider(item)?.playbackKind === 'html5') {
      leaveVideoFullscreen()
      setVideoMode('mini')
    }
  }

  function play(item, list = results, source = 'search') {
    const chosen = prepareTrack(item)
    if (!chosen) return
    iosHandoffRef.current = null
    endCrossfade()

    const sourceList = (Array.isArray(list) ? list : []).map(prepareTrack).filter(Boolean)
    const ordered = sourceList.some(track => track.id === chosen.id)
      ? sourceList
      : [chosen, ...sourceList.filter(track => track.id !== chosen.id)]

    // Session list in display order: upcoming tracks follow the chosen track.
    const cycle = []
    const seen = new Set()
    for (const track of ordered) {
      if (!track || !track.id || seen.has(track.id)) continue
      seen.add(track.id)
      cycle.push(track)
    }
    if (!seen.has(chosen.id)) cycle.unshift(chosen)

    const startIndex = Math.max(0, cycle.findIndex(track => track.id === chosen.id))

    queueCycleRef.current = cycle
    beginTrack(chosen, source)
    setCurrent(chosen)
    setQueue(cycle.slice(startIndex + 1))
    if (typeof window !== 'undefined' && window.innerWidth > 1280) setShowQueue(true)
    setAudioError('')
    markPlayed(chosen)
  }

  function restartCurrent() {
    endCrossfade()
    if (html5Current) {
      const audio = audioRef.current
      if (audio) {
        enablePlaybackAudioSession()
        markManualSeek()
        try { audio.currentTime = 0 } catch (restartError) { /* stream is not seekable */ }
        audioProgressRef.current.setCurrent(0)
        lastAudioTimeRef.current = 0
        if (webAudioPathRef.current) resumeAudio().catch(() => {})
        const attempt = audio.play()
        if (attempt && typeof attempt.catch === 'function') {
          attempt.catch(error => { handleAudioPlayFailure(error) })
        }
      }
      return
    }

    if (current) {
      const controls = youtubeControlsRef.current
      if (!videoVisible) {
        setVideoVisible(true)
        setVideoMode('mini')
        if (controls?.seekTo) {
          window.setTimeout(() => {
            controls.seekTo(0)
            controls.play()
          }, 90)
          trackerRef.current.notePlayerSeek(0)
        }
        return
      }
      if (controls?.seekTo) {
        controls.seekTo(0)
        controls.play()
        trackerRef.current.notePlayerSeek(0)
        return
      }
      showToast('Use the play button in the video window to restart this video.')
    }
  }

  function pickNextOnEnd() {
    if (!current) return null
    if (queue.length) {
      const pick = pickNextFromQueue(queue, { shuffle: shuffleOn })
      if (pick) return { track: pick.track, rest: pick.rest }
    }
    if (repeatOn) {
      // Repeat queue: wrap back to the start of the list that started this session.
      const cycle = queueCycleRef.current || []
      const pick = pickRepeatWrap(cycle, current.id, { shuffle: shuffleOn })
      if (pick) return { track: pick.track, rest: cycle.filter(track => track.id !== pick.track.id) }
    }
    return null
  }

  function startNextTrack(track, restQueue, source = 'queue') {
    if (!track) return
    // On iPhone, switch native tracks on the same playing <audio> element so
    // the lock-screen session does not close between tracks.
    if (
      NATIVE_BACKGROUND_AUDIO &&
      liveRef.current?.html5Current &&
      audioRef.current &&
      track.audioUrl &&
      getTrackProvider(track)?.playbackKind === 'html5' &&
      handoffNativeTrack(track, restQueue, source)
    ) {
      return
    }
    beginTrack(track, source)
    setCurrent(track)
    if (restQueue !== undefined) setQueue(restQueue)
    markPlayed(track)
  }

  function handoffNativeTrack(target, restQueue, source = 'queue') {
    const audio = audioRef.current
    const provider = getTrackProvider(target)
    if (!audio || !target?.audioUrl || provider?.playbackKind !== 'html5') return false
    const wasPlaying = !audio.paused && !audio.ended
    enablePlaybackAudioSession()
    endCrossfade()
    iosHandoffRef.current = target.id
    if (wasPlaying) {
      ignoreNextPauseRef.current = true
      ignorePauseUntilRef.current = Date.now() + 1200
    }
    beginTrack(target, source)
    setAudioError('')
    audioProgressRef.current.reset()
    setAudioLoading(false)
    clearAudioLoadTimer()
    lastAudioTimeRef.current = 0
    manualSeekRef.current = false
    try { audio.pause() } catch (pauseError) { /* element is already paused */ }
    try {
      audio.src = target.audioUrl
      audio.load()
      audio.loop = true
    } catch (loadError) {
      iosHandoffRef.current = null
      ignoreNextPauseRef.current = false
      ignorePauseUntilRef.current = 0
      return false
    }
    applyPlaybackRate(audio)
    setAudioElementGain(audio, elementGain())
    setCurrent(target)
    if (restQueue !== undefined) setQueue(restQueue)
    markPlayed(target)
    const attempt = audio.play()
    if (attempt && typeof attempt.catch === 'function') {
      attempt.catch(error => {
        if (classifyPlayFailure(error) === 'interrupted') {
          ignoreNextPauseRef.current = false
          ignorePauseUntilRef.current = 0
          return
        }
        if (iosHandoffRef.current === target.id) iosHandoffRef.current = null
        ignoreNextPauseRef.current = false
        ignorePauseUntilRef.current = 0
        handleAudioPlayFailure(error, null)
      })
    }
    return true
  }

  function handleNativeTrackWrap(audio, fromTime) {
    endCrossfade()
    setAudioPlaying(false)
    setAudioLoading(false)
    audioProgressRef.current.setCurrent(0)
    setStreamBlocked(false)
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(current?.duration) || 0
    trackerRef.current.complete({
      currentTime: fromTime,
      duration,
      paused: false,
      seeking: false,
      playbackRate: audio.playbackRate,
    })
    mediaSessionRef.current.setPlaybackState('paused')

    if (sleepTimer.mode === 'afterTrack') {
      setSleepTimer({ mode: 'off', minutes: null, deadline: null })
      setSleepRemainingMs(0)
      try { audio.pause() } catch (error) { /* element is already paused */ }
      mediaSessionRef.current.clearPosition()
      showToast('Sleep timer ended after this track.')
      return
    }

    const advance = pickNextOnEnd()
    if (!advance) {
      if (repeatOn && current) {
        // Repeat queue with only this track in the session: the looping native
        // element already wrapped to the start. Keep it playing and count a
        // fresh play instead of stopping at the end.
        beginTrack(current, 'queue')
        enablePlaybackAudioSession()
        setAudioError('')
        setAudioPlaying(true)
        setAudioLoading(false)
        mediaSessionRef.current.refreshActions()
        mediaSessionRef.current.setPlaybackState('playing')
        syncMediaPositionState(true)
        const attempt = audio.play()
        if (attempt && typeof attempt.catch === 'function') {
          attempt.catch(error => { handleAudioPlayFailure(error, current.id) })
        }
        return
      }
      try { audio.pause() } catch (error) { /* element is already paused */ }
      mediaSessionRef.current.clearPosition()
      return
    }

    const target = prepareTrack(advance.track)
    if (target && getTrackProvider(target)?.playbackKind === 'html5' && target.audioUrl) {
      handoffNativeTrack(target, advance.rest, 'queue')
      return
    }
    try { audio.pause() } catch (error) { /* element is already paused */ }
    if (!target) return
    beginTrack(target, 'queue')
    setCurrent(target)
    setQueue(advance.rest)
    markPlayed(target)
  }

  function next() {
    endCrossfade()
    if (!queue.length) {
      if (!repeatOn || !current) {
        if (current) showToast('No more tracks in the queue.')
        return
      }

      // Repeat queue: wrap back to the start of the list that started this session.
      const cycle = queueCycleRef.current || []
      const pick = pickRepeatWrap(cycle, current.id, { shuffle: shuffleOn })

      if (pick) {
        startNextTrack(pick.track, cycle.filter(track => track.id !== pick.track.id), 'queue')
        return
      }

      restartCurrent()
      return
    }

    const pick = pickNextFromQueue(queue, { shuffle: shuffleOn })
    if (!pick) return

    startNextTrack(pick.track, pick.rest, 'queue')
  }

  function previous() {
    endCrossfade()
    if (!current) return

    // Restart a local track that has played for a while before stepping back.
    if (html5Current) {
      const audio = audioRef.current
      if (audio && Number.isFinite(audio.currentTime) && audio.currentTime > 3) {
        restartCurrent()
        return
      }
    }

    // Step back through the session list (search results, queue, playlist, or local files).
    const cycle = queueCycleRef.current || []
    const index = cycle.findIndex(track => track.id === current.id)
    let target = null

    if (index > 0) target = cycle[index - 1]
    else if (index === 0 && repeatOn && cycle.length > 1) target = cycle[cycle.length - 1]

    if (!target || target.id === current.id) {
      showToast('No previous track in this session.')
      return
    }

    // Put the current track back at the front of the queue so Next returns to it.
    const restQueue = [current, ...queue.filter(track => track.id !== current.id && track.id !== target.id)]
    startNextTrack(target, restQueue, 'queue')
  }

  function showToast(message) {
    setToast(message)
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 2600)
  }

  function toggleFavorite(item) {
    if (!item || getTrackProvider(item)?.id === 'local') return

    setFavorites(old =>
      old.some(track => track.id === item.id)
        ? old.filter(track => track.id !== item.id)
        : [item, ...old]
    )
  }

  // Playlist edits save to the existing alltunes-playlists-v1 key first.
  // The screen changes only after the browser confirms the save worked.
  // If another tab changed the stored value first, sync instead of overwriting it.
  function commitPlaylists(next) {
    const result = savePlaylistsIfUnchanged(next, playlistsRawRef.current)
    if (result.status === 'conflict') {
      const synced = loadPlaylists()
      playlistsRef.current = synced
      setPlaylists(synced)
      playlistsRawRef.current = getStoredPlaylistsRaw()
      showToast('Playlists changed in another tab. Review them and try again.')
      return { ok: false, reason: 'conflict' }
    }
    if (result.status !== 'saved') {
      showToast('Could not save playlists. Browser storage may be full or blocked.')
      return { ok: false, reason: 'failed' }
    }
    playlistsRawRef.current = result.raw
    playlistsRef.current = next
    setPlaylists(next)
    return { ok: true, reason: '' }
  }

  function createPlaylist(name, firstTrack) {
    const clean = normalizePlaylistName(name)
    if (!clean) return null

    const id = makePlaylistId()
    const tracks = []
    const track = toCatalogTrack(firstTrack)
    if (track) tracks.push(track)

    const next = [{ id, name: clean, tracks, createdAt: Date.now() }, ...playlistsRef.current]
    if (!commitPlaylists(next).ok) return null
    return id
  }

  function renamePlaylist(id, name) {
    const clean = normalizePlaylistName(name)
    if (!clean) return false
    const next = playlistsRef.current.map(playlist => (
      playlist.id === id ? { ...playlist, name: clean } : playlist
    ))
    return commitPlaylists(next).ok
  }

  function deletePlaylist(id) {
    const next = playlistsRef.current.filter(playlist => playlist.id !== id)
    if (next.length === playlistsRef.current.length) return false
    return commitPlaylists(next).ok
  }

  function addTrackToPlaylist(id, item) {
    const track = toCatalogTrack(item)
    if (!track) return false

    const target = playlistsRef.current.find(playlist => playlist.id === id)
    if (!target || target.tracks.some(saved => saved.id === track.id)) return false

    const next = playlistsRef.current.map(playlist => (
      playlist.id === id
        ? { ...playlist, tracks: [...playlist.tracks, track] }
        : playlist
    ))
    return commitPlaylists(next).ok
  }

  function removeTrackFromPlaylist(id, trackId) {
    const next = playlistsRef.current.map(playlist => (
      playlist.id === id
        ? { ...playlist, tracks: playlist.tracks.filter(track => track.id !== trackId) }
        : playlist
    ))
    return commitPlaylists(next).ok
  }

  function exportPlaylists() {
    try {
      const json = serializePlaylistBackup(playlistsRef.current)
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `alltunes-playlists-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      return true
    } catch (error) {
      console.warn('AllTunes: could not export playlists.', error)
      showToast('Could not export playlists.')
      return false
    }
  }

  function importPlaylists(imported, mode) {
    const plan = planPlaylistImport(playlistsRef.current, imported, mode)
    if (!plan) return { ok: false, error: 'Choose merge or replacement.' }
    if (mode === 'merge' && plan.addedCount === 0) return { ok: true, plan }
    const saved = commitPlaylists(plan.playlists)
    if (!saved.ok) {
      return {
        ok: false,
        error: saved.reason === 'conflict'
          ? 'Playlists changed in another tab. Review them and try again.'
          : 'Could not save playlists. Browser storage may be full or blocked.',
      }
    }
    if (mode === 'replace') {
      showToast('Playlists restored from backup.')
    } else {
      showToast(`Imported ${plan.addedCount} ${plan.addedCount === 1 ? 'playlist' : 'playlists'}.`)
    }
    return { ok: true, plan }
  }

  function playPlaylist(id) {
    const playlist = playlists.find(item => item.id === id)
    if (!playlist || !playlist.tracks.length) {
      showToast('Add tracks to this playlist first.')
      return
    }
    play(playlist.tracks[0], playlist.tracks, 'playlist')
  }

  function playFavorites() {
    if (!favorites.length) return
    play(favorites[0], favorites, 'favorites')
  }

  function applyPreset(id) {
    const preset = PRESETS[id]
    if (!preset) return

    setSound(old => ({
      ...old,
      presetId: id,
      bands: [...preset.bands],
      bassEnabled: preset.bassEnabled,
      bassLevel: preset.bassLevel,
      clarity: preset.clarity,
    }))
  }

  function changeBand(index, value) {
    setSound(old => {
      const bands = old.bands.map((gain, i) => (i === index ? value : gain))
      const next = { ...old, bands }
      next.presetId = matchPreset(next) || 'custom'
      return next
    })
  }

  function changeBassLevel(value) {
    setSound(old => {
      const next = { ...old, bassLevel: value }
      next.presetId = matchPreset(next) || 'custom'
      return next
    })
  }

  function changeClarity(value) {
    setSound(old => {
      const next = { ...old, clarity: value }
      next.presetId = matchPreset(next) || 'custom'
      return next
    })
  }

  function toggleBass() {
    setSound(old => {
      const next = { ...old, bassEnabled: !old.bassEnabled }
      next.presetId = matchPreset(next) || 'custom'
      return next
    })
  }

  function changeVolume(value) {
    setSound(old => ({ ...old, volume: value }))
  }

  function toggleEngine() {
    setSound(old => ({ ...old, enabled: !old.enabled }))
    if (webAudioPathRef.current) resumeAudio().catch(() => {})
  }

  function resetSound() {
    setSound({ ...DEFAULT_STATE, bands: [...DEFAULT_STATE.bands] })
  }

  function togglePlayback() {
    if (html5Current) {
      const audio = audioRef.current
      if (!audio) return

      if (audio.paused) {
        enablePlaybackAudioSession()
        if (webAudioPathRef.current) resumeAudio().catch(() => {})
        audioErrorProbeRef.current += 1
        setAudioError('')
        if (getTrackProvider(current)?.capabilities?.streamingAudio && audio.readyState < 3) {
          setAudioLoading(true)
          armAudioLoadTimer()
        }
        const fade = crossfadeRef.current
        if (fade?.clone?.paused && fade.startedAt) {
          try { fade.clone.play().catch(() => {}) } catch (error) { /* clone is done */ }
        }
        const attempt = audio.play()
        if (attempt && typeof attempt.catch === 'function') {
          attempt.catch(error => { handleAudioPlayFailure(error, current.id) })
        }
      } else {
        // If Web Audio lost audio focus, try to resume it before pausing.
        if (webAudioPathRef.current) {
          const context = getAudioContext()
          if (context && context.state !== 'running') {
            resumeAudio()
              .then(running => {
                if (running && !audio.paused) {
                  setAudioError('')
                  setAudioPlaying(true)
                  mediaSessionRef.current.setPlaybackState('playing')
                }
              })
              .catch(() => {})
            return
          }
        }
        const fade = crossfadeRef.current
        if (fade?.clone) { try { fade.clone.pause() } catch (error) { /* clone is done */ } }
        audio.pause()
      }
      return
    }

    if (!current) return

    const controls = youtubeControlsRef.current
    if (!videoVisible) {
      setVideoVisible(true)
      setVideoMode('mini')
      if (controls) {
        window.setTimeout(() => { controls.play() }, 90)
        return
      }
      if (!youtubeReady) return
    }
    if (!controls) {
      if (youtubeError === 'api-unavailable') showToast('Use the play button in the video window to start this video.')
      else if (youtubeError) showToast('This video cannot play here. Reload the video player or pick another track.')
      else if (youtubeReady) showToast('Use the play button in the video window to start this video.')
      else showToast('The video player is still loading.')
      return
    }
    if (youtubePlaying) controls.pause()
    else controls.play()
  }

  // Reads tags and durations before a local file becomes a track, so the
  // library can show the real title, artist, album, cover, and length.
  async function prepareLocalTracks(files) {
    const isSupported = typeof PROVIDERS.local.isSupportedFile === 'function'
      ? PROVIDERS.local.isSupportedFile
      : () => true
    const supported = files.filter(file => isSupported(file))
    if (!supported.length) return []

    const metas = await Promise.all(supported.map(async file => {
      const meta = await readLocalMetadata(file)
      let pictureUrl = ''
      if (meta.picture?.data?.length) {
        try {
          const blob = new Blob([meta.picture.data], { type: meta.picture.mime || 'image/jpeg' })
          pictureUrl = URL.createObjectURL(blob)
          localCoverUrlsRef.current.add(pictureUrl)
        } catch (error) {
          pictureUrl = ''
        }
      }
      return { ...meta, pictureUrl }
    }))

    const items = PROVIDERS.local.createTracks(supported, file => {
      const url = URL.createObjectURL(file)
      localUrlsRef.current.add(url)
      return url
    }, metas)

    return Promise.all(items.map(async item => {
      if (item.duration > 0) return item
      const duration = await readAudioDuration(item.audioUrl)
      return duration > 0 ? { ...item, duration: Math.round(duration) } : item
    }))
  }

  async function playLocalFiles(event) {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length) return

    setLocalLoading(true)
    setAudioError('')
    let items = []
    try {
      items = await prepareLocalTracks(files)
    } catch (error) {
      items = []
    }
    setLocalLoading(false)

    if (!items.length) {
      setAudioError('Choose an audio file such as MP3, WAV, OGG, or M4A.')
      return
    }

    setLocalLibrary(old => {
      const seen = new Set(old.map(track => track.id))
      return [...old, ...items.filter(track => !seen.has(track.id))].slice(-200)
    })
    play(items[0], items, 'local')
    setSource('local')
    setShowSound(false)
  }

  function handleAudioPlay() {
    clearAudioLoadTimer()
    audioErrorProbeRef.current += 1
    setAudioPlaying(true)
    setAudioLoading(false)
    setAudioError('')
    setStreamBlocked(false)
    ignoreNextPauseRef.current = false
    const audio = audioRef.current
    if (audio) lastAudioTimeRef.current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
    if (liveRef.current?.html5Current) {
      enablePlaybackAudioSession()
      mediaSessionRef.current.refreshActions()
      mediaSessionRef.current.setPlaybackState('playing')
      syncMediaPositionState(true)
    }
    const tracker = trackerRef.current
    if (html5Current && current) {
      const provider = getTrackProvider(current)
      if (!tracker.hasActive()) {
        // A replay after completion, or playback started outside Play/Next.
        const remembered = lastPlaySourceRef.current
        const fallback = provider?.id === 'local' ? 'local' : 'queue'
        const source = remembered && remembered !== 'unknown' ? remembered : fallback
        lastPlaySourceRef.current = source
        tracker.startTrack(current, { source, providerId: provider?.id })
      } else {
        tracker.resume()
      }
    }
    maybeStartFadeIn()
  }

  function handleAudioPause() {
    clearAudioLoadTimer()
    setAudioPlaying(false)
    setAudioLoading(false)
    if (ignoreNextPauseRef.current || Date.now() < ignorePauseUntilRef.current) {
      // Pause fired by the track cleanup or a crossfade handoff.
      ignoreNextPauseRef.current = false
      ignorePauseUntilRef.current = 0
      return
    }
    const audio = audioRef.current
    if (liveRef.current?.html5Current) {
      mediaSessionRef.current.setPlaybackState('paused')
      syncMediaPositionState(true)
    }
    if (audio?.ended) return
    trackerRef.current.pause(audio ? {
      currentTime: audio.currentTime,
      duration: audio.duration,
      seeking: audio.seeking,
      playbackRate: audio.playbackRate,
    } : undefined)
  }

  function handleAudioEnded() {
    endCrossfade()
    clearAudioLoadTimer()
    setAudioPlaying(false)
    setAudioLoading(false)
    audioProgressRef.current.setCurrent(0)
    const audio = audioRef.current
    // Only a real media `ended` event marks a track as completed (local files and native streams).
    trackerRef.current.complete(audio ? {
      currentTime: audio.currentTime,
      duration: audio.duration,
      seeking: audio.seeking,
      playbackRate: audio.playbackRate,
    } : undefined)

    mediaSessionRef.current.setPlaybackState('paused')

    if (sleepTimer.mode === 'afterTrack') {
      setSleepTimer({ mode: 'off', minutes: null, deadline: null })
      setSleepRemainingMs(0)
      mediaSessionRef.current.clearPosition()
      showToast('Sleep timer ended after this track.')
      return
    }

    // Move to the next queued track at the end of a file. Repeat queue wraps
    // back to the start of the session list.
    const advance = pickNextOnEnd()
    if (!advance) {
      if (repeatOn && current) {
        // Repeat queue with only this track in the session.
        restartCurrent()
        return
      }
      mediaSessionRef.current.clearPosition()
      return
    }
    startNextTrack(advance.track, advance.rest, 'queue')
  }

  function handleAudioError() {
    endCrossfade()
    clearAudioLoadTimer()
    const provider = getTrackProvider(current)
    const failedTrack = current
    const probeToken = audioErrorProbeRef.current + 1
    audioErrorProbeRef.current = probeToken
    setAudioPlaying(false)
    setAudioLoading(false)
    mediaSessionRef.current.setPlaybackState('paused')
    syncMediaPositionState(true)
    trackerRef.current.endActive('stopped')

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStreamBlocked(false)
      setAudioError('You are offline. Reconnect to the internet, then press Retry.')
      return
    }

    setAudioError(audioErrorMessage(provider))

    // Remote streams explain the block and offer the embedded YouTube
    // player as a fallback when the provider supports both.
    if (typeof provider?.describeStreamError === 'function' && typeof provider?.toEmbeddedTrack === 'function') {
      setStreamBlocked(true)
      Promise.resolve(provider.describeStreamError(failedTrack))
        .then(message => {
          if (probeToken !== audioErrorProbeRef.current) return
          if (message && currentRef.current?.id === failedTrack?.id) setAudioError(message)
        })
        .catch(() => {})
    }
  }

  function handleTimeUpdate(event) {
    const audio = event.currentTarget
    lastAudioTimeRef.current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0
    audioProgressRef.current.setCurrent(audio.currentTime || 0)
    syncMediaPositionState(false)
    trackerRef.current.noteLocalProgress({
      currentTime: audio.currentTime,
      duration: audio.duration,
      paused: audio.paused,
      seeking: audio.seeking,
      playbackRate: audio.playbackRate,
    })
    maybeStartCrossfade(audio)
  }

  function handleDurationChange(event) {
    const audio = event.currentTarget
    const value = audio.duration
    audioProgressRef.current.setDuration(Number.isFinite(value) && value > 0 ? value : 0)
    syncMediaPositionState(true)
    if (Number.isFinite(value) && value > 0) {
      trackerRef.current.noteLocalProgress({
        currentTime: audio.currentTime,
        duration: value,
        paused: true,
        seeking: audio.seeking,
      })
    }
  }

  // Native streams such as YouTube Music can buffer while the track loads or seeks.
  // A paused element is not waiting to play: this keeps a blocked autoplay
  // rejection from re-arming the loader timer when loadstart or waiting fires
  // later for the preloaded source.
  function handleAudioBuffering(event) {
    const provider = getTrackProvider(current)
    if (!provider?.capabilities?.streamingAudio) return
    const audio = event?.currentTarget || audioRef.current
    if (audio && audio.paused) return
    setAudioLoading(true)
    armAudioLoadTimer()
  }

  function handleAudioReady() {
    clearAudioLoadTimer()
    setAudioLoading(false)
    if (liveRef.current?.html5Current) {
      enablePlaybackAudioSession()
      // Re-register on every playing event so iOS takes the lock-screen controls.
      mediaSessionRef.current.refreshActions()
      const audio = audioRef.current
      const playing = Boolean(audio && !audio.paused && !audio.ended)
      if (playing) {
        setAudioPlaying(true)
        mediaSessionRef.current.setPlaybackState('playing')
      }
      syncMediaPositionState(true)
    }
  }

  function handleAudioSeeking(event) {
    const audio = event.currentTarget
    // On iPhone the native element loops to keep the audio session alive.
    // A wrap from the end to the start is treated as the track ending.
    if (NATIVE_BACKGROUND_AUDIO && audio.loop && !iosHandoffRef.current) {
      const fromTime = lastAudioTimeRef.current
      const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0
      if (isLoopWrapSeek({ fromTime, toTime: audio.currentTime, duration, manual: manualSeekRef.current })) {
        wrapSeekPendingRef.current = Date.now()
        handleNativeTrackWrap(audio, fromTime)
        return
      }
    }
    trackerRef.current.beginSeek()
  }

  function handleAudioSeeked(event) {
    const audio = event.currentTarget
    const wrapAt = wrapSeekPendingRef.current
    if (wrapAt && Date.now() - wrapAt < 1500) {
      wrapSeekPendingRef.current = 0
      manualSeekRef.current = false
      return
    }
    wrapSeekPendingRef.current = 0
    manualSeekRef.current = false
    if (manualSeekTimerRef.current) {
      window.clearTimeout(manualSeekTimerRef.current)
      manualSeekTimerRef.current = null
    }
    trackerRef.current.endSeek(audio.currentTime)
    syncMediaPositionState(true)
  }

  // State events from the official YouTube IFrame player.
  function handleYouTubeState(state, info) {
    if (!current || html5Current) return
    const tracker = trackerRef.current

    // Ignore late events from an older player after a track switch.
    const activeId = tracker.getActiveTrackId()
    if (activeId && activeId !== String(current.id)) return

    if (state === 'playing') setYoutubePlaying(true)
    else if (state === 'paused' || state === 'ended' || state === 'unstarted' || state === 'cued') setYoutubePlaying(false)

    if (info) {
      const nextCurrent = typeof info.positionSec === 'number' && Number.isFinite(info.positionSec)
        ? Math.max(0, info.positionSec)
        : null
      const nextDuration = typeof info.durationSec === 'number' && Number.isFinite(info.durationSec) && info.durationSec > 0
        ? info.durationSec
        : null
      if (nextCurrent !== null || nextDuration !== null) {
        youtubeProgressRef.current.update(old => {
          const currentValue = nextCurrent !== null ? nextCurrent : old.current
          const durationValue = nextDuration !== null ? nextDuration : old.duration
          if (durationValue === old.duration && Math.abs(currentValue - old.current) < 0.01) return old
          return { current: currentValue, duration: durationValue }
        })
      }
    }

    // A replay after ENDED starts a fresh play record.
    if (state === 'playing' && !tracker.hasActive()) {
      const remembered = lastPlaySourceRef.current
      const source = remembered && remembered !== 'unknown' ? remembered : 'queue'
      lastPlaySourceRef.current = source
      tracker.startTrack(current, { source })
    }

    tracker.notePlayerState(state, info)

    if (state === 'ended' && sleepTimer.mode === 'afterTrack') {
      setSleepTimer({ mode: 'off', minutes: null, deadline: null })
      setSleepRemainingMs(0)
      showToast('Sleep timer ended after this track.')
    }
  }

  function handleYouTubeError(code) {
    if (!current || html5Current) return
    clearPendingSeek()
    setYoutubeReady(false)
    setYoutubeError(code || 'error')
    setYoutubePlaying(false)
    const tracker = trackerRef.current
    if (tracker.getActiveTrackId() === String(current.id)) {
      tracker.endActive('stopped')
    }
  }

  function clearPendingSeek() {
    if (youtubeSeekTimerRef.current) {
      window.clearTimeout(youtubeSeekTimerRef.current)
      youtubeSeekTimerRef.current = null
    }
    pendingSeekRef.current = null
  }

  function handleYouTubeReady() {
    if (!current || html5Current) return
    setYoutubeReady(true)
    setYoutubeError(null)
    const controls = youtubeControlsRef.current
    if (controls?.setPlaybackRate) controls.setPlaybackRate(playbackRef.current.speed)
  }

  function handleYouTubeProgress(progressInfo) {
    if (!current || html5Current || !progressInfo) return
    const { currentTime, duration } = progressInfo
    const now = Date.now()
    const pending = pendingSeekRef.current
    youtubeProgressRef.current.update(old => {
      const nextDuration = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : old.duration
      if (pending && now < pending.until) {
        return nextDuration === old.duration ? old : { current: old.current, duration: nextDuration }
      }
      if (typeof currentTime !== 'number' || !Number.isFinite(currentTime)) return old
      const limit = nextDuration > 0 ? nextDuration : currentTime
      const nextCurrent = Math.max(0, Math.min(limit, currentTime))
      if (nextDuration === old.duration && Math.abs(nextCurrent - old.current) < 0.05) return old
      return { current: nextCurrent, duration: nextDuration }
    })
  }

  function seekYouTube(value) {
    if (!current || html5Current) return
    const controls = youtubeControlsRef.current
    if (!controls?.seekTo) return
    const duration = youtubeProgressRef.current.getSnapshot().duration
    const number = Number(value)
    if (!Number.isFinite(number)) return
    const target = Math.max(0, Math.min(duration > 0 ? duration : number, number))
    youtubeProgressRef.current.setCurrent(target)
    pendingSeekRef.current = { until: Date.now() + 1600 }
    if (youtubeSeekTimerRef.current) window.clearTimeout(youtubeSeekTimerRef.current)
    youtubeSeekTimerRef.current = window.setTimeout(() => {
      youtubeSeekTimerRef.current = null
      controls.seekTo(target)
      pendingSeekRef.current = { until: Date.now() + 900 }
      trackerRef.current.notePlayerSeek(target)
    }, 140)
  }

  function leaveVideoFullscreen() {
    if (typeof document === 'undefined') return
    const node = videoShellRef.current
    if (node && document.fullscreenElement === node) {
      try {
        const attempt = document.exitFullscreen?.()
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
      } catch (fullscreenError) { /* fullscreen is not available */ }
    }
  }

  function returnToListening() {
    leaveVideoFullscreen()
    setVideoMode('mini')
  }

  function openVideoFull() {
    if (!current || html5Current) return
    setVideoVisible(true)
    setVideoMode('full')
    const node = videoShellRef.current
    try {
      if (node?.requestFullscreen && document.fullscreenElement !== node) {
        const attempt = node.requestFullscreen()
        if (attempt && typeof attempt.catch === 'function') attempt.catch(() => {})
      }
    } catch (fullscreenError) { /* the in-page full view still opens */ }
  }

  function showVideoWindow() {
    if (!current || html5Current) return
    setVideoMode('mini')
    setVideoVisible(true)
  }

  function closeVideoPlayer() {
    if (!current || html5Current) return
    const controls = youtubeControlsRef.current
    if (controls) controls.pause()
    setVideoVisible(false)
    showToast('Video closed. Playback is paused. Press Play to reopen it.')
  }

  function handleNowPlayingDetails() {
    if (!current) return
    if (html5Current) {
      expandPlayer()
      return
    }
    if (!videoVisible) {
      showVideoWindow()
      return
    }
    openVideoFull()
  }

  function handleVolumeChange(value) {
    if (current && !html5Current) {
      setYouTubeVolume(value)
    } else {
      changeVolume(value)
    }
  }

  function seekAudio(value) {
    const audio = audioRef.current
    if (!audio) return

    if (liveRef.current?.html5Current) markManualSeek()
    try {
      audio.currentTime = value
      audioProgressRef.current.setCurrent(value)
    } catch (seekError) {
      // Seeking is not available for this file.
    }
    if (liveRef.current?.html5Current) syncMediaPositionState(true)
  }

  function closeStage() {
    audioErrorProbeRef.current += 1
    endCrossfade()
    stopPreload()
    const audio = audioRef.current
    trackerRef.current.endActive('stopped', html5Current && audio ? {
      currentTime: audio.currentTime,
      duration: audio.duration,
      seeking: audio.seeking,
      playbackRate: audio.playbackRate,
    } : null)
    clearPendingSeek()
    iosHandoffRef.current = null
    wrapSeekPendingRef.current = 0
    manualSeekRef.current = false
    if (manualSeekTimerRef.current) {
      window.clearTimeout(manualSeekTimerRef.current)
      manualSeekTimerRef.current = null
    }
    mediaSessionRef.current.clear()
    leaveVideoFullscreen()
    queueCycleRef.current = []
    youtubeControlsRef.current = null
    setVideoMode('mini')
    setVideoVisible(true)
    setYoutubeReady(false)
    setYoutubeError(null)
    youtubeProgressRef.current.reset()
    setYoutubePlaying(false)
    setNowPlayingOpen(false)
    setCurrent(null)
    setAudioPlaying(false)
    setAudioLoading(false)
    clearAudioLoadTimer()
    setAudioError('')
    audioProgressRef.current.reset()
  }

  // Songs play directly in the bottom PlayerBar. This opens the full Now
  // Playing view for native audio on demand, from the artwork, title, or
  // Expand buttons. The view keeps a stable ref for its focus trap and for
  // the buttons inside it.
  function expandPlayer() {
    if (!current || !html5Current) return
    setNowPlayingOpen(true)
  }

  function closeNowPlaying() {
    setNowPlayingOpen(false)
  }

  const isFavorite = useCallback(item =>
    favorites.some(track => track.id === item.id), [favorites])

  // Keep the URL and history state in step with the visible page. Same-URL
  // navigation replaces the entry instead of adding duplicates.
  function writeHistory(path, { replace = false, detailStack: stack = [], tab = activeTab } = {}) {
    if (typeof window === 'undefined') return
    const { state, replace: replaceEntry } = buildHistoryEntry({
      existing: window.history.state,
      currentPath: window.location.pathname + window.location.search,
      path,
      replace,
      detailStack: stack,
      tab,
    })
    if (replaceEntry) window.history.replaceState(state, '', path)
    else window.history.pushState(state, '', path)
  }

  function basePathForTab(tab = activeTab) {
    if (tab === 'Search') return searchPath(searchedQueryRef.current, sourceRef.current)
    if (tab === 'Library') return libraryPath(libraryIntent || {})
    if (tab === 'Stats') return '/stats'
    return '/'
  }

  async function installApp() {
    const outcome = await promptInstallApp()
    if (outcome === 'accepted') showToast('AllTunes is installing.')
    else if (outcome === 'dismissed') showToast('Install canceled. You can install again from Settings.')
    else if (outcome === 'unavailable') showToast('Use your browser menu to install AllTunes.')
    else showToast('Could not open the install prompt. Use your browser menu instead.')
  }

  function openHome() {
    setActiveTab('Home')
    setSearchMode(false)
    setError('')
    setLibraryIntent(null)
    setDetailStack([])
    writeHistory('/', { detailStack: [] })
  }

  function openSearch() {
    setActiveTab('Search')
    setSearchMode(true)
    setLibraryIntent(null)
    setDetailStack([])
    writeHistory(searchPath(searchedQueryRef.current, sourceRef.current), { detailStack: [] })
    searchRef.current?.focus()
  }

  // Every library click carries a target so the view never keeps a stale selection.
  function openLibrary(tab = 'liked') {
    setActiveTab('Library')
    setSearchMode(false)
    setError('')
    setLibraryIntent({ tab, playlistId: null, create: false, nonce: Date.now() })
    setDetailStack([])
    writeHistory(libraryPath({ tab }), { detailStack: [] })
  }

  function openLibraryPlaylists(intent = {}) {
    const nextIntent = { tab: 'playlists', playlistId: null, create: false, ...intent, nonce: Date.now() }
    setActiveTab('Library')
    setSearchMode(false)
    setError('')
    setLibraryIntent(nextIntent)
    setDetailStack([])
    writeHistory(libraryPath(nextIntent), { detailStack: [] })
  }

  // Tab, playlist, and create actions inside LibraryView replace the URL so
  // refresh and shared links reopen the same view without filling history.
  function updateLibraryView(nextIntent = {}) {
    const next = {
      tab: nextIntent.tab === 'playlists' ? 'playlists' : 'liked',
      playlistId: nextIntent.playlistId || null,
      create: Boolean(nextIntent.create),
      nonce: Date.now(),
    }
    setLibraryIntent(next)
    writeHistory(libraryPath(next), { replace: true, detailStack: [] })
  }

  function openStats() {
    setActiveTab('Stats')
    setSearchMode(false)
    setError('')
    setLibraryIntent(null)
    setDetailStack([])
    writeHistory('/stats', { detailStack: [] })
  }

  // Artist and album pages sit on a small back stack, so Back returns to the
  // page that opened them (Home, Search results, or an artist page).
  function openArtist(target) {
    if (!target) return
    const artistId = typeof target === 'string' ? target : (target.artistId || '')
    if (!artistId) return
    const name = typeof target === 'string' ? '' : (target.name || target.channel || '')
    const providerId = typeof target === 'string'
      ? 'ytmusic'
      : (target.providerId || getTrackProvider(target)?.id || 'ytmusic')
    setError('')
    const detail = { type: 'artist', artistId, name, providerId }
    const nextStack = [...detailStack.slice(-7), detail]
    setDetailStack(nextStack)
    writeHistory(detailPath(detail), { detailStack: nextStack })
  }

  function openAlbum(target) {
    if (!target) return
    const playlistId = typeof target === 'string' ? target : (target.playlistId || '')
    if (!playlistId) return
    const name = typeof target === 'string' ? '' : (target.name || '')
    const providerId = typeof target === 'string' ? 'ytmusic' : (target.providerId || 'ytmusic')
    setError('')
    const detail = { type: 'album', playlistId, name, providerId }
    const nextStack = [...detailStack.slice(-7), detail]
    setDetailStack(nextStack)
    writeHistory(detailPath(detail), { detailStack: nextStack })
  }

  function closeDetail() {
    if (typeof window === 'undefined') return
    const nextStack = detailStack.slice(0, -1)
    const previous = nextStack.length ? nextStack[nextStack.length - 1] : null
    const existing = window.history.state && window.history.state.alltunes ? window.history.state : null
    const baseTab = existing?.baseTab || activeTab
    // When the page before this detail is the page it came from, step back
    // instead of pushing a duplicate entry (so browser Back never reopens it).
    const canStepBack = Boolean(
      existing &&
      Number.isInteger(existing.index) &&
      Number.isInteger(existing.backIndex) &&
      existing.backIndex === existing.index - 1 &&
      existing.backPath,
    )
    if (canStepBack) {
      window.history.back()
      return
    }
    // Shared or refreshed direct links have no in-app page behind them, so
    // replace this entry with the parent view.
    const target = previous ? detailPath(previous) : (existing?.backPath || basePathForTab(baseTab))
    setActiveTab(baseTab)
    setSearchMode(baseTab === 'Search')
    setError('')
    setDetailStack(nextStack)
    if (baseTab === 'Library') setLibraryIntent(libraryIntentFromRoute(parseAppLocation(target, ''), Date.now()))
    writeHistory(target, { replace: true, detailStack: nextStack, tab: baseTab })
  }

  // Direct /artist/<id> and /album/<id> links load without a name. When the
  // profile arrives, add the real name to the title and replace the URL so a
  // copied link and a refresh keep it.
  function resolveDetailName(name) {
    const value = typeof name === 'string' ? name.trim() : ''
    if (!value || !detailStack.length) return
    const top = detailStack[detailStack.length - 1]
    if (top.name === value) return
    const nextStack = [...detailStack.slice(0, -1), { ...top, name: value }]
    setDetailStack(nextStack)
    writeHistory(detailPath(nextStack[nextStack.length - 1]), { replace: true, detailStack: nextStack })
  }

  function selectFromQueue(item) {
    const chosen = prepareTrack(item)
    if (!chosen || chosen.id === current?.id) return
    endCrossfade()
    const index = queue.findIndex(track => track.id === chosen.id)
    if (index === -1) return

    // Jump within the saved queue without resetting the session list used by Previous.
    setQueue(queue.slice(index + 1))
    beginTrack(chosen, 'queue')
    setCurrent(chosen)
    setAudioError('')
    markPlayed(chosen)
  }

  const activeDetail = detailStack.length ? detailStack[detailStack.length - 1] : null
  const displayedQueue = useMemo(() => (current ? [current, ...queue] : queue), [current, queue])

  // Real history comes first; curated picks fill the row so it never looks empty.
  const recentCards = useMemo(() => [
    ...recent.slice(0, 6).map(item => ({
      key: item.id,
      title: item.title,
      channel: item.channel,
      image: item.thumbnail,
      kind: 'recent',
      item,
    })),
    ...CURATED_PICKS.map(pick => ({
      key: pick.id,
      title: pick.title,
      channel: pick.channel,
      image: pick.art,
      kind: 'curated',
      query: pick.query,
    })),
  ].slice(0, 6), [recent])

  function handleRecentPlay(card) {
    if (card.kind === 'recent') {
      play(card.item, recent, 'recent')
    } else {
      search(card.query)
    }
  }

  // Stable action wrappers for memoized views. Each wrapper reads the latest
  // handlers through the ref, so children keep the same props between renders
  // and skip work they do not need.
  const actionsRef = useRef(null)
  if (actionsRef.current === null) actionsRef.current = {}
  actionsRef.current = {
    search, play, toggleFavorite, openArtist, openAlbum, changeSource, openHome, openSearch,
    openStats, updateLibraryView, closeDetail, resolveDetailName, selectFromQueue,
    createPlaylist, renamePlaylist, deletePlaylist, removeTrackFromPlaylist, addTrackToPlaylist,
    exportPlaylists, importPlaylists, playPlaylist, playFavorites, playLocalFiles, handleRecentPlay, retryAudio,
    openSettings: () => { setShowSound(false); setShowSettings(true) },
    toggleSound: () => { setShowSettings(false); setShowSound(value => !value) },
    openLibraryLiked: () => openLibrary('liked'),
    openLibraryNewPlaylist: () => openLibraryPlaylists({ create: true }),
    openLibraryPlaylist: id => openLibraryPlaylists({ playlistId: id }),
    submitSearch: () => search(),
    clearQuery: () => setQuery(''),
    retrySearch: () => search(searchedQuery || query),
    clearSearchHistory: () => setSearchHistory([]),
    retryTrending: () => setTrendingReload(value => value + 1),
    retryPicked: () => setPickedReload(value => value + 1),
    moreLikeThis: () => search(picked.seed, { sourceId: DISCOVERY_PROVIDER.id }),
    closeQueue: () => setShowQueue(false),
    clearQueue: () => setQueue([]),
  }
  const actions = useMemo(() => {
    const wrapped = {}
    for (const name of Object.keys(actionsRef.current)) {
      wrapped[name] = (...args) => actionsRef.current[name]?.(...args)
    }
    return wrapped
  }, [])

  const youtubeCurrent = Boolean(current && !html5Current)
  const activeVolume = youtubeCurrent ? youtubeVolume : sound.volume

  return (
    <div className={showQueue ? 'app-shell afterdark queue-open' : 'app-shell afterdark queue-closed'}>
      <Sidebar
        activeTab={activeTab}
        favoritesCount={favorites.length}
        playlists={playlists}
        onHome={actions.openHome}
        onSearch={actions.openSearch}
        onLibrary={actions.openLibraryLiked}
        onStats={actions.openStats}
        onPlaylist={actions.search}
        onNewPlaylist={actions.openLibraryNewPlaylist}
        onOpenPlaylist={actions.openLibraryPlaylist}
        onSettings={actions.openSettings}
      />

      <main className="main-panel">
        <TopBar
          query={query}
          onQueryChange={setQuery}
          onSubmit={actions.submitSearch}
          onClear={actions.clearQuery}
          searchRef={searchRef}
          showSound={showSound}
          onToggleSound={actions.toggleSound}
          onSettings={actions.openSettings}
          soundEnabled={sound.enabled}
          apiReady={apiReady}
        />

        <div className="content">
          <Suspense fallback={<div className="status" role="status"><LoaderCircle className="spin" size={18} /> Loading…</div>}>
          {activeDetail?.type === 'artist' ? (
            <ArtistView
              artistId={activeDetail.artistId}
              providerId={activeDetail.providerId}
              initialName={activeDetail.name}
              current={current}
              onBack={actions.closeDetail}
              onPlay={actions.play}
              onToggleFavorite={actions.toggleFavorite}
              isFavorite={isFavorite}
              onOpenArtist={actions.openArtist}
              onOpenAlbum={actions.openAlbum}
              onResolvedName={actions.resolveDetailName}
            />
          ) : activeDetail?.type === 'album' ? (
            <AlbumView
              playlistId={activeDetail.playlistId}
              providerId={activeDetail.providerId}
              initialName={activeDetail.name}
              current={current}
              onBack={actions.closeDetail}
              onPlay={actions.play}
              onToggleFavorite={actions.toggleFavorite}
              isFavorite={isFavorite}
              onOpenArtist={actions.openArtist}
              onResolvedName={actions.resolveDetailName}
            />
          ) : activeTab === 'Stats' ? (
            <StatsView listening={listening} storageWarning={listeningSaveError} onExplore={actions.openSearch} />
          ) : activeTab === 'Library' ? (
            <LibraryView
              favorites={favorites}
              playlists={playlists}
              current={current}
              intent={libraryIntent}
              onViewState={actions.updateLibraryView}
              onPlay={actions.play}
              onToggleFavorite={actions.toggleFavorite}
              onCreatePlaylist={actions.createPlaylist}
              onRenamePlaylist={actions.renamePlaylist}
              onDeletePlaylist={actions.deletePlaylist}
              onRemoveFromPlaylist={actions.removeTrackFromPlaylist}
              onAddTrackToPlaylist={actions.addTrackToPlaylist}
              onExportPlaylists={actions.exportPlaylists}
              onImportPlaylists={actions.importPlaylists}
              onPlayPlaylist={actions.playPlaylist}
              onPlayFavorites={actions.playFavorites}
              onOpenArtist={actions.openArtist}
            />
          ) : searchMode || activeTab === 'Search' ? (
            <SearchView
              source={source}
              onSourceChange={actions.changeSource}
              results={results}
              loading={loading}
              error={error}
              apiReady={apiReady}
              audioError={audioError}
              current={current}
              searchHistory={searchHistory}
              searchedQuery={searchedQuery}
              onSearch={actions.search}
              onRetry={errorRetryable ? actions.retrySearch : null}
              onClearHistory={actions.clearSearchHistory}
              onPlay={actions.play}
              onToggleFavorite={actions.toggleFavorite}
              isFavorite={isFavorite}
              onLocalFiles={actions.playLocalFiles}
              starterSearches={STARTER_SEARCHES}
              artists={searchArtists}
              albums={searchAlbums}
              onOpenArtist={actions.openArtist}
              onOpenAlbum={actions.openAlbum}
              localTracks={localLibrary}
              localLoading={localLoading}
              nativeBackgroundMode={NATIVE_BACKGROUND_AUDIO}
            />
          ) : (
            <HomeView
              onSearch={actions.search}
              onExplore={actions.openSearch}
              recentCards={recentCards}
              onRecentPlay={actions.handleRecentPlay}
              recentIsPersonal={recent.length > 0}
              trending={trending}
              trendingChart={trendingChart}
              onTrendingChart={setTrendingChart}
              onRetryTrending={actions.retryTrending}
              picked={picked}
              onMoreLikeThis={actions.moreLikeThis}
              onRetryPicked={actions.retryPicked}
              onPlay={actions.play}
              onToggleFavorite={actions.toggleFavorite}
              isFavorite={isFavorite}
              current={current}
              onOpenArtist={actions.openArtist}
            />
          )}
          </Suspense>
        </div>
      </main>

      {showQueue && (
        <QueuePanel
          items={displayedQueue}
          current={current}
          onClose={actions.closeQueue}
          onSelect={actions.selectFromQueue}
          onClear={actions.clearQueue}
          canClear={queue.length > 0}
        />
      )}

      {!showQueue && (
        <button type="button" className="queue-reopen" onClick={() => setShowQueue(true)} aria-label="Open queue" title="Open queue">
          <ListMusic size={20} />
        </button>
      )}

      {showSound && (
        <Suspense fallback={null}>
        <SoundEnginePanel
          sound={sound}
          activePresetName={activePresetName}
          onClose={() => setShowSound(false)}
          onToggleEngine={toggleEngine}
          onApplyPreset={applyPreset}
          onBandChange={changeBand}
          onBassToggle={toggleBass}
          onBassLevel={changeBassLevel}
          onClarity={changeClarity}
          onVolume={changeVolume}
          onReset={resetSound}
          onLocalFiles={actions.playLocalFiles}
          currentSourceName={currentSourceName}
          engineAppliesToCurrent={engineAppliesToCurrent}
          nativeBackgroundMode={NATIVE_BACKGROUND_AUDIO}
          soundEngineBypassed={soundEngineBypassed}
        />
        </Suspense>
      )}

      {showSettings && (
        <Suspense fallback={null}>
        <SettingsPanel
          themeId={themeId}
          onSelectTheme={setThemeId}
          onClose={() => setShowSettings(false)}
          shuffleOn={shuffleOn}
          onShuffle={() => setShuffleOn(value => !value)}
          repeatOn={repeatOn}
          onRepeat={() => setRepeatOn(value => !value)}
          volume={activeVolume}
          onVolume={handleVolumeChange}
          soundEnabled={sound.enabled}
          activePresetName={activePresetName}
          onToggleEngine={toggleEngine}
          onOpenSoundEngine={() => { setShowSettings(false); setShowSound(true) }}
          playback={playback}
          onPlaybackChange={patch => setPlayback(old => ({ ...old, ...patch }))}
          sleepTimer={sleepTimer}
          sleepRemainingMs={sleepRemainingMs}
          onStartSleep={startSleepMinutes}
          onSleepAfterTrack={startSleepAfterTrack}
          onSleepFade={changeSleepFade}
          onCancelSleep={cancelSleepTimer}
          nativeBackgroundMode={NATIVE_BACKGROUND_AUDIO}
          showInstallHint={NATIVE_BACKGROUND_AUDIO && !standalone}
          showInstallAction={installReady && !standalone}
          onInstallApp={installApp}
        />
        </Suspense>
      )}

      <PlayerStage
        stageRef={stageRef}
        videoShellRef={videoShellRef}
        current={current}
        providerName={currentSourceName}
        provider={currentProvider}
        html5Current={html5Current}
        sound={sound}
        activePresetName={activePresetName}
        nativeBackgroundAudio={NATIVE_BACKGROUND_AUDIO}
        soundEngineBypassed={soundEngineBypassed}
        audioError={audioError}
        audioRef={audioRef}
        progressStore={audioProgressRef.current}
        youtubeProgressStore={youtubeProgressRef.current}
        onSeekAudio={seekAudio}
        onSeekYouTube={seekYouTube}
        playback={playback}
        nowPlayingOpen={nowPlayingOpen}
        onCloseNowPlaying={closeNowPlaying}
        onAudioPlay={handleAudioPlay}
        onAudioPause={handleAudioPause}
        onAudioEnded={handleAudioEnded}
        onAudioError={handleAudioError}
        onAudioBuffering={handleAudioBuffering}
        onAudioReady={handleAudioReady}
        onTimeUpdate={handleTimeUpdate}
        onDurationChange={handleDurationChange}
        onSeeking={handleAudioSeeking}
        onSeeked={handleAudioSeeked}
        playToken={playToken}
        audioLoading={audioLoading}
        youtubeControlsRef={youtubeControlsRef}
        onYouTubeState={handleYouTubeState}
        onYouTubeError={handleYouTubeError}
        onYouTubeProgress={handleYouTubeProgress}
        onYouTubeReady={handleYouTubeReady}
        youtubeVolume={youtubeVolume}
        videoVisible={videoVisible}
        videoMode={videoMode}
        onExpandVideo={openVideoFull}
        onCloseVideo={closeVideoPlayer}
        onBackToListening={returnToListening}
        onPrevious={previous}
        onNext={next}
        streamBlocked={streamBlocked}
        onPlayEmbedded={playInEmbedded}
        onRetryAudio={actions.retryAudio}
      />

      {appUpdate.ready && !appUpdate.dismissed && (
        <div className="update-banner" role="region" aria-label="Application update">
          <span className="update-copy" role="status" aria-live="polite">
            {appUpdate.blockedReason === 'playback'
              ? (appUpdate.reloadNeeded
                ? 'Update ready. Reload after playback stops.'
                : 'New version ready. It will install after playback stops.')
              : appUpdate.blockedReason === 'local-files'
                ? 'New version ready. Finish with Local Files to update.'
                : appUpdate.applying
                  ? 'Installing update…'
                  : appUpdate.reloadNeeded
                    ? 'Update ready. Reload to use the new version.'
                    : 'A new version of AllTunes is ready.'}
          </span>
          {!appUpdate.blockedReason && !appUpdate.applying && (
            <button type="button" className="update-action" onClick={() => applyUpdate()}>
              {appUpdate.reloadNeeded ? 'Reload' : 'Update now'}
            </button>
          )}
          {!appUpdate.applying && (
            <button type="button" className="update-dismiss" onClick={() => dismissUpdate()}>Later</button>
          )}
        </div>
      )}

      {toast && <div className="player-toast" role="status">{toast}</div>}

      <PlayerBar
        current={current}
        provider={currentProvider}
        isFavorite={current ? isFavorite(current) : false}
        onFavorite={() => current && toggleFavorite(current)}
        onMore={handleNowPlayingDetails}
        shuffleOn={shuffleOn}
        repeatOn={repeatOn}
        onShuffle={() => setShuffleOn(value => !value)}
        onRepeat={() => setRepeatOn(value => !value)}
        onPrevious={previous}
        onNext={next}
        onTogglePlayback={togglePlayback}
        html5Current={html5Current}
        audioPlaying={audioPlaying}
        audioLoading={audioLoading}
        youtubePlaying={youtubePlaying}
        soundEngineBypassed={soundEngineBypassed}
        sound={sound}
        activePresetName={activePresetName}
        volume={activeVolume}
        onVolume={handleVolumeChange}
        progressStore={audioProgressRef.current}
        youtubeProgressStore={youtubeProgressRef.current}
        onSeekAudio={seekAudio}
        onSeekYouTube={seekYouTube}
        showQueue={showQueue}
        onToggleQueue={() => setShowQueue(value => !value)}
        onExpand={expandPlayer}
        onExpandVideo={openVideoFull}
        onShowVideo={showVideoWindow}
        videoVisible={videoVisible}
        videoClosed={Boolean(current && !html5Current && !videoVisible)}
        audioError={audioError}
        streamBlocked={streamBlocked}
        onPlayEmbedded={playInEmbedded}
        onRetryAudio={actions.retryAudio}
        onClosePlayer={closeStage}
        playlists={playlists}
        onAddToPlaylist={addTrackToPlaylist}
        onCreatePlaylist={actions.createPlaylist}
        playback={playback}
        sleepTimer={sleepTimer}
        sleepRemainingMs={sleepRemainingMs}
        onStartSleep={startSleepMinutes}
        onSleepAfterTrack={startSleepAfterTrack}
        onSleepFade={changeSleepFade}
        onCancelSleep={cancelSleepTimer}
      />
    </div>
  )
}
