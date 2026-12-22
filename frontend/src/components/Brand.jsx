export default function Brand({ onClick }) {
  return (
    <button type="button" className="brand" onClick={onClick} aria-label="Alltunes home">
      <span className="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 64 64" focusable="false">
          <defs>
            <linearGradient id="brandDisc" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" className="brand-stop-light" />
              <stop offset="0.48" className="brand-stop-mid" />
              <stop offset="1" className="brand-stop-deep" />
            </linearGradient>
            <radialGradient id="brandShine" cx="0.3" cy="0.22" r="0.75">
              <stop offset="0" className="brand-stop-shine" />
              <stop offset="0.45" className="brand-stop-shine-clear" />
            </radialGradient>
          </defs>
          <circle cx="32" cy="32" r="30" fill="url(#brandDisc)" />
          <circle cx="32" cy="32" r="30" fill="url(#brandShine)" />
          <circle className="brand-inner-shade" cx="32" cy="32" r="21" />
          <circle className="brand-inner-core" cx="32" cy="32" r="15" />
          <circle className="brand-inner-hole" cx="32" cy="32" r="9" />
          <circle className="brand-inner-glint" cx="36.5" cy="28" r="3.4" />
          <circle className="brand-inner-dot" cx="32" cy="32" r="2" />
          <path className="brand-inner-rim" d="M11 19a25 25 0 0 1 21-12" />
        </svg>
      </span>
      <span className="brand-word">all<span>tunes</span></span>
    </button>
  )
}
