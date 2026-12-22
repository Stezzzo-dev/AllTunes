import { useId, useState } from 'react'
import { Moon } from 'lucide-react'
import { SLEEP_PRESETS, SLEEP_STEP_MINUTES, SLEEP_MAX_MINUTES, formatSleepRemaining } from '../data/playback.js'

// Shared sleep timer controls. Used in the player menu and in Settings.
export default function SleepTimerOptions({
  timer,
  remainingMs,
  fade,
  onStartMinutes,
  onAfterTrack,
  onFadeChange,
  onCancel,
  className = '',
}) {
  const sliderId = useId()
  const [customMinutes, setCustomMinutes] = useState(timer.mode === 'minutes' && timer.minutes ? timer.minutes : 30)
  const activeMinutes = timer.mode === 'minutes' ? timer.minutes : null

  const status = timer.mode === 'minutes'
    ? `Stopping in ${formatSleepRemaining(remainingMs)}`
    : timer.mode === 'afterTrack'
      ? 'Stops after this track'
      : 'Off'

  return (
    <div className={`sleep-panel ${className}`.trim()} role="group" aria-label="Sleep timer options">
      <div className="sleep-status">
        <span><Moon size={13} /> Sleep timer</span>
        <small role="status">{status}</small>
      </div>

      <div className="sleep-presets">
        {SLEEP_PRESETS.map(value => (
          <button
            key={value}
            type="button"
            className={activeMinutes === value ? 'active' : ''}
            aria-pressed={activeMinutes === value}
            onClick={() => onStartMinutes(value)}
          >
            {value} min
          </button>
        ))}
      </div>

      <div className="sleep-custom">
        <label htmlFor={sliderId}>Custom</label>
        <input
          id={sliderId}
          type="range"
          min={SLEEP_STEP_MINUTES}
          max={SLEEP_MAX_MINUTES}
          step={SLEEP_STEP_MINUTES}
          value={customMinutes}
          aria-label="Custom sleep timer minutes"
          onChange={event => setCustomMinutes(Number(event.target.value))}
        />
        <output htmlFor={sliderId}>{customMinutes} min</output>
        <button type="button" className="sleep-set" onClick={() => onStartMinutes(customMinutes)}>Set</button>
      </div>

      <div className="sleep-options">
        <button
          type="button"
          className={timer.mode === 'afterTrack' ? 'active' : ''}
          aria-pressed={timer.mode === 'afterTrack'}
          onClick={onAfterTrack}
        >
          End of track
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={fade}
          className={fade ? 'sleep-switch on' : 'sleep-switch'}
          onClick={() => onFadeChange(!fade)}
        >
          Fade out 30 s: {fade ? 'On' : 'Off'}
        </button>
      </div>

      {timer.mode !== 'off' && (
        <button type="button" className="sleep-cancel" onClick={onCancel}>Cancel sleep timer</button>
      )}
    </div>
  )
}
