// Japa spec: utils/downloads needs a booted app. Run with `node ace test unit`.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { doResumableDownload } from '../../app/utils/downloads.js'

const BODY = Buffer.alloc(256 * 1024, 0)
for (let i = 0; i < BODY.length; i++) BODY[i] = i % 251

type Hit = { method: string; range?: string }

async function withServer(fn: (url: string, filepath: string, hits: Hit[]) => Promise<void>) {
  const hits: Hit[] = []
  const server: Server = createServer((req, res) => {
    hits.push({ method: req.method!, range: req.headers.range })
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...headers, 'Content-Length': BODY.length })
      return res.end()
    }
    const match = /^bytes=(\d+)-$/.exec(req.headers.range ?? '')
    if (match) {
      const start = Number(match[1])
      res.writeHead(206, {
        ...headers,
        'Content-Length': BODY.length - start,
        'Content-Range': `bytes ${start}-${BODY.length - 1}/${BODY.length}`,
      })
      return res.end(BODY.subarray(start))
    }
    res.writeHead(200, { ...headers, 'Content-Length': BODY.length })
    res.end(BODY)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const dir = await mkdtemp(join(tmpdir(), 'nomad-dl-'))
  try {
    await fn(`http://127.0.0.1:${port}/file.pmtiles`, join(dir, 'file.pmtiles'), hits)
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}

test('an interrupted download resumes from its partial file', async () => {
  await withServer(async (url, filepath, hits) => {
    const partial = 100_000
    await writeFile(filepath + '.tmp', BODY.subarray(0, partial))

    const calls: boolean[] = []
    await doResumableDownload({
      url,
      filepath,
      timeout: 5000,
      allowedMimeTypes: [],
      onComplete: (_url, _path, { alreadyComplete }) => {
        calls.push(alreadyComplete)
      },
    })

    const get = hits.find((h) => h.method === 'GET')
    assert.equal(get?.range, `bytes=${partial}-`)
    assert.deepEqual(await readFile(filepath), BODY)
    assert.deepEqual(calls, [false])
  })
})

test('forceNew discards the partial file and starts from byte 0', async () => {
  await withServer(async (url, filepath, hits) => {
    await writeFile(filepath + '.tmp', BODY.subarray(0, 100_000))

    await doResumableDownload({ url, filepath, timeout: 5000, allowedMimeTypes: [], forceNew: true })

    const get = hits.find((h) => h.method === 'GET')
    assert.equal(get?.range, undefined)
    assert.deepEqual(await readFile(filepath), BODY)
  })
})

test('a file already complete on disk is not downloaded again but still completes', async () => {
  await withServer(async (url, filepath, hits) => {
    await writeFile(filepath, BODY)

    const calls: boolean[] = []
    await doResumableDownload({
      url,
      filepath,
      timeout: 5000,
      allowedMimeTypes: [],
      onComplete: (_url, path, { alreadyComplete }) => {
        assert.equal(path, filepath)
        calls.push(alreadyComplete)
      },
    })

    assert.equal(hits.filter((h) => h.method === 'GET').length, 0)
    assert.deepEqual(calls, [true])
  })
})

test('a complete .tmp that was never renamed is finished as a new download', async () => {
  await withServer(async (url, filepath, hits) => {
    await writeFile(filepath + '.tmp', BODY)

    const calls: boolean[] = []
    await doResumableDownload({
      url,
      filepath,
      timeout: 5000,
      allowedMimeTypes: [],
      onComplete: (_url, _path, { alreadyComplete }) => {
        calls.push(alreadyComplete)
      },
    })

    assert.equal(hits.filter((h) => h.method === 'GET').length, 0)
    assert.equal((await stat(filepath)).size, BODY.length)
    await assert.rejects(stat(filepath + '.tmp'))
    assert.deepEqual(calls, [false])
  })
})
