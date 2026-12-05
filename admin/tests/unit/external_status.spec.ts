/**
 * Status for services with no local container: a remote AI Assistant and link tiles.
 *
 * Without these probes both fall through to 'unknown', and the Supply Depot draws a
 * running remote AI server or a reachable link target as "Stopped".
 *
 * Pure functions only, no MySQL, Redis, Qdrant or Ollama needed:
 *   npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildExternalProbeTargets, isRemoteOllama } from '../../app/utils/external_status.js'
import { SERVICE_NAMES } from '../../constants/service_names.js'

const ollama = {
  service_name: SERVICE_NAMES.OLLAMA,
  installed: true,
  is_link_tile: false,
  custom_url: null,
}
const kiwix = { ...ollama, service_name: SERVICE_NAMES.KIWIX }
const link = {
  service_name: 'nomad_link_mesh',
  installed: true,
  is_link_tile: true,
  custom_url: 'http://10.0.0.5:5000/dashboard',
}

test('remote AI: probed only when a remote URL is set and no local container exists', () => {
  assert.equal(isRemoteOllama(SERVICE_NAMES.OLLAMA, [], 'http://10.0.0.5:8099'), true)
  assert.equal(isRemoteOllama(SERVICE_NAMES.OLLAMA, [], ''), false)
  assert.equal(isRemoteOllama(SERVICE_NAMES.OLLAMA, [], '   '), false)
  assert.equal(isRemoteOllama(SERVICE_NAMES.OLLAMA, [], null), false)
  // A local container wins: Docker state stays authoritative.
  assert.equal(
    isRemoteOllama(SERVICE_NAMES.OLLAMA, [SERVICE_NAMES.OLLAMA], 'http://10.0.0.5:8099'),
    false
  )
  assert.equal(isRemoteOllama(SERVICE_NAMES.KIWIX, [], 'http://10.0.0.5:8099'), false)
})

test('remote AI target tries native Ollama then OpenAI-compatible, 2xx only', () => {
  const [t] = buildExternalProbeTargets([ollama, kiwix], [SERVICE_NAMES.KIWIX], 'http://h:8099/ ')
  assert.equal(t.serviceName, SERVICE_NAMES.OLLAMA)
  assert.deepEqual(t.urls, ['http://h:8099/api/tags', 'http://h:8099/v1/models'])
  assert.equal(t.okStatus(200), true)
  assert.equal(t.okStatus(404), false)
  assert.equal(t.okStatus(502), false)
})

test('link tile target counts any HTTP answer as reachable', () => {
  const targets = buildExternalProbeTargets([link], [], null)
  assert.equal(targets.length, 1)
  assert.deepEqual(targets[0].urls, [link.custom_url])
  assert.equal(targets[0].okStatus(401), true)
  assert.equal(targets[0].okStatus(500), true)
})

test('containerised and not-installed services are never probed', () => {
  const targets = buildExternalProbeTargets(
    [kiwix, { ...link, installed: false }, { ...link, custom_url: null }],
    [SERVICE_NAMES.KIWIX],
    'http://h:8099'
  )
  assert.equal(targets.length, 0)
})
