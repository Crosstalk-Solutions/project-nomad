/**
 * #1699: models on a remote AI server are not deleted or unloaded unless the user allows it.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  remoteDeleteRefusal,
  remoteHost,
  remoteModelsProtected,
} from '../../app/utils/remote_models.js'

test('a remote server is protected until managing its models is allowed', () => {
  const remote = { managed: false }
  assert.equal(remoteModelsProtected(remote, undefined), true)
  assert.equal(remoteModelsProtected(remote, false), true)
  assert.equal(remoteModelsProtected(remote, true), false)
  // NOMAD's own Ollama container, or no AI configured at all
  assert.equal(remoteModelsProtected({ managed: true }, undefined), false)
  assert.equal(remoteModelsProtected(null, undefined), false)
})

test('the refusal names the host and never the path, which can carry a token', () => {
  assert.equal(remoteHost('http://gpu-box.lan:11434/k/0123456789abcdef/'), 'gpu-box.lan:11434')
  assert.equal(remoteHost('not a url'), 'the remote server')
  const msg = remoteDeleteRefusal('qwen3:14b', 'http://user:secret@gpu-box.lan:11434/k/token/')
  assert.match(msg, /"qwen3:14b" is on the remote AI server \(gpu-box\.lan:11434\)/)
  assert.doesNotMatch(msg, /secret|token/)
  assert.match(msg, /Manage models on the remote server/)
})
