// Reads basic audio tags in the browser, without extra dependencies.
// Supports ID3v2 (MP3), ID3v1 fallback, and FLAC Vorbis comments with cover art.
// Other formats (M4A, OGG, WAV, ...) fall back to the file name.

const HEAD_BYTES = 1024 * 1024
const MAX_PICTURE_BYTES = 8 * 1024 * 1024

function cleanText(value, max = 200) {
  return typeof value === 'string'
    ? value.replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
    : ''
}

function parseTrackNumber(value) {
  const number = parseInt(String(value || '').split('/')[0], 10)
  return Number.isFinite(number) && number > 0 && number < 10000 ? number : 0
}

// "Artist - Title.mp3" or "03 - Artist - Title.mp3" becomes metadata.
export function parseFileName(name) {
  const raw = String(name || '').replace(/\.[^.]+$/, '')
  const base = (raw.includes(' ') ? raw : raw.replace(/_/g, ' ')).replace(/\s+/g, ' ').trim()
  if (!base) return { title: 'Local audio', artist: '', album: '', trackNumber: 0 }

  const parts = base.split(/\s+[-–—]\s+/)
  if (parts.length >= 3 && /^\d{1,3}$/.test(parts[0].trim())) {
    return {
      title: cleanText(parts.slice(2).join(' - ')),
      artist: cleanText(parts[1]),
      album: '',
      trackNumber: parseTrackNumber(parts[0]),
    }
  }
  if (parts.length >= 2) {
    return { title: cleanText(parts.slice(1).join(' - ')), artist: cleanText(parts[0]), album: '', trackNumber: 0 }
  }
  return { title: cleanText(base), artist: '', album: '', trackNumber: 0 }
}

function readAscii(bytes, offset, length) {
  let text = ''
  for (let index = 0; index < length; index += 1) text += String.fromCharCode(bytes[offset + index] || 0)
  return text
}

function readSyncsafe(bytes, offset) {
  return ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
}

function readUint32(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
}

function readUint32Le(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
}

function decodeText(bytes, encoding) {
  if (!bytes || !bytes.length) return ''
  try {
    let label = 'windows-1252'
    if (encoding === 1) {
      label = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le'
    } else if (encoding === 2) label = 'utf-16be'
    else if (encoding === 3) label = 'utf-8'
    return new TextDecoder(label).decode(bytes).replace(/^\ufeff/, '').split('\u0000')[0]
  } catch (error) {
    return ''
  }
}

function findTerminator(bytes, start, end, encoding) {
  if (encoding === 1 || encoding === 2) {
    for (let index = start; index + 1 < end; index += 2) {
      if (bytes[index] === 0 && bytes[index + 1] === 0) return index
    }
    return -1
  }
  for (let index = start; index < end; index += 1) {
    if (bytes[index] === 0) return index
  }
  return -1
}

function readId3Picture(bytes, start, end, isV22) {
  const encoding = bytes[start]
  let cursor = start + 1
  let mime = ''

  if (isV22) {
    const format = readAscii(bytes, cursor, 3).toUpperCase()
    cursor += 3
    mime = format === 'PNG' ? 'image/png' : 'image/jpeg'
  } else {
    const mimeEnd = findTerminator(bytes, cursor, end, 0)
    if (mimeEnd < 0) return null
    mime = readAscii(bytes, cursor, mimeEnd - cursor).trim().toLowerCase() || 'image/jpeg'
    cursor = mimeEnd + 1
  }

  if (cursor >= end) return null
  cursor += 1 // picture type

  const descriptionEnd = findTerminator(bytes, cursor, end, encoding)
  if (descriptionEnd < 0) return null
  cursor = descriptionEnd + (encoding === 1 || encoding === 2 ? 2 : 1)
  if (cursor >= end) return null

  const data = bytes.slice(cursor, end)
  if (!data.length || data.length > MAX_PICTURE_BYTES) return null
  if (!/^image\//.test(mime)) mime = 'image/jpeg'
  return { mime, data }
}

function readId3v2(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return null
  const version = bytes[3]
  if (version !== 2 && version !== 3 && version !== 4) return null

  const flags = bytes[5]
  if (flags & 0x80) return null // Unsynchronised tags are rare. Use the file name.

  const limit = Math.min(bytes.length, 10 + readSyncsafe(bytes, 6))
  let offset = 10
  if (flags & 0x40) {
    if (offset + 4 > limit) return null
    offset += version === 4 ? readSyncsafe(bytes, offset) : readUint32(bytes, offset) + 4
  }

  const meta = { title: '', artist: '', album: '', trackNumber: 0, picture: null }

  while (offset < limit) {
    let id
    let size
    let headerSize

    if (version === 2) {
      if (offset + 6 > limit) break
      id = readAscii(bytes, offset, 3)
      if (!/^[A-Z0-9]{3}$/.test(id)) break
      size = (bytes[offset + 3] << 16) | (bytes[offset + 4] << 8) | bytes[offset + 5]
      headerSize = 6
    } else {
      if (offset + 10 > limit) break
      id = readAscii(bytes, offset, 4)
      if (!/^[A-Z0-9]{4}$/.test(id)) break
      size = version === 4 ? readSyncsafe(bytes, offset + 4) : readUint32(bytes, offset + 4)
      headerSize = 10
    }

    if (!size || size <= 0) break
    const start = offset + headerSize
    const end = start + size
    if (end > limit) break // The frame runs past our sample. Stop here.
    offset = end

    if (id === 'TIT2' || id === 'TT2') {
      meta.title = cleanText(decodeText(bytes.subarray(start + 1, end), bytes[start]))
    } else if (id === 'TPE1' || id === 'TP1') {
      meta.artist = cleanText(decodeText(bytes.subarray(start + 1, end), bytes[start]))
    } else if (id === 'TALB' || id === 'TAL') {
      meta.album = cleanText(decodeText(bytes.subarray(start + 1, end), bytes[start]))
    } else if (id === 'TRCK' || id === 'TRK') {
      meta.trackNumber = parseTrackNumber(decodeText(bytes.subarray(start + 1, end), bytes[start]))
    } else if ((id === 'APIC' || id === 'PIC') && !meta.picture) {
      const picture = readId3Picture(bytes, start, end, id === 'PIC')
      if (picture) meta.picture = picture
    }
  }

  return meta
}

function readId3v1(tail) {
  if (!tail || tail.length < 128) return null
  const start = tail.length - 128
  if (tail[start] !== 0x54 || tail[start + 1] !== 0x41 || tail[start + 2] !== 0x47) return null
  const field = (offset, length) => {
    try {
      return cleanText(new TextDecoder('windows-1252').decode(tail.subarray(start + offset, start + offset + length)).replace(/\u0000[\s\S]*$/, ''))
    } catch (error) {
      return ''
    }
  }
  return { title: field(3, 30), artist: field(33, 30), album: field(63, 30) }
}

function readFlacPicture(bytes, start, end) {
  const readU32 = offset => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0
  if (start + 32 > end) return null
  let cursor = start
  const pictureType = readU32(cursor); cursor += 4
  const mimeLength = readU32(cursor); cursor += 4
  if (cursor + mimeLength > end) return null
  const mime = readAscii(bytes, cursor, mimeLength).trim().toLowerCase() || 'image/jpeg'
  cursor += mimeLength
  const descriptionLength = readU32(cursor); cursor += 4
  if (cursor + descriptionLength > end) return null
  cursor += descriptionLength
  cursor += 16 // width, height, depth, colors
  if (cursor + 4 > end) return null
  const dataLength = readU32(cursor); cursor += 4
  if (cursor + dataLength > end || dataLength <= 0 || dataLength > MAX_PICTURE_BYTES) return null
  return { mime: /^image\//.test(mime) ? mime : 'image/jpeg', pictureType, data: bytes.slice(cursor, cursor + dataLength) }
}

function readVorbisComments(bytes, start, end, meta) {
  let cursor = start
  if (cursor + 4 > end) return
  const vendorLength = readUint32Le(bytes, cursor); cursor += 4 + vendorLength
  if (cursor + 4 > end) return
  const count = readUint32Le(bytes, cursor); cursor += 4
  const decoder = new TextDecoder('utf-8')

  for (let index = 0; index < count && cursor + 4 <= end; index += 1) {
    const length = readUint32Le(bytes, cursor); cursor += 4
    if (cursor + length > end) break
    const entry = decoder.decode(bytes.subarray(cursor, cursor + length))
    cursor += length
    const equals = entry.indexOf('=')
    if (equals < 1) continue
    const key = entry.slice(0, equals).toUpperCase()
    const value = cleanText(entry.slice(equals + 1))
    if (key === 'TITLE' && !meta.title) meta.title = value
    else if (key === 'ARTIST' && !meta.artist) meta.artist = value
    else if (key === 'ALBUM' && !meta.album) meta.album = value
    else if (key === 'TRACKNUMBER' && !meta.trackNumber) meta.trackNumber = parseTrackNumber(value)
  }
}

function readFlac(view) {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  if (bytes.length < 8 || readAscii(bytes, 0, 4) !== 'fLaC') return null

  const meta = { title: '', artist: '', album: '', trackNumber: 0, picture: null }
  let offset = 4

  while (offset + 4 <= bytes.length) {
    const header = bytes[offset]
    const isLast = Boolean(header & 0x80)
    const type = header & 0x7f
    const length = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]
    const start = offset + 4
    const end = start + length
    if (end > bytes.length) break

    if (type === 4) {
      readVorbisComments(bytes, start, end, meta)
    } else if (type === 6) {
      const picture = readFlacPicture(bytes, start, end)
      if (picture && (!meta.picture || (picture.pictureType === 3 && meta.picture.pictureType !== 3))) {
        meta.picture = picture
      }
    }

    offset = end
    if (isLast) break
  }

  if (meta.picture) meta.picture = { mime: meta.picture.mime, data: meta.picture.data }
  return meta
}

// Reads tags from the start (and, for ID3v1, the end) of a local file.
export async function readLocalMetadata(file) {
  const fallback = parseFileName(file?.name)
  const result = {
    title: fallback.title,
    artist: fallback.artist,
    album: '',
    trackNumber: fallback.trackNumber,
    picture: null,
  }
  if (!file || typeof file.slice !== 'function') return result

  let parsed = null
  try {
    const view = new DataView(await file.slice(0, HEAD_BYTES).arrayBuffer())
    parsed = readId3v2(view) || readFlac(view)
  } catch (error) {
    parsed = null
  }

  if (parsed) {
    if (parsed.title) result.title = parsed.title
    if (parsed.artist) result.artist = parsed.artist
    if (parsed.album) result.album = parsed.album
    if (parsed.trackNumber) result.trackNumber = parsed.trackNumber
    result.picture = parsed.picture || null
  }

  // ID3v1 lives in the last 128 bytes and only fills fields that are still empty.
  if (file.size >= 128 && !result.picture) {
    try {
      const tail = new Uint8Array(await file.slice(file.size - 128).arrayBuffer())
      const v1 = readId3v1(tail)
      if (v1) {
        if (v1.title && (!parsed || !parsed.title)) result.title = v1.title
        if (v1.artist && !result.artist) result.artist = v1.artist
        if (v1.album && !result.album) result.album = v1.album
      }
    } catch (error) {
      // ID3v1 is optional.
    }
  }

  return result
}

// Reads only the duration header of a blob URL. Resolves to 0 on timeout or error.
export function readAudioDuration(url, { timeoutMs = 5000 } = {}) {
  return new Promise(resolve => {
    if (typeof Audio === 'undefined' || !url) {
      resolve(0)
      return
    }
    let settled = false
    const audio = new Audio()
    const finish = value => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      audio.onloadedmetadata = null
      audio.onerror = null
      try {
        audio.removeAttribute('src')
        audio.load()
      } catch (error) {
        // The element is already empty.
      }
      resolve(value)
    }
    const timer = window.setTimeout(() => finish(0), timeoutMs)
    audio.preload = 'metadata'
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0)
    audio.onerror = () => finish(0)
    try {
      audio.src = url
    } catch (error) {
      finish(0)
    }
  })
}
