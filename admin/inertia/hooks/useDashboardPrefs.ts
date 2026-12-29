/* eslint-disable @unicorn/filename-case -- named like the other hooks in this folder */
import { useEffect, useSyncExternalStore } from 'react'
import api from '~/lib/api'
import { createDashboardPrefsStore } from '~/lib/dashboard_prefs_store'

/**
 * One store for the page session, so every component sees the same preferences and
 * saves never overlap. See lib/dashboard_prefs_store.ts for the rules.
 */
const store = createDashboardPrefsStore({
  // api.getSetting resolves to undefined when the request fails. A row that does not
  // exist yet comes back as { key, value: null }, which is a successful read.
  read: async () => {
    const result = await api.getSetting('ui.dashboard')
    return result && typeof result === 'object' && 'value' in result
      ? { ok: true, value: result.value }
      : { ok: false }
  },
  write: async (serialized) => {
    const result = await api.updateSetting('ui.dashboard', serialized)
    return result?.success === true
  },
})

/**
 * Reads and writes the dashboard preferences. They are stored on the box, so every
 * browser that opens this NOMAD sees the same layout, pins and widgets. Changes show
 * at once and are saved in the background; `canEdit` is false until the stored
 * preferences have loaded, so an early click cannot replace them with the defaults.
 */
export function useDashboardPrefs() {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
  useEffect(() => {
    void store.load()
  }, [])
  return {
    ...state,
    canEdit: state.status === 'ready',
    update: store.update,
    retry: store.load,
    dismissSaveFailed: store.dismissSaveFailed,
  }
}
