/**
 * #1714: status for services with no local container, a remote AI Assistant and link tiles.
 *
 * Without these probes both fall through to 'unknown', and the Supply Depot draws a running remote
 * AI server or a reachable link target as "Stopped".
 *
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { externalProbeTarget } from '../../app/utils/external_status.js'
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
const remote = { baseUrl: 'http://h:8099', managed: false, kind: 'remote' as const }
const own = { baseUrl: 'http://nomad_ollama:11434', managed: true, kind: 'local' as const }

test('remote AI is probed on native Ollama then OpenAI-compatible paths, 2xx only', () => {
  const t = externalProbeTarget(ollama, remote)
  assert.ok(t)
  assert.deepEqual(t.urls, ['http://h:8099/api/tags', 'http://h:8099/v1/models'])
  assert.equal(t.okStatus(200), true)
  assert.equal(t.okStatus(404), false)
  assert.equal(t.okStatus(502), false)
})

test("NOMAD's own AI container is left to Docker", () => {
  assert.equal(externalProbeTarget(ollama, own), null)
  // Standing in for an unreachable remote (#1645), it is still NOMAD's own container.
  assert.equal(externalProbeTarget(ollama, { ...own, kind: 'fallback' }), null)
  assert.equal(externalProbeTarget(ollama, null), null)
  // The remote decides the AI row only, never another app's.
  assert.equal(externalProbeTarget(kiwix, remote), null)
})

test('a link tile counts any HTTP answer as reachable and follows no redirects', () => {
  const t = externalProbeTarget(link, null)
  assert.ok(t)
  assert.deepEqual(t.urls, [link.custom_url])
  assert.equal(t.okStatus(401), true)
  assert.equal(t.okStatus(500), true)
  assert.equal(t.maxRedirects, 0)
})

test('uninstalled rows and link tiles without a URL are never probed', () => {
  assert.equal(externalProbeTarget({ ...ollama, installed: false }, remote), null)
  assert.equal(externalProbeTarget({ ...link, installed: false }, null), null)
  assert.equal(externalProbeTarget({ ...link, custom_url: null }, null), null)
})
