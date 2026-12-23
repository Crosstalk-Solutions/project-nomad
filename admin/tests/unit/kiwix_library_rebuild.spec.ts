import * as assert from 'node:assert/strict'
import { test } from '@japa/runner'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { KiwixLibraryService } from '../../app/services/kiwix_library_service.js'

// rebuildFromDisk({ reuseUnchanged }) keeps a ZIM's library entry when its size
// in KiB still matches, so the rebuild after each download doesn't reopen every
// ZIM on disk (#1435). The fixture ZIM is junk with no ZIM magic: reopening it
// drops it from the library, so the book count shows whether it was reopened.
//
// A Japa spec: KiwixLibraryService imports the Adonis logger at module scope,
// so it needs a booted app. Run with `node ace test unit`.

const LIBRARY_XML =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<library version="20110515"><book id="a" path="/data/a.zim" title="A" size="2"></book></library>'

async function rebuildWith(zimBytes: number, reuseUnchanged: boolean) {
  const root = await mkdtemp(join(tmpdir(), 'nomad-kiwix-'))
  const zimDir = join(root, 'storage', 'zim')
  await mkdir(zimDir, { recursive: true })
  await writeFile(join(zimDir, 'a.zim'), Buffer.alloc(zimBytes))
  await writeFile(join(zimDir, 'kiwix-library.xml'), LIBRARY_XML)

  // The service resolves storage paths from process.cwd()
  const cwd = process.cwd()
  process.chdir(root)
  try {
    const service = new KiwixLibraryService()
    const rebuilt = await service.rebuildFromDisk({ reuseUnchanged })
    return { rebuilt, written: await service.getBookCount() }
  } finally {
    process.chdir(cwd)
    await rm(root, { recursive: true, force: true })
  }
}

test('keeps the existing entry when the ZIM size is unchanged', async () => {
  assert.deepEqual(await rebuildWith(2048, true), { rebuilt: 1, written: 1 })
})

test('reopens every ZIM without reuseUnchanged', async () => {
  assert.deepEqual(await rebuildWith(2048, false), { rebuilt: 0, written: 0 })
})

test('reopens a ZIM whose size changed', async () => {
  assert.deepEqual(await rebuildWith(3072, true), { rebuilt: 0, written: 0 })
})
