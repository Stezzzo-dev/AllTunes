// Artwork-driven accent colors.
// Reads a small sample of the current cover art and picks the most vivid color
// as the accent. The six built-in themes stay as the base palette; these colors
// only override the accent custom properties on the root element.
// If an image cannot be read (network error or no CORS), the base theme stays.

const DYNAMIC_VARS = [
  '--accent-primary',
  '--accent-rgb',
  '--accent-primary-strong',
  '--accent-secondary',
  '--accent-secondary-rgb',
  '--accent-ink',
  '--accent-soft-text',
  '--accent-pill-bg',
  '--accent-pill-text',
  '--glow-rgb',
  '--ambient-rgb',
  '--accent-gradient',
  '--nav-active-gradient',
]

const paletteCache = new Map()

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function rgbToHsl(r, g, b) {
  const red = r / 255
  const green = g / 255
  const blue = b / 255
  const max = Math.max(red, green, blue)
  const min = Math.min(red, green, blue)
  const lightness = (max + min) / 2
  if (max === min) return [0, 0, lightness]

  const delta = max - min
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  let hue
  if (max === red) hue = ((green - blue) / delta) % 6
  else if (max === green) hue = (blue - red) / delta + 2
  else hue = (red - green) / delta + 4
  hue *= 60
  if (hue < 0) hue += 360
  return [hue, saturation, lightness]
}

function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360
  const saturation = clamp(s, 0, 1)
  const lightness = clamp(l, 0, 1)
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = lightness - c / 2
  let rgb
  if (hue < 60) rgb = [c, x, 0]
  else if (hue < 120) rgb = [x, c, 0]
  else if (hue < 180) rgb = [0, c, x]
  else if (hue < 240) rgb = [0, x, c]
  else if (hue < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return rgb.map(value => Math.round((value + m) * 255))
}

function toHex(rgb) {
  return `#${rgb.map(value => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0')).join('')}`
}

function toRgbText(rgb) {
  return rgb.map(value => Math.round(clamp(value, 0, 255))).join(', ')
}

function hslToHex(h, s, l) {
  return toHex(hslToRgb(h, s, l))
}

function relativeLuminance([r, g, b]) {
  const channel = value => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function hueDistance(a, b) {
  const diff = Math.abs(a - b) % 360
  return diff > 180 ? 360 - diff : diff
}

// pixels: array of [r, g, b, a]. Returns a palette object or null when the
// image has no color strong enough to act as an accent.
export function paletteFromPixels(pixels) {
  if (!Array.isArray(pixels) || !pixels.length) return null

  const buckets = Array.from({ length: 24 }, () => ({ weight: 0, s: 0, l: 0 }))
  let total = 0

  for (const pixel of pixels) {
    if (!pixel) continue
    const [r, g, b, a = 255] = pixel
    if (a < 128) continue
    const [hue, saturation, lightness] = rgbToHsl(r, g, b)
    if (saturation < 0.16 || lightness < 0.1 || lightness > 0.94) continue
    const weight = saturation * (1 - Math.abs(lightness - 0.5) * 0.8)
    if (weight <= 0) continue
    const bucket = buckets[Math.floor(hue / 15) % 24]
    bucket.weight += weight
    bucket.s += saturation * weight
    bucket.l += lightness * weight
    total += weight
  }

  if (total <= 0) return null

  let primaryIndex = -1
  for (let index = 0; index < buckets.length; index += 1) {
    if (buckets[index].weight > 0 && (primaryIndex === -1 || buckets[index].weight > buckets[primaryIndex].weight)) {
      primaryIndex = index
    }
  }
  if (primaryIndex === -1) return null

  const primaryBucket = buckets[primaryIndex]
  const h1 = (primaryIndex + 0.5) * 15
  const s1 = clamp(primaryBucket.s / primaryBucket.weight, 0.42, 0.95)
  const l1 = clamp(primaryBucket.l / primaryBucket.weight, 0.45, 0.62)

  let secondaryIndex = -1
  for (let index = 0; index < buckets.length; index += 1) {
    if (index === primaryIndex || buckets[index].weight <= 0) continue
    const hue = (index + 0.5) * 15
    if (hueDistance(hue, h1) < 45) continue
    if (secondaryIndex === -1 || buckets[index].weight > buckets[secondaryIndex].weight) secondaryIndex = index
  }

  let h2
  let s2
  let l2
  if (secondaryIndex !== -1) {
    const secondaryBucket = buckets[secondaryIndex]
    h2 = (secondaryIndex + 0.5) * 15
    s2 = clamp(secondaryBucket.s / secondaryBucket.weight, 0.4, 0.92)
    l2 = clamp(secondaryBucket.l / secondaryBucket.weight, 0.42, 0.6)
  } else {
    h2 = h1 + 34
    s2 = clamp(s1 * 0.9, 0.38, 0.9)
    l2 = clamp(l1 - 0.06, 0.4, 0.62)
  }

  const primaryRgb = hslToRgb(h1, s1, l1)
  const secondaryRgb = hslToRgb(h2, s2, l2)
  const primary = toHex(primaryRgb)
  const secondary = toHex(secondaryRgb)
  const primaryStrong = hslToHex(h1, clamp(s1 + 0.05, 0, 1), clamp(l1 + 0.13, 0, 0.86))
  const darkShade = hslToHex(h1, clamp(s1 * 0.65, 0.25, 0.8), 0.17)
  const softText = hslToHex(h1, clamp(s1 * 0.85, 0.3, 0.9), 0.86)
  const pillBg = hslToHex(h1, clamp(s1 * 0.75, 0.3, 0.85), 0.2)
  const pillText = hslToHex(h1, clamp(s1 * 0.9, 0.3, 0.9), 0.9)

  return {
    primary,
    primaryRgb: toRgbText(primaryRgb),
    primaryStrong,
    secondary,
    secondaryRgb: toRgbText(secondaryRgb),
    ink: relativeLuminance(primaryRgb) > 0.4 ? '#140a12' : '#ffffff',
    softText,
    pillBg,
    pillText,
    glowRgb: toRgbText(secondaryRgb),
    ambientRgb: toRgbText(hslToRgb(h1, clamp(s1 * 0.8, 0.2, 0.8), 0.3)),
    gradient: `linear-gradient(100deg, ${primary}, ${secondary})`,
    navGradient: `linear-gradient(95deg, ${primaryStrong} 0%, ${primary} 48%, ${darkShade} 100%)`,
  }
}

export function applyDynamicTheme(palette) {
  if (typeof document === 'undefined' || !palette) return false
  const root = document.documentElement
  root.style.setProperty('--accent-primary', palette.primary)
  root.style.setProperty('--accent-rgb', palette.primaryRgb)
  root.style.setProperty('--accent-primary-strong', palette.primaryStrong)
  root.style.setProperty('--accent-secondary', palette.secondary)
  root.style.setProperty('--accent-secondary-rgb', palette.secondaryRgb)
  root.style.setProperty('--accent-ink', palette.ink)
  root.style.setProperty('--accent-soft-text', palette.softText)
  root.style.setProperty('--accent-pill-bg', palette.pillBg)
  root.style.setProperty('--accent-pill-text', palette.pillText)
  root.style.setProperty('--glow-rgb', palette.glowRgb)
  root.style.setProperty('--ambient-rgb', palette.ambientRgb)
  root.style.setProperty('--accent-gradient', palette.gradient)
  root.style.setProperty('--nav-active-gradient', palette.navGradient)
  root.dataset.dynamicTheme = 'on'
  return true
}

export function clearDynamicTheme() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const name of DYNAMIC_VARS) root.style.removeProperty(name)
  delete root.dataset.dynamicTheme
}

// Loads the artwork and reads a 36 x 36 sample. Resolves to null when the
// image fails to load or the canvas is blocked by CORS.
export function extractArtworkPalette(url, { timeoutMs = 9000 } = {}) {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || !url) return Promise.resolve(null)
  if (paletteCache.has(url)) return Promise.resolve(paletteCache.get(url))
  if (!/^(https?:\/\/|blob:|data:)/.test(url)) return Promise.resolve(null)

  return new Promise(resolve => {
    let settled = false
    const finish = palette => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      if (palette) {
        paletteCache.set(url, palette)
        if (paletteCache.size > 80) paletteCache.delete(paletteCache.keys().next().value)
      }
      resolve(palette)
    }

    const timer = window.setTimeout(() => finish(null), timeoutMs)
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      try {
        const size = 36
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) {
          finish(null)
          return
        }
        context.drawImage(image, 0, 0, size, size)
        const data = context.getImageData(0, 0, size, size).data
        const pixels = []
        for (let index = 0; index < data.length; index += 4) {
          pixels.push([data[index], data[index + 1], data[index + 2], data[index + 3]])
        }
        finish(paletteFromPixels(pixels))
      } catch (error) {
        finish(null)
      }
    }
    image.onerror = () => finish(null)
    image.src = url
  })
}
