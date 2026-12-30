import { useEffect, useMemo, useState } from 'react'
import { Link } from '@inertiajs/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  IconChevronDown,
  IconChevronRight,
  IconClock,
  IconDatabase,
  IconDownload,
  IconLayoutDashboard,
  IconMoon,
  IconRefresh,
  IconSun,
  IconWifiOff,
} from '@tabler/icons-react'
import classNames from 'classnames'
import api from '~/lib/api'
import useDownloads from '~/hooks/useDownloads'
import { useSystemInfo } from '~/hooks/useSystemInfo'
import { useThemeContext } from '~/providers/ThemeProvider'
import type { DownloadJobWithProgress } from '../../../types/downloads'
import type { DashboardPrefs, DashboardLayout, HeaderWidgetKey } from '~/lib/dashboard_prefs'
import {
  downloadListState,
  downloadPercent,
  downloadSizeText,
  downloadSourceLabel,
  sortDownloads,
  type DownloadListState,
} from '~/lib/download_progress'
import { formatSize, getStorageVolumes, STORAGE_WARN_PERCENT } from '~/lib/storage_volumes'
import { formatBytes } from '~/lib/util'
import StyledModal from '~/components/StyledModal'
import ActiveDownloads from '~/components/ActiveDownloads'
import {
  HeaderWidget,
  Meter,
  PopoverTitle,
  Segmented,
  Switch,
  widgetButtonClass,
} from './HeaderWidget'

const metaClass = 'font-mono text-xs text-text-secondary tabular-nums'

/* ------------------------------------------------------------------ */
/* Internet status                                                    */
/* ------------------------------------------------------------------ */

/** Shares the cache key with useInternetStatus so the whole app agrees on one answer. */
export function useInternetCheck() {
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['internetStatus'],
    queryFn: async () => (await api.getInternetStatus()) ?? false,
    refetchInterval: 60_000,
    staleTime: 55_000,
  })
  const status: 'online' | 'offline' | 'checking' =
    query.data === undefined ? 'checking' : query.data ? 'online' : 'offline'
  const checkAgain = () => queryClient.invalidateQueries({ queryKey: ['internetStatus'] })
  return {
    status,
    checking: query.isFetching,
    lastChecked: query.dataUpdatedAt ? new Date(query.dataUpdatedAt) : null,
    checkAgain,
  }
}

function formatShortTime(d: Date, h24: boolean) {
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !h24 })
}

export function InternetWidget({ h24 }: { h24: boolean }) {
  const { status, checking, lastChecked, checkAgain } = useInternetCheck()
  const label = status === 'offline' ? 'Offline' : status === 'checking' ? 'Checking' : 'Online'
  return (
    <HeaderWidget
      id="internet"
      label={`Internet: ${label}`}
      buttonClassName={classNames(
        status === 'offline' &&
          '!border-desert-orange/60 !bg-desert-orange/10 !text-desert-orange-foreground'
      )}
      button={
        <>
          {status === 'offline' ? (
            <IconWifiOff size={18} />
          ) : (
            <span
              aria-hidden
              className={classNames(
                'h-2.5 w-2.5 rounded-full',
                status === 'checking'
                  ? 'animate-pulse bg-desert-stone-light'
                  : 'bg-desert-olive ring-[3px] ring-desert-olive/25'
              )}
            />
          )}
          <span className="hidden sm:inline">{label}</span>
          <IconChevronDown size={16} className="hidden md:inline text-text-secondary" />
        </>
      }
    >
      {status === 'offline' ? (
        <>
          <PopoverTitle icon={<IconWifiOff size={18} className="text-desert-orange" />}>
            No internet connection
          </PopoverTitle>
          <p className="m-0 text-sm text-text-secondary">
            NOMAD can&rsquo;t reach the internet. Everything already on this NOMAD keeps working.
          </p>
          <div>
            <div className={classNames(metaClass, 'mb-1')}>Needs the internet:</div>
            <ul className="m-0 grid gap-0.5 pl-5 text-sm">
              <li>Content and map downloads</li>
              <li>AI model downloads</li>
              <li>App installs and updates</li>
              <li>NOMAD updates</li>
            </ul>
          </div>
        </>
      ) : status === 'checking' ? (
        <>
          <PopoverTitle>Checking the connection&hellip;</PopoverTitle>
          <p className="m-0 text-sm text-text-secondary">This takes a few seconds.</p>
        </>
      ) : (
        <>
          <PopoverTitle
            icon={<span className="h-2.5 w-2.5 rounded-full bg-desert-olive" aria-hidden />}
          >
            Connected to the internet
          </PopoverTitle>
          <p className="m-0 text-sm text-text-secondary">
            Downloads, installs and updates are available.
          </p>
        </>
      )}
      <hr className="border-border-subtle" />
      <div className="flex items-center justify-between gap-3">
        <span className={metaClass}>
          {lastChecked ? `Last checked ${formatShortTime(lastChecked, h24)}` : 'Not checked yet'}
        </span>
        <button
          type="button"
          onClick={checkAgain}
          disabled={checking}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border-default px-3 text-sm font-semibold hover:bg-surface-secondary disabled:opacity-60 cursor-pointer"
        >
          <IconRefresh size={16} className={checking ? 'animate-spin' : ''} />
          {checking ? 'Checking' : 'Check again'}
        </button>
      </div>
    </HeaderWidget>
  )
}

/* ------------------------------------------------------------------ */
/* Downloads and activity                                             */
/* ------------------------------------------------------------------ */

const DOWNLOADS_CAP = 5

export function jobTitle(job: DownloadJobWithProgress) {
  if (job.title) return job.title
  const file = (job.filepath || job.url || '').split(/[\\/]/).pop() || 'Download'
  return file
}

/**
 * The job list sorted for display, plus what the list can honestly say about itself
 * (still loading, could not be read, or really empty). See lib/download_progress.ts.
 */
export function useSortedDownloads(): {
  jobs: DownloadJobWithProgress[]
  listState: DownloadListState
} {
  const { data, isError } = useDownloads({})
  return useMemo(
    () => ({ jobs: sortDownloads(data ?? []), listState: downloadListState({ data, isError }) }),
    [data, isError]
  )
}

/** The line shown in place of the rows when there are none to show. */
export function downloadsEmptyText(listState: DownloadListState) {
  if (listState === 'loading') return 'Checking for downloads…'
  if (listState === 'unavailable')
    return 'The download list can’t be read right now. NOMAD will keep trying.'
  return 'Nothing is downloading. Content, maps and AI models you add show their progress here.'
}

export function DownloadRow({ job, compact }: { job: DownloadJobWithProgress; compact?: boolean }) {
  const pct = downloadPercent(job)
  const failed = job.status === 'failed'
  const waiting = job.status === 'waiting' || job.status === 'delayed'
  const sizeText = downloadSizeText(job, (bytes) => formatBytes(bytes, 1))
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
      <div className="flex justify-between gap-2 text-sm font-semibold">
        <span className="min-w-0 truncate" title={jobTitle(job)}>
          {jobTitle(job)}
        </span>
        <span className={metaClass}>{failed ? 'Failed' : waiting ? 'Queued' : `${pct}%`}</span>
      </div>
      <Meter percent={pct} warn={failed} />
      {!compact && (
        <div className={classNames(metaClass, 'truncate')}>
          {[
            downloadSourceLabel(job.filetype),
            failed ? job.failedReason : (job.statusMessage ?? sizeText),
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      )}
    </div>
  )
}

export function AllDownloadsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <StyledModal
      open={open}
      title="Downloads"
      onClose={onClose}
      cancelText="Close"
      onCancel={onClose}
      large
    >
      <div className="max-h-[60vh] overflow-y-auto pr-1 text-left">
        <ActiveDownloads />
      </div>
    </StyledModal>
  )
}

export function DownloadsWidget() {
  const { jobs, listState } = useSortedDownloads()
  const [modalOpen, setModalOpen] = useState(false)
  const active = jobs.filter((j) => j.status !== 'failed').length
  const failed = jobs.length - active
  const count = jobs.length
  const summary =
    count > 0
      ? `${count} ${count === 1 ? 'job' : 'jobs'}`
      : listState === 'loading'
        ? 'checking'
        : listState === 'unavailable'
          ? 'list unavailable'
          : 'nothing running'
  return (
    <>
      <HeaderWidget
        id="downloads"
        label={`Downloads and activity, ${summary}`}
        buttonClassName="!w-10 !px-0 justify-center"
        button={<IconDownload size={18} />}
        badge={
          count > 0 && (
            <span
              aria-hidden
              className={classNames(
                'pointer-events-none absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full px-1 font-mono text-[11px] font-bold',
                failed > 0 && active === 0
                  ? 'bg-desert-red text-white'
                  : 'bg-badge-accent text-badge-accent-text'
              )}
            >
              {count}
            </span>
          )
        }
      >
        <PopoverTitle icon={<IconDownload size={18} />}>Downloads and activity</PopoverTitle>
        {count === 0 ? (
          <p className="m-0 text-sm text-text-secondary">{downloadsEmptyText(listState)}</p>
        ) : (
          jobs.slice(0, DOWNLOADS_CAP).map((job) => <DownloadRow key={job.jobId} job={job} />)
        )}
        {listState === 'stale' && (
          <p className="m-0 text-xs text-text-secondary">
            The list can&rsquo;t be refreshed right now. This is the last one that loaded.
          </p>
        )}
        {count > 0 && (
          <>
            <hr className="border-border-subtle" />
            <div className="flex items-center justify-between gap-3">
              <span className={metaClass}>
                {count > DOWNLOADS_CAP
                  ? `Showing ${DOWNLOADS_CAP} of ${count}, most progress first`
                  : 'Most progress first'}
              </span>
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border-default px-3 text-sm font-semibold hover:bg-surface-secondary cursor-pointer"
              >
                {count > DOWNLOADS_CAP ? `${count - DOWNLOADS_CAP} more` : 'Manage'}
                <IconChevronRight size={16} />
              </button>
            </div>
          </>
        )}
      </HeaderWidget>
      <AllDownloadsModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Storage                                                            */
/* ------------------------------------------------------------------ */

export function useStorageVolumes() {
  const { data } = useSystemInfo({})
  return { volumes: getStorageVolumes(data), info: data }
}

export function StorageWidget() {
  const { volumes } = useStorageVolumes()
  if (volumes.length === 0) return null
  const label = `Storage: ${volumes.map((v) => `${v.name} ${v.percent}% full`).join(', ')}`
  return (
    <HeaderWidget
      id="storage"
      label={label}
      button={
        <>
          <IconDatabase size={18} />
          <span className="hidden w-11 gap-[3px] md:grid" aria-hidden>
            {volumes.map((v) => (
              <span
                key={v.name}
                className="block h-1 overflow-hidden rounded-sm bg-desert-green-lighter"
              >
                <span
                  className={classNames(
                    'block h-full',
                    v.percent >= STORAGE_WARN_PERCENT
                      ? 'bg-desert-orange-light'
                      : 'bg-desert-green-foreground'
                  )}
                  style={{ width: `${v.percent}%` }}
                />
              </span>
            ))}
          </span>
          <span className="hidden font-mono tabular-nums lg:inline">
            {volumes.map((v) => `${v.percent}%`).join(' · ')}
          </span>
        </>
      }
    >
      <PopoverTitle icon={<IconDatabase size={18} />}>Storage</PopoverTitle>
      {volumes.map((v, i) => (
        <div key={v.name} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
          {i > 0 && <hr className="mb-1.5 border-border-subtle" />}
          <div className="flex justify-between gap-2 text-sm font-semibold">
            <span>{v.name}</span>
            <span className={metaClass}>{formatSize(v.totalBytes - v.usedBytes)} free</span>
          </div>
          <Meter percent={v.percent} warn={v.percent >= STORAGE_WARN_PERCENT} />
          <div className="flex justify-between gap-2">
            <span className={classNames(metaClass, 'truncate')}>
              {formatSize(v.usedBytes)} of {formatSize(v.totalBytes)} &middot; {v.device}
            </span>
            <span className={metaClass}>{v.percent}%</span>
          </div>
          <div className={metaClass}>Holds: {v.holds}</div>
        </div>
      ))}
      <hr className="border-border-subtle" />
      <Link
        href="/settings/system"
        className="inline-flex min-h-9 items-center justify-center rounded-lg border border-border-default px-3 text-sm font-semibold hover:bg-surface-secondary"
      >
        View storage details
      </Link>
    </HeaderWidget>
  )
}

/* ------------------------------------------------------------------ */
/* Clock                                                              */
/* ------------------------------------------------------------------ */

export function useNow(intervalMs = 15_000) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

/** The browser's time zone, e.g. "America/Los_Angeles". NOMAD has no time zone setting yet. */
export function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time'
  } catch {
    return 'Local time'
  }
}

export function timeZoneName(d: Date) {
  try {
    return (
      new Intl.DateTimeFormat([], { timeZoneName: 'long' })
        .formatToParts(d)
        .find((p) => p.type === 'timeZoneName')?.value ?? ''
    )
  } catch {
    return ''
  }
}

export function ClockWidget({
  h24,
  onChange,
  canEdit = true,
}: {
  h24: boolean
  onChange: (h24: boolean) => void
  canEdit?: boolean
}) {
  const now = useNow()
  const time = formatShortTime(now, h24)
  return (
    <HeaderWidget
      id="clock"
      label={`Clock, ${time}`}
      button={
        <>
          <IconClock size={18} />
          <span className="font-mono tabular-nums">{time}</span>
        </>
      }
    >
      <div>
        <div className="text-3xl font-semibold leading-tight tabular-nums">{time}</div>
        <div className={metaClass}>
          {now.toLocaleDateString([], {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
            year: 'numeric',
          })}
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>{timeZoneName(now) || 'Time zone'}</span>
        <span className={metaClass}>{browserTimeZone()}</span>
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>Format</span>
        <Segmented
          label="Clock format"
          value={h24 ? '24' : '12'}
          disabled={!canEdit}
          options={[
            { value: '12', label: '12-hour' },
            { value: '24', label: '24-hour' },
          ]}
          onChange={(v) => onChange(v === '24')}
        />
      </div>
      <hr className="border-border-subtle" />
      <Link
        href="/settings/system#timezone"
        className="text-sm font-semibold text-desert-green-foreground underline underline-offset-2"
      >
        Change timezone
      </Link>
      <p className="m-0 text-xs text-text-secondary">
        The clock uses this device&rsquo;s time zone.
      </p>
    </HeaderWidget>
  )
}

/* ------------------------------------------------------------------ */
/* Widgets menu                                                       */
/* ------------------------------------------------------------------ */

const WIDGET_ROWS: { key: HeaderWidgetKey; label: string }[] = [
  { key: 'internet', label: 'Internet status' },
  { key: 'downloads', label: 'Downloads and activity' },
  { key: 'storage', label: 'Storage' },
  { key: 'clock', label: 'Clock' },
]

const h5Class = 'm-0 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-secondary'

export function WidgetsMenu({
  prefs,
  update,
  canEdit = true,
}: {
  prefs: DashboardPrefs
  update: (change: (p: DashboardPrefs) => DashboardPrefs) => void
  /** False while the stored preferences are loading or could not be read. */
  canEdit?: boolean
}) {
  return (
    <HeaderWidget
      id="widgets"
      label="Widgets"
      wide
      buttonClassName="!w-10 !px-0 justify-center"
      button={<IconLayoutDashboard size={18} />}
    >
      <PopoverTitle icon={<IconLayoutDashboard size={18} />}>Widgets</PopoverTitle>
      {!canEdit && (
        <p className="m-0 text-xs text-text-secondary">
          These switches turn on once your saved dashboard settings have loaded.
        </p>
      )}
      <h5 className={h5Class}>Header</h5>
      {WIDGET_ROWS.map(({ key, label }) => (
        <div key={key} className="grid gap-1">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span>{label}</span>
            <Switch
              label={label}
              checked={prefs.widgets[key]}
              disabled={!canEdit}
              onChange={(on) => update((p) => ({ ...p, widgets: { ...p.widgets, [key]: on } }))}
            />
          </div>
          {key === 'internet' && !prefs.widgets.internet && (
            <div className="text-xs text-text-secondary">
              Hidden. Buttons that need the internet still say so when it&rsquo;s down.
            </div>
          )}
        </div>
      ))}
      <hr className="border-border-subtle" />
      <h5 className={h5Class}>Sidebar</h5>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>Show sidebar widgets</span>
        <Switch
          label="Show sidebar widgets"
          checked={prefs.sidebar.enabled}
          disabled={!canEdit}
          onChange={(on) => update((p) => ({ ...p, sidebar: { ...p.sidebar, enabled: on } }))}
        />
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span>Side</span>
        <Segmented
          label="Sidebar side"
          value={prefs.sidebar.side}
          disabled={!canEdit || !prefs.sidebar.enabled}
          options={[
            { value: 'left', label: 'Left' },
            { value: 'right', label: 'Right' },
          ]}
          onChange={(side) => update((p) => ({ ...p, sidebar: { ...p.sidebar, side } }))}
        />
      </div>
      <div className="-mt-1 text-xs text-text-secondary">
        On tablets and phones the sidebar sits below your apps.
      </div>
      <hr className="border-border-subtle" />
      <h5 className={h5Class}>Dashboard layout</h5>
      <div>
        <Segmented<DashboardLayout>
          label="Dashboard layout"
          value={prefs.layout}
          disabled={!canEdit}
          options={[
            { value: 'grid', label: 'Grid' },
            { value: 'grouped', label: 'Grouped' },
            { value: 'launcher', label: 'Launcher' },
          ]}
          onChange={(layout) => update((p) => ({ ...p, layout }))}
        />
      </div>
      <div className="-mt-1 text-xs text-text-secondary">
        Pin any app with the pin on its tile. Pinned apps sit at the top in every layout.
      </div>
    </HeaderWidget>
  )
}

export function ThemeButton() {
  const { theme, toggleTheme } = useThemeContext()
  const isDark = theme === 'dark'
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to Day Ops' : 'Switch to Night Ops'}
      title={isDark ? 'Switch to Day Ops' : 'Switch to Night Ops'}
      className={classNames(widgetButtonClass, '!w-10 !px-0 justify-center')}
    >
      {isDark ? <IconSun size={18} /> : <IconMoon size={18} />}
    </button>
  )
}
