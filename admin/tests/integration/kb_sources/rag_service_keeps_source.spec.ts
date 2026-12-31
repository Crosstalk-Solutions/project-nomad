/**
 * The real RagService embedding pipeline never removes the file it reads.
 *
 * Runs RagService.processAndEmbedFile itself (real file read, real text
 * extraction, real chunking entry point) with only the outside edges replaced:
 * the vector write, the ZIM reader, the database models and the logger.
 *
 *   npm run test:kb-sources
 */
import 'reflect-metadata'
import * as assert from 'node:assert/strict'
import { after, before, mock, test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireModuleMocks, sha256 } from './harness.js'

let RagService: any
let dir: string
const stored: { text: string; source: string }[] = []

function service() {
  const rag = new RagService({} as any, {} as any)
  // Stand in for Ollama + Qdrant: record what would have been stored.
  rag.embedAndStoreText = async (text: string, metadata: { source: string }) => {
    stored.push({ text, source: metadata.source })
    return { chunks: 1 }
  }
  rag._findStoredTextHashes = async () => new Set<string>()
  return rag
}

before(async () => {
  requireModuleMocks()
  const m = mock as any
  const quiet = () => {}
  m.module('@adonisjs/core/services/logger', {
    defaultExport: { info: quiet, warn: quiet, error: quiet, debug: quiet },
  })
  m.module('#models/kv_store', { defaultExport: {} })
  m.module('#models/kb_ingest_state', { defaultExport: {} })
  m.module('#models/kb_ratio_registry', { defaultExport: {} })
  m.module('#services/docker_service', { namedExports: { DockerService: class {} } })
  m.module('#services/ollama_service', { namedExports: { OllamaService: class {} } })
  m.module('#services/zim_extraction_service', {
    namedExports: {
      ZIMExtractionService: class {
        async extractZIMContent() {
          return {
            chunks: [
              {
                text: 'Synthetic article text about water purification.',
                documentId: 'doc-1',
                articleTitle: 'Water',
                articlePath: 'A/Water',
                archiveMetadata: { title: 'Synthetic archive' },
              },
            ],
            totalArticles: 1,
            articlesProcessed: 1,
          }
        }
      },
    },
  })
  ;({ RagService } = await import('../../../app/services/rag_service.js'))
  dir = await mkdtemp(join(tmpdir(), 'nomad-kb-rag-'))
})

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

test('a text document is embedded and left byte for byte as it was', async () => {
  const file = join(dir, 'field-note.txt')
  await writeFile(file, 'Synthetic field note. Boil water for one minute.\n')
  const original = await sha256(file)
  stored.length = 0

  const result = await service().processAndEmbedFile(file)

  assert.equal(result.success, true, result.message)
  assert.equal(stored.length, 1)
  assert.equal(stored[0].source, file)
  assert.equal(await sha256(file), original)
})

test('a final ZIM batch is embedded and the ZIM is left byte for byte as it was', async () => {
  const file = join(dir, 'library.zim')
  await writeFile(file, 'synthetic stand-in for a ZIM archive\n')
  const original = await sha256(file)
  stored.length = 0

  const result = await service().processAndEmbedFile(file, 0)

  assert.equal(result.success, true, result.message)
  assert.equal(result.hasMoreBatches, false)
  assert.equal(stored.length, 1)
  assert.equal(await sha256(file), original)
})

test('a caller that still passes the old delete flag cannot delete anything', async () => {
  const file = join(dir, 'legacy-caller.txt')
  await writeFile(file, 'Synthetic note from a caller written for the old signature.\n')
  const original = await sha256(file)

  // The second argument used to be `deleteAfterEmbedding`. It is now the batch
  // offset, which the text path does not use.
  const result = await service().processAndEmbedFile(file, true as unknown as number)

  assert.equal(result.success, true, result.message)
  assert.equal(await sha256(file), original)
})
