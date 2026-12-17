import * as assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { AxiosHeaders } from 'axios'
import { Backoffs, type JobsOptions } from 'bullmq'
import { setApp } from '@adonisjs/core/services/app'

import {
  backoffStrategyForQueue,
  computeDrugDownloadBackoffMs,
  DRUG_DOWNLOAD_ATTEMPTS,
  DRUG_DOWNLOAD_BACKOFF_TYPE,
  DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS,
  DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS,
  DRUG_DOWNLOAD_PART_PACING_MS,
  DRUG_DOWNLOAD_RATE_LIMIT_BASE_DELAY_MS,
  DRUG_DOWNLOAD_RATE_LIMIT_MAX_DELAY_MS,
  drugDownloadBackoffStrategy,
  drugDownloadContinuationOptions,
  drugDownloadJobOptions,
  HttpStatusError,
  parseRetryAfterMs,
} from '../../app/utils/drug_download_retry.js'

// Minimal env defaults so importing QueueService / #config/queue succeeds
// outside a booted AdonisJS server (sharedConnection uses lazyConnect: true).
process.env.NODE_ENV ??= 'test'
process.env.PORT ??= '8080'
process.env.APP_KEY ??= 'test-key-for-unit-tests-only'
process.env.HOST ??= 'localhost'
process.env.URL ??= 'http://localhost:8080'
process.env.LOG_LEVEL ??= 'silent'
process.env.DB_HOST ??= 'localhost'
process.env.DB_PORT ??= '3306'
process.env.DB_USER ??= 'root'
process.env.DB_DATABASE ??= 'nomad'
process.env.REDIS_HOST ??= 'localhost'
process.env.REDIS_PORT ??= '6379'

setApp({
  booted: async (cb: () => Promise<void>) => {
    await cb()
  },
  container: {
    make: async () => ({
      info() {},
      warn() {},
      error() {},
      debug() {},
    }),
  },
} as any)

const { DownloadDrugDataJob } = await import('../../app/jobs/download_drug_data_job.js')
const { QueueService } = await import('../../app/services/queue_service.js')
const { doResumableDownload } = await import('../../app/utils/downloads.js')

let server: Server
let baseUrl: string
let nextHeadStatus = 429
let nextGetStatus = 429
let nextRetryAfter: string | undefined
let prevNoProxy: string | undefined
let prevNoProxyLower: string | undefined

before(async () => {
  prevNoProxy = process.env.NO_PROXY
  prevNoProxyLower = process.env.no_proxy
  process.env.NO_PROXY = '127.0.0.1,localhost'
  process.env.no_proxy = '127.0.0.1,localhost'

  server = createServer((req, res) => {
    if (req.url === '/rate-limited.zip') {
      if (req.method === 'HEAD') {
        if (nextHeadStatus === 200) {
          res.writeHead(200, {
            'Content-Length': '128',
            'Accept-Ranges': 'bytes',
            'Content-Type': 'application/zip',
          })
          res.end()
          return
        }
        const headers: Record<string, string> = {}
        if (nextRetryAfter !== undefined) headers['Retry-After'] = nextRetryAfter
        res.writeHead(nextHeadStatus, headers)
        res.end()
        return
      }
      const headers: Record<string, string> = {}
      if (nextRetryAfter !== undefined) headers['Retry-After'] = nextRetryAfter
      res.writeHead(nextGetStatus, headers)
      res.end('rate limited')
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  baseUrl = `http://127.0.0.1:${addr.port}`
})

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  )
  if (prevNoProxy === undefined) delete process.env.NO_PROXY
  else process.env.NO_PROXY = prevNoProxy
  if (prevNoProxyLower === undefined) delete process.env.no_proxy
  else process.env.no_proxy = prevNoProxyLower
})

/** Capture the JobsOptions passed to queue.add by DownloadDrugDataJob.dispatch(). */
async function captureDispatchedJobOptions(): Promise<JobsOptions> {
  const queueService = QueueService.getInstance()
  const originalGetQueue = queueService.getQueue.bind(queueService)
  let capturedOpts: JobsOptions | undefined
  ;(queueService as any).getQueue = () => ({
    async getJob() {
      return undefined
    },
    async add(_name: string, _data: unknown, opts: JobsOptions) {
      capturedOpts = opts
      return { id: opts.jobId }
    },
  })

  try {
    await DownloadDrugDataJob.dispatch(true)
  } finally {
    ;(queueService as any).getQueue = originalGetQueue
  }

  assert.ok(capturedOpts, 'DownloadDrugDataJob.dispatch() should enqueue a job')
  return capturedOpts
}

async function triggerLocalDownloadError(
  headStatus: number,
  getStatus: number,
  retryAfter?: string
): Promise<any> {
  nextHeadStatus = headStatus
  nextGetStatus = getStatus
  nextRetryAfter = retryAfter
  const tmpDir = await mkdtemp(join(tmpdir(), 'nomad-drug-retry-'))
  try {
    await doResumableDownload({
      url: `${baseUrl}/rate-limited.zip`,
      filepath: join(tmpDir, 'part.zip'),
      timeout: 5000,
      allowedMimeTypes: [],
    })
    assert.fail('expected doResumableDownload to reject')
  } catch (err) {
    return err
  } finally {
    await rm(tmpDir, { recursive: true, force: true })
  }
}

/**
 * Regression: #1779.
 * openFDA's CloudFront distribution responds HTTP 429 when parts are pulled back
 * to back. With the old 3 × 5 s exponential policy, all retries finished inside
 * ~15 s (far shorter than the rate-limit window) and the job failed outright.
 */
test('DownloadDrugDataJob.dispatch configures 6 attempts and 2/4/8/16-min backoff on HTTP 429', async () => {
  const opts = await captureDispatchedJobOptions()

  assert.equal(opts.attempts, DRUG_DOWNLOAD_ATTEMPTS)
  assert.deepEqual(opts.backoff, { type: DRUG_DOWNLOAD_BACKOFF_TYPE })

  const caughtErr = await triggerLocalDownloadError(429, 429)
  assert.equal(caughtErr.response?.status, 429)

  const customStrategy = backoffStrategyForQueue(DownloadDrugDataJob.queue, {
    drugDownload: DownloadDrugDataJob.queue,
  })
  assert.ok(customStrategy, 'drug-download queue must register a custom backoff strategy')

  const normalized = Backoffs.normalize(opts.backoff!)!
  assert.equal(
    await Backoffs.calculate(normalized, 1, caughtErr, {} as any, customStrategy),
    2 * 60_000
  )
  assert.equal(
    await Backoffs.calculate(normalized, 2, caughtErr, {} as any, customStrategy),
    4 * 60_000
  )
  assert.equal(
    await Backoffs.calculate(normalized, 3, caughtErr, {} as any, customStrategy),
    8 * 60_000
  )
  assert.equal(
    await Backoffs.calculate(normalized, 4, caughtErr, {} as any, customStrategy),
    16 * 60_000
  )
  assert.equal(
    await Backoffs.calculate(normalized, 5, caughtErr, {} as any, customStrategy),
    16 * 60_000
  )
})

test('DownloadDrugDataJob honors Retry-After header from HTTP 429 on HEAD and GET', async () => {
  const opts = await captureDispatchedJobOptions()
  const customStrategy = backoffStrategyForQueue(DownloadDrugDataJob.queue, {
    drugDownload: DownloadDrugDataJob.queue,
  })!
  const normalized = Backoffs.normalize(opts.backoff!)!

  const headErr = await triggerLocalDownloadError(429, 429, '180')
  assert.equal(headErr.response?.status, 429)
  assert.equal(await Backoffs.calculate(normalized, 1, headErr, {} as any, customStrategy), 180_000)

  const getErr = await triggerLocalDownloadError(200, 429, '210')
  assert.equal(getErr.response?.status, 429)
  assert.equal(await Backoffs.calculate(normalized, 1, getErr, {} as any, customStrategy), 210_000)
})

test('DownloadDrugDataJob treats HTTP 503 like a rate-limit/overload error', async () => {
  const opts = await captureDispatchedJobOptions()
  const customStrategy = backoffStrategyForQueue(DownloadDrugDataJob.queue, {
    drugDownload: DownloadDrugDataJob.queue,
  })!
  const normalized = Backoffs.normalize(opts.backoff!)!

  const errNoHeader = await triggerLocalDownloadError(503, 503)
  assert.equal(errNoHeader.response?.status, 503)
  assert.equal(
    await Backoffs.calculate(normalized, 1, errNoHeader, {} as any, customStrategy),
    DRUG_DOWNLOAD_RATE_LIMIT_BASE_DELAY_MS
  )

  const errWithHeader = await triggerLocalDownloadError(503, 503, '90')
  assert.equal(
    await Backoffs.calculate(normalized, 1, errWithHeader, {} as any, customStrategy),
    90_000
  )
})

test('DownloadDrugDataJob.fetchManifest preserves HTTP 429 status and Retry-After for backoff', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response('rate limited', {
      status: 429,
      headers: { 'Retry-After': '240' },
    })) as typeof fetch

  let caughtErr: unknown
  try {
    await DownloadDrugDataJob.fetchManifest()
  } catch (err) {
    caughtErr = err
  } finally {
    globalThis.fetch = originalFetch
  }

  assert.ok(caughtErr instanceof HttpStatusError)
  assert.match(caughtErr.message, /HTTP 429/)
  assert.equal(caughtErr.status, 429)
  assert.equal(caughtErr.retryAfter, '240')
  assert.equal(drugDownloadBackoffStrategy(1, DRUG_DOWNLOAD_BACKOFF_TYPE, caughtErr), 240_000)
})

// ── parseRetryAfterMs ─────────────────────────────────────────────────────────

test('parseRetryAfterMs handles delta-seconds, HTTP-date, caps, and invalid values', () => {
  const now = Date.UTC(2026, 9, 21, 7, 25, 0)

  assert.equal(parseRetryAfterMs('120', now), 120_000)
  assert.equal(parseRetryAfterMs(['300', '60'], now), 300_000)
  assert.equal(parseRetryAfterMs('Wed, 21 Oct 2026 07:28:00 GMT', now), 180_000)

  // Absurdly large values are capped so a broken upstream header cannot hang a job.
  assert.equal(parseRetryAfterMs('999999', now), DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS)
  assert.equal(
    parseRetryAfterMs('Wed, 21 Oct 2026 10:00:00 GMT', now),
    DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS
  )

  // Missing, zero, negative, past dates, or garbage fall back to null.
  for (const invalid of [
    undefined,
    null,
    '',
    '   ',
    '0',
    '-10',
    'not-a-date',
    'Wed, 21 Oct 2026 07:20:00 GMT',
    'Wed, 21 Oct 2026 07:25:00 GMT',
  ]) {
    assert.equal(parseRetryAfterMs(invalid, now), null, `expected null for ${String(invalid)}`)
  }
})

// ── computeDrugDownloadBackoffMs ──────────────────────────────────────────────

test('computeDrugDownloadBackoffMs keeps short 5s exponential backoff for ordinary errors', () => {
  const netErr = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
  assert.equal(computeDrugDownloadBackoffMs(1, netErr), DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS)
  assert.equal(computeDrugDownloadBackoffMs(2, netErr), 10_000)
  assert.equal(computeDrugDownloadBackoffMs(3, netErr), 20_000)

  const serverErr = { response: { status: 500, headers: {} } }
  assert.equal(computeDrugDownloadBackoffMs(1, serverErr), DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS)
})

test('computeDrugDownloadBackoffMs reads Retry-After from AxiosHeaders, plain headers, and message fallback', () => {
  const axiosHeaders = new AxiosHeaders({ 'Retry-After': '150' })
  assert.equal(
    computeDrugDownloadBackoffMs(1, { response: { status: 429, headers: axiosHeaders } }),
    150_000
  )

  assert.equal(
    computeDrugDownloadBackoffMs(1, {
      response: { status: 429, headers: { 'Retry-After': '75' } },
    }),
    75_000
  )

  // Wrapped Error that lost `.response` still gets rate-limit exponential backoff.
  const wrapped = new Error('Request failed with status code 429')
  assert.equal(computeDrugDownloadBackoffMs(1, wrapped), DRUG_DOWNLOAD_RATE_LIMIT_BASE_DELAY_MS)
  assert.equal(computeDrugDownloadBackoffMs(4, wrapped), DRUG_DOWNLOAD_RATE_LIMIT_MAX_DELAY_MS)
})

// ── Continuation pacing & queue scoping ───────────────────────────────────────

test('drugDownloadContinuationOptions adds 45s pacing after a downloaded part and skips it for already-on-disk parts', () => {
  const afterDownload = drugDownloadContinuationOptions(141_982_055)
  assert.equal(afterDownload.delay, DRUG_DOWNLOAD_PART_PACING_MS)
  assert.equal(afterDownload.attempts, DRUG_DOWNLOAD_ATTEMPTS)
  assert.deepEqual(afterDownload.backoff, { type: DRUG_DOWNLOAD_BACKOFF_TYPE })

  const alreadyOnDisk = drugDownloadContinuationOptions(0)
  assert.equal('delay' in alreadyOnDisk, false)
  assert.deepEqual(alreadyOnDisk, drugDownloadJobOptions())
})

test('backoffStrategyForQueue only attaches the custom strategy to drug-download', () => {
  const queues = { drugDownload: 'drug-download' }
  assert.equal(backoffStrategyForQueue('drug-download', queues), drugDownloadBackoffStrategy)
  for (const other of ['downloads', 'drug-ingest', 'file-embeddings', 'model-downloads']) {
    assert.equal(backoffStrategyForQueue(other, queues), undefined)
  }
})
