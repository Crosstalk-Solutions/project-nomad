/**
 * Source preservation on real BullMQ and real Redis.
 *
 * Each test is one finding from the independent review of 7c33565, replayed
 * with the real job class, the real QueueService, a real Worker and real files.
 * The database, embedding and vector store are the doubles in harness.ts.
 *
 *   KB_TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:kb-sources:redis
 *
 * Point it at a Redis you can throw away: the `file-embeddings` queue in the
 * selected database is wiped between tests. Not part of the plain unit run.
 */
import * as assert from 'node:assert/strict'
import { after, before, beforeEach, afterEach, mock, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  deletePointsBySource,
  explicitDelete,
  gate,
  installDoubles,
  pointsFor,
  requireModuleMocks,
  sha256,
  world,
} from './harness.js'

const redisUrl = process.env.KB_TEST_REDIS_URL
const CANCEL_KEY = 'nomad:file-embeddings:cancel-requested-at'

let EmbedFileJob: any
let Worker: any
let Redis: any
let queue: any
let shared: any
let worker: any = null
const workerConnections: any[] = []
const processedOnSeen: unknown[] = []

let root: string
let uploads: string
let zims: string
let oldInstall: string
let previousCwd: string
let counter = 0

async function put(dir: string, name: string, body = 'synthetic document\n'): Promise<string> {
  const path = join(dir, `${++counter}-${name}`)
  await writeFile(path, body + path + '\n')
  return path
}

async function startWorker() {
  const connection = new Redis(redisUrl, { maxRetriesPerRequest: null })
  workerConnections.push(connection)
  worker = new Worker(
    'file-embeddings',
    async (job: any) => {
      processedOnSeen.push(job.processedOn)
      return new EmbedFileJob().handle(job)
    },
    { connection, concurrency: 1 }
  )
  worker.on('error', () => {})
  await worker.waitUntilReady()
}

async function stopWorker() {
  if (worker) await worker.close(true)
  worker = null
}

async function until(what: string, check: () => Promise<boolean> | boolean, ms = 8000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await sleep(15)
  }
  throw new Error(`timed out waiting for: ${what}`)
}

const counts = () => queue.getJobCounts('waiting', 'active', 'delayed', 'paused', 'prioritized')
const idle = async () => {
  const c = await counts()
  return c.waiting + c.active + c.delayed + c.paused + c.prioritized === 0
}
const failedCount = async () => {
  const c = await queue.getJobCounts('failed')
  return c.failed
}
const delayedCount = async () => {
  const c = await counts()
  return c.delayed
}
const pathsIn = async (...types: string[]) => {
  const listed = await queue.getJobs(types)
  return listed.map((job: any) => job.data.filePath)
}

/** What the Stored Files row button does for a file in this state. */
async function pressRowButton(filePath: string) {
  const state = world.states.get(filePath)?.state
  const force = state !== undefined && state !== 'pending_decision'
  if (force) deletePointsBySource(filePath)
  return EmbedFileJob.dispatch({ filePath, fileName: filePath.split(/[/\\]/).pop() }, { force })
}

before(async () => {
  requireModuleMocks()
  if (!redisUrl) {
    throw new Error(
      'KB_TEST_REDIS_URL is not set. This spec needs a disposable Redis, for example ' +
        '`docker run --rm -p 6379:6379 redis:7-alpine` and KB_TEST_REDIS_URL=redis://127.0.0.1:6379.'
    )
  }
  ;({ Redis } = await import('ioredis'))
  ;({ Worker } = await import('bullmq'))
  shared = new Redis(redisUrl, { maxRetriesPerRequest: null })
  shared.on('error', () => {})
  // An unreachable Redis would otherwise retry for ever and hang the run.
  const reachable = await Promise.race([
    shared.ping().then(() => true),
    sleep(5000).then(() => false),
  ])
  if (!reachable) {
    shared.disconnect()
    throw new Error(`No Redis answered at KB_TEST_REDIS_URL (${redisUrl}) within 5 seconds.`)
  }

  installDoubles()
  ;(mock as any).module('#config/queue', { defaultExport: { connection: shared } })

  root = await mkdtemp(join(tmpdir(), 'nomad-kb-redis-'))
  uploads = join(root, 'storage', 'kb_uploads')
  zims = join(root, 'storage', 'zim')
  // A path from a previous storage location: outside every folder the app knows.
  oldInstall = await mkdtemp(join(tmpdir(), 'nomad-kb-old-install-'))
  for (const dir of [uploads, zims, join(root, 'docs')]) await mkdir(dir, { recursive: true })
  previousCwd = process.cwd()
  process.chdir(root)
  ;({ EmbedFileJob } = await import('../../../app/jobs/embed_file_job.js'))
  const { QueueService } = await import('../../../app/services/queue_service.js')
  queue = QueueService.getInstance().getQueue('file-embeddings')
  await queue.waitUntilReady()
})

beforeEach(async () => {
  world.reset()
  await queue.obliterate({ force: true })
  await shared.del(CANCEL_KEY)
  await sleep(5)
})

afterEach(async () => {
  await stopWorker()
})

after(async () => {
  await stopWorker()
  if (queue) {
    await queue.obliterate({ force: true })
    await queue.close()
  }
  if (shared) {
    await shared.del(CANCEL_KEY)
    shared.disconnect()
  }
  for (const connection of workerConnections) connection.disconnect()
  if (previousCwd) process.chdir(previousCwd)
  if (root) await rm(root, { recursive: true, force: true })
  if (oldInstall) await rm(oldInstall, { recursive: true, force: true })
})

// ---- Finding 1: automatic deletion --------------------------------------------

test('a successful embed leaves the upload byte for byte as it was', async () => {
  const file = await put(uploads, 'normal.txt')
  const original = await sha256(file)
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'normal.txt', collection: 'manuals' })
  await startWorker()
  await until('indexed', () => world.states.get(file)?.state === 'indexed')

  assert.equal(await sha256(file), original)
  assert.equal(world.states.get(file)?.collection, 'manuals')
  assert.equal(pointsFor(file).length, 3)
  assert.equal(typeof processedOnSeen.at(-1), 'number', 'BullMQ stamps processedOn on the job')
})

test('finding 1a: Clean Up Failed keeps a flagged legacy job file at a previous path', async () => {
  const file = await put(oldInstall, 'legacy-cleanup.txt')
  const original = await sha256(file)
  world.states.set(file, {
    file_path: file,
    state: 'pending_decision',
    chunks_embedded: 0,
    collection: 'manuals',
    active: true,
    last_error: null,
  })
  world.embed = async () => ({ success: false, message: 'synthetic embed failure' })
  await queue.add(
    'embed-file',
    { filePath: file, fileName: 'legacy-cleanup.txt', isFinalBatch: true },
    { attempts: 1 }
  )
  await startWorker()
  await until('job failed', async () => (await failedCount()) === 1)

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.cleaned, 1)
  assert.equal(result.filesDeleted, 0)
  assert.equal(await sha256(file), original)
  assert.equal(world.states.get(file)?.collection, 'manuals')
})

test('finding 1b: Cancel All keeps a flagged legacy job file at a previous path', async () => {
  const file = await put(oldInstall, 'legacy-cancel.txt')
  const original = await sha256(file)
  await queue.add('embed-file', {
    filePath: file,
    fileName: 'legacy-cancel.txt',
    isFinalBatch: true,
  })

  const result = await EmbedFileJob.cancelAllJobs()

  assert.equal(result.cancelled, 1)
  assert.equal(result.filesDeleted, 0)
  assert.equal(await sha256(file), original)
})

test('finding 1c: a failed attempt followed by a successful retry keeps a flagged file', async () => {
  const file = await put(oldInstall, 'legacy-retry.txt')
  const original = await sha256(file)
  let attempt = 0
  world.embed = async () =>
    ++attempt === 1
      ? { success: false, message: 'synthetic first-attempt failure' }
      : { success: true, message: 'ok', chunks: 3 }
  await queue.add(
    'embed-file',
    { filePath: file, fileName: 'legacy-retry.txt', isFinalBatch: true },
    { attempts: 2, backoff: { type: 'fixed', delay: 25 } }
  )
  await startWorker()
  await until('indexed on retry', () => world.states.get(file)?.state === 'indexed')

  assert.equal(attempt, 2)
  assert.equal(await sha256(file), original)
})

test('finding 1d: a successful final ZIM batch keeps a flagged file', async () => {
  const file = await put(oldInstall, 'legacy-final.zim')
  const original = await sha256(file)
  world.embed = async () => ({
    success: true,
    message: 'ok',
    chunks: 2,
    hasMoreBatches: false,
    articlesProcessed: 10,
  })
  await queue.add('embed-file', {
    filePath: file,
    fileName: 'legacy-final.zim',
    batchOffset: 50,
    totalArticles: 60,
    isFinalBatch: true,
    chunksSoFar: 5,
  })
  await startWorker()
  await until('indexed', () => world.states.get(file)?.state === 'indexed')

  assert.equal(world.states.get(file)?.chunks_embedded, 7)
  assert.equal(await sha256(file), original)
})

// ---- Finding 2: retained-document state ---------------------------------------

test('finding 2a: cleaning up an older failure does not undo a newer successful index', async () => {
  const file = await put(uploads, 'stale-failure.txt')
  let call = 0
  world.embed = async () =>
    ++call === 1
      ? { success: false, message: 'synthetic older failure' }
      : { success: true, message: 'ok', chunks: 3 }

  await startWorker()
  // Older run fails and sits waiting for its automatic retry.
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'stale-failure.txt' }, { force: true })
  await until('older job retrying', async () => (await delayedCount()) === 1)
  // Newer run of the same file succeeds.
  world.states.set(file, {
    file_path: file,
    state: 'pending_decision',
    chunks_embedded: 0,
    collection: 'manuals',
    active: false,
    last_error: null,
  })
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'stale-failure.txt' }, { force: true })
  await until('newer job indexed', () => world.states.get(file)?.state === 'indexed')
  const listedAsFailed = await EmbedFileJob.listFailedJobs()
  assert.equal(listedAsFailed.length, 1)

  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.cleaned, 1)
  assert.deepEqual(world.states.get(file), {
    file_path: file,
    state: 'indexed',
    chunks_embedded: 3,
    collection: 'manuals',
    active: false,
    last_error: null,
  })
  assert.equal(existsSync(file), true)
})

test('finding 2b: cleanup does not bring back a document the user deleted', async () => {
  const file = await put(uploads, 'deleted-then-cleanup.txt')
  world.embed = async () => ({ success: false, message: 'synthetic failure' })
  await startWorker()
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'deleted-then-cleanup.txt' })
  await until('job retrying', async () => (await delayedCount()) === 1)

  await explicitDelete(file)
  const result = await EmbedFileJob.cleanupFailedJobs()

  assert.equal(result.cleaned, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(world.states.has(file), false)
})

test('finding 2b: cancel does not bring back a document the user deleted', async () => {
  const file = await put(uploads, 'deleted-then-cancel.txt')
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'deleted-then-cancel.txt' })

  await explicitDelete(file)
  const result = await EmbedFileJob.cancelAllJobs()

  assert.equal(result.cancelled, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(world.states.has(file), false)
})

test('finding 2c: an upload that arrives while Cancel All is running is not lost', async () => {
  const first = await put(uploads, 'queued-before-cancel.txt')
  const arriving = await put(uploads, 'arrives-during-cancel.txt')
  await EmbedFileJob.dispatch({ filePath: first, fileName: 'queued-before-cancel.txt' })

  // The new upload lands straight after cancel has listed the queue.
  const realGetJobs = queue.getJobs.bind(queue)
  let injected = false
  queue.getJobs = async (...args: unknown[]) => {
    const listed = await realGetJobs(...args)
    if (!injected) {
      injected = true
      await EmbedFileJob.dispatch({ filePath: arriving, fileName: 'arrives-during-cancel.txt' })
    }
    return listed
  }
  let result: any
  try {
    result = await EmbedFileJob.cancelAllJobs()
  } finally {
    queue.getJobs = realGetJobs
  }

  assert.equal(result.cancelled, 1)
  assert.equal(existsSync(arriving), true)
  const queuedPaths = await pathsIn('waiting', 'delayed', 'active')
  const stillQueued = queuedPaths.includes(arriving)
  assert.ok(
    stillQueued || world.states.has(arriving),
    'the arriving upload must keep its job or be listed in Stored Files'
  )

  await startWorker()
  await until('arriving upload indexed', () => world.states.get(arriving)?.state === 'indexed')
  assert.equal(world.states.get(first)?.state, 'pending_decision')
})

test('cancel keeps the collection a waiting upload was queued with, and leaves existing rows alone', async () => {
  const fresh = await put(uploads, 'fresh-with-collection.txt')
  const tracked = await put(uploads, 'already-tracked.txt')
  const trackedRow = {
    file_path: tracked,
    state: 'indexed',
    chunks_embedded: 7,
    collection: 'field',
    active: false,
    last_error: null,
  }
  world.states.set(tracked, { ...trackedRow })
  await EmbedFileJob.dispatch({ filePath: fresh, fileName: 'fresh.txt', collection: 'manuals' })
  await EmbedFileJob.dispatch({ filePath: tracked, fileName: 'tracked.txt' }, { force: true })

  const result = await EmbedFileJob.cancelAllJobs()

  assert.equal(result.cancelled, 2)
  assert.equal(result.filesKept, 2)
  assert.equal(result.filesUnlisted, 0)
  assert.equal(world.states.get(fresh)?.state, 'pending_decision')
  assert.equal(world.states.get(fresh)?.collection, 'manuals')
  assert.deepEqual(world.states.get(tracked), trackedRow)
})

test('a failed metadata write is reported, not described as listed', async () => {
  const file = await put(uploads, 'unrecorded.txt')
  const original = await sha256(file)
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'unrecorded.txt' })
  world.stateWritesFail = true

  const result = await EmbedFileJob.cancelAllJobs()

  assert.equal(result.cancelled, 1)
  assert.equal(result.filesKept, 0)
  assert.equal(result.filesUnlisted, 1)
  assert.equal(await sha256(file), original)
  assert.equal(world.states.has(file), false)
})

// ---- Late workers -------------------------------------------------------------

test('late worker: a file being embedded when Cancel All is pressed finishes with matching state and vectors', async () => {
  const file = await put(uploads, 'running-at-cancel.txt')
  const original = await sha256(file)
  const reached = gate()
  const release = gate()
  world.embed = async () => {
    reached.open()
    await release.closed
    return { success: true, message: 'ok', chunks: 3 }
  }
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'running-at-cancel.txt' })
  await startWorker()
  await reached.closed

  const result = await EmbedFileJob.cancelAllJobs()
  assert.equal(result.cancelled, 0)
  assert.equal(result.stillRunning, 1)
  assert.equal(result.filesDeleted, 0)

  release.open()
  await until('queue idle', idle)
  await until('state recorded', () => world.states.get(file)?.state === 'indexed')

  assert.equal(world.states.get(file)?.chunks_embedded, 3)
  assert.equal(pointsFor(file).length, 3)
  assert.equal(await sha256(file), original)

  // Indexing it again from Stored Files must not double its vectors.
  world.embed = async () => ({ success: true, message: 'ok', chunks: 3 })
  await pressRowButton(file)
  await until('queue idle again', idle)
  assert.equal(pointsFor(file).length, 3)
})

test('late worker: a ZIM batch running at cancel queues no further batch, even if the file is queued again at once', async () => {
  const file = await put(zims, 'running-at-cancel.zim')
  const reached = gate()
  const release = gate()
  let held = false
  world.embed = async (_path, batchOffset) => {
    if (!held) {
      held = true
      reached.open()
      await release.closed
    }
    return (batchOffset ?? 0) === 0
      ? {
          success: true,
          message: 'ok',
          chunks: 2,
          hasMoreBatches: true,
          articlesProcessed: 50,
          totalArticles: 100,
        }
      : { success: true, message: 'ok', chunks: 2, hasMoreBatches: false, articlesProcessed: 50 }
  }
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'running-at-cancel.zim' })
  await startWorker()
  await reached.closed

  const result = await EmbedFileJob.cancelAllJobs()
  assert.equal(result.stillRunning, 1)
  // The user queues the same file again straight away.
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'running-at-cancel.zim' })

  release.open()
  await until('queue idle', idle)
  await sleep(100)
  await until('queue still idle', idle)

  assert.equal(world.embedCalls.length, 1, 'only the batch that was already running ran')
  assert.equal(pointsFor(file).length, 2)
  assert.equal(world.states.get(file)?.state, 'stalled')
  assert.equal(existsSync(file), true)

  // Retry from Stored Files clears the partial vectors and runs the file once.
  await pressRowButton(file)
  await until('indexed after retry', () => world.states.get(file)?.state === 'indexed')
  await until('queue idle after retry', idle)
  assert.equal(pointsFor(file).length, 4)
  assert.equal(world.states.get(file)?.chunks_embedded, 4)
})

test('late worker: a job that fails after being cancelled is not retried', async () => {
  const file = await put(uploads, 'fails-after-cancel.txt')
  const reached = gate()
  const release = gate()
  world.embed = async () => {
    reached.open()
    await release.closed
    return { success: false, message: 'synthetic failure after cancel' }
  }
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'fails-after-cancel.txt' })
  await startWorker()
  await reached.closed

  await EmbedFileJob.cancelAllJobs()
  release.open()
  await until('job settled', async () => (await failedCount()) === 1)

  assert.equal(await idle(), true, 'nothing is waiting to retry')
  assert.equal(world.states.get(file)?.state, 'failed')
  assert.match(world.states.get(file)?.last_error ?? '', /synthetic failure after cancel/)
  assert.equal(existsSync(file), true)
})

/** Runs `during` once, right after Cancel All or Clean Up Failed has read its list of jobs. */
async function afterSnapshot(during: () => Promise<void>, action: () => Promise<any>) {
  const realGetJobs = queue.getJobs.bind(queue)
  let fired = false
  queue.getJobs = async (...args: any[]) => {
    const listed = await realGetJobs(...args)
    if (!fired && Array.isArray(args[0]) && args[0].includes('failed')) {
      fired = true
      await during()
    }
    return listed
  }
  try {
    const result = await action()
    assert.equal(fired, true)
    return result
  } finally {
    queue.getJobs = realGetJobs
  }
}

test('a final ZIM batch that finishes while Cancel All is sweeping stays indexed and is not counted', async () => {
  const file = await put(zims, 'finishes-during-sweep.zim')
  world.embed = async () => ({
    success: true,
    message: 'ok',
    chunks: 2,
    hasMoreBatches: false,
    articlesProcessed: 50,
  })
  // The last batch of a chain whose earlier batches stored 10 chunks.
  await EmbedFileJob.dispatch({
    filePath: file,
    fileName: 'finishes-during-sweep.zim',
    batchOffset: 250,
    totalArticles: 300,
    chunksSoFar: 10,
  })

  const result = await afterSnapshot(
    async () => {
      await startWorker()
      await until('final batch recorded', () => world.states.get(file)?.state === 'indexed')
      await until('queue idle', idle)
    },
    () => EmbedFileJob.cancelAllJobs()
  )

  assert.equal(result.cancelled, 0, 'a job that finished was not cancelled')
  assert.equal(result.filesKept, 0)
  assert.equal(world.states.get(file)?.state, 'indexed')
  assert.equal(world.states.get(file)?.chunks_embedded, 12)
})

test('a job another request already removed is not counted a second time', async () => {
  const file = await put(uploads, 'two-cancels.txt')
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'two-cancels.txt' })

  let inner: any
  const outer = await afterSnapshot(
    async () => {
      inner = await EmbedFileJob.cancelAllJobs()
    },
    () => EmbedFileJob.cancelAllJobs()
  )

  assert.equal(inner.cancelled, 1)
  assert.equal(inner.filesKept, 1)
  assert.equal(outer.cancelled, 0)
  assert.equal(outer.filesKept, 0)
  assert.equal(world.states.get(file)?.state, 'pending_decision')
  assert.equal(existsSync(file), true)
})

test('a job queued after a cancel is new work and runs to the end', async () => {
  const file = await put(zims, 'queued-after-cancel.zim')
  world.embed = async (_path, batchOffset) =>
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

  await EmbedFileJob.cancelAllJobs()
  await sleep(5)
  await EmbedFileJob.dispatch({ filePath: file, fileName: 'queued-after-cancel.zim' })
  await startWorker()
  await until('indexed', () => world.states.get(file)?.state === 'indexed')

  assert.equal(world.embedCalls.length, 2)
  assert.equal(world.states.get(file)?.chunks_embedded, 4)
})
