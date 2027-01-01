import { Job, UnrecoverableError } from 'bullmq'
import { QueueService } from '#services/queue_service'
import { EmbedJobWithProgress } from '../../types/rag.js'
import { RagService } from '#services/rag_service'
import { DockerService } from '#services/docker_service'
import { OllamaService } from '#services/ollama_service'
import KbIngestState from '#models/kb_ingest_state'
import { createHash } from 'crypto'
import logger from '@adonisjs/core/services/logger'
import { stat } from 'node:fs/promises'
import { ZIM_BATCH_SIZE } from '../../constants/zim_extraction.js'
import {
  EMBED_CANCEL_REQUESTED_KEY,
  attemptWasCancelled,
  parseCancelRequestedAt,
} from '../utils/kb_job_outcome.js'
import type { KbIngestStateValue } from '../../types/kb_ingest_state.js'

export interface EmbedFileJobParams {
  filePath: string
  fileName: string
  fileSize?: number
  // Batch processing for large ZIM files
  batchOffset?: number  // Current batch offset (for ZIM files)
  totalArticles?: number // Total articles in ZIM (for progress tracking)
  // Legacy and ignored. It used to ask for the file to be deleted once embedding
  // finished. Jobs queued by an older version may still carry it; nothing reads it
  // and nothing new sets it. An embedding job never removes the document it reads.
  isFinalBatch?: boolean
  // Running total of chunks embedded across prior batches in this dispatch chain.
  // Carried forward so the final batch can persist an accurate `chunks_embedded`
  // count via KbIngestState.markIndexed (see #933 -- without this, only the last
  // batch's chunk count was stored while Qdrant held the full set).
  chunksSoFar?: number
  collection?: string
  // Dirents already finished. Present from the second batch on, so extraction
  // can seek instead of recounting batchOffset.
  resumeAtDirent?: number
}

export class EmbedFileJob {
  static get queue() {
    return 'file-embeddings'
  }

  static get key() {
    return 'embed-file'
  }

  // Delay between continuation batches when embedding runs CPU-only. Gives the OS
  // scheduler a brief idle window so sshd / disk-collector / other services don't
  // starve during long multi-batch ZIM ingestions. Skipped entirely when the
  // embedding model is GPU-offloaded — see OllamaService.isEmbeddingGpuAccelerated().
  static readonly CPU_BATCH_DELAY_MS = 1000

  static getJobId(filePath: string): string {
    return createHash('sha256').update(filePath).digest('hex').slice(0, 16)
  }

  /** Calls job.updateProgress but silently ignores "Missing key" errors (code -1),
   *  which occur when the job has been removed from Redis (e.g. cancelled externally)
   *  between the time the await was issued and the Redis write completed. */
  private async safeUpdateProgress(job: Job, progress: number): Promise<void> {
    try {
      await job.updateProgress(progress)
    } catch (err: any) {
      if (err?.code !== -1) throw err
    }
  }

  /** Same tolerance for job.updateData. Without it a job whose queue entry was
   *  removed mid-run threw here, after its vectors were written and before its
   *  state was recorded, leaving a document that looked unindexed but was not. */
  private async safeUpdateData(job: Job, data: Record<string, unknown>): Promise<void> {
    try {
      await job.updateData(data)
    } catch (err: any) {
      if (err?.code !== -1) throw err
    }
  }

  /** Record that every job running right now has been cancelled. */
  private static async requestCancel(): Promise<void> {
    const queue = QueueService.getInstance().getQueue(EmbedFileJob.queue)
    const client = await queue.client
    await client.set(EMBED_CANCEL_REQUESTED_KEY, String(Date.now()))
  }

  /** Did the user press Cancel All while this attempt was running? A marker that
   *  cannot be read is treated as "no", which is what a job did before it existed. */
  private static async cancelledSince(attemptStartedAt: number): Promise<boolean> {
    try {
      const queue = QueueService.getInstance().getQueue(EmbedFileJob.queue)
      const client = await queue.client
      const raw = await client.get(EMBED_CANCEL_REQUESTED_KEY)
      return attemptWasCancelled(parseCancelRequestedAt(raw), attemptStartedAt)
    } catch (err) {
      logger.warn(
        '[EmbedFileJob] Could not read the cancel marker: %s',
        err instanceof Error ? err.message : String(err)
      )
      return false
    }
  }

  async handle(job: Job) {
    // BullMQ stamps processedOn when it hands this attempt to the worker.
    const attemptStartedAt = job.processedOn ?? Date.now()
    const { filePath, fileName, batchOffset, totalArticles, collection, resumeAtDirent } =
      job.data as EmbedFileJobParams

    // Only the direct KB-upload controller passes `collection` on dispatch; the other
    // six dispatch sites (download auto-index, scan/sync, re-embed, local ZIM upload,
    // replaced-file reconcile, and this job's own ZIM batch continuation) do not. Fall
    // back to whatever the file is already assigned to, so an assignment made *before*
    // the file was indexed still reaches the vectors. Resolving it here rather than at
    // each dispatch site keeps one source of truth and covers batch continuations too.
    const effectiveCollection =
      collection ?? (await KbIngestState.findBy('file_path', filePath))?.collection ?? undefined

    const isZimBatch = batchOffset !== undefined
    const batchInfo = isZimBatch ? ` (batch offset: ${batchOffset})` : ''
    logger.info(`[EmbedFileJob] Starting embedding process for: ${fileName}${batchInfo}`)

    const dockerService = new DockerService()
    const ollamaService = new OllamaService()
    const ragService = new RagService(dockerService, ollamaService)

    try {
      // Check if Ollama and Qdrant services are installed and ready
      // Use UnrecoverableError for "not installed" so BullMQ won't retry —
      // retrying 30x when the service doesn't exist just wastes Redis connections
      const ollamaUrl = await dockerService.getServiceURL('nomad_ollama')
      if (!ollamaUrl) {
        logger.warn('[EmbedFileJob] Ollama is not installed. Skipping embedding for: %s', fileName)
        throw new UnrecoverableError('Ollama service is not installed. Install AI Assistant to enable file embeddings.')
      }

      const existingModels = await ollamaService.getModels()
      if (!existingModels) {
        logger.warn('[EmbedFileJob] Ollama service not ready yet. Will retry...')
        throw new Error('Ollama service not ready yet')
      }

      const qdrantUrl = await dockerService.getServiceURL('nomad_qdrant')
      if (!qdrantUrl) {
        logger.warn('[EmbedFileJob] Qdrant is not installed. Skipping embedding for: %s', fileName)
        throw new UnrecoverableError('Qdrant service is not installed. Install AI Assistant to enable file embeddings.')
      }

      logger.info(`[EmbedFileJob] Services ready. Processing file: ${fileName}`)

      // Anchor initial progress to where we are in the overall file. For a
      // continuation batch midway through a multi-batch ZIM (e.g. offset 100k of
      // 600k), the hardcoded 5 used to make the gauge briefly flash 0→5→real,
      // which read as a backward jump. Fall back to 5 for single-batch files
      // where totalArticles isn't set.
      const initialPercent =
        totalArticles && totalArticles > 0
          ? Math.min(99, Math.round(((batchOffset || 0) / totalArticles) * 100))
          : 5
      await this.safeUpdateProgress(job, initialPercent)
      await this.safeUpdateData(job, {
        ...job.data,
        status: 'processing',
        startedAt: job.data.startedAt || Date.now(),
      })

      logger.info(`[EmbedFileJob] Processing file: ${filePath}`)

      // Progress callback. For multi-batch ZIM ingestions, scale the service-reported
      // 0-100% (which is % through the current batch's chunks) into the overall-file
      // frame so the UI gauge climbs monotonically across the many continuation jobs
      // BullMQ creates per file. Without this, every new continuation jobId resets the
      // gauge to ~5% and the user sees ingestion progress "jumping around" between
      // each batch's local frame and the end-of-batch overall-file overwrite below.
      //
      // For single-batch files (uploaded PDFs, txts) totalArticles is undefined and
      // we fall back to the original 5-95% per-job range, which is what the UI expects
      // for a one-shot file with no continuations.
      const onProgress = async (percent: number) => {
        const useOverallFrame = totalArticles && totalArticles > 0
        if (useOverallFrame) {
          const articlesDone = (batchOffset || 0) + (percent / 100) * ZIM_BATCH_SIZE
          const overallPercent = Math.min(99, Math.round((articlesDone / totalArticles) * 100))
          await this.safeUpdateProgress(job, overallPercent)
        } else {
          await this.safeUpdateProgress(job, Math.min(95, Math.round(5 + percent * 0.9)))
        }
      }

      // Process and embed the file. It is read, never removed.
      const result = await ragService.processAndEmbedFile(
        filePath,
        batchOffset,
        onProgress,
        effectiveCollection,
        resumeAtDirent
      )

      if (!result.success) {
        logger.error(`[EmbedFileJob] Failed to process file ${fileName}: ${result.message}`)
        throw new Error(result.message)
      }

      // For ZIM files with batching, check if more batches are needed
      if (result.hasMoreBatches) {
        const nextOffset = (batchOffset || 0) + (result.articlesProcessed || 0)
        logger.info(
          `[EmbedFileJob] Batch complete. Dispatching next batch at offset ${nextOffset}`
        )

        // Pace continuation batches when embedding is CPU-bound. Sustained 100% CPU
        // saturation across all cores during multi-batch ZIM ingestion can starve
        // other services (sshd has been seen to lose responsiveness hard enough to
        // require a power-cycle). When GPU-accelerated, embeddings stream through
        // the GPU and CPUs stay free — no pacing needed.
        const isGpuAccelerated = await ollamaService.isEmbeddingGpuAccelerated()
        if (!isGpuAccelerated) {
          logger.info(
            `[EmbedFileJob] Embedding is CPU-only — pacing ${EmbedFileJob.CPU_BATCH_DELAY_MS}ms before dispatching next batch`
          )
          await new Promise((resolve) => setTimeout(resolve, EmbedFileJob.CPU_BATCH_DELAY_MS))
        }

        // Bail before re-populating the queue if this job was cancelled mid-batch.
        // Cancel All leaves a running batch to finish (a worker cannot be stopped
        // half way through a write) and records when it was pressed. A batch that
        // was running at that moment must not queue the next one, or it would
        // silently revive the cancelled ingestion.
        //
        // The file now holds some of its vectors and not the rest, which is what
        // `stalled` means: Stored Files offers Retry, which clears the partial
        // vectors before starting again, and a sync leaves the file alone.
        if (await EmbedFileJob.cancelledSince(attemptStartedAt)) {
          logger.info(
            `[EmbedFileJob] ${fileName} was cancelled while a batch was running; not queueing the next batch`
          )
          try {
            await KbIngestState.markStalled(filePath, effectiveCollection)
          } catch (stateErr) {
            logger.warn(
              `[EmbedFileJob] Failed to persist stalled state for ${fileName}: %s`,
              stateErr instanceof Error ? stateErr.message : String(stateErr)
            )
          }
          return { success: false, cancelled: true, fileName, filePath }
        }

        // Second guard, for a queue entry that was removed from outside (an older
        // version's cancel, or a manual Redis cleanup). The entry must still be
        // this job: the per-file job id is reused, so a file queued again straight
        // away has an entry with the same id and a newer creation time, and that
        // newer job owns the ingestion now.
        const queueEntry = await QueueService.getInstance()
          .getQueue(EmbedFileJob.queue)
          .getJob(job.id!)
        if (!queueEntry || queueEntry.timestamp !== job.timestamp) {
          logger.info(
            `[EmbedFileJob] Job ${fileName} is no longer in the queue; skipping continuation dispatch`
          )
          return { success: false, cancelled: true, fileName, filePath }
        }

        // Dispatch next batch (not final yet). Carry forward the running
        // chunk count so the final batch can persist an accurate total (#933).
        const chunksSoFarNext = (job.data.chunksSoFar || 0) + (result.chunks || 0)
        await EmbedFileJob.dispatch({
          filePath,
          fileName,
          batchOffset: nextOffset,
          totalArticles: totalArticles || result.totalArticles,
          chunksSoFar: chunksSoFarNext,
          // Carry the collection across batches, otherwise only batch 1 of a ZIM
          // would be tagged and the rest would land uncategorized.
          ...(effectiveCollection ? { collection: effectiveCollection } : {}),
          ...(result.resumeAtDirent !== undefined ? { resumeAtDirent: result.resumeAtDirent } : {}),
        })

        // Calculate progress based on articles processed.
        //
        // nextOffset counts entries passing our isArticleEntry() filter, but the
        // denominator (totalArticles = archive.articleCount) uses libzim's
        // narrower article definition. On ZIMs that pack one logical article as
        // several sub-pages (e.g. iFixit), nextOffset outruns articleCount and a
        // raw ratio overflows past 100%, which the UI pins at 99% for the entire
        // tail so the file looks stuck (#903). Grow the denominator once we pass
        // the reported count so the gauge keeps creeping forward monotonically,
        // and never report 100% before the genuinely-final batch (handled below).
        const progress = totalArticles
          ? Math.min(99, Math.round((nextOffset / Math.max(totalArticles, nextOffset + ZIM_BATCH_SIZE)) * 100))
          : 50

        await this.safeUpdateProgress(job, progress)
        await this.safeUpdateData(job, {
          ...job.data,
          status: 'batch_completed',
          lastBatchAt: Date.now(),
          chunks: chunksSoFarNext,
        })

        return {
          success: true,
          fileName,
          filePath,
          chunks: result.chunks,
          hasMoreBatches: true,
          nextOffset,
          message: `Batch embedded ${result.chunks} chunks, next batch queued`,
        }
      }

      // Final batch or non-batched file - mark as complete.
      // chunksSoFar carries the accumulated count from prior dispatched batches
      // (each continuation passes it forward — see EmbedFileJobParams). For a
      // non-batched file it is undefined and we just count this single result.
      const totalChunks = (job.data.chunksSoFar || 0) + (result.chunks || 0)
      await this.safeUpdateProgress(job, 100)
      await this.safeUpdateData(job, {
        ...job.data,
        status: 'completed',
        completedAt: Date.now(),
        chunks: totalChunks,
      })

      // Persist the post-job state so scanAndSyncStorage knows this file is done.
      // BullMQ's :completed retention (50 jobs) ages out, so the state row is
      // the only durable record of "this file finished embedding".
      try {
        await KbIngestState.markIndexed(filePath, totalChunks, effectiveCollection)
      } catch (stateErr) {
        logger.warn(
          `[EmbedFileJob] Failed to persist ingest state for ${fileName}: %s`,
          stateErr instanceof Error ? stateErr.message : String(stateErr)
        )
      }

      const batchMsg = isZimBatch ? ` (final batch, total chunks: ${totalChunks})` : ''
      logger.info(
        `[EmbedFileJob] Successfully embedded ${result.chunks} chunks from file: ${fileName}${batchMsg}`
      )

      return {
        success: true,
        fileName,
        filePath,
        chunks: result.chunks,
        message: `Successfully embedded ${result.chunks} chunks`,
      }
    } catch (error) {
      // A chunk that still exceeds the model's context after OllamaService's truncate-and-retry is
      // permanently oversized for this install (e.g. a model whose context is smaller than our safe
      // cap). Re-embedding the whole file 30x re-processes everything and can never succeed — that is
      // the "endless queue loop" / "api/embed for weeks" (#881/#944/#959). Mark it unrecoverable so
      // BullMQ stops after one pass instead of storming.
      let normalizedError = error
      if (!(error instanceof UnrecoverableError) && OllamaService.isContextLengthError(error)) {
        logger.warn(
          `[EmbedFileJob] Context-length overflow persisted for ${fileName} after truncation; not retrying.`
        )
        normalizedError = new UnrecoverableError(
          error instanceof Error ? error.message : 'Embedding input exceeds the model context length'
        )
      }

      // A job that was running when the user cancelled must not come back as a
      // retry a minute later. Fail it once; the existing unrecoverable handling
      // below records `failed`, which Stored Files shows with Retry.
      if (
        !(normalizedError instanceof UnrecoverableError) &&
        (await EmbedFileJob.cancelledSince(attemptStartedAt))
      ) {
        logger.info(`[EmbedFileJob] ${fileName} failed after being cancelled; not retrying.`)
        normalizedError = new UnrecoverableError(
          `Cancelled while running, and the attempt then failed: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`
        )
      }

      logger.error(`[EmbedFileJob] Error embedding file ${fileName}:`, normalizedError)

      await this.safeUpdateData(job, {
        ...job.data,
        status: 'failed',
        failedAt: Date.now(),
        error: normalizedError instanceof Error ? normalizedError.message : 'Unknown error',
      })

      // Only persist `failed` for unrecoverable errors. Retryable errors get
      // automatic BullMQ retries (30 attempts); marking state failed on every
      // transient blip would suppress the retry-driven recovery path.
      if (normalizedError instanceof UnrecoverableError) {
        try {
          await KbIngestState.markFailed(
            filePath,
            normalizedError instanceof Error ? normalizedError.message : 'Unknown error',
            effectiveCollection
          )
        } catch (stateErr) {
          logger.warn(
            `[EmbedFileJob] Failed to persist failed state for ${fileName}: %s`,
            stateErr instanceof Error ? stateErr.message : String(stateErr)
          )
        }
      }

      throw normalizedError
    }
  }

  static async listActiveJobs(): Promise<EmbedJobWithProgress[]> {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)
    const jobs = await queue.getJobs(['waiting', 'active', 'delayed'])

    return jobs.map((job) => {
      const data = job.data as EmbedFileJobParams & {
        status?: string
        lastBatchAt?: number
        startedAt?: number
        chunks?: number
      }
      return {
        jobId: job.id!.toString(),
        fileName: data.fileName,
        filePath: data.filePath,
        progress: typeof job.progress === 'number' ? job.progress : 0,
        status: data.status ?? 'waiting',
        lastBatchAt: data.lastBatchAt,
        startedAt: data.startedAt,
        chunks: data.chunks,
      }
    })
  }

  static async getByFilePath(filePath: string): Promise<Job | undefined> {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)
    const jobId = this.getJobId(filePath)
    return await queue.getJob(jobId)
  }

  static async dispatch(params: EmbedFileJobParams, options?: { force?: boolean }) {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)

    // Continuation batches (batchOffset > 0) must NOT reuse the deterministic
    // per-file jobId. Two BullMQ dedupe paths would otherwise silently swallow them:
    //   1) The parent batch's handle() calls dispatch() before returning, so the
    //      parent job is still `active` and locked — queue.add() with the same
    //      jobId returns the locked parent rather than enqueueing the new batch.
    //   2) After the parent completes, its entry stays in `completed` (held by
    //      `removeOnComplete: { count: 50 }`), still tripping jobId dedupe.
    // Letting BullMQ auto-generate a unique jobId for continuation batches stacks
    // them as independent queue entries that each process via handle().
    // Initial dispatches keep the deterministic jobId so re-triggering an install
    // (UI re-click, sync rescan, etc.) is still idempotent.
    // `force` skips the deterministic jobId for bulk callers (reembedAll /
    // resetAndRebuild) where historical entries in :completed would otherwise
    // silently swallow the new dispatch.
    const isContinuation = !!(params.batchOffset && params.batchOffset > 0)
    const force = !!options?.force
    const initialJobId = this.getJobId(params.filePath)

    const jobOptions: Parameters<typeof queue.add>[2] = {
      attempts: 30,
      backoff: {
        type: 'fixed',
        delay: 60000, // Check every 60 seconds for service readiness
      },
      removeOnComplete: { count: 50 }, // Keep last 50 completed jobs for history
      removeOnFail: { count: 20 }, // Keep last 20 failed jobs for debugging
    }
    if (!isContinuation && !force) {
      jobOptions.jobId = initialJobId
    }

    // Deterministic-jobId dispatches must clear a terminal record before adding.
    // `queue.add` with an existing custom jobId returns that job instead of
    // throwing, so a retained failed entry (held by `removeOnFail: { count: 20 }`)
    // made re-indexing that file a silent no-op: the caller got 202 "Indexing
    // queued" and nothing was enqueued. In-flight jobs are still returned as-is
    // so a re-click during an active embed stays idempotent.
    if (!isContinuation && !force) {
      const existing = await queue.getJob(initialJobId)
      if (existing) {
        const state = await existing.getState()
        if (state === 'active' || state === 'waiting' || state === 'delayed') {
          logger.info(`[EmbedFileJob] Job already in progress for file: ${params.fileName}`)
          return {
            job: existing,
            created: false,
            jobId: initialJobId,
            message: `Embedding job already exists for: ${params.fileName}`,
          }
        }
        try {
          await existing.remove()
        } catch {
          // May already be gone
        }
      }
    }

    try {
      const job = await queue.add(this.key, params, jobOptions)

      const label = isContinuation
        ? ` (continuation @ offset ${params.batchOffset})`
        : force
          ? ' (forced re-dispatch)'
          : ''
      logger.info(
        `[EmbedFileJob] Dispatched embedding job for file: ${params.fileName}${label}`
      )

      return {
        job,
        created: true,
        jobId: job.id ?? initialJobId,
        message: `File queued for embedding: ${params.fileName}`,
      }
    } catch (error) {
      if (
        !isContinuation &&
        !force &&
        error.message &&
        error.message.includes('job already exists')
      ) {
        const existing = await queue.getJob(initialJobId)
        logger.info(`[EmbedFileJob] Job already exists for file: ${params.fileName}`)
        return {
          job: existing,
          created: false,
          jobId: initialJobId,
          message: `Embedding job already exists for: ${params.fileName}`,
        }
      }
      throw error
    }
  }

  static async listFailedJobs(): Promise<EmbedJobWithProgress[]> {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)
    // Jobs that have failed at least once are in 'delayed' (retrying) or terminal 'failed' state.
    // We identify them by job.data.status === 'failed' set in the catch block of handle().
    const jobs = await queue.getJobs(['waiting', 'delayed', 'failed'])

    return jobs
      .filter((job) => (job.data as any).status === 'failed')
      .map((job) => ({
        jobId: job.id!.toString(),
        fileName: (job.data as EmbedFileJobParams).fileName,
        filePath: (job.data as EmbedFileJobParams).filePath,
        progress: 0,
        status: 'failed',
        error: (job.data as any).error,
      }))
  }

  /** Remove queued jobs one at a time. A job that a worker is running is locked
   *  and cannot be removed this way; it is skipped, never forced.
   *
   *  The list was read a moment ago, so each job's state is read again first. A
   *  job that has finished since then, or that another request already removed,
   *  was not cancelled, but BullMQ would "remove" it without complaint. Counting
   *  it would report work as cancelled that was not, and would mark a ZIM whose
   *  last batch had just finished as half embedded. */
  private static async removeQueued(jobs: Job[]): Promise<Job[]> {
    const removed: Job[] = []
    for (const job of jobs) {
      try {
        const state = await job.getState()
        if (state === 'completed' || state === 'unknown') continue
        await job.remove()
        removed.push(job)
      } catch (err) {
        logger.info(
          `[EmbedFileJob] Left job ${job.id} in place (a worker has it): %s`,
          err instanceof Error ? err.message : String(err)
        )
      }
    }
    return removed
  }

  private static async isOnDisk(filePath: string): Promise<boolean> {
    try {
      await stat(filePath)
      return true
    } catch (err: any) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false
      throw err
    }
  }

  /**
   * After jobs have been thrown away, make sure the documents they pointed at
   * can still be found in Stored Files, and report only what was established.
   *
   * The rules, in order:
   *   - A document another job is still queued or running for is left to that job.
   *   - A document that is no longer on disk was deleted by the user. It gets no
   *     row, so cleanup and cancel never bring a deleted document back. A row it
   *     already has is left for the scanner's own orphan handling.
   *   - A document with a row keeps it exactly as it is: state, chunk count,
   *     collection and active flag. A stale failed job therefore cannot overwrite
   *     what a newer successful run recorded.
   *   - A document with no row gets one, carrying the collection the job was
   *     queued with: `failed` if the job had failed, otherwise `pending_decision`.
   *
   * One exception, for cancel only (`stallPartial`): a removed job that was a
   * later batch of a multi-batch file leaves that file half embedded, so the file
   * is marked `stalled`, the same state a batch cancelled mid-run records.
   */
  private static async recordKeptDocuments(
    removed: Job[],
    stillQueued: Job[],
    stallPartial: boolean
  ): Promise<{ filesKept: number; filesUnlisted: number }> {
    const live = new Set(stillQueued.map((job) => (job.data as EmbedFileJobParams)?.filePath))
    const documents = new Map<
      string,
      { state: KbIngestStateValue; collection?: string; lastError?: string; partial: boolean }
    >()
    for (const job of removed) {
      const data = job.data as EmbedFileJobParams & { status?: string; error?: string }
      if (!data?.filePath || live.has(data.filePath)) continue
      const failed = data.status === 'failed'
      const entry = documents.get(data.filePath) ?? {
        state: 'pending_decision' as KbIngestStateValue,
        partial: false,
      }
      if (failed) {
        entry.state = 'failed'
        entry.lastError = data.error || job.failedReason || 'Embedding failed'
      } else if ((data.batchOffset ?? 0) > 0) {
        entry.partial = true
      }
      entry.collection = entry.collection ?? data.collection
      documents.set(data.filePath, entry)
    }

    let filesKept = 0
    let filesUnlisted = 0
    for (const [path, doc] of documents) {
      try {
        if (!(await EmbedFileJob.isOnDisk(path))) continue
        if (stallPartial && doc.partial) {
          await KbIngestState.markStalled(path, doc.collection)
        } else {
          const { created } = await KbIngestState.createIfMissing(path, {
            state: doc.state,
            collection: doc.collection,
            lastError: doc.lastError,
          })
          // The user may have deleted the document while the row was being
          // written. Only a row created just now is taken back; a row that was
          // already there is never removed from here.
          if (created && !(await EmbedFileJob.isOnDisk(path))) {
            await KbIngestState.remove(path)
            continue
          }
        }
        filesKept++
      } catch (stateErr) {
        filesUnlisted++
        logger.warn(
          `[EmbedFileJob] Kept ${path} but could not record it for Stored Files: %s`,
          stateErr instanceof Error ? stateErr.message : String(stateErr)
        )
      }
    }
    return { filesKept, filesUnlisted }
  }

  /** Remove failed jobs from the queue. The documents they pointed at are kept.
   *
   *  A failed embed says the job could not finish, not that the user wants the
   *  document gone. "Failed" here also covers jobs that are only waiting for
   *  their next automatic retry (for example while Ollama is still starting), so
   *  removing the file used to destroy uploads that were about to succeed.
   *
   *  No file is touched. `filesDeleted` is always 0 and is kept only so existing
   *  API clients keep working. See recordKeptDocuments for what is recorded. */
  static async cleanupFailedJobs(): Promise<{
    cleaned: number
    filesDeleted: number
    filesKept: number
    filesUnlisted: number
  }> {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)
    const allJobs = await queue.getJobs(['waiting', 'delayed', 'failed'])
    const failedJobs = allJobs.filter((job) => (job.data as any).status === 'failed')

    const removed = await EmbedFileJob.removeQueued(failedJobs)
    const stillQueued = await queue.getJobs([
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
    ])
    const { filesKept, filesUnlisted } = await EmbedFileJob.recordKeptDocuments(
      removed,
      stillQueued,
      false
    )

    logger.info(
      `[EmbedFileJob] Cleaned up ${removed.length} failed jobs; ${filesKept} documents listed, ${filesUnlisted} not recorded, no files deleted`
    )
    return { cleaned: removed.length, filesDeleted: 0, filesKept, filesUnlisted }
  }

  /** Cancel embedding work. No document is deleted.
   *
   *  Every job that is not running (waiting, delayed, paused, failed) is removed
   *  from the queue, one at a time. This touches only Redis, so it is safe while
   *  Qdrant/Ollama are offline, which is exactly when jobs pile up and wedge.
   *
   *  A job a worker is running is not removed. This used to wipe the whole queue
   *  with obliterate({ force: true }), which pulled the entry out from under a
   *  live worker (it then failed to record what it had embedded) and also
   *  discarded any upload that arrived while the wipe was in progress. Instead
   *  the cancel time is recorded and the running job reads it: it finishes the
   *  file or batch in hand, records the result, queues no further batch and does
   *  not retry. `stillRunning` reports how many jobs that applies to.
   *
   *  A job whose worker died (the server restarted mid-embed) also counts as
   *  running, because it still holds its lock. Nothing forces it out. The lock
   *  lasts up to 30 minutes (see queue_stall_options.ts); once it runs out the
   *  worker's stalled check fails the job, and Cancel All or Clean Up Failed then
   *  removes it like any other. A worker that is alive but stuck keeps its lock,
   *  so that case needs a restart first, then the same wait.
   *
   *  A job added while this runs is either removed with the rest or left in the
   *  queue. It cannot lose both its job and its place in Stored Files. Two narrow
   *  timing cases are accepted: a job that starts during the sweep is treated as
   *  cancelled (a ZIM stops after its first batch and shows Stalled), and a batch
   *  that queues its successor at the same instant as the sweep can carry on,
   *  still visible, until Cancel All is pressed again.
   *
   *  `filesDeleted` is always 0 and is kept only so existing API clients keep
   *  working. See recordKeptDocuments for what is recorded. */
  static async cancelAllJobs(): Promise<{
    cancelled: number
    stillRunning: number
    filesDeleted: number
    filesKept: number
    filesUnlisted: number
  }> {
    const queueService = QueueService.getInstance()
    const queue = queueService.getQueue(this.queue)

    // Marked before the sweep so a batch that finishes during it queues nothing,
    // and again after it so a job that started during the sweep is covered too.
    await EmbedFileJob.requestCancel()
    const queued = await queue.getJobs(['waiting', 'delayed', 'paused', 'prioritized', 'failed'])
    const removed = await EmbedFileJob.removeQueued(queued)
    await EmbedFileJob.requestCancel()

    const running = await queue.getJobs(['active'])
    const stillQueued = await queue.getJobs([
      'waiting',
      'active',
      'delayed',
      'paused',
      'prioritized',
    ])
    const { filesKept, filesUnlisted } = await EmbedFileJob.recordKeptDocuments(
      removed,
      stillQueued,
      true
    )

    logger.info(
      `[EmbedFileJob] Cancelled ${removed.length} jobs, ${running.length} still running; ${filesKept} documents listed, ${filesUnlisted} not recorded, no files deleted`
    )
    return {
      cancelled: removed.length,
      stillRunning: running.length,
      filesDeleted: 0,
      filesKept,
      filesUnlisted,
    }
  }

  static async getStatus(filePath: string): Promise<{
    exists: boolean
    status?: string
    progress?: number
    chunks?: number
    error?: string
  }> {
    const job = await this.getByFilePath(filePath)

    if (!job) {
      return { exists: false }
    }

    const state = await job.getState()
    const data = job.data

    return {
      exists: true,
      status: data.status || state,
      progress: typeof job.progress === 'number' ? job.progress : undefined,
      chunks: data.chunks,
      error: data.error,
    }
  }
}
