import { useEffect, useRef } from 'react'
import {
  SlidersHorizontal, RotateCcw, Power, Waves, X, Volume2, Check, Sparkles
} from 'lucide-react'
import {
  EQ_BANDS, PRESETS, PRESET_ORDER, BAND_MIN, BAND_MAX, CLARITY_MAX, isSupported
} from '../audio/SoundEngine.js'
import LocalFilePicker from './LocalFilePicker.jsx'

function formatDb(value) {
  const number = Number(value) || 0
  const clean = Math.abs(number) < 0.05 ? 0 : number
  const text = Number.isInteger(clean) ? String(clean) : clean.toFixed(1)
  return `${clean > 0 ? '+' : ''}${text} dB`
}

export default function SoundEnginePanel({
  sound,
  activePresetName,
  onClose,
  onToggleEngine,
  onApplyPreset,
  onBandChange,
  onBassToggle,
  onBassLevel,
  onClarity,
  onVolume,
  onReset,
  onLocalFiles,
  currentSourceName,
  engineAppliesToCurrent,
  nativeBackgroundMode = false,
  soundEngineBypassed = false,
}) {
  const closeRef = useRef(null)
  const onCloseRef = useRef(onClose)
  const bypassedOnIphone = Boolean(nativeBackgroundMode || soundEngineBypassed)
  const engineActiveHere = Boolean(engineAppliesToCurrent && !bypassedOnIphone)
  const presetApplied = Boolean(sound.enabled && !bypassedOnIphone)

  useEffect(() => {
    onCloseRef.current = onClose
  })

  // Move focus into the panel, close on Escape, and return focus when the panel closes.
  useEffect(() => {
    const previous = document.activeElement
    closeRef.current?.focus()

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      if (previous && typeof previous.focus === 'function') previous.focus()
    }
  }, [])

  return (
    <aside className="sound-panel" role="dialog" aria-modal="false" aria-labelledby="sound-panel-title">
      <div className="sound-head">
        <div>
          <p className="eyebrow"><SlidersHorizontal size={14} /> ALLTUNES SOUND ENGINE</p>
          <h3 id="sound-panel-title">Sound Engine</h3>
        </div>
        <div className="sound-head-actions">
          <button
            className={sound.enabled ? 'power-toggle on' : 'power-toggle'}
            onClick={onToggleEngine}
            aria-pressed={sound.enabled}
            title={sound.enabled ? 'Turn Sound Engine off' : 'Turn Sound Engine on'}
          >
            <Power size={14} /> {sound.enabled ? 'On' : 'Off'}
          </button>
          <button ref={closeRef} type="button" className="sound-close" onClick={onClose} aria-label="Close Sound Engine">
            <X size={18} />
          </button>
        </div>
      </div>

      <div className={presetApplied ? 'preset-status' : 'preset-status bypassed'}>
        <span>Active preset</span>
        <b>{presetApplied
          ? activePresetName
          : (sound.enabled ? `${activePresetName} · bypassed on iPhone` : `${activePresetName} · bypassed`)}</b>
      </div>

      <div className={engineActiveHere ? 'provider-status active' : 'provider-status'}>
        <div>
          <span>Current playback</span>
          <b>{currentSourceName || 'Nothing playing'}</b>
        </div>
        <small>
          {!currentSourceName
            ? (nativeBackgroundMode
                ? 'On iPhone, the Sound Engine is bypassed for native audio so playback can continue in the background.'
                : 'Play a track to see if the Sound Engine applies.')
            : engineAppliesToCurrent
              ? (soundEngineBypassed
                  ? 'Bypassed on iPhone so native audio can keep playing in the background.'
                  : 'Sound Engine active on this source.')
              : 'Sound Engine is not available for this source.'}
        </small>
      </div>

      {nativeBackgroundMode && (
        <p className="sound-note sound-ios-note">
          On iPhone, the Sound Engine is bypassed for native audio so iOS can keep playback active when the screen locks
          or you switch apps. Presets stay saved and work again on desktop.
        </p>
      )}

      <section className="sound-section">
        <div className="sound-label">
          <span><span className="sound-icon"><Sparkles size={14} /></span> Presets</span>
          <span className="sound-hint">7 modes</span>
        </div>
        <div className="preset-grid">
          {PRESET_ORDER.map(id => {
            const preset = PRESETS[id]
            const active = sound.presetId === id
            return (
              <button
                key={id}
                type="button"
                className={active ? 'preset-btn active' : 'preset-btn'}
                onClick={() => onApplyPreset(id)}
                aria-pressed={active}
                title={preset.tagline}
              >
                {active && <Check size={13} />}
                <b>{preset.name}</b>
                <small>{preset.tagline}</small>
              </button>
            )
          })}
        </div>
      </section>

      <section className="sound-section">
        <div className="sound-label">
          <span><span className="sound-icon"><Waves size={14} /></span> Bass Booster</span>
          <button
            type="button"
            className={sound.bassEnabled ? 'mini-toggle on' : 'mini-toggle'}
            onClick={onBassToggle}
            aria-pressed={sound.bassEnabled}
          >
            {sound.bassEnabled ? 'On' : 'Off'}
          </button>
        </div>
        <div className={sound.bassEnabled ? 'slider-row' : 'slider-row disabled'}>
          <label htmlFor="bass-level">Bass intensity</label>
          <output>{sound.bassEnabled ? `${sound.bassLevel}%` : 'Off'}</output>
          <input
            id="bass-level"
            type="range"
            min="0"
            max="100"
            step="1"
            value={sound.bassLevel}
            disabled={!sound.bassEnabled}
            onChange={event => onBassLevel(Number(event.target.value))}
          />
        </div>
      </section>

      <section className="sound-section">
        <div className="sound-label">
          <span><span className="sound-icon"><SlidersHorizontal size={14} /></span> Equalizer</span>
          <span className="sound-hint">-12 to +12 dB</span>
        </div>
        <div className="eq-grid">
          {EQ_BANDS.map((band, index) => (
            <div className="eq-band" key={band.key}>
              <output className="eq-value">{formatDb(sound.bands[index])}</output>
              <span className="eq-slider-wrap">
                <input
                  type="range"
                  className="eq-slider"
                  aria-label={`${band.name} ${band.label}`}
                  min={BAND_MIN}
                  max={BAND_MAX}
                  step="0.5"
                  value={sound.bands[index]}
                  onChange={event => onBandChange(index, Number(event.target.value))}
                />
              </span>
              <b>{band.label}</b>
              <small>{band.name}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="sound-section">
        <div className="sound-label">
          <span><span className="sound-icon"><Volume2 size={14} /></span> Clear Voice</span>
          <span className="sound-hint">{formatDb(sound.clarity)}</span>
        </div>
        <div className="slider-row">
          <label htmlFor="clarity-level">Vocal presence (2.8 kHz)</label>
          <output>{formatDb(sound.clarity)}</output>
          <input
            id="clarity-level"
            type="range"
            min="0"
            max={CLARITY_MAX}
            step="0.5"
            value={sound.clarity}
            onChange={event => onClarity(Number(event.target.value))}
          />
        </div>
      </section>

      <section className="sound-section">
        <div className="sound-label">
          <span><span className="sound-icon"><Volume2 size={14} /></span> Master Volume</span>
          <span className="sound-hint">{sound.volume}%</span>
        </div>
        <div className="slider-row">
          <label htmlFor="master-volume">Output level</label>
          <output>{sound.volume}%</output>
          <input
            id="master-volume"
            type="range"
            min="0"
            max="100"
            step="1"
            value={sound.volume}
            onChange={event => onVolume(Number(event.target.value))}
          />
        </div>
      </section>

      <section className="sound-section sound-local">
        <LocalFilePicker label="Play a local audio file" iconSize={16} onChange={onLocalFiles} />
        <p className="sound-note">
          {nativeBackgroundMode
            ? 'The video player runs in a separate cross-origin frame and does not expose its audio, so these controls cannot change video playback.'
            : 'The Sound Engine processes HTML5 audio sources: songs and local audio files. The video player runs in a separate cross-origin frame and does not expose its audio, so these controls cannot change video playback.'}
        </p>
        {!isSupported() && (
          <p className="engine-warning">
            This browser does not support Web Audio, so the Sound Engine cannot process audio here.
          </p>
        )}
      </section>

      <div className="sound-foot">
        <button type="button" className="reset-btn" onClick={onReset}>
          <RotateCcw size={15} /> Reset to default
        </button>
        <span className="sound-version">Saved on this device</span>
      </div>
    </aside>
  )
}
