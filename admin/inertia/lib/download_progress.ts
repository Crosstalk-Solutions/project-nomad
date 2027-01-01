import type { DownloadJobWithProgress } from '../../types/downloads.js'

/**
 * One reading of a download job for every screen that shows it (the dashboard
 * widget, the sidebar and the download manager), so they cannot disagree.
 *
 * The percentage is the one the job reports. Jobs work it out differently (a
 * multi-part download counts finished parts, a map extract uses an estimate), so
 * recomputing it from the byte counts gives a different number. Byte counts are
 * shown next to it as their own figure.
 */

/** Whole percent, 0 to 100. 100 is only returned when the job reports it finished. */
export function downloadPercent(
  job: Pick<DownloadJobWithProgress, 'progress'> & Partial<DownloadJobWithProgress>
) {
  const reported = Number.isFinite(job.progress) ? job.progress : 0
  const clamped = Math.min(100, Math.max(0, reported))
  const rounded = Math.round(clamped)
  if (rounded < 100) return rounded
  const total = job.totalBytes ?? 0
  const bytesShort = total > 0 && (job.downloadedBytes ?? 0) < total
  // 99.6% must not round up to "done", and neither may a job whose bytes are short.
  return clamped >= 100 && !bytesShort ? 100 : 99
}

/**
 * "40 MB of 100 MB", or null when the total is not known. `format` is the byte
 * formatter the download manager uses, so sizes read the same everywhere.
 */
export function downloadSizeText(
  job: Partial<DownloadJobWithProgress>,
  format: (bytes: number) => string
): string | null {
  const total = job.totalBytes ?? 0
  if (!(total > 0)) return null
  const done = job.downloadedBytes
  if (done === undefined || done === null) return `${format(total)} total`
  // An estimated total can be passed by the real download; do not print "120 of 100".
  if (done > total) return `${format(done)} downloaded`
  return `${format(done)} of ${format(total)}`
}

// Keys are the `filetype` values the download queues report (download_service.ts).
const SOURCE_LABELS: Record<string, string> = {
  'zim': 'Information Library',
  'map': 'Maps',
  'pmtiles': 'Maps',
  'model': 'AI model',
  'drug-data': 'Drug Reference data',
}

export function downloadSourceLabel(filetype: string | undefined): string {
  return (filetype && SOURCE_LABELS[filetype]) || 'Download'
}

/** Running and queued jobs, most progress first (decided 2026-11-09). Failed jobs go last. */
export function sortDownloads(jobs: readonly DownloadJobWithProgress[]): DownloadJobWithProgress[] {
  return [...jobs].sort((a, b) => {
    const af = a.status === 'failed' ? 1 : 0
    const bf = b.status === 'failed' ? 1 : 0
    if (af !== bf) return af - bf
    return downloadPercent(b) - downloadPercent(a)
  })
}

/**
 * What the job list can honestly say:
 * - `loading`: no answer yet
 * - `unavailable`: the request failed and there is nothing to show
 * - `stale`: the request failed, showing the last list that did load
 * - `empty`: the list loaded and nothing is downloading
 * - `ready`: the list loaded and has jobs
 */
export type DownloadListState = 'loading' | 'unavailable' | 'stale' | 'empty' | 'ready'

export function downloadListState(query: {
  data: readonly unknown[] | undefined | null
  isError: boolean
}): DownloadListState {
  const count = Array.isArray(query.data) ? query.data.length : null
  if (query.isError) return count ? 'stale' : 'unavailable'
  if (count === null) return 'loading'
  return count > 0 ? 'ready' : 'empty'
}
