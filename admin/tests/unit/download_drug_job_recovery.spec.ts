/**
 * Recovery paths of the FDA drug-data download (#1779): retries, restarts and the
 * card's Retry/Dismiss buttons. Driven through a fake queue, so no Redis is needed.
 * Run with `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { UnrecoverableError } from 'bullmq'

import { DownloadService } from '../../app/services/download_service.js'
import { DrugReferenceService } from '../../app/services/drug_reference_service.js'
import { DownloadDrugDataJob } from '../../app/jobs/download_drug_data_job.js'
import { QueueService } from '../../app/services/queue_service.js'

type FakeJob = { id: string; data: Record<string, any>; finishedOn?: number; failedReason?: string }

function fakeQueue(jobs: Partial<Record<string, FakeJob[]>>) {
  const added: Array<{ data: any; opts: any }> = []
  return {
    added,
    jobs,
    getJobs: async (states: string[]) => states.flatMap((s) => jobs[s] ?? []),
    getJobCounts: async (...states: string[]) =>
      Object.fromEntries(states.map((s) => [s, jobs[s]?.length ?? 0])),
    getJob: async () => undefined,
    clean: async (_grace: number, _limit: number, state: string) => {
      jobs[state] = []
      return []
    },
    add: async (_name: string, data: any, opts: any) => {
      added.push({ data, opts })
      return { id: opts.jobId, data }
    },
  }
}

test.group('drug download recovery', (group) => {
  const queues = QueueService.getInstance()
  const realGetQueue = queues.getQueue
  const realFetchManifest = DownloadDrugDataJob.fetchManifest

  group.each.teardown(() => {
    queues.getQueue = realGetQueue
    DownloadDrugDataJob.fetchManifest = realFetchManifest
  })

  const useQueue = (jobs: Partial<Record<string, FakeJob[]>>) => {
    const queue = fakeQueue(jobs)
    queues.getQueue = (name: string) =>
      (name === DownloadDrugDataJob.queue ? queue : fakeQueue({})) as any
    return queue
  }

  test('a later part waiting under an auto id blocks a second download', async () => {
    const queue = useQueue({ delayed: [{ id: '42', data: { partIndex: 3 } }] })
    const result = await DownloadDrugDataJob.dispatch()
    assert.equal(result.created, false)
    assert.equal(queue.added.length, 0)

    const service = new DrugReferenceService()
    service.rowCount = async () => 1
    assert.equal((await service.attemptAutoUpdate()).reason, 'job-in-flight')
  })

  test('a retry after a failed manifest fetch goes on to download', async () => {
    const job: any = {
      data: { autoChain: true },
      updateData: async (data: any) => {
        job.data = data
      },
      updateProgress: async () => {},
    }
    DownloadDrugDataJob.fetchManifest = async () => {
      throw new Error('HTTP 429')
    }
    await assert.rejects(new DownloadDrugDataJob().handle(job), /HTTP 429/)

    // Port 1 refuses the connection: reaching it proves the part download was attempted.
    DownloadDrugDataJob.fetchManifest = async () =>
      ({
        export_date: '2026-01-01',
        total_records: 1,
        partitions: [{ file: 'http://127.0.0.1:1/part.zip', display_name: 'part', size_mb: 1 }],
      }) as any
    await assert.rejects(new DownloadDrugDataJob().handle(job))
    assert.equal(job.data.phase, 'downloading')
    assert.equal(job.data.totalParts, 1)
  })

  test('a part that cannot fit on disk fails for good instead of retrying', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '900000000000000000' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const partition = { file: `http://127.0.0.1:${port}/part.zip`, display_name: 'part', size_mb: 1 }
    const job: any = {
      data: { partIndex: 1, totalParts: 2, manifest: { partitions: [partition, partition] } },
      updateData: async () => {},
      updateProgress: async () => {},
    }
    try {
      await assert.rejects(
        new DownloadDrugDataJob().handle(job),
        (error) => error instanceof UnrecoverableError && /free disk space/.test(error.message)
      )
    } finally {
      server.close()
    }
  })

  test('Retry restarts the download and keeps the tier install identity', async () => {
    const resourceMeta = { resourceId: 'openfda-drug-labels', version: '1', collectionRef: 'medicine' }
    const queue = useQueue({
      failed: [
        { id: '7', data: { partIndex: 1 }, finishedOn: 1 },
        { id: '9', data: { partIndex: 5, resourceMeta }, finishedOn: 2 },
      ],
    })
    const result = await new DownloadService(queues).retryFailedJob(DownloadDrugDataJob.jobId)
    assert.equal(result.success, true)
    assert.deepEqual(queue.added[0].data.resourceMeta, resourceMeta)
    assert.equal(queue.added[0].opts.jobId, DownloadDrugDataJob.jobId)
    assert.equal(queue.jobs.failed!.length, 0)
  })

  test('Dismiss clears a failure that ran under an auto id', async () => {
    const queue = useQueue({ failed: [{ id: '9', data: { partIndex: 5 }, finishedOn: 2 }] })
    await new DownloadService(queues).removeFailedJob(DownloadDrugDataJob.jobId)
    assert.equal(queue.jobs.failed!.length, 0)
  })

  test('a non-429 failure waiting on a retry says why', async () => {
    useQueue({ delayed: [{ id: '9', data: { partIndex: 5 }, failedReason: 'read ECONNRESET' }] })
    const [card] = await new DownloadService(queues).listDownloadJobs('drug-data')
    assert.match(card.statusMessage ?? '', /ECONNRESET/)
  })
})
