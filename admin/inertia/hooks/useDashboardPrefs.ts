import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import api from '~/lib/api'
import {
  DashboardPrefs,
  DEFAULT_DASHBOARD_PREFS,
  MAX_PINNED_APPS,
  parseDashboardPrefs,
} from '~/lib/dashboard_prefs'

const QUERY_KEY = ['system-setting', 'ui.dashboard']

/**
 * Reads and writes the dashboard preferences. Changes apply on screen at once
 * (optimistic) and are saved to the box in the background, so every browser that
 * opens this NOMAD sees the same layout, pins and widgets.
 */
export function useDashboardPrefs() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => (await api.getSetting('ui.dashboard')) ?? null,
    staleTime: 60_000,
  })

  const prefs: DashboardPrefs = query.data
    ? parseDashboardPrefs(query.data.value)
    : DEFAULT_DASHBOARD_PREFS

  const update = useCallback(
    (change: (current: DashboardPrefs) => DashboardPrefs) => {
      const current = parseDashboardPrefs(
        (queryClient.getQueryData(QUERY_KEY) as { value?: unknown } | null)?.value
      )
      const next = change(current)
      const serialized = JSON.stringify(next)
      queryClient.setQueryData(QUERY_KEY, { key: 'ui.dashboard', value: serialized })
      api.updateSetting('ui.dashboard', serialized).then((result) => {
        // A failed save leaves the change on screen for this visit only; refetching
        // shows what is really stored instead of pretending it was kept.
        if (!result?.success) queryClient.invalidateQueries({ queryKey: QUERY_KEY })
      })
    },
    [queryClient]
  )

  const togglePin = useCallback(
    (id: string) =>
      update((p) => ({
        ...p,
        pinned: p.pinned.includes(id)
          ? p.pinned.filter((x) => x !== id)
          : [...p.pinned, id].slice(-MAX_PINNED_APPS),
      })),
    [update]
  )

  const movePin = useCallback(
    (id: string, direction: -1 | 1) =>
      update((p) => {
        const i = p.pinned.indexOf(id)
        const j = i + direction
        if (i < 0 || j < 0 || j >= p.pinned.length) return p
        const pinned = [...p.pinned]
        ;[pinned[i], pinned[j]] = [pinned[j], pinned[i]]
        return { ...p, pinned }
      }),
    [update]
  )

  return { prefs, loading: query.isLoading, update, togglePin, movePin }
}
