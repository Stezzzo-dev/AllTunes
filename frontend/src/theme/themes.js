// Central theme configuration for AllTunes.
// Theme colors live in styles.css as CSS custom properties, keyed by the
// root attribute data-theme="<id>". This file is the single list of themes:
// it drives the Settings selector, validates saved values, and applies the
// chosen theme to the document without a reload.

export const THEME_STORAGE_KEY = 'alltunes-theme-v1'
export const DEFAULT_THEME_ID = 'after-dark'

export const THEMES = [
  {
    id: 'after-dark',
    name: 'After Dark',
    tagline: 'Signature neon pink and crimson glow.',
    isDefault: true,
    swatches: {
      background: '#050308',
      surface: '#100811',
      primary: '#fa2869',
      secondary: '#ff174f',
    },
  },
  {
    id: 'emerald',
    name: 'Emerald',
    tagline: 'Deep black-green with emerald and mint.',
    swatches: {
      background: '#050b08',
      surface: '#0c1711',
      primary: '#18d88b',
      secondary: '#50f0b2',
    },
  },
  {
    id: 'midnight-blue',
    name: 'Midnight Blue',
    tagline: 'Deep navy with electric blue and cyan.',
    swatches: {
      background: '#050914',
      surface: '#0b1425',
      primary: '#368bff',
      secondary: '#36c9ff',
    },
  },
  {
    id: 'royal-purple',
    name: 'Royal Purple',
    tagline: 'Charcoal purple with violet and lavender.',
    swatches: {
      background: '#0b0711',
      surface: '#171020',
      primary: '#b66aff',
      secondary: '#d29aff',
    },
  },
  {
    id: 'gold',
    name: 'Gold',
    tagline: 'Dark charcoal with warm gold and amber.',
    swatches: {
      background: '#100d08',
      surface: '#1b150d',
      primary: '#e5ad43',
      secondary: '#ffd47a',
    },
  },
  {
    id: 'silver',
    name: 'Silver',
    tagline: 'Dark slate with cool silver and steel.',
    swatches: {
      background: '#090d12',
      surface: '#111820',
      primary: '#b9c6d4',
      secondary: '#e0e7ef',
    },
  },
]

export function isValidThemeId(id) {
  return THEMES.some(theme => theme.id === id)
}

export function normalizeThemeId(id) {
  return isValidThemeId(id) ? id : DEFAULT_THEME_ID
}

export function getTheme(id) {
  const themeId = normalizeThemeId(id)
  return THEMES.find(theme => theme.id === themeId) || THEMES[0]
}

export function loadTheme() {
  try {
    return normalizeThemeId(localStorage.getItem(THEME_STORAGE_KEY))
  } catch (error) {
    return DEFAULT_THEME_ID
  }
}

export function saveTheme(id) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, normalizeThemeId(id))
  } catch (error) {
    // Storage can be blocked in private modes. The theme still applies for this visit.
  }
}

export function applyTheme(id) {
  const theme = getTheme(id)

  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme.id
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme.swatches.background)
  }

  return theme.id
}
