import { Link, usePage } from '@inertiajs/react'
import type { UsePageProps } from '../../../types/system'
import type { DashboardPrefs } from '~/lib/dashboard_prefs'
import { useSystemInfo } from '~/hooks/useSystemInfo'
import { WidgetTray } from './HeaderWidget'
import {
  ClockWidget,
  DownloadsWidget,
  InternetWidget,
  StorageWidget,
  ThemeButton,
  WidgetsMenu,
} from './HeaderWidgets'

/**
 * The GUI 2.0 dashboard header: the full primary logo (decided 2026-11-09, every
 * layout), the box's name and version, and the widget tray.
 */
export default function DashboardHeader({
  prefs,
  update,
  canEdit,
}: {
  prefs: DashboardPrefs
  update: (change: (p: DashboardPrefs) => DashboardPrefs) => void
  /** False while the stored preferences are loading or could not be read. */
  canEdit: boolean
}) {
  const { appVersion } = usePage().props as unknown as UsePageProps
  const { data: info } = useSystemInfo({})
  const hostname = info?.os?.hostname

  return (
    <header className="relative z-30 flex items-center gap-3 border-b border-header-line bg-header px-3 py-2.5 sm:gap-4 sm:px-5 sm:py-3.5">
      <Link href="/home" className="flex min-w-0 items-center gap-4 text-inherit no-underline">
        <img
          src="/nomad-primary.svg"
          alt="Project NOMAD"
          className="h-14 w-auto flex-none sm:h-20 lg:h-28"
        />
        <span className="hidden min-w-0 md:grid">
          <b className="whitespace-nowrap text-2xl font-bold leading-tight text-desert-green-foreground lg:text-[26px]">
            Command Center
          </b>
          <small className="truncate font-mono text-xs text-desert-stone-dark">
            {hostname ? `${hostname} · ` : ''}v{appVersion}
          </small>
        </span>
      </Link>
      <span className="flex-1" />
      <WidgetTray>
        {prefs.widgets.internet && <InternetWidget h24={prefs.clock24h} />}
        {prefs.widgets.downloads && <DownloadsWidget />}
        {prefs.widgets.storage && (
          <span className="hidden sm:inline-block">
            <StorageWidget />
          </span>
        )}
        {prefs.widgets.clock && (
          <span className="hidden sm:inline-block">
            <ClockWidget
              h24={prefs.clock24h}
              canEdit={canEdit}
              onChange={(clock24h) => update((p) => ({ ...p, clock24h }))}
            />
          </span>
        )}
        <WidgetsMenu prefs={prefs} update={update} canEdit={canEdit} />
        <ThemeButton />
      </WidgetTray>
    </header>
  )
}
