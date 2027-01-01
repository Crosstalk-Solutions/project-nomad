import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  decideNomadDocsDiscovery,
  type NomadDocsDiscoveryInput,
} from '../../app/utils/nomad_docs_discovery.js'

function input(overrides: Partial<NomadDocsDiscoveryInput> = {}): NomadDocsDiscoveryInput {
  return { alreadyQueued: false, force: false, qdrantInstalled: true, ...overrides }
}

test('first discovery with Qdrant installed → dispatch', () => {
  assert.equal(decideNomadDocsDiscovery(input()), 'dispatch')
})

test('Qdrant not installed yet → defer, so the docs are not queued to fail', () => {
  assert.equal(decideNomadDocsDiscovery(input({ qdrantInstalled: false })), 'defer_until_qdrant')
})

test('already queued and not forced → skip', () => {
  assert.equal(decideNomadDocsDiscovery(input({ alreadyQueued: true })), 'skip_already_queued')
})

test('already queued stays a skip even while Qdrant is missing', () => {
  assert.equal(
    decideNomadDocsDiscovery(input({ alreadyQueued: true, qdrantInstalled: false })),
    'skip_already_queued'
  )
})

test('forced with Qdrant installed → dispatch again', () => {
  assert.equal(decideNomadDocsDiscovery(input({ alreadyQueued: true, force: true })), 'dispatch')
})

test('forced without Qdrant → still defer', () => {
  assert.equal(
    decideNomadDocsDiscovery(input({ alreadyQueued: true, force: true, qdrantInstalled: false })),
    'defer_until_qdrant'
  )
  assert.equal(
    decideNomadDocsDiscovery(input({ force: true, qdrantInstalled: false })),
    'defer_until_qdrant'
  )
})
