import { useEffect, useState } from 'react'

// Artwork image with a graceful fallback. A missing, broken, or blocked image
// swaps to the same placeholder the lists use when no thumbnail exists, so
// rows and the player never show a broken-image icon.
export default function Artwork({
  src,
  alt = '',
  fallback = null,
  loading = 'lazy',
  decoding = 'async',
  ...rest
}) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  if (!src || failed) return fallback

  return (
    <img
      src={src}
      alt={alt}
      loading={loading}
      decoding={decoding}
      draggable={false}
      onError={() => setFailed(true)}
      {...rest}
    />
  )
}
