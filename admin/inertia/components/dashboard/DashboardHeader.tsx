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
  const details = `${hostname ? `${hostname} · ` : ''}v${appVersion}`

  return (
    <header className="relative z-30 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-b border-header-line bg-header px-2 py-2.5 sm:gap-x-4 sm:px-5 sm:py-3.5">
      <Link
        href="/home"
        className="flex min-w-min flex-1 items-center gap-2 text-inherit no-underline sm:gap-4"
      >
        <img
          src="/nomad-primary.svg"
          alt="Project NOMAD"
          className="h-10 w-auto flex-none min-[360px]:h-12 sm:h-20 lg:h-28"
        />
        <span className="flex-1">
          <b className="block text-sm font-bold leading-tight text-desert-green-foreground min-[360px]:text-base sm:text-lg md:text-xl lg:text-[26px]">
            Command Center
          </b>
          <small className="hidden w-0 min-w-full truncate font-mono text-xs lg:block text-desert-stone-dark">
            <span title={details}>{details}</span>
          </small>
        </span>
      </Link>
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
