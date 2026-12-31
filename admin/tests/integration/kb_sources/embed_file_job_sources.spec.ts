/**
 * Source preservation on the real EmbedFileJob class, with a small fake queue
 * so each race can be placed exactly. No Redis, MySQL, Qdrant or Ollama.
 *
 *   npm run test:kb-sources
 *
 * The same guarantees on real BullMQ are in embed_file_job_redis.spec.ts.
 * See harness.ts for why these are not part of the plain unit run.
 */
import * as assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installDoubles, pointsFor, requireModuleMocks, sha256, world } from './harness.js'

type JobState = 'waiting' | 'active' | 'delayed' | 'paused' | 'prioritized' | 'failed' | 'completed'

const jobs = new Map<string, FakeJob>()
const redisKeys = new Map<string, string>()
let redisDown = false
let clock = 1_000

class FakeJob {
  progress = 0
  timestamp = ++clock
  processedOn: number | undefined
  failedReason: string | undefined
  /** A worker holds the lock: BullMQ refuses to remove the job. */
  locked = false
  /** The queue entry was removed from outside while the worker kept running. */
  gone = false
  constructor(
    public id: string,
    public data: Record<string, any>,
    public state: JobState
  ) {
    if (state === 'active') {
      this.locked = true
      this.processedOn = ++clock
    }
  }
  async getState() {
    return this.state
  }
  async remove() {
    if (this.locked)
      throw new Error(`Job ${this.id} could not be removed because it is locked by another worker`)
    jobs.delete(this.id)
  }
  private missing() {
    return Object.assign(new Error(`Missing key for job ${this.id}`), { code: -1 })
  }
  async updateProgress(value: number) {
    if (this.gone) throw this.missing()
    this.progress = value
  }
  async updateData(value: Record<string, any>) {
    if (this.gone) throw this.missing()
    this.data = value
  }
}

const queue = {
  async getJobs(wanted: JobState[]) {
    return [...jobs.values()].filter((job) => !job.gone && wanted.includes(job.state))
  },
  async getJob(id: string) {
    const job = jobs.get(id)
    return job && !job.gone ? job : undefined
  },
  async add(_key: string, data: Record<string, any>, opts?: { jobId?: string }) {
    const id = opts?.jobId ?? `auto-${++clock}`
    const job = new FakeJob(id, data, 'waiting')
    jobs.set(id, job)
    return job
  },
  get client() {
    return Promise.resolve({
      async get(key: string) {
        if (redisDown) throw new Error('synthetic redis outage')
        return redisKeys.get(key) ?? null
      },
      async set(key: string, value: string) {
        if (redisDown) throw new Error('synthetic redis outage')
        // The fake clock stands in for Date.now() so ordering is exact.
        redisKeys.set(key, String(++clock))
        void value
      },
    })
  },
}

let EmbedFileJob: any
let UnrecoverableError: any
let root: string
let uploads: string
let zims: string
let elsewhere: string
let previousCwd: string
let n = 0

function addJob(data: Record<string, any>, state: JobState, id?: string): FakeJob {
  const job = new FakeJob(id ?? `job-${++n}`, data, state)
  jobs.set(job.id, job)
  return job
}

async function put(dir: string, name: string): Promise<string> {
  const path = join(dir, `${++n}-${name}`)
  await writeFile(path, `synthetic document ${n}\n`)
  return path
}

const zimBatches = async (_path: string, batchOffset: number | undefined) =>
  (batchOffset ?? 0) === 0
    ? {
        success: true,
        message: 'ok',
        chunks: 2,
        hasMoreBatches: true,
        articlesProcessed: 50,
        totalArticles: 100,
      }
    : { success: true, message: 'ok', chunks: 2, hasMoreBatches: false, articlesProcessed: 50 }

before(async () => {
  requireModuleMocks()
  installDoubles()
  ;(mock as any).module('#services/queue_service', {
    namedExports: { QueueService: { getInstance: () => ({ getQueue: () => queue }) } },
  })

  root = await mkdtemp(join(tmpdir(), 'nomad-kb-job-'))
  uploads = join(root, 'storage', 'kb_uploads')
  zims = join(root, 'storage', 'zim')
  elsewhere = join(root, 'previous-install')
  for (const dir of [uploads, zims, elsewhere]) await mkdir(dir, { recursive: true })
  previousCwd = process.cwd()
  process.chdir(root)
  ;({ EmbedFileJob } = await import('../../../app/jobs/embed_file_job.js'))
  ;({ UnrecoverableError } = await import('bullmq'))
})

after(async () => {
  if (previousCwd) process.chdir(previousCwd)
  if (root) await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  jobs.clear()
  redisKeys.clear()
  redisDown = false
  world.reset()
})

// ---- the embedding path never deletes ------------------------------------------

test('a normal embed reads the file, records it as indexed and leaves it untouched', async () => {
  const file = await put(uploads, 'normal.txt')
  const original = await sha256(file)
  const job = addJob({ filePath: file, fileName: 'normal.txt', collection: 'manuals' }, 'active')

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.success, true)
  assert.equal(await sha256(file), original)
  assert.equal(world.states.get(file)?.state, 'indexed')
  assert.equal(world.states.get(file)?.collection, 'manuals')
  assert.equal(job.data.status, 'completed')
  assert.equal(
    world.embedCalls.some((call) => call.args.includes(true)),
    false,
    'the embedding service is never asked to delete'
  )
})

test('the legacy delete flag is ignored wherever the file lives', async () => {
  for (const dir of [uploads, zims, elsewhere]) {
    const file = await put(dir, 'flagged.txt')
    const original = await sha256(file)
    const job = addJob({ filePath: file, fileName: 'flagged.txt', isFinalBatch: true }, 'active')

    await new EmbedFileJob().handle(job)

    assert.equal(await sha256(file), original, `kept in ${dir}`)
  }
})

test('a ZIM continuation is queued without the legacy flag', async () => {
  const file = await put(zims, 'chain.zim')
  world.embed = zimBatches
  const job = addJob({ filePath: file, fileName: 'chain.zim', isFinalBatch: true }, 'active')

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.hasMoreBatches, true)
  const next = [...jobs.values()].find((j) => j.data.batchOffset === 50)
  assert.ok(next, 'next batch queued')
  assert.equal('isFinalBatch' in next!.data, false)
  assert.equal(existsSync(file), true)
})

// ---- existing failure behaviour is unchanged -----------------------------------

test('a retryable failure keeps the file and writes no state, so BullMQ can retry', async () => {
  const file = await put(uploads, 'retryable.txt')
  world.embed = async () => ({ success: false, message: 'ollama not ready' })
  const job = addJob({ filePath: file, fileName: 'retryable.txt' }, 'active')

  await assert.rejects(new EmbedFileJob().handle(job), /ollama not ready/)

  assert.equal(existsSync(file), true)
  assert.equal(world.states.has(file), false)
  assert.equal(job.data.status, 'failed')
})

test('an unrecoverable failure keeps the file and records it as failed', async () => {
  const file = await put(uploads, 'unrecoverable.txt')
  world.embed = async () => {
    throw new UnrecoverableError('cannot ever embed this')
  }
  const job = addJob(
    { filePath: file, fileName: 'unrecoverable.txt', collection: 'manuals' },
    'active'
  )

  await assert.rejects(new EmbedFileJob().handle(job), /cannot ever embed this/)

  assert.equal(existsSync(file), true)
  assert.equal(world.states.get(file)?.state, 'failed')
  assert.equal(world.states.get(file)?.collection, 'manuals')
})

// ---- Clean Up Failed -----------------------------------------------------------

test('cleanup of a job that is only waiting to retry keeps the file and lists it as failed', async () => {
  const file = await put(uploads, 'retrying.txt')
  const original = await sha256(file)
  addJob(
    {
      filePath: file,
      fileName: 'retrying.txt',
      status: 'failed',
      error: 'ollama not ready',
      collection: 'manuals',
    },
    'delayed'
  )

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.deepEqual(result, { cleaned: 1, filesDeleted: 0, filesKept: 1, filesUnlisted: 0 })
  assert.equal(await sha256(file), original)
  assert.deepEqual(world.states.get(file), {
    file_path: file,
    state: 'failed',
    chunks_embedded: 0,
    collection: 'manuals',
    active: true,
    last_error: 'ollama not ready',
  })
  assert.equal(jobs.size, 0)
})

test('cleanup never changes a row that already exists', async () => {
  for (const state of ['indexed', 'pending_decision', 'browse_only', 'stalled', 'failed']) {
    const file = await put(uploads, `existing-${state}.txt`)
    const row = {
      file_path: file,
      state,
      chunks_embedded: 9,
      collection: 'field',
      active: false,
      last_error: state === 'failed' ? 'earlier error' : null,
    }
    world.states.set(file, { ...row })
    addJob({ filePath: file, fileName: 'x', status: 'failed', error: 'stale failure' }, 'failed')

    await EmbedFileJob.cleanupFailedJobs()

    assert.deepEqual(world.states.get(file), row, `row in state ${state} untouched`)
  }
})

test('cleanup leaves a document alone while another job for it is still queued', async () => {
  const file = await put(uploads, 'requeued.txt')
  addJob({ filePath: file, fileName: 'requeued.txt', status: 'failed', error: 'old' }, 'failed')
  addJob({ filePath: file, fileName: 'requeued.txt' }, 'waiting')

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.cleaned, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(world.states.has(file), false)
  assert.equal(jobs.size, 1)
})

test('cleanup skips a job a worker has just picked up instead of failing', async () => {
  const file = await put(uploads, 'picked-up.txt')
  const job = addJob(
    { filePath: file, fileName: 'picked-up.txt', status: 'failed', error: 'x' },
    'waiting'
  )
  job.locked = true

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.deepEqual(result, { cleaned: 0, filesDeleted: 0, filesKept: 0, filesUnlisted: 0 })
  assert.equal(jobs.has(job.id), true)
  assert.equal(world.states.has(file), false)
})

test('cleanup does not record a document deleted before it runs', async () => {
  const file = await put(uploads, 'deleted-first.txt')
  addJob({ filePath: file, fileName: 'deleted-first.txt', status: 'failed', error: 'x' }, 'failed')
  await rm(file)

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.cleaned, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(world.states.has(file), false)
})

test('cleanup neither counts nor touches an existing row whose file is missing', async () => {
  const file = await put(uploads, 'missing-with-row.txt')
  const row = {
    file_path: file,
    state: 'indexed',
    chunks_embedded: 6,
    collection: 'field',
    active: true,
    last_error: null,
  }
  world.states.set(file, { ...row })
  addJob(
    { filePath: file, fileName: 'missing-with-row.txt', status: 'failed', error: 'x' },
    'failed'
  )
  await rm(file)

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.filesKept, 0)
  assert.deepEqual(world.states.get(file), row)
})

test('a document deleted while its row is being written does not keep the row', async () => {
  const file = await put(uploads, 'deleted-mid-write.txt')
  addJob(
    { filePath: file, fileName: 'deleted-mid-write.txt', status: 'failed', error: 'x' },
    'failed'
  )
  world.beforeStateInsert = async (path) => {
    await rm(path)
  }

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.filesKept, 0)
  assert.equal(result.filesUnlisted, 0)
  assert.equal(world.states.has(file), false)
})

test('a worker that records the document first wins over cleanup', async () => {
  const file = await put(uploads, 'worker-wins.txt')
  addJob(
    { filePath: file, fileName: 'worker-wins.txt', status: 'failed', error: 'stale' },
    'failed'
  )
  world.beforeStateInsert = async (path) => {
    world.states.set(path, {
      file_path: path,
      state: 'indexed',
      chunks_embedded: 4,
      collection: null,
      active: true,
      last_error: null,
    })
  }

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.filesKept, 1)
  assert.equal(world.states.get(file)?.state, 'indexed')
  assert.equal(world.states.get(file)?.chunks_embedded, 4)
})

test('cleanup reports a document it could not record, and still keeps the file', async () => {
  const file = await put(uploads, 'db-down.txt')
  const original = await sha256(file)
  addJob({ filePath: file, fileName: 'db-down.txt', status: 'failed', error: 'x' }, 'failed')
  world.stateWritesFail = true

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.deepEqual(result, { cleaned: 1, filesDeleted: 0, filesKept: 0, filesUnlisted: 1 })
  assert.equal(await sha256(file), original)
  assert.equal(world.states.has(file), false)
})

// ---- Cancel All ----------------------------------------------------------------

test('cancel removes queued jobs one by one, leaves the running one and deletes nothing', async () => {
  const waiting = await put(uploads, 'waiting.txt')
  const running = await put(uploads, 'running.txt')
  const failed = await put(uploads, 'failed.txt')
  const zim = await put(zims, 'library.zim')
  const hashes = await Promise.all([waiting, running, failed, zim].map(sha256))
  addJob({ filePath: waiting, fileName: 'waiting.txt', collection: 'manuals' }, 'waiting')
  const active = addJob({ filePath: running, fileName: 'running.txt' }, 'active')
  addJob({ filePath: failed, fileName: 'failed.txt', status: 'failed', error: 'boom' }, 'failed')
  addJob({ filePath: zim, fileName: 'library.zim', isFinalBatch: true }, 'delayed')

  const result = await EmbedFileJob.cancelAllJobs()

  assert.deepEqual(result, {
    cancelled: 3,
    stillRunning: 1,
    filesDeleted: 0,
    filesKept: 3,
    filesUnlisted: 0,
  })
  assert.deepEqual(await Promise.all([waiting, running, failed, zim].map(sha256)), hashes)
  assert.deepEqual([...jobs.keys()], [active.id])
  assert.equal(world.states.get(waiting)?.state, 'pending_decision')
  assert.equal(world.states.get(waiting)?.collection, 'manuals')
  assert.equal(world.states.get(failed)?.state, 'failed')
  assert.equal(world.states.get(failed)?.last_error, 'boom')
  assert.equal(world.states.get(zim)?.state, 'pending_decision')
  assert.equal(world.states.has(running), false, 'the running job records its own outcome')
})

test('cancel marks a file stalled when it removes a later batch of it', async () => {
  const zim = await put(zims, 'half-done.zim')
  world.states.set(zim, {
    file_path: zim,
    state: 'pending_decision',
    chunks_embedded: 0,
    collection: 'field',
    active: true,
    last_error: null,
  })
  addJob({ filePath: zim, fileName: 'half-done.zim', batchOffset: 50, chunksSoFar: 2 }, 'waiting')

  await EmbedFileJob.cancelAllJobs()

  assert.equal(world.states.get(zim)?.state, 'stalled')
  assert.equal(world.states.get(zim)?.collection, 'field')
  assert.equal(existsSync(zim), true)
})

test('cancel reports a document it could not record', async () => {
  const file = await put(uploads, 'cancel-db-down.txt')
  addJob({ filePath: file, fileName: 'cancel-db-down.txt' }, 'waiting')
  world.stateWritesFail = true

  const result = await EmbedFileJob.cancelAllJobs()

  assert.equal(result.cancelled, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(result.filesUnlisted, 1)
  assert.equal(existsSync(file), true)
})

// ---- workers that were running when cancel was pressed ---------------------------

test('a file whose queue entry vanished mid-run still records what it embedded', async () => {
  const file = await put(uploads, 'entry-vanished.txt')
  const job = addJob({ filePath: file, fileName: 'entry-vanished.txt' }, 'active')
  world.embed = async () => {
    job.gone = true
    return { success: true, message: 'ok', chunks: 3 }
  }

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.success, true)
  assert.equal(pointsFor(file).length, 3)
  assert.equal(world.states.get(file)?.state, 'indexed')
  assert.equal(world.states.get(file)?.chunks_embedded, 3)
})

test('a batch running when cancel was pressed queues nothing and marks the file stalled', async () => {
  const zim = await put(zims, 'cancelled-mid-batch.zim')
  const job = addJob(
    { filePath: zim, fileName: 'cancelled-mid-batch.zim', collection: 'field' },
    'active'
  )
  world.embed = async (path, offset) => {
    await EmbedFileJob.cancelAllJobs()
    return zimBatches(path, offset)
  }

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.cancelled, true)
  assert.equal([...jobs.values()].filter((j) => j.data.batchOffset === 50).length, 0)
  assert.equal(world.states.get(zim)?.state, 'stalled')
  assert.equal(world.states.get(zim)?.collection, 'field')
  assert.equal(existsSync(zim), true)
})

test('a batch that started after the cancel carries on', async () => {
  const zim = await put(zims, 'started-after.zim')
  world.embed = zimBatches
  await EmbedFileJob.cancelAllJobs()
  const job = addJob({ filePath: zim, fileName: 'started-after.zim' }, 'active')

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.hasMoreBatches, true)
  assert.equal([...jobs.values()].filter((j) => j.data.batchOffset === 50).length, 1)
})

test('a batch whose queue entry was replaced by a newer job for the same file queues nothing', async () => {
  const zim = await put(zims, 'replaced.zim')
  const job = addJob({ filePath: zim, fileName: 'replaced.zim' }, 'active', 'same-id')
  world.embed = async (path, offset) => {
    // Removed from outside, then the file is queued again under the same job id.
    jobs.delete('same-id')
    addJob({ filePath: zim, fileName: 'replaced.zim' }, 'waiting', 'same-id')
    return zimBatches(path, offset)
  }

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.cancelled, true)
  assert.equal([...jobs.values()].filter((j) => j.data.batchOffset === 50).length, 0)
})

test('an unreadable cancel marker does not stop normal work', async () => {
  const zim = await put(zims, 'marker-unreadable.zim')
  world.embed = zimBatches
  const job = addJob({ filePath: zim, fileName: 'marker-unreadable.zim' }, 'active')
  redisDown = true

  const result = await new EmbedFileJob().handle(job)

  assert.equal(result.hasMoreBatches, true)
  assert.equal([...jobs.values()].filter((j) => j.data.batchOffset === 50).length, 1)
})

test('a job that fails after being cancelled is failed once instead of retried', async () => {
  const file = await put(uploads, 'fails-after-cancel.txt')
  const job = addJob({ filePath: file, fileName: 'fails-after-cancel.txt' }, 'active')
  world.embed = async () => {
    await EmbedFileJob.cancelAllJobs()
    return { success: false, message: 'ollama went away' }
  }

  await assert.rejects(new EmbedFileJob().handle(job), (err: unknown) => {
    assert.ok(err instanceof UnrecoverableError)
    return true
  })

  assert.equal(world.states.get(file)?.state, 'failed')
  assert.match(world.states.get(file)?.last_error ?? '', /ollama went away/)
  assert.equal(existsSync(file), true)
})
