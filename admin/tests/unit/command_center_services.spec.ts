import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { isCommandCenterServiceAvailable } from '../../app/utils/command_center_services.js'
import { SERVICE_NAMES } from '../../constants/service_names.js'

test('distinguishes running and exited managed apps', () => {
  for (const service_name of [SERVICE_NAMES.STIRLING_PDF, 'nomad_custom_example']) {
    const app = { service_name, is_link_tile: false, status: 'running' }
    assert.equal(isCommandCenterServiceAvailable(app, false), true)
    assert.equal(isCommandCenterServiceAvailable({ ...app, status: 'exited' }, false), false)
  }
})

test('marks local apps unavailable only for explicit stopped states', () => {
  const app = { service_name: SERVICE_NAMES.STIRLING_PDF, is_link_tile: false }
  for (const status of ['exited', 'created', 'dead', 'paused']) {
    assert.equal(isCommandCenterServiceAvailable({ ...app, status }, true), false, status)
  }
  for (const status of ['unknown', undefined, 'restarting', 'removing']) {
    assert.equal(isCommandCenterServiceAvailable({ ...app, status }, true), true, status)
  }
})

test('keeps user-added link tiles available without a Docker container', () => {
  const link = { service_name: 'example-link', is_link_tile: true, status: 'unknown' }
  assert.equal(isCommandCenterServiceAvailable(link, false), true)
})

test('keeps the AI Assistant tile available when the configured backend is remote', () => {
  const ollama = { service_name: SERVICE_NAMES.OLLAMA, is_link_tile: false }
  assert.equal(isCommandCenterServiceAvailable({ ...ollama, status: 'running' }, false), true)
  assert.equal(isCommandCenterServiceAvailable({ ...ollama, status: 'exited' }, false), false)
  assert.equal(isCommandCenterServiceAvailable({ ...ollama, status: 'exited' }, true), true)
  assert.equal(isCommandCenterServiceAvailable({ ...ollama, status: 'unknown' }, true), true)
})
