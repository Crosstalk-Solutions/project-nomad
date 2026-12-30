/**
 * GUI 2.0 dashboard preferences, stored in the KV row `ui.dashboard` as one JSON
 * object. Every field is optional in storage: anything missing or malformed falls
 * back to the default here, so an old or hand-edited value never breaks the page.
 */

export type DashboardLayout = 'grid' | 'grouped' | 'launcher'
export type SidebarSide = 'left' | 'right'
export type HeaderWidgetKey = 'internet' | 'downloads' | 'storage' | 'clock'

export type DashboardPrefs = {
  layout: DashboardLayout
  /** Tile ids in display order (see dashboardItemId in pages/home.tsx). Empty hides the Pinned row. */
  pinned: string[]
  widgets: Record<HeaderWidgetKey, boolean>
  sidebar: { enabled: boolean; side: SidebarSide }
  clock24h: boolean
}

/**
 * Defaults for an install that has never saved a preference. Decided 2026-11-09:
 * upgraded installs get Grid with the sidebar off, so the dashboard stays close to
 * what they know; new installs get Grouped with the sidebar on. Telling the two apart
 * needs a migration that writes Grid/off for existing installs (not built yet), so
 * until then an unset value gets the upgrade default.
 */
export const DEFAULT_DASHBOARD_PREFS: DashboardPrefs = {
  layout: 'grid',
  pinned: [],
  widgets: { internet: true, downloads: true, storage: true, clock: true },
  sidebar: { enabled: false, side: 'right' },
  clock24h: false,
}

const LAYOUTS: DashboardLayout[] = ['grid', 'grouped', 'launcher']
const MAX_PINS = 12

export function parseDashboardPrefs(raw: unknown): DashboardPrefs {
  const d = DEFAULT_DASHBOARD_PREFS
  let value: any = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return d
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return d

  const widgets = { ...d.widgets }
  for (const key of Object.keys(widgets) as HeaderWidgetKey[]) {
    if (typeof value.widgets?.[key] === 'boolean') widgets[key] = value.widgets[key]
  }

  return {
    layout: LAYOUTS.includes(value.layout) ? value.layout : d.layout,
    pinned: Array.isArray(value.pinned)
      ? [...new Set<string>(value.pinned.filter((p: unknown) => typeof p === 'string'))].slice(
          0,
          MAX_PINS
        )
      : d.pinned,
    widgets,
    sidebar: {
      enabled:
        typeof value.sidebar?.enabled === 'boolean' ? value.sidebar.enabled : d.sidebar.enabled,
      side:
        value.sidebar?.side === 'left' || value.sidebar?.side === 'right'
          ? value.sidebar.side
          : d.sidebar.side,
    },
    clock24h: typeof value.clock24h === 'boolean' ? value.clock24h : d.clock24h,
  }
}

export const MAX_PINNED_APPS = MAX_PINS

/**
 * Pin helpers. Pins are stored by id and can outlive the app they point at (an app
 * that was removed keeps its pin so it comes back if the app is reinstalled), so the
 * stored list can hold ids the dashboard is not showing. `visible` is the set of ids
 * on screen right now.
 */
export type AddPinOutcome = 'added' | 'already' | 'full'

/** Adds a pin at the end. At the limit nothing is dropped: the caller is told it is full. */
export function addPin(
  pinned: readonly string[],
  id: string
): { pinned: string[]; outcome: AddPinOutcome } {
  if (pinned.includes(id)) return { pinned: [...pinned], outcome: 'already' }
  if (pinned.length >= MAX_PINS) return { pinned: [...pinned], outcome: 'full' }
  return { pinned: [...pinned, id], outcome: 'added' }
}

export function removePin(pinned: readonly string[], id: string): string[] {
  return pinned.filter((p) => p !== id)
}

/**
 * Moves a pin one place among the pins that are on screen, by swapping it with its
 * nearest visible neighbour. Pins that are not showing keep their place, so one press
 * always changes the order the user sees.
 */
export function movePin(
  pinned: readonly string[],
  id: string,
  direction: -1 | 1,
  visible: ReadonlySet<string>
): string[] {
  const from = pinned.indexOf(id)
  if (from < 0) return [...pinned]
  let to = from + direction
  while (to >= 0 && to < pinned.length && !visible.has(pinned[to])) to += direction
  if (to < 0 || to >= pinned.length) return [...pinned]
  const next = [...pinned]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

/** Pins whose app or page is not on the dashboard right now. */
export function missingPins(pinned: readonly string[], visible: ReadonlySet<string>): string[] {
  return pinned.filter((p) => !visible.has(p))
}

// Apply only the removals offered in the prompt. Other browsers may have added pins since then.
export function removeMissingPins(ids: readonly string[]) {
  return (prefs: DashboardPrefs): DashboardPrefs => ({
    ...prefs,
    pinned: prefs.pinned.filter((id) => !ids.includes(id)),
  })
}
