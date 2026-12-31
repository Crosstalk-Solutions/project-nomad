import { useState } from 'react'
import { Link, usePage } from '@inertiajs/react'
import { IconChevronRight, IconDownload } from '@tabler/icons-react'
import classNames from 'classnames'
import { useUpdateAvailable } from '~/hooks/useUpdateAvailable'
import { formatSize, STORAGE_WARN_PERCENT } from '~/lib/storage_volumes'
import type { UsePageProps } from '../../../types/system'
import { Meter } from './HeaderWidget'
import {
  AllDownloadsModal,
  browserTimeZone,
  DownloadRow,
  downloadsEmptyText,
  useInternetCheck,
  useNow,
  useSortedDownloads,
  useStorageVolumes,
} from './HeaderWidgets'

const panelClass =
  'grid grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border border-border-default bg-surface-primary p-4'
const panelTitle = 'm-0 text-[13px] font-semibold uppercase tracking-[0.08em] text-text-secondary'
const meta = 'font-mono text-xs text-text-secondary tabular-nums'

/** Sidebar widgets: This NOMAD, Storage and Activity. */
export default function DashboardSidebar({ h24 }: { h24: boolean }) {
  const { appVersion } = usePage().props as unknown as UsePageProps
  const { status } = useInternetCheck()
  const { volumes, info } = useStorageVolumes()
  const { jobs, listState } = useSortedDownloads()
  const updateInfo = useUpdateAvailable()
  const now = useNow()
  const [modalOpen, setModalOpen] = useState(false)

  return (
    <aside className="grid content-start gap-3.5" aria-label="Sidebar widgets">
      <section className={panelClass}>
        <h3 className={panelTitle}>This NOMAD</h3>
        {info?.os?.hostname && (
          <div className="flex justify-between gap-2 text-sm">
            <span>Name</span>
            <span className={meta}>{info.os.hostname}</span>
          </div>
        )}
        <div className="flex justify-between gap-2 text-sm">
          <span>Internet</span>
          <span
            className={classNames(meta, status === 'offline' && '!text-desert-orange-foreground')}
          >
            {status === 'offline'
              ? 'Not connected'
              : status === 'checking'
                ? 'Checking'
                : 'Connected'}
          </span>
        </div>
        <div className="flex justify-between gap-2 text-sm">
          <span>Time</span>
          <span className={meta} title={browserTimeZone()}>
            {now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: !h24 })}
          </span>
        </div>
        <div className="flex justify-between gap-2 text-sm">
          <span>Version</span>
          <span className={classNames(meta, 'min-w-0 text-right [overflow-wrap:anywhere]')}>
            v{appVersion}
          </span>
        </div>
        {updateInfo?.updateAvailable && status !== 'offline' && (
          <Link
            href="/settings/update"
            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-desert-green px-3 text-sm font-semibold text-white hover:bg-btn-green-hover"
          >
            <IconDownload size={16} />
            {updateInfo.latestVersion
              ? `Update to v${updateInfo.latestVersion}`
              : 'Update available'}
          </Link>
        )}
      </section>

      {volumes.length > 0 && (
        <section className={panelClass}>
          <h3 className={panelTitle}>Storage</h3>
          {volumes.map((v) => (
            <div key={v.name} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
              <div className="flex justify-between gap-2 text-sm">
                <span>{v.name}</span>
                <span className={meta}>{formatSize(v.totalBytes - v.usedBytes)} free</span>
              </div>
              <Meter percent={v.percent} warn={v.percent >= STORAGE_WARN_PERCENT} />
            </div>
          ))}
        </section>
      )}

      <section className={panelClass}>
        <h3 className={panelTitle}>Activity</h3>
        {jobs.length === 0 ? (
          <p className="m-0 text-sm text-text-secondary">
            {listState === 'empty'
              ? 'Nothing is downloading right now.'
              : downloadsEmptyText(listState)}
          </p>
        ) : (
          <>
            {jobs.slice(0, 5).map((job) => (
              <DownloadRow key={job.jobId} job={job} compact />
            ))}
            <div className="flex items-center justify-between gap-2">
              <span className={meta}>
                {jobs.length > 5 ? `Showing 5 of ${jobs.length}` : `${jobs.length} total`}
              </span>
              <button
                type="button"
                onClick={() => setModalOpen(true)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-border-default px-2.5 text-xs font-semibold hover:bg-surface-secondary cursor-pointer"
              >
                {jobs.length > 5 ? `${jobs.length - 5} more` : 'Manage'}
                <IconChevronRight size={14} />
              </button>
            </div>
          </>
        )}
      </section>
      <AllDownloadsModal open={modalOpen} onClose={() => setModalOpen(false)} />
    </aside>
  )
}
