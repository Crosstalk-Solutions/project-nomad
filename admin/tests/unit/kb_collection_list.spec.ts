/**
 * getKnowledgeCollections() builds the AI Assistant's "Search in" list from a
 * Qdrant facet on `collection`. Qdrant can keep facet entries with a zero
 * count once every point has moved to another collection (#1842).
 *
 * A Japa spec: RagService imports the Adonis logger at module scope. Qdrant is
 * faked, so no services are needed. Run with `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { test } from '@japa/runner'

import { RagService } from '../../app/services/rag_service.js'
import { KB_EVAL_COLLECTION } from '../../constants/kb_collections.js'

function serviceWithFacetHits(hits: { value: unknown; count: number }[]) {
  const service = new RagService({} as any, {} as any)
  const internals = service as any
  internals.qdrant = { facet: async () => ({ hits }) }
  internals.ensuredCollections.add(RagService.CONTENT_COLLECTION_NAME)
  return service
}

test('knowledge collections: skips collections with no points left', async () => {
  const service = serviceWithFacetHits([
    { value: 'recipes', count: 12 },
    { value: 'old-notes', count: 0 },
    { value: 'diy', count: 3 },
  ])

  assert.deepEqual(await service.getKnowledgeCollections(), ['diy', 'recipes'])
})

test('knowledge collections: still hides the eval collection', async () => {
  const service = serviceWithFacetHits([
    { value: KB_EVAL_COLLECTION, count: 40 },
    { value: 'health', count: 2 },
  ])

  assert.deepEqual(await service.getKnowledgeCollections(), ['health'])
})
