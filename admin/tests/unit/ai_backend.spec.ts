/**
 * #1766: one answer to "which backend serves AI, and does NOMAD own it".
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseAiBackend } from '../../app/utils/ai_backend.js'

const LOCAL = 'http://nomad_ollama:11434'

test('a configured remote server wins over the local container and is not managed', () => {
  assert.deepEqual(chooseAiBackend('http://gpu-box.lan:11434/', LOCAL), {
    baseUrl: 'http://gpu-box.lan:11434',
    managed: false,
  })
  // Ollama on this host but outside NOMAD is still a server NOMAD does not own
  assert.equal(chooseAiBackend(' http://host.docker.internal:11434 ', null)?.managed, false)
})

test('with no remote URL, the nomad_ollama container serves and is managed', () => {
  assert.deepEqual(chooseAiBackend(null, `${LOCAL}/`), { baseUrl: LOCAL, managed: true })
  assert.deepEqual(chooseAiBackend('   ', LOCAL), { baseUrl: LOCAL, managed: true })
  assert.deepEqual(chooseAiBackend(undefined, LOCAL), { baseUrl: LOCAL, managed: true })
})

test('nothing configured means no backend, not an unmanaged one', () => {
  assert.equal(chooseAiBackend(null, null), null)
  assert.equal(chooseAiBackend('', ''), null)
})
