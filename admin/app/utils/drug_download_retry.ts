import type { BackoffStrategy, JobsOptions } from 'bullmq'

/**
 * Retry, rate-limit backoff, and inter-part pacing policy for `DownloadDrugDataJob`.
 *
 * openFDA's `drug/label` partitions (~140 MB each) are served from S3 behind
 * CloudFront (`download.open.fda.gov`). Pulling all 14 parts back to back trips
 * CloudFront's rate limit (HTTP 429), and the old `3 × 5 s` exponential backoff
 * exhausted every attempt inside ~15 s — well inside the rate-limit window (#1779).
 *
 * Pure, dependency-free core (mirrors `queue_stall_options.ts`):
 *   - `DownloadDrugDataJob` uses `drugDownloadJobOptions` /
 *     `drugDownloadContinuationOptions` when adding jobs to `drug-download`.
 *   - `commands/queue/work.ts` wires `backoffStrategyForQueue` into the BullMQ
 *     `Worker` for `drug-download`.
 */

export const DRUG_DOWNLOAD_BACKOFF_TYPE = 'drug-download'
export const DRUG_DOWNLOAD_ATTEMPTS = 6

/** Delay before dispatching the next partition after a part actually transferred bytes. */
export const DRUG_DOWNLOAD_PART_PACING_MS = 45_000

/** Exponential backoff for HTTP 429/503 without Retry-After: 2 → 4 → 8 → 16 min (capped). */
export const DRUG_DOWNLOAD_RATE_LIMIT_BASE_DELAY_MS = 2 * 60_000
export const DRUG_DOWNLOAD_RATE_LIMIT_MAX_DELAY_MS = 16 * 60_000

/** Cap for server-supplied Retry-After headers so a bad header cannot wedge a job indefinitely. */
export const DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS = 30 * 60_000

/** Short exponential backoff for ordinary transient network errors (5s, 10s, 20s, ...). */
export const DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS = 5_000

/**
 * Error thrown by `fetch`-based HTTP calls (such as `DownloadDrugDataJob.fetchManifest`)
 * so the BullMQ backoff strategy can see the HTTP status code and `Retry-After` header.
 */
export class HttpStatusError extends Error {
  readonly status: number
  readonly retryAfter: string | null

  constructor(message: string, status: number, retryAfter?: string | null) {
    super(message)
    this.name = 'HttpStatusError'
    this.status = status
    this.retryAfter = retryAfter ?? null
  }
}

export interface HttpRetryInfo {
  status: number | null
  retryAfter: string | null
}

/**
 * Parse an HTTP `Retry-After` header value (RFC 9110 §10.2.3) into a positive
 * delay in milliseconds, capped at `DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS`.
 *
 * Supports both delta-seconds (`"120"`) and HTTP-date (`"Wed, 21 Oct 2026 07:28:00 GMT"`).
 * Returns `null` when the header is missing, malformed, zero, or in the past so
 * callers fall back to exponential backoff rather than tight-looping.
 */
export function parseRetryAfterMs(headerValue: unknown, nowMs = Date.now()): number | null {
  const first = Array.isArray(headerValue) ? headerValue[0] : headerValue
  if (first === null || first === undefined) return null

  const raw = String(first).trim()
  if (raw === '') return null

  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isFinite(seconds) || seconds <= 0) return null
    return Math.min(seconds * 1000, DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS)
  }

  const targetMs = Date.parse(raw)
  if (!Number.isFinite(targetMs)) return null
  const deltaMs = targetMs - nowMs
  if (deltaMs <= 0) return null
  return Math.min(deltaMs, DRUG_DOWNLOAD_MAX_RETRY_AFTER_MS)
}

function readHeaderCaseInsensitive(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null

  // Fetch Headers / AxiosHeaders expose `.get(name)` (case-insensitive).
  const getter = (headers as { get?: (key: string) => unknown }).get
  if (typeof getter === 'function') {
    const val = getter.call(headers, name)
    const first = Array.isArray(val) ? val[0] : val
    if (first !== null && first !== undefined && String(first).trim() !== '') {
      return String(first)
    }
  }

  const target = name.toLowerCase()
  for (const [key, val] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === target) {
      const first = Array.isArray(val) ? val[0] : val
      if (first !== null && first !== undefined && String(first).trim() !== '') {
        return String(first)
      }
    }
  }
  return null
}

/**
 * Extract HTTP status and `Retry-After` from Axios errors, `HttpStatusError`,
 * or wrapped error messages (`status code 429` / `HTTP 503`).
 */
export function extractHttpRetryInfo(err: unknown): HttpRetryInfo {
  if (!err || typeof err !== 'object') {
    return { status: null, retryAfter: null }
  }

  const obj = err as {
    status?: unknown
    statusCode?: unknown
    retryAfter?: unknown
    message?: unknown
    response?: { status?: unknown; headers?: unknown }
  }

  let status: number | null = null
  if (typeof obj.response?.status === 'number') {
    status = obj.response.status
  } else if (typeof obj.status === 'number') {
    status = obj.status
  } else if (typeof obj.statusCode === 'number') {
    status = obj.statusCode
  } else if (typeof obj.message === 'string') {
    const match = /\b(?:status code|HTTP)\s+(\d{3})\b/i.exec(obj.message)
    if (match) {
      status = Number(match[1])
    }
  }

  let retryAfter: string | null = null
  if (typeof obj.retryAfter === 'string' || typeof obj.retryAfter === 'number') {
    const trimmed = String(obj.retryAfter).trim()
    if (trimmed !== '') retryAfter = trimmed
  } else {
    retryAfter = readHeaderCaseInsensitive(obj.response?.headers, 'retry-after')
  }

  return { status, retryAfter }
}

/** Whether an HTTP status represents upstream rate limiting or transient overload. */
export function isRateLimitOrOverloadStatus(status: number | null): boolean {
  return status === 429 || status === 503
}

/**
 * Compute the next retry delay in ms for a failed `DownloadDrugDataJob` attempt.
 *
 * - HTTP 429 / 503: honors a valid `Retry-After` header (capped at 30 min);
 *   otherwise backs off exponentially in minutes: 2 → 4 → 8 → 16 min (capped).
 * - Other transient errors (socket reset, timeout, incomplete stream): keeps the
 *   short 5 s exponential backoff (5s, 10s, 20s, 40s, 80s).
 */
export function computeDrugDownloadBackoffMs(
  attemptsMade: number,
  err?: unknown,
  nowMs = Date.now()
): number {
  const attempt = Math.max(1, Math.floor(attemptsMade))
  const { status, retryAfter } = extractHttpRetryInfo(err)

  if (isRateLimitOrOverloadStatus(status)) {
    const retryAfterMs = parseRetryAfterMs(retryAfter, nowMs)
    if (retryAfterMs !== null) {
      return retryAfterMs
    }
    return Math.min(
      DRUG_DOWNLOAD_RATE_LIMIT_BASE_DELAY_MS * 2 ** (attempt - 1),
      DRUG_DOWNLOAD_RATE_LIMIT_MAX_DELAY_MS
    )
  }

  return DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS * 2 ** (attempt - 1)
}

/** BullMQ custom `BackoffStrategy` wired onto the `drug-download` worker. */
export const drugDownloadBackoffStrategy: BackoffStrategy = (
  attemptsMade: number,
  type?: string,
  err?: Error
): number => {
  if (type && type !== DRUG_DOWNLOAD_BACKOFF_TYPE) {
    return DRUG_DOWNLOAD_DEFAULT_BASE_DELAY_MS * 2 ** (Math.max(1, Math.floor(attemptsMade)) - 1)
  }
  return computeDrugDownloadBackoffMs(attemptsMade, err)
}

/**
 * Per-queue BullMQ custom backoff strategy. Only the `drug-download` queue opts
 * in; every other queue leaves `settings` unset so its behavior is unchanged.
 */
export function backoffStrategyForQueue(
  queueName: string,
  queues: { drugDownload: string }
): BackoffStrategy | undefined {
  if (queueName === queues.drugDownload) {
    return drugDownloadBackoffStrategy
  }
  return undefined
}

/** Shared BullMQ job options for initial and continuation `DownloadDrugDataJob` passes. */
export function drugDownloadJobOptions(): JobsOptions {
  return {
    attempts: DRUG_DOWNLOAD_ATTEMPTS,
    backoff: { type: DRUG_DOWNLOAD_BACKOFF_TYPE },
    removeOnComplete: { count: 5 },
    removeOnFail: { count: 5 },
  }
}

/**
 * BullMQ job options for a continuation part (`partIndex + 1`).
 *
 * Paces parts by `DRUG_DOWNLOAD_PART_PACING_MS` (45 s) after a part actually
 * transferred bytes over the network so consecutive ~140 MB pulls do not trip
 * CloudFront's rate limit. When `downloadedBytes === 0` (the part was already
 * complete on disk and skipped via `alreadyComplete`), no pacing delay is added
 * so retries advance quickly to the first missing part.
 */
export function drugDownloadContinuationOptions(downloadedBytes: number): JobsOptions {
  const base = drugDownloadJobOptions()
  if (downloadedBytes > 0) {
    return {
      ...base,
      delay: DRUG_DOWNLOAD_PART_PACING_MS,
    }
  }
  return base
}
