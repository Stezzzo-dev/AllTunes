import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { X, Music2, RotateCw, Maximize2, Minimize2, MonitorPlay, SkipBack, SkipForward, LoaderCircle, MicVocal, Info } from 'lucide-react'
import PlaybackInfo from './PlaybackInfo.jsx'
import { useProgress } from '../audio/progressStore.js'

// The embedded player and lyrics load only when they are used.
const YouTubePlayer = lazy(() => import('./YouTubePlayer.jsx'))
const LyricsPanel = lazy(() => import('./LyricsPanel.jsx'))

export default function PlayerStage({
  stageRef,
  videoShellRef,
  current,
  providerName,
  provider,
  html5Current,
  sound,
  activePresetName,
  nativeBackgroundAudio = false,
  soundEngineBypassed = false,
  nowPlayingOpen = false,
  audioError,
  audioLoading,
  audioRef,
  progressStore,
  youtubeProgressStore,
  onSeekAudio,
  onSeekYouTube,
  playback,
  onCloseNowPlaying,
  onAudioPlay,
  onAudioPause,
  onAudioEnded,
  onAudioError,
  onAudioBuffering,
  onAudioReady,
  onTimeUpdate,
  onDurationChange,
  onSeeking,
  onSeeked,
  playToken,
  youtubeControlsRef,
  onYouTubeState,
  onYouTubeError,
  onYouTubeProgress,
  onYouTubeReady,
  youtubeVolume,
  videoVisible,
  videoMode,
  onExpandVideo,
  onCloseVideo,
  onBackToListening,
  onPrevious,
  onNext,
  streamBlocked = false,
  onPlayEmbedded = null,
  onRetryAudio = null,
}) {
  const [reloadKey, setReloadKey] = useState(0)
  const [showLyrics, setShowLyrics] = useState(false)
  const [showInfo, setShowInfo] = useState(false)
  const backBtnRef = useRef(null)
  const closeBtnRef = useRef(null)
  const isFull = Boolean(current && !html5Current && videoMode === 'full')
  const audioProgress = useProgress(progressStore)
  const youtubeProgress = useProgress(youtubeProgressStore)
  const youtubeCurrent = Boolean(current && !html5Current)
  const progress = html5Current
    ? { current: audioProgress.current, duration: audioProgress.duration, canSeek: audioProgress.duration > 0, onSeek: onSeekAudio }
    : youtubeCurrent
      ? { current: youtubeProgress.current, duration: youtubeProgress.duration, canSeek: youtubeProgress.duration > 0, onSeek: onSeekYouTube }
      : { current: 0, duration: 0, canSeek: false }

  // When the full-screen video view opens, move focus to its clear exit.
  useEffect(() => {
    if (isFull) backBtnRef.current?.focus()
  }, [isFull])

  // Move focus into the full Now Playing view, keep Tab inside it, and return
  // focus to the PlayerBar control that opened it when the view closes.
  useEffect(() => {
    if (!nowPlayingOpen) return undefined
    const node = stageRef.current
    const previous = document.activeElement
    closeBtnRef.current?.focus()

    function handleKeyDown(event) {
      if (event.key !== 'Tab' || !node) return
      const items = Array.from(node.querySelectorAll('button, a[href], input, select, textarea, audio[controls], [tabindex]:not([tabindex="-1"])'))
        .filter(item => !item.disabled && item.offsetParent !== null)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (!node.contains(document.activeElement)) {
        event.preventDefault()
        first.focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus()
    }
  }, [nowPlayingOpen, stageRef])

  // A new track starts with the panels closed.
  useEffect(() => {
    setShowLyrics(false)
    setShowInfo(false)
  }, [current?.id])

  if (!current) return null

  const lyricsPanel = showLyrics ? (
    <Suspense fallback={
      <p className="video-status" role="status">
        <LoaderCircle className="spin" size={13} />
        <span>Loading lyrics…</span>
      </p>
    }>
      <LyricsPanel
        track={current}
        provider={provider}
        currentTime={progress?.current || 0}
        duration={progress?.duration || 0}
        canSeek={Boolean(progress?.canSeek)}
        onSeek={progress?.onSeek}
      />
    </Suspense>
  ) : null

  const infoPanel = showInfo ? (
    <PlaybackInfo
      track={current}
      provider={provider}
      playback={playback}
      sound={sound}
      activePresetName={activePresetName}
      duration={progress?.duration || 0}
      volume={html5Current ? sound.volume : youtubeVolume}
      soundEngineBypassed={soundEngineBypassed}
    />
  ) : null

  const panelButtons = (
    <>
      <button
        type="button"
        className={showLyrics ? 'active' : ''}
        onClick={() => { setShowLyrics(value => !value); setShowInfo(false) }}
        aria-label={showLyrics ? 'Hide lyrics' : 'Show lyrics'}
        aria-pressed={showLyrics}
        title="Lyrics"
      >
        <MicVocal size={17} />
      </button>
      <button
        type="button"
        className={showInfo ? 'active' : ''}
        onClick={() => { setShowInfo(value => !value); setShowLyrics(false) }}
        aria-label={showInfo ? 'Hide playback info' : 'Show playback info'}
        aria-pressed={showInfo}
        title="Playback info"
      >
        <Info size={17} />
      </button>
    </>
  )

  if (html5Current) {
    return (
      <section
        className={nowPlayingOpen ? 'player-stage stage-open' : 'player-stage stage-closed'}
        id="yt-player"
        ref={stageRef}
        role={nowPlayingOpen ? 'dialog' : undefined}
        aria-modal={nowPlayingOpen ? true : undefined}
        aria-label="Now playing"
      >
        <div className="stage-head">
          <div className="stage-title">
            <p className="eyebrow">NOW PLAYING <span className="provider-tag">{providerName}</span></p>
            <h2>{current.title}</h2>
            <span>{current.channel}</span>
          </div>
          <div className="stage-actions">
            <button type="button" onClick={onPrevious} aria-label="Previous track" title="Previous track">
              <SkipBack size={17} fill="currentColor" />
            </button>
            <button type="button" onClick={onNext} aria-label="Next track" title="Next track">
              <SkipForward size={17} fill="currentColor" />
            </button>
            {panelButtons}
            <button ref={closeBtnRef} type="button" onClick={onCloseNowPlaying} aria-label="Close Now Playing" title="Close Now Playing">
              <Minimize2 size={18} />
            </button>
          </div>
        </div>

        <div className="local-stage">
          <div className="local-stage-head">
            <span className="local-art"><Music2 size={24} /></span>
            <div className="local-info">
              <b>{soundEngineBypassed
                ? 'Sound Engine bypassed'
                : (sound.enabled ? `Sound Engine on · ${activePresetName}` : 'Sound Engine off')}</b>
              <span>{providerName || 'Native audio'} · {soundEngineBypassed
                ? 'Direct iPhone audio'
                : 'HTML5 audio routed through the Web Audio pipeline'}</span>
            </div>
          </div>
          <audio
            ref={audioRef}
            className="local-audio"
            crossOrigin="anonymous"
            src={nativeBackgroundAudio ? undefined : current.audioUrl}
            loop={nativeBackgroundAudio}
            controls
            preload="auto"
            onLoadStart={onAudioBuffering}
            onWaiting={onAudioBuffering}
            onCanPlay={onAudioReady}
            onPlaying={onAudioReady}
            onPlay={onAudioPlay}
            onPause={onAudioPause}
            onEnded={onAudioEnded}
            onError={onAudioError}
            onTimeUpdate={onTimeUpdate}
            onLoadedMetadata={onDurationChange}
            onDurationChange={onDurationChange}
            onSeeking={onSeeking}
            onSeeked={onSeeked}
          />
          {audioLoading && (
            <p className="video-status local-loading" role="status">
              <LoaderCircle className="spin" size={13} />
              <span>Loading {providerName || 'native'} audio…</span>
            </p>
          )}
          {audioError && <p className="engine-warning" role="alert">{audioError}</p>}
          {(streamBlocked || Boolean(audioError)) && (onPlayEmbedded || onRetryAudio) && (
            <div className="stream-fallback" role="group" aria-label="Stream fallback">
              {audioError && onRetryAudio && (
                <button type="button" className="library-action" onClick={onRetryAudio}>
                  <RotateCw size={15} /> Retry audio
                </button>
              )}
              {streamBlocked && onPlayEmbedded && (
                <button type="button" className="library-action primary" onClick={() => onPlayEmbedded(current)}>
                  <MonitorPlay size={15} /> Play in video player
                </button>
              )}
              {streamBlocked && (
                <p className="sound-note">
                  The video player plays the same item as an embedded video. Some videos block playback in embedded
                  players; the player shows its own message when that happens.
                </p>
              )}
            </div>
          )}
          {lyricsPanel}
          {infoPanel}
          <p className="player-disclaimer">
            {soundEngineBypassed
              ? 'The Sound Engine is bypassed on iPhone so native audio can keep playing when the screen locks or you switch apps.'
              : 'Bass, EQ, clear voice, loudness, and master volume are applied to this audio in real time by the Sound Engine.'}
          </p>
        </div>
      </section>
    )
  }

  return (
    <section
      ref={videoShellRef}
      className={`yt-shell ${isFull ? 'yt-full' : 'yt-mini'}${videoVisible ? '' : ' yt-closed'}`}
      role={isFull ? 'dialog' : undefined}
      aria-modal={isFull ? true : undefined}
      aria-label={isFull ? 'Full-screen video' : 'Video window'}
    >
      {isFull ? (
        <div className="yt-full-head">
          <button
            ref={backBtnRef}
            type="button"
            className="yt-back-btn"
            onClick={onBackToListening}
            aria-label="Back to listening"
            title="Back to listening"
          >
            <Minimize2 size={17} /> <span>Back to listening</span>
          </button>
          <div className="yt-full-title">
            <b title={current.title}>{current.title}</b>
            <span>{current.channel}</span>
          </div>
          <div className="yt-full-actions">
            <button
              type="button"
              onClick={() => setReloadKey(value => value + 1)}
              aria-label="Reload video player"
              title="Reload video player"
            >
              <RotateCw size={16} />
            </button>
            <button type="button" onClick={onPrevious} aria-label="Previous track" title="Previous track">
              <SkipBack size={17} fill="currentColor" />
            </button>
            <button type="button" onClick={onNext} aria-label="Next track" title="Next track">
              <SkipForward size={17} fill="currentColor" />
            </button>
          </div>
        </div>
      ) : (
        <div className="yt-dock-head">
          <span className="yt-dock-label"><MonitorPlay size={14} /> Video</span>
          <div className="yt-dock-actions">
            {panelButtons}
            <button
              type="button"
              onClick={() => setReloadKey(value => value + 1)}
              aria-label="Reload video player"
              title="Reload video player"
            >
              <RotateCw size={14} />
            </button>
            <button type="button" onClick={onExpandVideo} aria-label="Expand video" title="Expand video">
              <Maximize2 size={14} />
            </button>
            <button
              type="button"
              onClick={onCloseVideo}
              aria-label="Close video and pause playback"
              title="Close video (pauses playback; the video must stay visible while it plays)"
            >
              <X size={15} />
            </button>
          </div>
        </div>
      )}

      <div className="yt-player-area">
        <Suspense fallback={
          <p className="video-status" role="status">
            <LoaderCircle className="spin" size={13} />
            <span>Loading video player…</span>
          </p>
        }>
          <YouTubePlayer
            videoId={current.id}
            title={current.title}
            reloadKey={reloadKey}
            playToken={playToken}
            controlsRef={youtubeControlsRef}
            volume={youtubeVolume}
            visible={videoVisible}
            onState={onYouTubeState}
            onError={onYouTubeError}
            onProgress={onYouTubeProgress}
            onReady={onYouTubeReady}
          />
        </Suspense>
      </div>

      <p className="yt-attribution">
        Video playback provided by YouTube.{' '}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a>
      </p>

      {!isFull && lyricsPanel}
      {!isFull && infoPanel}

      {isFull && (
        <p className="yt-full-note">
          Playback continues from the same spot while you switch views. The video player must stay visible
          while it plays. The Sound Engine does not process video audio.
        </p>
      )}
    </section>
  )
}
