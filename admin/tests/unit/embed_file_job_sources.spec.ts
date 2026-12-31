/**
 * Source preservation, checked on the real EmbedFileJob class.
 *
 * The job reaches the queue, the logger, the ingest-state model and the
 * embedding service at module scope, so the class can only be loaded here with
 * those four edges replaced. That needs Node's module mocks:
 *
 *   node --experimental-test-module-mocks --import ts-node-maintained/register/esm \
 *     --test tests/unit/embed_file_job_sources.spec.ts
 *
 * Without the flag (the plain `test:unit` run and CI) every test in this file
 * is skipped rather than failed. The ownership rules themselves are covered
 * without any flag in kb_source_ownership.spec.ts.
 *
 * Files are real, in a throwaway folder. Nothing here needs Redis, MySQL,
 * Qdrant or Ollama.
 */
import * as assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const canMock = typeof (mock as any).module === 'function'
const skip = canMock ? false : 'needs --experimental-test-module-mocks'

type JobState = 'waiting' | 'active' | 'delayed' | 'paused' | 'failed' | 'completed'

class FakeJob {
  progress = 0
  constructor(
    public id: string,
    public data: Record<string, any>,
    public state: JobState
  ) {}
  async getState() {
    return this.state
  }
  async remove() {
    jobs.delete(this.id)
  }
  async updateProgress(value: number) {
    this.progress = value
  }
  async updateData(value: Record<string, any>) {
    this.data = value
  }
}

const jobs = new Map<string, FakeJob>()
const states = new Map<string, { state: string; chunks?: number; error?: string }>()
const embedCalls: { filePath: string; deleteAfterEmbedding: boolean }[] = []
/** What the next embedding call does. Reset before every test. */
let embed: (filePath: string) => Promise<{ success: boolean; message: string; chunks?: number }>
let stateWritesFail = false

const queue = {
  async getJobs(wanted: JobState[]) {
    return [...jobs.values()].filter((job) => wanted.includes(job.state))
  },
  async getJob(id: string) {
    return jobs.get(id)
  },
  async obliterate() {
    jobs.clear()
  },
  async add(_key: string, data: Record<string, any>, opts?: { jobId?: string }) {
    const id = opts?.jobId ?? `auto-${jobs.size + 1}`
    const job = new FakeJob(id, data, 'waiting')
    jobs.set(id, job)
    return job
  },
}

let EmbedFileJob: any
let UnrecoverableError: any
let root: string
let uploads: string
let zims: string
let scratch: string
let previousCwd: string

function addJob(id: string, data: Record<string, any>, state: JobState): FakeJob {
  const job = new FakeJob(id, data, state)
  jobs.set(id, job)
  return job
}

async function put(dir: string, name: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, 'synthetic document\n')
  return path
}

before(async () => {
  if (!canMock) return

  root = await mkdtemp(join(tmpdir(), 'nomad-kb-job-'))
  uploads = join(root, 'storage', 'kb_uploads')
  zims = join(root, 'storage', 'zim')
  scratch = join(root, 'scratch')
  for (const dir of [uploads, zims, scratch, join(root, 'docs')]) {
    await mkdir(dir, { recursive: true })
  }
  // The job resolves its storage roots from the working directory, as the app does.
  previousCwd = process.cwd()

  const m = mock as any
  m.module('#services/queue_service', {
    namedExports: { QueueService: { getInstance: () => ({ getQueue: () => queue }) } },
  })
  m.module('#services/rag_service', {
    namedExports: {
      RagService: class {
        static UPLOADS_STORAGE_PATH = 'storage/kb_uploads'
        async processAndEmbedFile(filePath: string, deleteAfterEmbedding: boolean) {
          embedCalls.push({ filePath, deleteAfterEmbedding })
          const result = await embed(filePath)
          // Mirror the real service: it removes the file only when told to.
          if (result.success && deleteAfterEmbedding) await rm(filePath, { force: true })
          return result
        }
      },
    },
  })
  m.module('#services/docker_service', {
    namedExports: {
      DockerService: class {
        async getServiceURL() {
          return 'http://synthetic.invalid'
        }
      },
    },
  })
  m.module('#services/ollama_service', {
    namedExports: {
      OllamaService: class {
        static isContextLengthError() {
          return false
        }
        async getModels() {
          return []
        }
        async isEmbeddingGpuAccelerated() {
          return true
        }
      },
    },
  })
  const guard = () => {
    if (stateWritesFail) throw new Error('synthetic database outage')
  }
  m.module('#models/kb_ingest_state', {
    defaultExport: {
      async findBy() {
        return null
      },
      async getOrCreate(path: string) {
        guard()
        if (!states.has(path)) states.set(path, { state: 'pending_decision' })
        return states.get(path)
      },
      async markIndexed(path: string, chunks: number) {
        guard()
        states.set(path, { state: 'indexed', chunks })
      },
      async markFailed(path: string, error: string) {
        guard()
        states.set(path, { state: 'failed', error })
      },
    },
  })
  const quiet = () => {}
  m.module('@adonisjs/core/services/logger', {
    defaultExport: { info: quiet, warn: quiet, error: quiet, debug: quiet },
  })

  process.chdir(root)
  ;({ EmbedFileJob } = await import('../../app/jobs/embed_file_job.js'))
  ;({ UnrecoverableError } = await import('bullmq'))
})

after(async () => {
  if (!canMock) return
  process.chdir(previousCwd)
  await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  jobs.clear()
  states.clear()
  embedCalls.length = 0
  stateWritesFail = false
  embed = async () => ({ success: true, message: 'ok', chunks: 3 })
})

// ---- normal operation ------------------------------------------------------

test(
  'a successful embed leaves the upload on disk and records it as indexed',
  { skip },
  async () => {
    const file = await put(uploads, 'normal-aaaaaa.txt')
    const job = addJob('normal', { filePath: file, fileName: 'normal-aaaaaa.txt' }, 'active')

    const result = await new EmbedFileJob().handle(job)

    assert.equal(result.success, true)
    assert.equal(result.chunks, 3)
    assert.deepEqual(embedCalls, [{ filePath: file, deleteAfterEmbedding: false }])
    assert.equal(existsSync(file), true)
    assert.deepEqual(states.get(file), { state: 'indexed', chunks: 3 })
    assert.equal(job.data.status, 'completed')
  }
)

test('the delete-when-done flag cannot remove an upload or a ZIM', { skip }, async () => {
  for (const [dir, name] of [
    [uploads, 'flagged-bbbbbb.txt'],
    [zims, 'flagged.zim'],
  ] as const) {
    const file = await put(dir, name)
    const job = addJob(name, { filePath: file, fileName: name, isFinalBatch: true }, 'active')

    await new EmbedFileJob().handle(job)

    assert.equal(embedCalls.at(-1)!.deleteAfterEmbedding, false, name)
    assert.equal(existsSync(file), true, name)
  }
})

test('a job-owned temporary is still removed once its embed succeeds', { skip }, async () => {
  const file = await put(scratch, 'temporary-cccccc.txt')
  const job = addJob(
    'temp',
    { filePath: file, fileName: 'temporary-cccccc.txt', isFinalBatch: true },
    'active'
  )

  await new EmbedFileJob().handle(job)

  assert.equal(embedCalls[0].deleteAfterEmbedding, true)
  assert.equal(existsSync(file), false)
})

// ---- failures and retries --------------------------------------------------

test(
  'a retryable failure keeps the upload so the next attempt has something to read',
  { skip },
  async () => {
    const file = await put(uploads, 'retry-dddddd.txt')
    const job = addJob('retry', { filePath: file, fileName: 'retry-dddddd.txt' }, 'active')

    embed = async () => ({
      success: false,
      message: 'Failed to embed and store the extracted text.',
    })
    await assert.rejects(new EmbedFileJob().handle(job), /Failed to embed/)
    assert.equal(job.data.status, 'failed')
    assert.equal(existsSync(file), true)
    assert.equal(states.has(file), false, 'a transient failure is not recorded as failed')

    // BullMQ runs the same job again after the backoff.
    embed = async () => ({ success: true, message: 'ok', chunks: 5 })
    const second = await new EmbedFileJob().handle(job)
    assert.equal(second.success, true)
    assert.equal(existsSync(file), true)
    assert.deepEqual(states.get(file), { state: 'indexed', chunks: 5 })
  }
)

test('an unrecoverable failure keeps the upload and records it as failed', { skip }, async () => {
  const file = await put(uploads, 'broken-eeeeee.pdf')
  const job = addJob('broken', { filePath: file, fileName: 'broken-eeeeee.pdf' }, 'active')

  embed = async () => {
    throw new UnrecoverableError('Embedding input exceeds the model context length')
  }
  await assert.rejects(new EmbedFileJob().handle(job), /context length/)

  assert.equal(existsSync(file), true)
  assert.equal(states.get(file)?.state, 'failed')
})

test(
  'cleaning up a job that is only waiting for its next retry keeps the upload',
  { skip },
  async () => {
    const file = await put(uploads, 'waiting-for-ollama-ffffff.txt')
    addJob(
      'delayed',
      {
        filePath: file,
        fileName: 'waiting-for-ollama-ffffff.txt',
        status: 'failed',
        error: 'Ollama service not ready yet',
      },
      'delayed'
    )

    const result = await EmbedFileJob.cleanupFailedJobs()

    assert.deepEqual(result, { cleaned: 1, filesDeleted: 0, filesKept: 1 })
    assert.equal(existsSync(file), true)
    assert.equal(jobs.size, 0)
    assert.deepEqual(states.get(file), { state: 'failed', error: 'Ollama service not ready yet' })
  }
)

test(
  'cleaning up permanently failed jobs keeps uploads and ZIMs and leaves other jobs alone',
  { skip },
  async () => {
    const upload = await put(uploads, 'failed-gggggg.pdf')
    const zim = await put(zims, 'failed.zim')
    const healthy = await put(uploads, 'healthy-hhhhhh.txt')
    addJob(
      'f1',
      {
        filePath: upload,
        fileName: 'failed-gggggg.pdf',
        status: 'failed',
        error: 'Qdrant service is not installed.',
      },
      'failed'
    )
    addJob(
      'f2',
      { filePath: zim, fileName: 'failed.zim', status: 'failed', error: 'boom' },
      'failed'
    )
    addJob('ok', { filePath: healthy, fileName: 'healthy-hhhhhh.txt' }, 'waiting')

    const result = await EmbedFileJob.cleanupFailedJobs()

    assert.deepEqual(result, { cleaned: 2, filesDeleted: 0, filesKept: 1 })
    for (const path of [upload, zim, healthy]) assert.equal(existsSync(path), true, path)
    assert.deepEqual([...jobs.keys()], ['ok'])
    assert.equal(states.get(upload)?.state, 'failed')
    assert.equal(states.has(zim), false, 'ZIM state handling is unchanged')
  }
)

test('a kept upload can be queued again after cleanup', { skip }, async () => {
  const file = await put(uploads, 'again-iiiiii.txt')
  const id = EmbedFileJob.getJobId(file)
  addJob(
    id,
    { filePath: file, fileName: 'again-iiiiii.txt', status: 'failed', error: 'boom' },
    'failed'
  )

  await EmbedFileJob.cleanupFailedJobs()
  const dispatched = await EmbedFileJob.dispatch({ filePath: file, fileName: 'again-iiiiii.txt' })
  assert.equal(dispatched.created, true)

  const job = jobs.get(id)!
  job.state = 'active'
  const result = await new EmbedFileJob().handle(job)
  assert.equal(result.success, true)
  assert.deepEqual(states.get(file), { state: 'indexed', chunks: 3 })
})

test('cleanup still removes the temporary of a failed job', { skip }, async () => {
  const file = await put(scratch, 'failed-temporary-jjjjjj.txt')
  addJob(
    'ft',
    { filePath: file, fileName: 'x', isFinalBatch: true, status: 'failed', error: 'boom' },
    'failed'
  )

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.deepEqual(result, { cleaned: 1, filesDeleted: 1, filesKept: 0 })
  assert.equal(existsSync(file), false)
  assert.equal(states.size, 0)
})

// ---- cancellation ----------------------------------------------------------

test('cancel all clears the queue and keeps every document', { skip }, async () => {
  const waiting = await put(uploads, 'waiting-kkkkkk.txt')
  const running = await put(uploads, 'running-llllll.txt')
  const failed = await put(uploads, 'failed-mmmmmm.txt')
  const zim = await put(zims, 'cancel.zim')
  const sibling = join(root, 'storage', 'kb_uploads_archive')
  await mkdir(sibling, { recursive: true })
  const lookalike = await put(sibling, 'not-an-upload.txt')
  const temporary = await put(scratch, 'cancelled-temporary-nnnnnn.txt')

  addJob('a', { filePath: waiting, fileName: 'a' }, 'waiting')
  addJob('b', { filePath: running, fileName: 'b', status: 'processing' }, 'active')
  addJob('c', { filePath: failed, fileName: 'c', status: 'failed', error: 'boom' }, 'failed')
  addJob('z', { filePath: zim, fileName: 'z', batchOffset: 50 }, 'delayed')
  addJob('s', { filePath: lookalike, fileName: 's' }, 'waiting')
  addJob('t', { filePath: temporary, fileName: 't', isFinalBatch: true }, 'waiting')
  states.set(failed, { state: 'failed', error: 'boom' })

  const result = await EmbedFileJob.cancelAllJobs()

  assert.deepEqual(result, { cancelled: 6, filesDeleted: 1, filesKept: 3 })
  assert.equal(jobs.size, 0)
  for (const path of [waiting, running, failed, zim, lookalike]) {
    assert.equal(existsSync(path), true, path)
  }
  assert.equal(existsSync(temporary), false)
  // New uploads become visible in Stored Files; an existing row is not rewritten.
  assert.deepEqual(states.get(waiting), { state: 'pending_decision' })
  assert.deepEqual(states.get(running), { state: 'pending_decision' })
  assert.deepEqual(states.get(failed), { state: 'failed', error: 'boom' })
  assert.equal(states.has(zim), false)
  assert.equal(states.has(lookalike), false)
})

test(
  'cancel all still works and keeps files when the state table cannot be written',
  { skip },
  async () => {
    const file = await put(uploads, 'db-down-oooooo.txt')
    addJob('d', { filePath: file, fileName: 'd' }, 'waiting')
    stateWritesFail = true

    const result = await EmbedFileJob.cancelAllJobs()

    assert.deepEqual(result, { cancelled: 1, filesDeleted: 0, filesKept: 1 })
    assert.equal(jobs.size, 0)
    assert.equal(existsSync(file), true)
  }
)

// ---- late workers ----------------------------------------------------------

test(
  'a worker that outlives cancel all finishes against a file that still exists',
  { skip },
  async () => {
    const file = await put(uploads, 'late-pppppp.txt')
    const job = addJob('late', { filePath: file, fileName: 'late-pppppp.txt' }, 'active')

    // Deterministic hand-off: the worker tells us it is inside the embed, then waits.
    let entered!: () => void
    let release!: () => void
    const inside = new Promise<void>((resolve) => (entered = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    embed = async () => {
      entered()
      await gate
      return { success: true, message: 'ok', chunks: 4 }
    }

    const running = new EmbedFileJob().handle(job)
    await inside
    const cancelled = await EmbedFileJob.cancelAllJobs()
    assert.deepEqual(cancelled, { cancelled: 1, filesDeleted: 0, filesKept: 1 })
    assert.equal(existsSync(file), true)

    release()
    const result = await running

    assert.equal(result.success, true)
    assert.equal(existsSync(file), true, 'the late worker must not remove the document either')
    // Before the fix this row described a file that had been deleted.
    assert.deepEqual(states.get(file), { state: 'indexed', chunks: 4 })
    assert.equal(jobs.size, 0, 'the late worker does not put anything back on the queue')
  }
)

test(
  'a late ZIM batch does not requeue itself or touch the ZIM after cancel all',
  { skip },
  async () => {
    const zim = await put(zims, 'late.zim')
    const job = addJob(
      'latezim',
      { filePath: zim, fileName: 'late.zim', batchOffset: 0, isFinalBatch: true },
      'active'
    )

    let entered!: () => void
    let release!: () => void
    const inside = new Promise<void>((resolve) => (entered = resolve))
    const gate = new Promise<void>((resolve) => (release = resolve))
    embed = async () => {
      entered()
      await gate
      return {
        success: true,
        message: 'ok',
        chunks: 9,
        hasMoreBatches: true,
        articlesProcessed: 50,
      } as any
    }

    const running = new EmbedFileJob().handle(job)
    await inside
    await EmbedFileJob.cancelAllJobs()
    release()
    const result = await running

    assert.equal(result.cancelled, true)
    assert.equal(jobs.size, 0)
    assert.equal(existsSync(zim), true)
    assert.equal(embedCalls[0].deleteAfterEmbedding, false)
  }
)

test('a late worker that fails after cancel all leaves the upload in place', { skip }, async () => {
  const file = await put(uploads, 'late-failure-qqqqqq.txt')
  const job = addJob('latefail', { filePath: file, fileName: 'late-failure-qqqqqq.txt' }, 'active')

  let entered!: () => void
  let release!: () => void
  const inside = new Promise<void>((resolve) => (entered = resolve))
  const gate = new Promise<void>((resolve) => (release = resolve))
  embed = async () => {
    entered()
    await gate
    return { success: false, message: 'Failed to embed and store the extracted text.' }
  }

  const running = new EmbedFileJob().handle(job)
  await inside
  await EmbedFileJob.cancelAllJobs()
  release()

  await assert.rejects(running, /Failed to embed/)
  assert.equal(existsSync(file), true)
  assert.deepEqual(states.get(file), { state: 'pending_decision' })
})
