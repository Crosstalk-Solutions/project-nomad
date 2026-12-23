import * as assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

import { probeRemoteEndpoint } from '../../app/utils/remote_endpoint.js'

test('probes /v1/models without following redirects', async (t) => {
  const requested: string[] = []
  const server = createServer((req, res) => {
    requested.push(req.url!)
    if (req.url === '/redirecting/v1/models') res.writeHead(302, { location: '/internal' })
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  assert.equal((await probeRemoteEndpoint(`${base}/`, 5000)).ok, true)

  const redirected = await probeRemoteEndpoint(`${base}/redirecting`, 5000)
  assert.equal(redirected.ok, false)
  assert.equal(redirected.status, 302)
  assert.deepEqual(requested, ['/v1/models', '/redirecting/v1/models'])
})
