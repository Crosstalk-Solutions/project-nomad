import * as assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  classifyJobFile,
  isInDurableRoot,
  releaseJobFiles,
} from '../../app/utils/kb_source_ownership.js'

let root: string
let uploads: string
let zims: string
let docs: string
let scratch: string
let roots: string[]

async function put(dir: string, name: string): Promise<string> {
  const path = join(dir, name)
  await writeFile(path, 'synthetic document\n')
  return path
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'nomad-kb-own-'))
  uploads = join(root, 'storage', 'kb_uploads')
  zims = join(root, 'storage', 'zim')
  docs = join(root, 'docs')
  scratch = join(root, 'scratch')
  for (const dir of [uploads, zims, docs, scratch]) await mkdir(dir, { recursive: true })
  roots = [uploads, zims, docs, join(root, 'README.md')]
})

after(async () => {
  await rm(root, { recursive: true, force: true })
})

test('a path is in a durable root only when it is really inside it', () => {
  assert.equal(isInDurableRoot(join(uploads, 'a.txt'), roots), true)
  assert.equal(isInDurableRoot(join(uploads, 'sub', 'a.txt'), roots), true)
  assert.equal(isInDurableRoot(join(zims, 'wiki.zim'), roots), true)
  assert.equal(isInDurableRoot(join(root, 'README.md'), roots), true)
  // A sibling whose name merely starts with the uploads folder name.
  assert.equal(isInDurableRoot(join(root, 'storage', 'kb_uploads_archive', 'a.txt'), roots), false)
  assert.equal(isInDurableRoot(join(scratch, 'a.txt'), roots), false)
})

test('dot-dot segments are resolved before the check', () => {
  assert.equal(isInDurableRoot(join(scratch, '..', 'storage', 'kb_uploads', 'a.txt'), roots), true)
  assert.equal(isInDurableRoot(join(uploads, '..', '..', 'scratch', 'a.txt'), roots), false)
})

test('uploads, ZIMs and docs are durable even when the job asks for deletion', async () => {
  for (const dir of [uploads, zims, docs]) {
    const path = await put(dir, 'owned-by-the-user.txt')
    assert.equal(
      await classifyJobFile({ filePath: path, isFinalBatch: true }, roots),
      'durable_source'
    )
  }
})

test('a file outside the durable roots is temporary only when the job asks for deletion', async () => {
  const path = await put(scratch, 'extract.txt')
  assert.equal(
    await classifyJobFile({ filePath: path, isFinalBatch: true }, roots),
    'job_temporary'
  )
  assert.equal(
    await classifyJobFile({ filePath: path, isFinalBatch: false }, roots),
    'durable_source'
  )
  assert.equal(await classifyJobFile({ filePath: path }, roots), 'durable_source')
  // Only the boolean counts. A truthy string from stale or hand-written job data does not.
  assert.equal(
    await classifyJobFile({ filePath: path, isFinalBatch: 'true' as unknown as boolean }, roots),
    'durable_source'
  )
})

test('a job without a file path owns nothing', async () => {
  assert.equal(await classifyJobFile({ isFinalBatch: true }, roots), 'durable_source')
})

test('an alias that leads into the uploads folder is still durable', async () => {
  const real = await put(uploads, 'reached-through-a-link.txt')
  const alias = join(root, 'alias')
  // A junction needs no special rights on Windows and is a plain symlink elsewhere.
  await symlink(uploads, alias, 'junction')
  const viaAlias = join(alias, 'reached-through-a-link.txt')

  assert.equal(isInDurableRoot(viaAlias, roots), false, 'the written path looks like it is outside')
  assert.equal(
    await classifyJobFile({ filePath: viaAlias, isFinalBatch: true }, roots),
    'durable_source'
  )

  const result = await releaseJobFiles([{ filePath: viaAlias, isFinalBatch: true }], roots)
  assert.equal(result.filesDeleted, 0)
  assert.equal(existsSync(real), true)
})

test('discarding jobs keeps every durable source and removes only temporaries', async () => {
  const upload = await put(uploads, 'report.pdf')
  const zim = await put(zims, 'library.zim')
  const doc = await put(docs, 'guide.md')
  const unflagged = await put(scratch, 'unflagged.txt')
  const temporary = await put(scratch, 'temporary.txt')

  const result = await releaseJobFiles(
    [
      { filePath: upload },
      { filePath: upload, isFinalBatch: true },
      { filePath: zim },
      { filePath: doc },
      { filePath: unflagged },
      { filePath: temporary, isFinalBatch: true },
      {},
    ],
    roots
  )

  assert.equal(result.filesDeleted, 1)
  assert.deepEqual(result.keptSources.sort(), [upload, zim, doc, unflagged].sort())
  for (const path of [upload, zim, doc, unflagged]) assert.equal(existsSync(path), true, path)
  assert.equal(existsSync(temporary), false)
})

test('a temporary that is already gone is not counted and does not throw', async () => {
  const result = await releaseJobFiles(
    [{ filePath: join(scratch, 'never-existed.txt'), isFinalBatch: true }],
    roots
  )
  assert.deepEqual(result, { filesDeleted: 0, keptSources: [] })
})

test('a file whose ownership cannot be checked is kept', async () => {
  const path = await put(scratch, 'unknown.txt')
  // A NUL byte makes realpath fail with something other than "not found".
  const unreadable = path + '\0'
  assert.equal(
    await classifyJobFile({ filePath: unreadable, isFinalBatch: true }, roots),
    'durable_source'
  )
})

test('a root that cannot be checked keeps the file', async () => {
  const path = await put(scratch, 'beside-a-bad-root.txt')
  assert.equal(
    await classifyJobFile({ filePath: path, isFinalBatch: true }, [uploads, 'bad\0root']),
    'durable_source'
  )
  // A root that simply does not exist yet (fresh install) is not a reason to keep a temporary.
  assert.equal(
    await classifyJobFile({ filePath: path, isFinalBatch: true }, [join(root, 'not-created-yet')]),
    'job_temporary'
  )
})
