import * as assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import axios from 'axios'

import { isRetryableDownloadError } from '../../app/utils/download_integrity.js'

test('retries a request that hits the axios timeout', async () => {
  // Never answers, so the request ends in axios's own timeout.
  const server = createServer(() => {})
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  try {
    const error = await axios
      .head(`http://127.0.0.1:${port}/file.zim`, { timeout: 100 })
      .then(() => assert.fail('the request should time out'), (e) => e)
    assert.match(error.message, /timeout of 100ms exceeded/)
    assert.equal(isRetryableDownloadError(error), true)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('retries connection failures and does not retry HTTP errors', () => {
  for (const code of ['ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT']) {
    assert.equal(isRetryableDownloadError({ code }), true)
  }
  assert.equal(isRetryableDownloadError({ code: 'ERR_BAD_REQUEST' }), false)
  assert.equal(isRetryableDownloadError({}), false)
})
