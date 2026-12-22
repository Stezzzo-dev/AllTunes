import { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { loadYouTubeIframeApi, mapYouTubePlayerState } from '../players/youtubeIframe.js'

// The YouTube IFrame Player API is used for playback, seeking, and volume.
// The fallback iframe only appears when the API cannot load; it does not
// auto-play, because YouTube only allows autoplay on a visible player.
const FALLBACK_QUERY = 'playsinline=1&rel=0'
const PROGRESS_INTERVAL_MS = 500

function errorMessage(code) {
  if (code === 2) return 'The video ID is not valid, so the player cannot start it.'
  if (code === 5) return 'The video player could not play this video in this browser.'
  if (code === 100) return 'This video is not available. It may be private or removed.'
  if (code === 101 || code === 150) return 'The video owner does not allow playback in embedded players.'
  return 'The video player could not play this video.'
}

function cleanVolume(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 80
  return Math.max(0, Math.min(100, Math.round(number)))
}

export default function YouTubePlayer({
  videoId,
  title,
  reloadKey,
  playToken,
  controlsRef,
  volume = 80,
  visible = true,
  onState,
  onError,
  onReady,
  onProgress,
}) {
  const hostRef = useRef(null)
  const playerRef = useRef(null)
  const callbacksRef = useRef({ onState, onError, onReady, onProgress })
  callbacksRef.current = { onState, onError, onReady, onProgress }
  const visibleRef = useRef(visible)
  visibleRef.current = visible
  const volumeRef = useRef(cleanVolume(volume))
  volumeRef.current = cleanVolume(volume)

  const [status, setStatus] = useState('loading')
  const [playerError, setPlayerError] = useState('')
  const [notice, setNotice] = useState('')

  // Volume changes apply to the existing player. They never recreate it.
  useEffect(() => {
    const player = playerRef.current
    if (!player) return
    try {
      player.setVolume?.(cleanVolume(volume))
    } catch (error) { /* player is not ready yet */ }
  }, [volume])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !videoId) return undefined

    let disposed = false
    let errored = false
    let playerReady = false
    let player = null

    setStatus('loading')
    setPlayerError('')
    setNotice('')
    if (controlsRef) controlsRef.current = null
    host.textContent = ''

    const readInfo = () => {
      const info = {}
      try {
        const positionSec = player?.getCurrentTime?.()
        if (typeof positionSec === 'number' && Number.isFinite(positionSec) && positionSec >= 0) {
          info.positionSec = positionSec
        }
      } catch (error) { /* player is not ready yet */ }
      try {
        const durationSec = player?.getDuration?.()
        if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
          info.durationSec = durationSec
        }
      } catch (error) { /* player is not ready yet */ }
      return info
    }

    const reportProgress = () => {
      if (disposed || errored || !playerReady || !player) return
      let currentTime = null
      let duration = 0
      try {
        const value = player.getCurrentTime?.()
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) currentTime = value
      } catch (error) { /* player is not ready yet */ }
      try {
        const value = player.getDuration?.()
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) duration = value
      } catch (error) { /* player is not ready yet */ }
      if (currentTime !== null) {
        callbacksRef.current.onProgress?.({ currentTime, duration })
      }
    }

    const applyVolume = value => {
      try {
        player?.setVolume?.(cleanVolume(value))
      } catch (error) { /* player is not ready */ }
    }

    const progressTimer = window.setInterval(reportProgress, PROGRESS_INTERVAL_MS)

    loadYouTubeIframeApi()
      .then(YT => {
        if (disposed) return

        const child = document.createElement('div')
        host.appendChild(child)

        player = new YT.Player(child, {
          // Privacy-enhanced host keeps the existing youtube-nocookie embed.
          host: 'https://www.youtube-nocookie.com',
          videoId,
          playerVars: {
            // Playback starts from AllTunes only after the player is ready and
            // visible on screen. This follows YouTube's autoplay rules.
            autoplay: 0,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (disposed || errored) return
              playerReady = true
              setStatus('ready')
              applyVolume(volumeRef.current)

              if (controlsRef) {
                controlsRef.current = {
                  // Guard playback so hidden video never plays in the background.
                  play: () => {
                    if (!visibleRef.current) return
                    try { player?.playVideo?.() } catch (error) { /* player is not ready */ }
                  },
                  pause: () => { try { player?.pauseVideo?.() } catch (error) { /* player is not ready */ } },
                  seekTo: seconds => { try { player?.seekTo?.(seconds, true) } catch (error) { /* player is not ready */ } },
                  setVolume: applyVolume,
                  setPlaybackRate: rate => { try { player?.setPlaybackRate?.(Number(rate)) } catch (error) { /* player is not ready */ } },
                  getCurrentTime: () => {
                    try { return player?.getCurrentTime?.() } catch (error) { return null }
                  },
                  getDuration: () => {
                    try { return player?.getDuration?.() } catch (error) { return null }
                  },
                }
              }

              callbacksRef.current.onReady?.()

              let stateCode
              try { stateCode = player.getPlayerState?.() } catch (error) { stateCode = undefined }
              const state = mapYouTubePlayerState(stateCode)
              if (state) callbacksRef.current.onState(state, readInfo())
              reportProgress()

              // Start playback only while the video window is visible.
              if (visibleRef.current) {
                try { player.playVideo?.() } catch (error) { /* autoplay is blocked or player is not ready */ }
              }
            },
            onStateChange: event => {
              if (disposed || errored) return
              const state = mapYouTubePlayerState(event?.data)
              if (!state) return
              if (state === 'playing') setNotice('')
              callbacksRef.current.onState(state, readInfo())
              if (state === 'playing' || state === 'paused' || state === 'ended') reportProgress()
            },
            onError: event => {
              if (disposed || errored) return
              errored = true
              const code = event?.data
              setPlayerError(errorMessage(code))
              setNotice('')
              if (controlsRef) controlsRef.current = null
              callbacksRef.current.onError(code)
            },
            onAutoplayBlocked: () => {
              if (disposed || errored) return
              setNotice('Your browser blocked autoplay. Press play in the video player or on the play button to start it.')
            },
          },
        })
        playerRef.current = player
      })
      .catch(() => {
        if (disposed) return
        setStatus('failed')
        if (controlsRef) controlsRef.current = null
        callbacksRef.current.onError('api-unavailable')
      })

    return () => {
      disposed = true
      window.clearInterval(progressTimer)
      if (controlsRef) controlsRef.current = null
      try {
        if (typeof player?.destroy === 'function') player.destroy()
      } catch (error) { /* player is already gone */ }
      if (playerRef.current === player) playerRef.current = null
      player = null
      try { host.textContent = '' } catch (error) { /* host is already gone */ }
    }
  }, [videoId, reloadKey, playToken, controlsRef])

  return (
    <>
      <div className="video-wrap">
        <div ref={hostRef} className="youtube-player-host" />
        {status === 'failed' && (
          <iframe
            title={`Video player: ${title}`}
            src={`https://www.youtube-nocookie.com/embed/${videoId}?${FALLBACK_QUERY}`}
            allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        )}
      </div>
      {status === 'loading' && (
        <p className="video-status" role="status">
          <LoaderCircle className="spin" size={13} />
          <span>Loading video player…</span>
        </p>
      )}
      {playerError && <p className="engine-warning" role="alert">{playerError}</p>}
      {notice && <p className="engine-warning" role="alert">{notice}</p>}
      {status === 'failed' && (
        <p className="engine-warning" role="alert">
          The video player controls could not load, so this video&apos;s listening time is not tracked. The basic embedded
          player is shown instead. Press play inside it to start the video.
        </p>
      )}
    </>
  )
}
