import { memo } from 'react'
import { Search, X, Bell, SlidersHorizontal, Settings } from 'lucide-react'

function TopBar({
  query,
  onQueryChange,
  onSubmit,
  onClear,
  searchRef,
  showSound,
  onToggleSound,
  onSettings,
  soundEnabled,
  apiReady,
}) {
  return (
    <header className="topbar">
      <form className="searchbar" role="search" onSubmit={event => { event.preventDefault(); onSubmit() }}>
        <Search size={20} className="searchbar-icon" aria-hidden="true" />
        <input
          ref={searchRef}
          value={query}
          onChange={event => onQueryChange(event.target.value)}
          placeholder="What do you want to listen to?"
          aria-label="Search music"
        />
        {query && (
          <button type="button" className="clear-btn" aria-label="Clear search" onClick={onClear}>
            <X size={16} />
          </button>
        )}
      </form>

      <button
        type="button"
        className={showSound ? 'engine-button active' : 'engine-button'}
        onClick={onToggleSound}
        title="AllTunes Sound Engine"
        aria-label="Open AllTunes Sound Engine"
        aria-expanded={showSound}
      >
        <SlidersHorizontal size={17} />
        <span>Sound Engine</span>
        <i className={soundEnabled ? 'engine-dot on' : 'engine-dot'} />
      </button>

      <button
        type="button"
        className="notification-button"
        title={apiReady ? 'Alltunes is connected' : 'Connection status'}
        aria-label="Connection status"
      >
        <Bell size={21} />
        <span className={apiReady ? 'status-dot ready' : 'status-dot'} />
      </button>

      {/* Small screens hide the sidebar footer, so Settings gets a top bar entry there. */}
      <button
        type="button"
        className="mobile-settings-button"
        onClick={onSettings}
        title="Settings"
        aria-label="Settings"
      >
        <Settings size={18} />
      </button>
    </header>
  )
}

export default memo(TopBar)
