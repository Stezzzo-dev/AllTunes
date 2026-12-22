// AllTunes Sound Engine
// Reusable Web Audio pipeline:
// source -> input -> [dry bypass | bass shelves -> 6-band EQ -> vocal presence
//   -> loudness compressor -> makeup gain -> limiter] -> master volume -> destination.
//
// The same engine is shared by every HTML5 audio element that the app attaches,
// so there is one AudioContext and one processing chain.

export const EQ_BANDS = [
  { key: 'sub', freq: 60, label: '60 Hz', name: 'Sub Bass', q: 0.9 },
  { key: 'bass', freq: 150, label: '150 Hz', name: 'Bass', q: 1.0 },
  { key: 'lowmid', freq: 400, label: '400 Hz', name: 'Low Mid', q: 1.0 },
  { key: 'mid', freq: 1000, label: '1 kHz', name: 'Midrange', q: 1.0 },
  { key: 'highmid', freq: 4000, label: '4 kHz', name: 'High Mid', q: 1.0 },
  { key: 'treble', freq: 12000, label: '12 kHz', name: 'Treble', q: 0.9 },
]

export const PRESET_ORDER = ['extraBass', 'deepBass', 'hiphop', 'edm', 'vocal', 'balanced', 'flat']

export const PRESETS = {
  extraBass: {
    name: 'Extra Bass',
    tagline: 'Maximum low-end power',
    bands: [11, 8, 1, -1.5, 2.5, 3],
    bassEnabled: true,
    bassLevel: 100,
    clarity: 1.5,
  },
  deepBass: {
    name: 'Deep Bass',
    tagline: 'Deep, heavy sub-bass',
    bands: [9.5, 6.5, 0.5, -1, 1.5, 1],
    bassEnabled: true,
    bassLevel: 78,
    clarity: 1.5,
  },
  hiphop: {
    name: 'Hip-Hop',
    tagline: 'Hard drums, punchy lows',
    bands: [7, 5.5, 1, 0.5, 2, 2],
    bassEnabled: true,
    bassLevel: 55,
    clarity: 2,
  },
  edm: {
    name: 'EDM',
    tagline: 'Club energy and sparkle',
    bands: [6, 4, -1, 0.5, 4, 5],
    bassEnabled: true,
    bassLevel: 62,
    clarity: 2.5,
  },
  vocal: {
    name: 'Vocal Boost',
    tagline: 'Clear, forward voices',
    bands: [-2, -1, -0.5, 3.5, 4.5, 2],
    bassEnabled: false,
    bassLevel: 0,
    clarity: 7.5,
  },
  balanced: {
    name: 'Balanced',
    tagline: 'Full, even sound',
    bands: [2, 1.5, 0, 0.5, 1.5, 2],
    bassEnabled: false,
    bassLevel: 35,
    clarity: 1,
  },
  flat: {
    name: 'Flat',
    tagline: 'Original mix, no changes',
    bands: [0, 0, 0, 0, 0, 0],
    bassEnabled: false,
    bassLevel: 0,
    clarity: 0,
  },
}

export const BAND_MIN = -12
export const BAND_MAX = 12
export const CLARITY_MAX = 12

const STORAGE_KEY = 'alltunes-sound-engine-v1'

export const DEFAULT_STATE = {
  enabled: true,
  presetId: 'deepBass',
  bands: [...PRESETS.deepBass.bands],
  bassEnabled: PRESETS.deepBass.bassEnabled,
  bassLevel: PRESETS.deepBass.bassLevel,
  clarity: PRESETS.deepBass.clarity,
  volume: 80,
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function toNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function near(a, b, tolerance) {
  return Math.abs(toNumber(a, 0) - toNumber(b, 0)) <= tolerance
}

// Returns the preset id that exactly matches the sound settings, or null.
export function matchPreset(state) {
  if (!state || !Array.isArray(state.bands)) return null

  for (const id of PRESET_ORDER) {
    const preset = PRESETS[id]
    if (state.bands.length !== preset.bands.length) continue
    if (!preset.bands.every((gain, index) => near(state.bands[index], gain, 0.01))) continue
    if (Boolean(state.bassEnabled) !== Boolean(preset.bassEnabled)) continue
    if (!near(state.bassLevel, preset.bassLevel, 0.01)) continue
    if (!near(state.clarity, preset.clarity, 0.01)) continue
    return id
  }

  return null
}

export function sanitizeState(raw) {
  const base = DEFAULT_STATE
  const source = raw && typeof raw === 'object' ? raw : {}
  const bands = EQ_BANDS.map((_, index) =>
    clamp(toNumber(source.bands?.[index], base.bands[index]), BAND_MIN, BAND_MAX)
  )

  const state = {
    enabled: source.enabled !== false,
    presetId: 'custom',
    bands,
    bassEnabled: source.bassEnabled !== false,
    bassLevel: clamp(toNumber(source.bassLevel, base.bassLevel), 0, 100),
    clarity: clamp(toNumber(source.clarity, base.clarity), 0, CLARITY_MAX),
    volume: clamp(toNumber(source.volume, base.volume), 0, 100),
  }

  state.presetId = matchPreset(state) || 'custom'
  return state
}

export function loadSettings() {
  try {
    if (typeof localStorage === 'undefined') return sanitizeState(null)
    const stored = localStorage.getItem(STORAGE_KEY)
    return sanitizeState(stored ? JSON.parse(stored) : null)
  } catch (error) {
    return sanitizeState(null)
  }
}

export function saveSettings(state) {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitizeState(state)))
  } catch (error) {
    console.warn('AllTunes Sound Engine: could not save settings.', error)
  }
}

export function isSupported() {
  return typeof window !== 'undefined' && Boolean(window.AudioContext || window.webkitAudioContext)
}

// Build a self-contained processing graph on any AudioContext / OfflineAudioContext.
export function createSoundEngine(context, initialState = DEFAULT_STATE) {
  const input = context.createGain()
  const dry = context.createGain()
  const wet = context.createGain()
  const output = context.createGain()

  // Bass Booster: two low shelves for deep sub rumble and punchy low end.
  const bassSub = context.createBiquadFilter()
  bassSub.type = 'lowshelf'
  bassSub.frequency.value = 45

  const bassLow = context.createBiquadFilter()
  bassLow.type = 'lowshelf'
  bassLow.frequency.value = 110

  // Six-band equalizer.
  const bandFilters = EQ_BANDS.map(band => {
    const filter = context.createBiquadFilter()
    filter.type = 'peaking'
    filter.frequency.value = band.freq
    filter.Q.value = band.q
    filter.gain.value = 0
    return filter
  })

  // Clear Voice: vocal presence around 2.8 kHz.
  const clarityFilter = context.createBiquadFilter()
  clarityFilter.type = 'peaking'
  clarityFilter.frequency.value = 2800
  clarityFilter.Q.value = 1.0
  clarityFilter.gain.value = 0

  // Loudness compressor keeps peaks in check while raising perceived level.
  const compressor = context.createDynamicsCompressor()
  compressor.threshold.value = -20
  compressor.knee.value = 14
  compressor.ratio.value = 4
  compressor.attack.value = 0.004
  compressor.release.value = 0.22

  const makeup = context.createGain()
  makeup.gain.value = 1.35

  // Safety limiter catches peaks so the boosted signal does not clip harshly.
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = -1.5
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.002
  limiter.release.value = 0.08

  // Routing: dry bypass and processed chain meet at output (master volume).
  input.connect(dry)
  dry.connect(output)

  const chain = [bassSub, bassLow, ...bandFilters, clarityFilter, compressor, makeup, limiter]
  let previous = input
  for (const node of chain) {
    previous.connect(node)
    previous = node
  }
  previous.connect(wet)
  wet.connect(output)
  output.connect(context.destination)

  let current = sanitizeState(initialState)

  function setParam(param, value) {
    const time = context.currentTime || 0
    try {
      if (typeof param.setTargetAtTime === 'function') {
        param.setTargetAtTime(value, time, 0.02)
      } else {
        param.value = value
      }
    } catch (error) {
      param.value = value
    }
  }

  function setState(nextState) {
    current = sanitizeState(nextState)
    const { enabled, bands, bassEnabled, bassLevel, clarity, volume } = current

    bandFilters.forEach((filter, index) => setParam(filter.gain, bands[index]))

    const bassScale = bassEnabled ? bassLevel / 100 : 0
    setParam(bassSub.gain, bassScale * 9)
    setParam(bassLow.gain, bassScale * 15)

    setParam(clarityFilter.gain, clarity)

    setParam(wet.gain, enabled ? 1 : 0)
    setParam(dry.gain, enabled ? 0 : 1)

    // Master volume with a gentle curve for even loudness across the slider.
    setParam(output.gain, Math.pow(volume / 100, 1.3))
    return current
  }

  setState(current)

  return {
    context,
    input,
    output,
    connectSource(node) {
      node.connect(input)
      return node
    },
    setState,
    getState() {
      return current
    },
    disconnect() {
      for (const node of [input, dry, wet, output, bassSub, bassLow, clarityFilter, compressor, makeup, limiter, ...bandFilters]) {
        try {
          node.disconnect()
        } catch (error) {
          // Node was already disconnected.
        }
      }
    },
  }
}

// ---- Shared singleton for the running app ----

let sharedContext = null
let sharedEngine = null
let pendingState = null
const elementControls = new WeakMap()
const connectedSources = new WeakSet()

function getPendingState() {
  if (!pendingState) pendingState = loadSettings()
  return pendingState
}

export function getAudioContext() {
  if (!isSupported()) return null
  if (!sharedContext) {
    const Ctor = window.AudioContext || window.webkitAudioContext
    try {
      sharedContext = new Ctor({ latencyHint: 'interactive' })
    } catch (error) {
      sharedContext = new Ctor()
    }
  }
  return sharedContext
}

export function getEngine() {
  const context = getAudioContext()
  if (!context) return null
  if (!sharedEngine) {
    sharedEngine = createSoundEngine(context, getPendingState())
  }
  return sharedEngine
}

// Read-only audio context status for the Playback info panel. Does not create
// an AudioContext, so opening the panel never starts audio work on its own.
export function getAudioContextInfo() {
  if (!sharedContext) return null
  return { sampleRate: sharedContext.sampleRate, state: sharedContext.state }
}

// Update engine parameters. Safe to call before the AudioContext exists:
// the state is stored and applied when the engine is first created.
export function applyEngineState(state) {
  pendingState = sanitizeState(state)
  if (sharedEngine) sharedEngine.setState(pendingState)
}

export async function resumeAudio() {
  const context = getAudioContext()
  if (!context) return false
  try {
    if (context.state === 'suspended') await context.resume()
    return context.state === 'running'
  } catch (error) {
    return false
  }
}

// Route an HTML5 <audio> element through the shared pipeline.
// createMediaElementSource can run only once per element, so the node is cached.
// Each element gets its own gain node for track fades (crossfade, sleep timer).
export function attachAudioElement(element) {
  if (!element) return null
  const context = getAudioContext()
  const engine = getEngine()
  if (!context || !engine) return null

  let controls = elementControls.get(element)

  if (!controls) {
    try {
      const source = context.createMediaElementSource(element)
      const gain = context.createGain()
      gain.gain.value = 1
      source.connect(gain)
      controls = { source, gain }
      elementControls.set(element, controls)
    } catch (error) {
      console.warn('AllTunes Sound Engine: could not attach this audio element.', error)
      return engine
    }
  }

  if (!connectedSources.has(controls.source)) {
    engine.connectSource(controls.gain)
    connectedSources.add(controls.source)
  }

  return engine
}

// Per-element gain (0..1) for fades. Falls back to element.volume when the
// element is not attached to Web Audio (or Web Audio is not available).
export function setAudioElementGain(element, value) {
  if (!element) return
  const number = Number(value)
  const clamped = Math.max(0, Math.min(1, Number.isFinite(number) ? number : 1))
  const controls = elementControls.get(element)

  if (controls?.gain) {
    try {
      const context = getAudioContext()
      const time = context?.currentTime || 0
      if (typeof controls.gain.gain.setTargetAtTime === 'function') {
        controls.gain.gain.setTargetAtTime(clamped, time, 0.015)
      } else {
        controls.gain.gain.value = clamped
      }
    } catch (error) {
      try { controls.gain.gain.value = clamped } catch (innerError) { /* context is closed */ }
    }
    return
  }

  try {
    element.volume = clamped
  } catch (error) {
    // The element is not ready.
  }
}
