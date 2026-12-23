/**
 * The knowledge base memory model and compact storage settings. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COMPACT_PATCH,
  FULL_PATCH,
  isCompactCollection,
  kbStorageVerdict,
  memoryBudget,
  ramBytesPerChunk,
  usableMemory,
} from '../../app/utils/kb_memory.js'
import { evaluateGuardrail } from '../../inertia/lib/kb_guardrail.js'

const GB = 1024 ** 3

test('one chunk costs ~3.2 KB of memory at full precision and ~0.9 KB compact', () => {
  assert.equal(ramBytesPerChunk(768, false), 768 * 4 + 147)
  assert.equal(ramBytesPerChunk(768, true), 768 + 4 + 147)
  assert.ok(ramBytesPerChunk(768, false) / ramBytesPerChunk(768, true) > 3.4)
})

test('the install that timed out: 18.3 M chunks on a 30 GB machine needs compact storage, and fits in it', () => {
  const v = kbStorageVerdict({
    chunks: 18_312_509,
    dimensions: 768,
    compact: false,
    totalMemoryBytes: 31_671_244 * 1024,
  })
  assert.equal(v.level, 'use_compact')
  assert.ok(v.fullBytes > 50 * GB, `full ${v.fullBytes / GB}`)
  assert.ok(
    v.compactBytes < v.budgetBytes,
    `compact ${v.compactBytes / GB} budget ${v.budgetBytes / GB}`
  )
  assert.match(v.message, /Compact storage needs about 15\.\d GB/)
  // once compact, the same library is fine
  assert.equal(
    kbStorageVerdict({ ...v, dimensions: 768, totalMemoryBytes: 31_671_244 * 1024, compact: true })
      .level,
    'ok'
  )
})

test('a small library is fine either way; a huge one is too large even compact', () => {
  assert.equal(
    kbStorageVerdict({ chunks: 50_000, dimensions: 768, compact: false, totalMemoryBytes: 8 * GB })
      .level,
    'ok'
  )
  const huge = kbStorageVerdict({
    chunks: 18_000_000,
    dimensions: 768,
    compact: true,
    totalMemoryBytes: 8 * GB,
  })
  assert.equal(huge.level, 'too_large')
  assert.match(huge.message, /even in compact storage/)
  assert.equal(memoryBudget(10 * GB), Math.floor(6 * GB))
})

test('compact is recognised from Qdrant collection configs, unnamed and named', () => {
  assert.equal(
    isCompactCollection({
      params: { vectors: { size: 768, distance: 'Cosine', on_disk: true } },
      quantization_config: { scalar: { type: 'int8', quantile: 0.99, always_ram: true } },
    }),
    true
  )
  assert.equal(
    isCompactCollection({ params: { vectors: { size: 768, distance: 'Cosine' } } }),
    false
  )
  assert.equal(
    isCompactCollection({
      params: { vectors: { size: 768, on_disk: false } },
      quantization_config: { scalar: { type: 'int8' } },
    }),
    false,
    'int8 with vectors still held in memory saves nothing'
  )
  assert.deepEqual(COMPACT_PATCH.vectors, { '': { on_disk: true } })
  assert.equal(FULL_PATCH.quantization_config, 'Disabled')
})

test('a container memory limit wins over the host total; "max" means none', () => {
  assert.equal(usableMemory(32 * GB, String(8 * GB)), 8 * GB)
  assert.equal(usableMemory(32 * GB, 'max\n'), 32 * GB)
  assert.equal(usableMemory(32 * GB, '9223372036854771712'), 32 * GB)
  assert.equal(usableMemory(32 * GB, null), 32 * GB)
})

test('the indexing guardrail trips on memory alone, and not when memory is fine', () => {
  const small = { estimateBytes: 1 * GB, freeBytes: 500 * GB }
  assert.equal(evaluateGuardrail({ ...small, memory: null }).trips, false)
  const fine = evaluateGuardrail({
    ...small,
    memory: { level: 'ok', neededBytes: 1, compactBytes: 1, budgetBytes: 2, compact: false },
  })
  assert.equal(fine.trips, false)
  const tight = evaluateGuardrail({
    ...small,
    memory: {
      level: 'use_compact',
      neededBytes: 20 * GB,
      compactBytes: 6 * GB,
      budgetBytes: 9 * GB,
      compact: false,
    },
  })
  assert.equal(tight.trips, true)
  assert.deepEqual(
    tight.reasons.map((r) => r.kind),
    ['over_memory']
  )
})
