/**
 * Runs in the plain unit run (and CI): no flags, no services.
 *
 * Covers the pure cancel and reporting rules, and guards the source so the
 * embedding path cannot quietly grow a file deletion or a queue wipe again.
 * The behaviour itself is exercised on the real job class in
 * tests/integration/kb_sources (`npm run test:kb-sources`).
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  attemptWasCancelled,
  keptDocumentsNote,
  parseCancelRequestedAt,
  stillRunningNote,
} from '../../app/utils/kb_job_outcome.js'

test('an attempt that started at or before the cancel was cancelled', () => {
  assert.equal(attemptWasCancelled(2000, 1000), true)
  assert.equal(attemptWasCancelled(2000, 2000), true)
})

test('an attempt that started after the cancel is new work', () => {
  assert.equal(attemptWasCancelled(2000, 2001), false)
})

test('no recorded cancel means nothing was cancelled', () => {
  assert.equal(attemptWasCancelled(null, 1000), false)
})

test('the cancel marker is read strictly', () => {
  assert.equal(parseCancelRequestedAt('1735689600000'), 1735689600000)
  assert.equal(parseCancelRequestedAt(1735689600000), 1735689600000)
  for (const bad of [null, undefined, '', 'abc', '0', '-5', 'NaN', {}, []]) {
    assert.equal(parseCancelRequestedAt(bad), null, `rejects ${JSON.stringify(bad)}`)
  }
})

test('the note only says "listed" for documents that were recorded', () => {
  assert.equal(keptDocumentsNote({ filesKept: 0, filesUnlisted: 0 }), '')
  assert.equal(
    keptDocumentsNote({ filesKept: 1, filesUnlisted: 0 }),
    ' The document was kept and is listed under Stored Files.'
  )
  assert.equal(
    keptDocumentsNote({ filesKept: 3, filesUnlisted: 0 }),
    ' The 3 documents were kept and are listed under Stored Files.'
  )

  const unlistedOnly = keptDocumentsNote({ filesKept: 0, filesUnlisted: 2 })
  assert.match(unlistedOnly, /2 documents were kept on disk but could not be added to Stored Files/)
  assert.doesNotMatch(unlistedOnly, /are listed|is listed/)

  const mixed = keptDocumentsNote({ filesKept: 1, filesUnlisted: 1 })
  assert.match(mixed, /The document was kept and is listed/)
  assert.match(mixed, /1 document was kept on disk but could not be added/)
})

test('the running note says the work finishes rather than claiming it stopped', () => {
  assert.equal(stillRunningNote(0), '')
  assert.match(stillRunningNote(1), /1 job was already running and was left in place\. It finishes/)
  assert.match(
    stillRunningNote(4),
    /4 jobs were already running and were left in place\. Each finishes/
  )
  // A job left over from a restart is not running at all: say how it clears.
  for (const n of [1, 4]) assert.match(stillRunningNote(n), /after a restart.*about 30 minutes/)
})

// ---- source guards -----------------------------------------------------------

async function code(relativePath: string): Promise<string> {
  const path = fileURLToPath(new URL(`../../${relativePath}`, import.meta.url))
  const raw = await readFile(path, 'utf8')
  const source = raw.replace(/\r\n/g, '\n')
  // Drop comments so the guards read code, not the explanations around it.
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const REMOVES_A_FILE = /\b(unlink|unlinkSync|rmSync|rm|deleteFileIfExists)\s*\(/

test('the embedding job contains no file deletion and no queue wipe', async () => {
  const job = await code('app/jobs/embed_file_job.ts')
  assert.doesNotMatch(job, REMOVES_A_FILE)
  assert.doesNotMatch(job, /\bobliterate\s*\(/)
  assert.doesNotMatch(job, /\bdrain\s*\(/)
  // The legacy flag may be declared for old payloads, but nothing reads or sets it.
  assert.equal((job.match(/isFinalBatch/g) ?? []).length, 1)
})

test('the embedding service deletes a file in exactly one place: explicit deletion', async () => {
  const service = await code('app/services/rag_service.ts')
  assert.doesNotMatch(service, /deleteAfterEmbedding/)

  const calls = [...service.matchAll(/\bdeleteFileIfExists\s*\(/g)]
  assert.equal(calls.length, 1)
  const start = service.indexOf('public async deleteFileBySource(')
  const end = service.indexOf('\n  }\n', start)
  assert.ok(start > 0 && end > start)
  assert.ok(
    calls[0].index! > start && calls[0].index! < end,
    'the one call is inside deleteFileBySource'
  )

  for (const name of ['processAndEmbedFile', 'processZIMFile', 'embedExtractedText']) {
    const from = service.indexOf(`async ${name}(`)
    assert.ok(from > 0, `${name} exists`)
    const body = service.slice(from, service.indexOf('\n  }\n', from))
    assert.doesNotMatch(body, REMOVES_A_FILE, `${name} removes nothing`)
  }
})
