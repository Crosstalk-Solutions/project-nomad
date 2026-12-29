import {
  DEFAULT_DASHBOARD_PREFS,
  parseDashboardPrefs,
  type DashboardPrefs,
} from './dashboard_prefs.js'

/**
 * Loads and saves the dashboard preferences (KV row `ui.dashboard`, one row for the
 * whole box) without losing what is already stored.
 *
 * - Nothing can be edited until the stored value has been read. A read that fails is
 *   "unavailable", which is different from a row that does not exist yet: only a
 *   successful read that finds no value falls back to the defaults.
 * - Edits are functions of the current preferences. Each save reads the stored value
 *   again and applies the pending edits to it, so a change made in another browser is
 *   kept instead of being overwritten by a stale copy.
 * - Saves run one at a time, in order. Edits made while a save is in flight wait for
 *   the next one.
 * - A failed read or write drops the unsaved edits and shows what is stored, instead
 *   of leaving a change on screen that was never kept.
 *
 * No React and no network code here, so it can be tested with a fake transport.
 */

export type PrefsReadResult = { ok: true; value: unknown } | { ok: false }

export type DashboardPrefsIO = {
  read: () => Promise<PrefsReadResult>
  write: (serialized: string) => Promise<boolean>
}

export type PrefsChange = (current: DashboardPrefs) => DashboardPrefs

export type DashboardPrefsState = {
  prefs: DashboardPrefs
  /** `ready` is the only status in which edits are accepted. */
  status: 'loading' | 'ready' | 'unavailable'
  saving: boolean
  /** The last save did not go through; `prefs` is back to what is stored. */
  saveFailed: boolean
}

export function createDashboardPrefsStore(io: DashboardPrefsIO) {
  let stored: DashboardPrefs | null = null
  let status: DashboardPrefsState['status'] = 'loading'
  let queue: PrefsChange[] = []
  let flushing = false
  let saveFailed = false
  let loading: Promise<void> | null = null
  const listeners = new Set<() => void>()

  const snapshot = (): DashboardPrefsState => ({
    prefs: queue.reduce((prefs, change) => change(prefs), stored ?? DEFAULT_DASHBOARD_PREFS),
    status,
    saving: flushing || queue.length > 0,
    saveFailed,
  })
  let state = snapshot()

  function emit() {
    state = snapshot()
    for (const listener of listeners) listener()
  }

  async function read(): Promise<PrefsReadResult> {
    try {
      return await io.read()
    } catch {
      return { ok: false }
    }
  }

  async function write(serialized: string): Promise<boolean> {
    try {
      return (await io.write(serialized)) === true
    } catch {
      return false
    }
  }

  /** Reads the stored value. Safe to call again to retry or to pick up outside changes. */
  function load(): Promise<void> {
    if (loading) return loading
    if (stored === null && status !== 'loading') {
      status = 'loading'
      emit()
    }
    loading = (async () => {
      const result = await read()
      if (result.ok) {
        // Edits in flight are saved against their own fresh read; do not replace the
        // value they are shown on top of.
        if (queue.length === 0 && !flushing) stored = parseDashboardPrefs(result.value)
        status = 'ready'
      } else if (stored === null) {
        status = 'unavailable'
      }
      loading = null
      emit()
    })()
    return loading
  }

  async function flush() {
    if (flushing) return
    flushing = true
    try {
      while (queue.length > 0) {
        const fresh = await read()
        if (!fresh.ok) {
          queue = []
          saveFailed = true
          break
        }
        const base = parseDashboardPrefs(fresh.value)
        const batch = queue.length
        const next = queue.slice(0, batch).reduce((prefs, change) => change(prefs), base)
        if (!(await write(JSON.stringify(next)))) {
          stored = base
          queue = []
          saveFailed = true
          break
        }
        stored = next
        queue = queue.slice(batch)
        emit()
      }
    } finally {
      flushing = false
      emit()
    }
  }

  /** Returns false, changing nothing, when the stored preferences are not loaded. */
  function update(change: PrefsChange): boolean {
    if (status !== 'ready') return false
    if (change(state.prefs) === state.prefs) return true
    queue.push(change)
    saveFailed = false
    emit()
    void flush()
    return true
  }

  return {
    load,
    update,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dismissSaveFailed() {
      if (!saveFailed) return
      saveFailed = false
      emit()
    },
  }
}

export type DashboardPrefsStore = ReturnType<typeof createDashboardPrefsStore>
