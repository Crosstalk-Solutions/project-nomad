import * as assert from 'node:assert/strict'
import { test } from '@japa/runner'

import { CollectionManifestService } from '../../app/services/collection_manifest_service.js'

// The update check and the content auto-updater look installed resources up
// upstream by resource_id. A row still keyed by a renamed resource's former id
// (fas-military-medicine_en) matches nothing in the Kiwix catalog, so the
// update never shows. syncRenamedResources() runs before both lookups; these
// tests pin its fallback behaviour without touching the network or the DB.
//
// A Japa spec: CollectionManifestService imports the Adonis logger at module
// scope, so it needs a booted app. Run with `node ace test unit`.

const SPEC = { spec_version: 'test', categories: [] }

function stubbed(opts: {
  fetchResult?: boolean
  fetchThrows?: boolean
  cached?: unknown
}) {
  const svc = new CollectionManifestService()
  const calls = { fetch: 0, migrate: [] as unknown[] }
  ;(svc as any).fetchAndCacheSpec = async (type: string) => {
    assert.equal(type, 'zim_categories')
    calls.fetch++
    if (opts.fetchThrows) throw new Error('boom')
    return opts.fetchResult ?? false
  }
  ;(svc as any).getCachedSpec = async () => opts.cached ?? null
  ;(svc as any).migrateRenamedResources = async (spec: unknown) => {
    calls.migrate.push(spec)
    return 0
  }
  return { svc, calls }
}

test('refreshes the categories spec before anything else', async () => {
  const { svc, calls } = stubbed({ fetchResult: true, cached: SPEC })
  await svc.syncRenamedResources()
  assert.equal(calls.fetch, 1)
  // A successful, changed fetch already re-keyed inside fetchAndCacheSpec.
  assert.equal(calls.migrate.length, 0)
})

test('falls back to the cached spec when the fetch fails or is unchanged', async () => {
  const { svc, calls } = stubbed({ fetchResult: false, cached: SPEC })
  await svc.syncRenamedResources()
  assert.equal(calls.fetch, 1)
  assert.deepEqual(calls.migrate, [SPEC])
})

test('does nothing more when there is no cached spec', async () => {
  const { svc, calls } = stubbed({ fetchResult: false, cached: null })
  await svc.syncRenamedResources()
  assert.equal(calls.migrate.length, 0)
})

test('never throws, so a failure cannot block the update check', async () => {
  const { svc } = stubbed({ fetchThrows: true })
  await assert.doesNotReject(() => svc.syncRenamedResources())
})
