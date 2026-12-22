import { useEffect, useRef } from 'react'
import {
  AudioLines, Check, Gauge, Info, Moon, Palette, Play, Power, Repeat2, Settings2, Shuffle, SlidersHorizontal,
  Sparkles, Volume2, X
} from 'lucide-react'
import { THEMES } from '../theme/themes.js'
import { speedLabel } from '../data/playback.js'
import SleepTimerOptions from './SleepTimerOptions.jsx'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export default function SettingsPanel({
  themeId,
  onSelectTheme,
  onClose,
  shuffleOn,
  onShuffle,
  repeatOn,
  onRepeat,
  volume,
  onVolume,
  soundEnabled,
  activePresetName,
  onToggleEngine,
  onOpenSoundEngine,
  playback,
  onPlaybackChange,
  sleepTimer,
  sleepRemainingMs = 0,
  onStartSleep,
  onSleepAfterTrack,
  onSleepFade,
  onCancelSleep,
  nativeBackgroundMode = false,
  showInstallHint = false,
  showInstallAction = false,
  onInstallApp,
}) {
  const panelRef = useRef(null)
  const closeRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const activeTheme = THEMES.find(theme => theme.id === themeId) || THEMES[0]

  useEffect(() => {
    onCloseRef.current = onClose
  })

  // Move focus into the dialog, trap Tab inside it, close on Escape,
  // lock page scroll, and restore focus when the dialog closes.
  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
        return
      }

      if (event.key !== 'Tab' || !panelRef.current) return

      const focusable = Array.from(panelRef.current.querySelectorAll(FOCUSABLE))
        .filter(node => node.offsetParent !== null || node === document.activeElement)
      if (!focusable.length) return

      const first = focusable[0]
      const last = focusable[focusable.length - 1]

      if (event.shiftKey && document.activeElement === first) {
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
      document.body.style.overflow = previousOverflow
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus()
    }
  }, [])

  function handleThemeKeys(event) {
    const currentIndex = THEMES.findIndex(theme => theme.id === activeTheme.id)
    let nextIndex = null

    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % THEMES.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + THEMES.length) % THEMES.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = THEMES.length - 1

    if (nextIndex === null) return

    event.preventDefault()
    onSelectTheme(THEMES[nextIndex].id)
    const cards = event.currentTarget.querySelectorAll('[role="radio"]')
    cards[nextIndex]?.focus()
  }

  const speedFill = `${((playback.speed - 0.5) / 1.5) * 100}%`
  const crossfadeFill = `${(playback.crossfadeSeconds / 12) * 100}%`

  return (
    <div
      className="settings-overlay"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <section
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        ref={panelRef}
      >
        <header className="settings-head">
          <div>
            <p className="eyebrow"><Settings2 size={14} /> Preferences</p>
            <h2 id="settings-title">Settings</h2>
          </div>
          <button ref={closeRef} type="button" className="settings-close" onClick={onClose} aria-label="Close settings">
            <X size={19} />
          </button>
        </header>

        <div className="settings-body">
          <section className="settings-section" aria-labelledby="settings-appearance-title">
            <div className="settings-section-head">
              <h3 id="settings-appearance-title"><span className="settings-icon"><Palette size={15} /></span> Appearance</h3>
              <span className="settings-active-theme">Active: <b>{activeTheme.name}</b></span>
            </div>
            <p className="settings-copy">Pick a color theme for the whole app. The change applies right away and is saved on this device. Album artwork stays as it is.</p>

            <div
              className="theme-grid"
              role="radiogroup"
              aria-label="Color theme"
              onKeyDown={handleThemeKeys}
            >
              {THEMES.map(theme => {
                const active = theme.id === activeTheme.id
                return (
                  <button
                    key={theme.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    tabIndex={active ? 0 : -1}
                    className={active ? 'theme-card active' : 'theme-card'}
                    onClick={() => onSelectTheme(theme.id)}
                    style={{
                      '--sw-bg': theme.swatches.background,
                      '--sw-surface': theme.swatches.surface,
                      '--sw-primary': theme.swatches.primary,
                      '--sw-secondary': theme.swatches.secondary,
                    }}
                  >
                    <span className="theme-preview" aria-hidden="true">
                      <span className="tp-side">
                        <i className="tp-dot" />
                        <i className="tp-nav active" />
                        <i className="tp-nav" />
                        <i className="tp-nav" />
                      </span>
                      <span className="tp-main">
                        <i className="tp-search" />
                        <span className="tp-hero">
                          <i className="tp-line lg" />
                          <i className="tp-line" />
                          <i className="tp-cta" />
                        </span>
                        <span className="tp-cards"><i /><i /><i /></span>
                      </span>
                      <span className="tp-player">
                        <i className="tp-thumb" />
                        <i className="tp-play" />
                        <i className="tp-bar" />
                      </span>
                    </span>
                    <span className="theme-meta">
                      <b>{theme.name}</b>
                      {theme.isDefault && <span className="theme-badge">Default</span>}
                      {active && <span className="theme-check"><Check size={12} /> Active</span>}
                    </span>
                    <span className="theme-tagline">{theme.tagline}</span>
                  </button>
                )
              })}
            </div>

            <div className="settings-rows appearance-rows">
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b><Sparkles size={14} /> Artwork-driven colors</b>
                  <small>Take accent colors from the current cover art. Your theme stays as the base palette and returns when a cover has no readable color.</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={playback.dynamicTheme}
                  aria-label="Artwork-driven colors"
                  className={playback.dynamicTheme ? 'settings-toggle on' : 'settings-toggle'}
                  onClick={() => onPlaybackChange({ dynamicTheme: !playback.dynamicTheme })}
                >
                  {playback.dynamicTheme ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-playback-title">
            <div className="settings-section-head">
              <h3 id="settings-playback-title"><span className="settings-icon"><Play size={15} /></span> Playback</h3>
            </div>
            <div className="settings-rows">
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b><Shuffle size={14} /> Shuffle queue</b>
                  <small>Play upcoming tracks in random order.</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={shuffleOn}
                  aria-label="Shuffle queue"
                  className={shuffleOn ? 'settings-toggle on' : 'settings-toggle'}
                  onClick={onShuffle}
                >
                  {shuffleOn ? 'On' : 'Off'}
                </button>
              </div>
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b><Repeat2 size={14} /> Repeat queue</b>
                  <small>Loop the queue that started this listening session.</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={repeatOn}
                  aria-label="Repeat queue"
                  className={repeatOn ? 'settings-toggle on' : 'settings-toggle'}
                  onClick={onRepeat}
                >
                  {repeatOn ? 'On' : 'Off'}
                </button>
              </div>
              <div className="settings-row settings-row-volume">
                <div className="settings-row-copy">
                  <b><Gauge size={14} /> Playback speed</b>
                  <small>0.5× to 2×. Applies to native audio and the video player. Pitch stays the same.</small>
                </div>
                <div className="settings-volume">
                  <input
                    type="range"
                    min="0.5"
                    max="2"
                    step="0.05"
                    value={playback.speed}
                    aria-label="Playback speed"
                    style={{ '--fill': speedFill }}
                    onChange={event => onPlaybackChange({ speed: Number(event.target.value) })}
                  />
                  <output>{speedLabel(playback.speed)}</output>
                </div>
              </div>
              <div className="settings-row settings-row-volume">
                <div className="settings-row-copy">
                  <b><AudioLines size={14} /> Crossfade</b>
                  <small>{nativeBackgroundMode
                    ? 'Blend the end of a native track into the next one. Crossfade is off on iPhone to keep background audio reliable.'
                    : 'Blend the end of a native track into the next one. Embedded videos and the last track in the queue are not blended.'}</small>
                </div>
                <div className="settings-volume">
                  <input
                    type="range"
                    min="0"
                    max="12"
                    step="1"
                    value={playback.crossfadeSeconds}
                    aria-label="Crossfade seconds"
                    disabled={nativeBackgroundMode}
                    style={{ '--fill': crossfadeFill }}
                    onChange={event => onPlaybackChange({ crossfadeSeconds: Number(event.target.value) })}
                  />
                  <output>{nativeBackgroundMode ? 'Off on iPhone' : (playback.crossfadeSeconds > 0 ? `${playback.crossfadeSeconds} s` : 'Off')}</output>
                </div>
              </div>
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b><AudioLines size={14} /> Gapless preload</b>
                  <small>{nativeBackgroundMode
                    ? 'Off on iPhone. The next track starts when the current one ends, on the same native audio element.'
                    : 'Prepare the next native track before the current one ends to reduce the gap between tracks.'}</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={nativeBackgroundMode ? false : playback.gaplessPreload}
                  aria-label="Gapless preload"
                  disabled={nativeBackgroundMode}
                  className={playback.gaplessPreload && !nativeBackgroundMode ? 'settings-toggle on' : 'settings-toggle'}
                  onClick={() => onPlaybackChange({ gaplessPreload: !playback.gaplessPreload })}
                >
                  {nativeBackgroundMode ? 'Off' : (playback.gaplessPreload ? 'On' : 'Off')}
                </button>
              </div>
              <div className="settings-row settings-row-volume">
                <div className="settings-row-copy">
                  <b><Volume2 size={14} /> Master volume</b>
                  <small>{nativeBackgroundMode
                    ? 'Controls the Sound Engine for native audio on other devices and the video player volume. On iPhone, the hardware volume buttons set the native audio level.'
                    : 'Controls the Sound Engine for native audio (songs and local files) and the video player volume.'}</small>
                </div>
                <div className="settings-volume">
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    value={volume}
                    aria-label="Master volume in settings"
                    style={{ '--fill': `${volume}%` }}
                    onChange={event => onVolume(Number(event.target.value))}
                  />
                  <output>{volume}%</output>
                </div>
              </div>
              <div className="settings-row settings-row-stack">
                <div className="settings-row-copy">
                  <b><Moon size={14} /> Sleep timer</b>
                  <small>{nativeBackgroundMode
                    ? 'Pause playback after a set time or when the current track ends. Fade out lowers volume on desktop and other browsers; on iPhone, native audio loudness follows the hardware volume buttons so fade-out is not applied.'
                    : 'Pause playback after a set time or when the current track ends. Fade out lowers the volume in the last 30 seconds.'}</small>
                </div>
                <SleepTimerOptions
                  timer={sleepTimer}
                  remainingMs={sleepRemainingMs}
                  fade={playback.sleepFade}
                  onStartMinutes={onStartSleep}
                  onAfterTrack={onSleepAfterTrack}
                  onFadeChange={onSleepFade}
                  onCancel={onCancelSleep}
                  className="in-settings"
                />
              </div>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-engine-title">
            <div className="settings-section-head">
              <h3 id="settings-engine-title"><span className="settings-icon"><SlidersHorizontal size={15} /></span> Sound Engine</h3>
            </div>
            <div className="settings-rows">
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b><Power size={14} /> Sound Engine</b>
                  <small>{nativeBackgroundMode
                    ? 'Works on desktop and other browsers. On iPhone, the Sound Engine is bypassed for native audio so playback can continue in the background. Embedded video playback stays untouched.'
                    : 'Works on songs and local audio files. Embedded video playback stays untouched.'}</small>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={soundEnabled}
                  aria-label="Sound Engine"
                  className={soundEnabled ? 'settings-toggle on' : 'settings-toggle'}
                  onClick={onToggleEngine}
                >
                  {soundEnabled ? 'On' : 'Off'}
                </button>
              </div>
              <div className="settings-row">
                <div className="settings-row-copy">
                  <b>Active preset</b>
                  <small>{nativeBackgroundMode
                    ? `${activePresetName} is saved. On iPhone, it is bypassed for native audio.`
                    : (soundEnabled ? `${activePresetName} is applied to supported audio.` : `${activePresetName} is saved but bypassed.`)}</small>
                </div>
                <button type="button" className="settings-action" onClick={onOpenSoundEngine}>
                  Open Sound Engine
                </button>
              </div>
            </div>
          </section>

          <section className="settings-section settings-about" aria-labelledby="settings-about-title">
            <div className="settings-section-head">
              <h3 id="settings-about-title"><span className="settings-icon"><Info size={15} /></span> About AllTunes</h3>
              <span className="settings-version">v2.3</span>
            </div>
            <p className="settings-about-lead">Your sound. Your space.</p>
            <p className="settings-copy">AllTunes is a music website and installable app. Pick a theme, search for music, and play audio from your device.</p>
            {showInstallAction && (
              <div className="settings-install">
                <p className="settings-copy"><b>Install AllTunes:</b> add it to this device to open it in its own app window, with the same library, queue, and player.</p>
                <button type="button" className="settings-action" onClick={onInstallApp}>Install app</button>
              </div>
            )}
            {showInstallHint && (
              <p className="settings-copy">
                <b>Install on iPhone:</b> open AllTunes in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>.
                Music songs and Local Files use the native audio player and keep playing in the background;
                embedded videos pause in the background.
              </p>
            )}
            <p className="settings-copy">Search and playback are built into AllTunes. Songs play as native audio through the local Flask backend{nativeBackgroundMode
              ? ' without the Sound Engine so iPhone can keep audio playing in the background. Local audio files use the same native player.'
              : ' and are processed by the Sound Engine, along with local audio files.'} Videos play in the built-in video player. If a song cannot stream, AllTunes shows why and offers to play the same item in the video player. Lyrics come from LRCLIB.</p>
            <p className="settings-copy">Video results and the embedded video player are provided by YouTube. Use of those features is subject to the <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms of Service</a>, the <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a>, and the <a href="https://developers.google.com/youtube/terms/developer-policies" target="_blank" rel="noreferrer">YouTube API Services Developer Policies</a>. Music search and streaming use an unofficial interface and may stop working when the service changes.</p>
            <p className="settings-copy settings-saved-note">Theme and preferences are saved in this browser.</p>
          </section>
        </div>
      </section>
    </div>
  )
}
