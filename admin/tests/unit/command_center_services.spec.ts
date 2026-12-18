import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { isCommandCenterServiceAvailable } from '../../app/utils/command_center_services.js'
import { SERVICE_NAMES } from '../../constants/service_names.js'

test('marks managed apps available only while running', () => {
  for (const service_name of [SERVICE_NAMES.STIRLING_PDF, 'nomad_custom_example']) {
    const app = { service_name, is_link_tile: false, status: 'running' }
    assert.equal(isCommandCenterServiceAvailable(app, false), true)
    assert.equal(isCommandCenterServiceAvailable({ ...app, status: 'exited' }, false), false)
  }
})

test('marks local apps unavailable without a running container even when a remote AI backend is configured', () => {
  const nonRunningStates = ['created', 'exited', 'dead', 'paused', 'restarting', 'removing', 'unknown', undefined]
  for (const status of nonRunningStates) {
    assert.equal(
      isCommandCenterServiceAvailable(
        { service_name: SERVICE_NAMES.STIRLING_PDF, is_link_tile: false, status },
        true
      ),
      false,
      status
    )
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
