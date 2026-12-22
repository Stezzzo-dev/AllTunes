import { useEffect, useRef, useState } from 'react'
import {
  Heart, MoreHorizontal, Shuffle, SkipBack, Play, Pause, SkipForward, Repeat2,
  Volume2, ListMusic, Maximize2, MonitorPlay, ExternalLink, Disc3, Headphones, Music2, X, ListPlus, Moon, ArrowLeft, RotateCw
} from 'lucide-react'
import PlaylistPicker from './PlaylistPicker.jsx'
import SleepTimerOptions from './SleepTimerOptions.jsx'
import Artwork from './Artwork.jsx'
import { useProgress } from '../audio/progressStore.js'
import { formatSleepRemaining, speedLabel } from '../data/playback.js'

function formatTime(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value < 0) return '0:00'
  const total = Math.floor(value)
  const minutes = Math.floor(total / 60)
  const secs = total % 60
  return `${minutes}:${String(secs).padStart(2, '0')}`
}

export default function PlayerBar({
  current,
  provider,
  isFavorite,
  onFavorite,
  onMore,
  shuffleOn,
  repeatOn,
  onShuffle,
  onRepeat,
  onPrevious,
  onNext,
  onTogglePlayback,
  html5Current,
  audioPlaying,
  audioLoading,
  youtubePlaying,
  soundEngineBypassed = false,
  sound,
  activePresetName,
  volume,
  onVolume,
  progressStore,
  youtubeProgressStore,
  onSeekAudio,
  onSeekYouTube,
  showQueue,
  onToggleQueue,
  onExpand,
  onExpandVideo,
  onShowVideo,
  videoVisible,
  videoClosed,
  audioError = '',
  streamBlocked = false,
  onPlayEmbedded = null,
  onRetryAudio = null,
  onClosePlayer,
  playlists,
  onAddToPlaylist,
  onCreatePlaylist,
  playback,
  sleepTimer,
  sleepRemainingMs = 0,
  onStartSleep,
  onSleepAfterTrack,
  onSleepFade,
  onCancelSleep,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuView, setMenuView] = useState('track')
  const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false)
  const menuRef = useRef(null)
  const moreBtnRef = useRef(null)

  useEffect(() => {
    if (!current) {
      setMenuOpen(false)
      setMenuView('track')
      setPlaylistPickerOpen(false)
    }
  }, [current])

  useEffect(() => {
    if (!menuOpen) setMenuView('track')
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return undefined

    function handlePointerDown(event) {
      if (moreBtnRef.current && moreBtnRef.current.contains(event.target)) return
      if (menuRef.current && !menuRef.current.contains(event.target)) setMenuOpen(false)
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false)
        moreBtnRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [menuOpen])
  // Subscribe only this bar to playback position. The root app and the track
  // lists stay idle while the song advances.
  const audioProgress = useProgress(progressStore)
  const youtubeProgress = useProgress(youtubeProgressStore)
  const youtubeCurrent = Boolean(current && !html5Current)
  const activeProgress = html5Current
    ? { current: audioProgress.current, duration: audioProgress.duration, canSeek: audioProgress.duration > 0, onSeek: onSeekAudio }
    : youtubeCurrent
      ? { current: youtubeProgress.current, duration: youtubeProgress.duration, canSeek: youtubeProgress.duration > 0, onSeek: onSeekYouTube }
      : { current: 0, duration: 0, canSeek: false, onSeek: () => {} }
  const duration = Number.isFinite(activeProgress.duration) && activeProgress.duration > 0 ? activeProgress.duration : 0
  const elapsed = Math.min(Math.max(activeProgress.current || 0, 0), duration)
  const percent = duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0

  const providerName = provider?.name || 'Native audio'
  const providerCaps = provider?.capabilities || {}
  const isIframe = provider?.playbackKind === 'iframe'
  const nowPlayingLabel = isIframe ? 'Open video player' : 'Open Now Playing'
  const streaming = Boolean(providerCaps.streamingAudio)
  const canFavorite = Boolean(providerCaps.favorite)
  const canAddToPlaylist = Boolean(providerCaps.playlist)
  const canOpenExternal = Boolean(providerCaps.externalLink && current?.url)
  const sleepActive = Boolean(sleepTimer && sleepTimer.mode !== 'off')
  const sleepAfterTrack = sleepTimer?.mode === 'afterTrack'
  const sleepShort = sleepActive ? (sleepAfterTrack ? 'after this track' : formatSleepRemaining(sleepRemainingMs)) : ''
  const baseCaption = audioError || (current
    ? (html5Current
        ? (streaming
            ? (audioLoading
                ? `Loading ${providerName} audio…`
                : (soundEngineBypassed
                    ? `${providerName} · Background audio`
                    : (sound.enabled ? `${providerName} · Sound Engine on · ${activePresetName}` : `${providerName} · Sound Engine off`)))
            : (soundEngineBypassed
                ? `${providerName} · Background audio`
                : (sound.enabled ? `Sound Engine on · ${activePresetName} preset` : 'Sound Engine off · HTML5 audio')))
        : (videoClosed
            ? 'Video closed · playback paused'
            : 'Video player · Sound Engine not available'))
    : 'Pick a track to get started')
  const captionExtras = current && !audioError
    ? [
        playback && playback.speed !== 1 ? `${speedLabel(playback.speed)} speed` : '',
        sleepActive ? `Sleep timer ${sleepShort}` : '',
      ].filter(Boolean)
    : []
  const caption = captionExtras.length ? `${baseCaption} · ${captionExtras.join(' · ')}` : baseCaption

  const playLabel = html5Current
    ? (audioPlaying ? 'Pause audio' : 'Play audio')
    : current ? (youtubePlaying ? 'Pause video' : 'Play video') : 'Play'

  return (
    <>
    <footer className="player-bar">
      <div className="now-playing">
        {current ? (
          <>
            <button type="button" className="now-art-btn" onClick={onMore} title={nowPlayingLabel} aria-label={nowPlayingLabel}>
              <Artwork
                className="now-thumb"
                src={current.thumbnail}
                alt=""
                loading="eager"
                fetchPriority="high"
                fallback={<span className="empty-cover"><Music2 size={24} /></span>}
              />
            </button>
            <button type="button" className="now-meta now-meta-btn" onClick={onMore} title={nowPlayingLabel}>
              <b title={current.title}>{current.title}</b>
              <span>{current.channel}</span>
            </button>
            {canFavorite && (
              <button
                type="button"
                className={isFavorite ? 'heart-btn liked' : 'heart-btn'}
                onClick={onFavorite}
                aria-label={isFavorite ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
                title={isFavorite ? 'Remove from Liked Songs' : 'Save to Liked Songs'}
              >
                <Heart size={19} fill={isFavorite ? 'currentColor' : 'none'} />
              </button>
            )}
            <button
              ref={moreBtnRef}
              type="button"
              className="more-btn"
              onClick={() => { setMenuView('track'); setMenuOpen(value => !value) }}
              aria-label="More options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="More options"
            >
              <MoreHorizontal size={19} />
            </button>
            {menuOpen && (
              <div className={menuView === 'sleep' ? 'more-menu sleep-menu' : 'more-menu'} role="menu" aria-label="Track options" ref={menuRef}>
                {menuView === 'sleep' ? (
                  <>
                    <button type="button" role="menuitem" className="menu-back" onClick={() => setMenuView('track')}>
                      <ArrowLeft size={15} /> Back
                    </button>
                    <SleepTimerOptions
                      timer={sleepTimer || { mode: 'off', minutes: null, deadline: null }}
                      remainingMs={sleepRemainingMs}
                      fade={playback?.sleepFade !== false}
                      onStartMinutes={onStartSleep}
                      onAfterTrack={onSleepAfterTrack}
                      onFadeChange={onSleepFade}
                      onCancel={onCancelSleep}
                    />
                  </>
                ) : (
                  <>
                    {isIframe ? (
                      <>
                        {!videoVisible && (
                          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onShowVideo() }}>
                            <MonitorPlay size={15} /> Show video
                          </button>
                        )}
                        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onExpandVideo() }}>
                          <Maximize2 size={15} /> Full-screen video
                        </button>
                      </>
                    ) : (
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onExpand() }}>
                        <Maximize2 size={15} /> Expand player
                      </button>
                    )}
                    {canAddToPlaylist && (
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setPlaylistPickerOpen(true) }}>
                        <ListPlus size={15} /> Add to playlist
                      </button>
                    )}
                    <button type="button" role="menuitem" onClick={() => setMenuView('sleep')}>
                      <Moon size={15} /> Sleep timer{sleepActive ? ` · ${sleepAfterTrack ? 'After track' : formatSleepRemaining(sleepRemainingMs)}` : ''}
                    </button>
                    {canOpenExternal && (
                      <a role="menuitem" href={current.url} target="_blank" rel="noreferrer" onClick={() => setMenuOpen(false)}>
                        <ExternalLink size={15} /> Open on {provider.name}
                      </a>
                    )}
                    <button type="button" role="menuitem" className="danger" onClick={() => { setMenuOpen(false); onClosePlayer() }}>
                      <X size={15} /> Close player
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <span className="empty-cover"><Disc3 size={24} /></span>
            <div className="now-meta"><b>Nothing playing</b><span>Your next favorite awaits</span></div>
          </>
        )}
      </div>

      <div className="playback">
        <div className="player-controls">
          <button
            type="button"
            title="Shuffle queue"
            aria-label="Shuffle queue"
            aria-pressed={shuffleOn}
            className={shuffleOn ? 'soft-control active-control' : 'soft-control'}
            onClick={onShuffle}
          >
            <Shuffle size={18} />
          </button>
          <button type="button" title="Previous track" aria-label="Previous track" className="soft-control" onClick={onPrevious}>
            <SkipBack size={19} fill="currentColor" />
          </button>
          <button type="button" className="big-play" title={playLabel} aria-label={playLabel} onClick={onTogglePlayback}>
            {html5Current
              ? (audioPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />)
              : current
                ? (youtubePlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />)
                : <Headphones size={20} />}
          </button>
          <button type="button" title="Next track" aria-label="Next track" className="soft-control" onClick={onNext}>
            <SkipForward size={19} fill="currentColor" />
          </button>
          <button
            type="button"
            title="Repeat queue"
            aria-label="Repeat queue"
            aria-pressed={repeatOn}
            className={repeatOn ? 'soft-control active-control' : 'soft-control'}
            onClick={onRepeat}
          >
            <Repeat2 size={18} />
          </button>
        </div>

        <div className="progress-row">
          <span className="time-label">{formatTime(elapsed)}</span>
          <input
            className="progress-slider"
            type="range"
            aria-label="Playback progress"
            title={activeProgress.canSeek
              ? (html5Current
                  ? (streaming ? 'Seek in this track' : 'Seek in this audio file')
                  : 'Seek in this video')
              : current
                ? 'Seeking is not available right now'
                : 'No track playing'}
            min="0"
            max={duration > 0 ? duration : 1}
            step="0.1"
            value={elapsed}
            disabled={!activeProgress.canSeek}
            style={{ '--fill': `${percent}%` }}
            onChange={event => activeProgress.onSeek?.(Number(event.target.value))}
          />
          <span className="time-label">{formatTime(duration)}</span>
        </div>

        <div
          className={audioError ? 'player-caption player-caption-error' : 'player-caption'}
          role={audioError ? 'alert' : undefined}
          title={audioError || undefined}
        >
          {caption}
        </div>
      </div>

      <div className="player-extra">
        <Volume2 size={18} className="volume-icon" aria-hidden="true" />
        <input
          className="volume-slider"
          aria-label="Master volume"
          title={isIframe
            ? `${providerName} player volume`
            : (soundEngineBypassed ? 'iPhone volume buttons control the audio level' : 'Master volume (Sound Engine, HTML5 audio)')}
          type="range"
          min="0"
          max="100"
          value={volume}
          style={{ '--fill': `${volume}%` }}
          onChange={event => onVolume(Number(event.target.value))}
        />
        {current && canOpenExternal && (
          <a href={current.url} target="_blank" rel="noreferrer" title={`Open on ${provider.name}`} aria-label={`Open on ${provider.name}`}>
            <ExternalLink size={17} />
          </a>
        )}
        {current && isIframe && !videoVisible && (
          <button
            type="button"
            title="Show video window"
            aria-label="Show video window"
            className="soft-control"
            onClick={onShowVideo}
          >
            <MonitorPlay size={19} />
          </button>
        )}
        {current && html5Current && audioError && onRetryAudio && (
          <button
            type="button"
            title="Retry audio"
            aria-label="Retry audio"
            className="soft-control player-retry-btn"
            onClick={onRetryAudio}
          >
            <RotateCw size={19} />
            <span>Retry</span>
          </button>
        )}
        {current && html5Current && streamBlocked && onPlayEmbedded && (
          <button
            type="button"
            title="Play in video player"
            aria-label="Play in video player"
            className="soft-control player-fallback-btn"
            onClick={() => onPlayEmbedded(current)}
          >
            <MonitorPlay size={19} />
            <span>Video</span>
          </button>
        )}
        <button
          type="button"
          title="Queue"
          aria-label="Toggle queue"
          aria-pressed={showQueue}
          className={showQueue ? 'soft-control active-control' : 'soft-control'}
          onClick={onToggleQueue}
        >
          <ListMusic size={20} />
        </button>
        <button
          type="button"
          title={current
            ? (isIframe ? 'Full-screen video' : 'Expand player')
            : 'Expand player (play a track first)'}
          aria-label={isIframe ? 'Full-screen video' : 'Expand player'}
          className="soft-control"
          onClick={isIframe ? onExpandVideo : onExpand}
          disabled={!current}
        >
          <Maximize2 size={19} />
        </button>
      </div>
    </footer>

    {playlistPickerOpen && current && (
      <PlaylistPicker
        track={current}
        playlists={playlists || []}
        onAddToPlaylist={onAddToPlaylist}
        onCreatePlaylist={onCreatePlaylist}
        onClose={() => setPlaylistPickerOpen(false)}
        returnFocusRef={moreBtnRef}
      />
    )}
    </>
  )
}
