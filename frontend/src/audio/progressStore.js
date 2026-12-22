// Playback position store for PlayerBar and PlayerStage.
//
// Audio time updates arrive about four times a second. Keeping that value in
// the root App state re-renders every view and track row each time. This small
// external store lets only the player components that show progress subscribe
// to it, so the rest of the app stays idle during playback.
import { useSyncExternalStore } from 'react'

function clampTime(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

export function createProgressStore(initial = {}) {
  let snapshot = Object.freeze({
    current: clampTime(initial.current, 0),
    duration: clampTime(initial.duration, 0),
  })
  const listeners = new Set()

  function emit() {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch (error) {
        // A broken subscriber must never stop playback or progress updates.
      }
    }
  }

  function commit(next) {
    const value = Object.freeze({
      current: clampTime(next?.current, snapshot.current),
      duration: clampTime(next?.duration, snapshot.duration),
    })
    if (value.current === snapshot.current && value.duration === snapshot.duration) return snapshot
    snapshot = value
    emit()
    return snapshot
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: commit,
    setCurrent(current) {
      return commit({ current, duration: snapshot.duration })
    },
    setDuration(duration) {
      return commit({ current: snapshot.current, duration })
    },
    update(updater) {
      const next = typeof updater === 'function' ? updater(snapshot) : updater
      return !next || next === snapshot ? snapshot : commit(next)
    },
    reset() {
      return commit({ current: 0, duration: 0 })
    },
    get listenerCount() {
      return listeners.size
    },
  }
}

const emptyStore = createProgressStore()

export function useProgress(store = emptyStore) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
