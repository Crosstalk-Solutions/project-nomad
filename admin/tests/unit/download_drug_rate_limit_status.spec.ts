/**
 * How the FDA drug-data card reports an openFDA rate limit (#1779).
 *
 * openFDA rate-limits NOMAD's download traffic as a whole, so a box can hit 429s
 * it did nothing to cause. While a part waits on a retry the card should say openFDA is busy,
 * and a part that ran out of retries should fail with a sentence, not an HTTP
 * status code. Driven through a fake queue, so no Redis is needed. Run with
 * `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { test } from '@japa/runner'

import { DownloadService } from '../../app/services/download_service.js'
import { DownloadDrugDataJob } from '../../app/jobs/download_drug_data_job.js'

type State = 'waiting' | 'active' | 'delayed' | 'failed'
type FakeJob = { id: string; data: Record<string, unknown>; progress: number; failedReason?: string }

function fakeQueueService(drugJobs: Partial<Record<State, FakeJob[]>>) {
  return {
    getQueue: (name: string) => ({
      getJobs: async ([state]: string[]) =>
        name === DownloadDrugDataJob.queue ? (drugJobs as Record<string, FakeJob[]>)[state] ?? [] : [],
    }),
  } as any
}

const part = (failedReason?: string): FakeJob => ({
  id: '1321',
  data: { partIndex: 2, totalParts: 14, currentPartName: '/drug/label (part 2 of 14)' },
  progress: 0,
  failedReason,
})

const RATE_LIMITED = 'Request failed with status code 429'

test('drug download: a part retrying after a 429 says openFDA is busy', async () => {
  const service = new DownloadService(fakeQueueService({ delayed: [part(RATE_LIMITED)] }))
  const [card] = await service.listDownloadJobs('drug-data')
  assert.equal(card.status, 'delayed')
  assert.match(card.statusMessage ?? '', /openFDA is busy/)
  assert.doesNotMatch(card.failedReason ?? '', /429/)
})

test('drug download: a part that ran out of retries on a 429 fails in plain words', async () => {
  const service = new DownloadService(fakeQueueService({ failed: [part(RATE_LIMITED)] }))
  const [card] = await service.listDownloadJobs('drug-data')
  assert.equal(card.status, 'failed')
  assert.match(card.failedReason ?? '', /openFDA is limiting downloads/)
  assert.equal(card.statusMessage, undefined)
})

test('drug download: other failures and pacing waits are left alone', async () => {
  const paced = new DownloadService(fakeQueueService({ delayed: [part()] }))
  const [waiting] = await paced.listDownloadJobs('drug-data')
  assert.equal(waiting.statusMessage, undefined)

  const broken = new DownloadService(fakeQueueService({ failed: [part('ENOSPC: no space left on device')] }))
  const [failed] = await broken.listDownloadJobs('drug-data')
  assert.equal(failed.failedReason, 'ENOSPC: no space left on device')
})
