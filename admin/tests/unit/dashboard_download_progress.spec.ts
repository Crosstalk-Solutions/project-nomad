import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  downloadListState,
  downloadPercent,
  downloadSizeText,
  downloadSourceLabel,
  sortDownloads,
} from '../../inertia/lib/download_progress.js'
import type { DownloadJobWithProgress } from '../../types/downloads.js'

const MIB = 1024 * 1024

function job(overrides: Partial<DownloadJobWithProgress>): DownloadJobWithProgress {
  return {
    jobId: '1',
    url: 'https://example.com/f',
    progress: 0,
    filepath: '',
    filetype: 'zim',
    ...overrides,
  }
}

// Same adaptive units as formatBytes in inertia/lib/util.ts, which the components pass in.
function format(bytes: number) {
  if (bytes === 0) return '0 Bytes'
  const units = ['Bytes', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return `${Number.parseFloat((bytes / 1024 ** i).toFixed(1))} ${units[i]}`
}

test('downloadPercent: a two-part drug download reads 50% after part one, not its byte share', () => {
  // Parts of 40 and 60 MiB. The job counts finished parts, so it reports 50%.
  const drug = job({
    filetype: 'drug-data',
    status: 'active',
    progress: 50,
    downloadedBytes: 40 * MIB,
    totalBytes: 100 * MIB,
  })
  assert.equal(downloadPercent(drug), 50)
})

test('downloadPercent: follows the reported figure when byte counts are missing or estimated', () => {
  assert.equal(downloadPercent(job({ progress: 60, totalBytes: 100 * MIB })), 60)
  assert.equal(
    downloadPercent(job({ progress: 99, downloadedBytes: 120 * MIB, totalBytes: 100 * MIB })),
    99
  )
  assert.equal(downloadPercent(job({ progress: 37.4 })), 37)
})

test('downloadPercent: 100 is only shown for a transfer that is finished', () => {
  assert.equal(downloadPercent(job({ progress: 99.6 })), 99)
  assert.equal(
    downloadPercent(job({ progress: 100, downloadedBytes: 90 * MIB, totalBytes: 100 * MIB })),
    99
  )
  assert.equal(
    downloadPercent(job({ progress: 100, downloadedBytes: 100 * MIB, totalBytes: 100 * MIB })),
    100
  )
  assert.equal(downloadPercent(job({ progress: 100 })), 100)
})

test('downloadPercent: out-of-range and non-numeric reports are clamped', () => {
  assert.equal(downloadPercent(job({ progress: -5 })), 0)
  assert.equal(downloadPercent(job({ progress: 250 })), 100)
  assert.equal(downloadPercent(job({ progress: Number.NaN })), 0)
  assert.equal(downloadPercent(job({ progress: undefined as unknown as number })), 0)
})

test('downloadSizeText: sizes use adaptive units, so 40 MB is not shown as 0.0 GB', () => {
  assert.equal(
    downloadSizeText(job({ downloadedBytes: 40 * MIB, totalBytes: 100 * MIB }), format),
    '40 MB of 100 MB'
  )
  assert.equal(
    downloadSizeText(job({ downloadedBytes: 0, totalBytes: 3 * 1024 * MIB }), format),
    '0 Bytes of 3 GB'
  )
})

test('downloadSizeText: unknown totals, missing counts and passed estimates stay honest', () => {
  assert.equal(downloadSizeText(job({ downloadedBytes: 5 * MIB }), format), null)
  assert.equal(downloadSizeText(job({ totalBytes: 0 }), format), null)
  assert.equal(downloadSizeText(job({ totalBytes: 100 * MIB }), format), '100 MB total')
  assert.equal(
    downloadSizeText(job({ downloadedBytes: 120 * MIB, totalBytes: 100 * MIB }), format),
    '120 MB downloaded'
  )
})

test('downloadSourceLabel: uses the filetype values the download queues report', () => {
  assert.equal(downloadSourceLabel('drug-data'), 'Drug Reference data')
  assert.equal(downloadSourceLabel('zim'), 'Information Library')
  assert.equal(downloadSourceLabel('map'), 'Maps')
  assert.equal(downloadSourceLabel('model'), 'AI model')
  assert.equal(downloadSourceLabel('something-new'), 'Download')
  assert.equal(downloadSourceLabel(undefined), 'Download')
})

test('sortDownloads: most progress first by the shared percentage, failed last, input untouched', () => {
  const jobs = [
    job({ jobId: 'failed', status: 'failed', progress: 90 }),
    // By bytes this one would look further along (80%); the job reports 20%.
    job({ jobId: 'low', progress: 20, downloadedBytes: 80, totalBytes: 100 }),
    job({ jobId: 'high', progress: 70, downloadedBytes: 10, totalBytes: 100 }),
  ]
  const before = jobs.map((j) => j.jobId)
  assert.deepEqual(
    sortDownloads(jobs).map((j) => j.jobId),
    ['high', 'low', 'failed']
  )
  assert.deepEqual(
    jobs.map((j) => j.jobId),
    before
  )
})

test('downloadListState: loading, unavailable and empty are three different answers', () => {
  assert.equal(downloadListState({ data: undefined, isError: false }), 'loading')
  assert.equal(downloadListState({ data: undefined, isError: true }), 'unavailable')
  assert.equal(downloadListState({ data: [], isError: true }), 'unavailable')
  assert.equal(downloadListState({ data: [], isError: false }), 'empty')
  assert.equal(downloadListState({ data: [job({})], isError: false }), 'ready')
  assert.equal(downloadListState({ data: [job({})], isError: true }), 'stale')
})

test('the widget and the download manager both take their percentage from the shared helper', async () => {
  const read = (path: string) => readFile(new URL(`../../inertia/${path}`, import.meta.url), 'utf8')
  const widget = await read('components/dashboard/HeaderWidgets.tsx')
  const manager = await read('components/ActiveDownloads.tsx')

  assert.match(widget, /downloadPercent\(job\)/)
  assert.doesNotMatch(widget, /jobPercent|downloadedBytes \?\? 0\) \/ /)
  assert.match(manager, /const percent = downloadPercent\(download\)/)
  assert.doesNotMatch(manager, /download\.progress\}%|Math\.round\(download\.progress\)/)
  // "Nothing is downloading" is only said when the list really loaded empty.
  assert.match(widget, /downloadsEmptyText\(listState\)/)
})
