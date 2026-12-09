import assert from 'node:assert/strict'
import { test } from 'node:test'
import axios from 'axios'

import { serializeError } from '../../app/utils/log_serializers.js'

test('serializeError drops request config and body from axios errors', async () => {
  // Port 9 (discard) is closed on localhost, so the request fails fast.
  const err = await axios
    .post('http://127.0.0.1:9/subscribe', { email: 'secret@example.com' }, { timeout: 1000 })
    .catch((e) => e)
  assert.ok(axios.isAxiosError(err))

  const out = serializeError(err)
  const json = JSON.stringify(out)
  assert.ok(!json.includes('secret@example.com'))
  assert.equal(out.config, undefined)
  assert.equal(out.request, undefined)
  assert.equal(out.method, 'post')
  assert.equal(out.url, 'http://127.0.0.1:9/subscribe')
  assert.equal(out.code, 'ECONNREFUSED')
  assert.ok(typeof out.stack === 'string')
})

test('serializeError leaves other errors as pino serializes them', () => {
  const err = Object.assign(new Error('boom'), { code: 'E_X' })
  const out = serializeError(err)
  assert.equal(out.type, 'Error')
  assert.equal(out.message, 'boom')
  assert.equal(out.code, 'E_X')
  assert.equal(out.url, undefined)
})
