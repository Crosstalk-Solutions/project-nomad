/**
 * #1766: one answer to "which backend serves AI, and does NOMAD own it".
 * #1645: the nomad_ollama container standing in for a remote server that is unreachable.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  OutageLog,
  ReachabilityCache,
  chooseAiBackend,
  fallbackNoticeMessage,
  holdsEmbeddingModel,
  isConnectionError,
  normalizeBaseUrl,
  pickFallbackModel,
} from '../../app/utils/ai_backend.js'

const REMOTE = 'http://tower.lan:11434'
const LOCAL = 'http://nomad_ollama:11434'

test('a configured remote server wins over the local container and is not managed', () => {
  assert.deepEqual(chooseAiBackend('http://gpu-box.lan:11434/', LOCAL), {
    baseUrl: 'http://gpu-box.lan:11434',
    managed: false,
    kind: 'remote',
  })
  // Ollama on this host but outside NOMAD is still a server NOMAD does not own
  assert.equal(chooseAiBackend(' http://host.docker.internal:11434 ', null)?.managed, false)
})

test('with no remote URL, the nomad_ollama container serves and is managed', () => {
  const local = { baseUrl: LOCAL, managed: true, kind: 'local' }
  assert.deepEqual(chooseAiBackend(null, `${LOCAL}/`), local)
  assert.deepEqual(chooseAiBackend('   ', LOCAL), local)
  assert.deepEqual(chooseAiBackend(undefined, LOCAL), local)
  // Standing in means nothing without a remote to stand in for.
  assert.deepEqual(chooseAiBackend(null, LOCAL, true), local)
})

test('nothing configured means no backend, not an unmanaged one', () => {
  assert.equal(chooseAiBackend(null, null), null)
  assert.equal(chooseAiBackend('', ''), null)
  assert.equal(chooseAiBackend(null, null, true), null)
})

test('normalizeBaseUrl trims whitespace and trailing slashes, and rejects blanks', () => {
  assert.equal(normalizeBaseUrl(' http://a:1/ '), 'http://a:1')
  assert.equal(normalizeBaseUrl('http://a:1///'), 'http://a:1')
  assert.equal(normalizeBaseUrl(''), null)
  assert.equal(normalizeBaseUrl('   '), null)
  assert.equal(normalizeBaseUrl(null), null)
  assert.equal(normalizeBaseUrl(undefined), null)
})

test('while standing in, the local container is the backend and is managed', () => {
  // managed: true is what makes every call site treat a fallback as the local backend it is:
  // status, updates, the delete guard and the context window need no fallback case of their own.
  assert.deepEqual(chooseAiBackend(`${REMOTE}/`, `${LOCAL}/`, true), {
    baseUrl: LOCAL,
    managed: true,
    kind: 'fallback',
  })
})

test('with nothing local to stand in, the remote is still the backend', () => {
  // The error the user then sees names the server they configured.
  assert.deepEqual(chooseAiBackend(REMOTE, null, true), {
    baseUrl: REMOTE,
    managed: false,
    kind: 'remote',
  })
})

test('the remote is used again as soon as nothing stands in: no state to reset', () => {
  assert.equal(chooseAiBackend(REMOTE, LOCAL, true)?.kind, 'fallback')
  assert.equal(chooseAiBackend(REMOTE, LOCAL, false)?.kind, 'remote')
  assert.equal(chooseAiBackend(REMOTE, LOCAL)?.kind, 'remote')
})

test('fallback keeps the requested model when this machine has it too', () => {
  assert.deepEqual(
    pickFallbackModel({
      requested: 'qwen3:8b',
      localModels: ['qwen3:8b', 'phi4:14b'],
      standIn: 'phi4:14b',
    }),
    { model: 'qwen3:8b', substituted: false }
  )
})

test('fallback swaps in the stand-in when the requested model is remote-only', () => {
  assert.deepEqual(
    pickFallbackModel({
      requested: 'qwen3.8:27b',
      localModels: ['phi4:14b', 'nomic-embed-text:v1.5'],
      standIn: ' phi4:14b ',
    }),
    { model: 'phi4:14b', substituted: true }
  )
})

test('fallback never swaps to a stand-in that is not installed locally', () => {
  // No stand-in configured, or one that was since deleted: pass the request
  // through so the backend reports the missing model instead of NOMAD guessing.
  for (const standIn of [null, undefined, '', 'gone:1b']) {
    assert.deepEqual(
      pickFallbackModel({ requested: 'qwen3.8:27b', localModels: ['phi4:14b'], standIn }),
      { model: 'qwen3.8:27b', substituted: false }
    )
  }
})

test('reachability is cached for the TTL and re-probed after it', async () => {
  let now = 1_000
  let probes = 0
  let up = false
  const cache = new ReachabilityCache(15_000, () => now)
  const probe = async () => {
    probes++
    return up
  }

  assert.equal(await cache.check(REMOTE, probe), false)
  assert.equal(await cache.check(REMOTE, probe), false)
  assert.equal(probes, 1, 'a dead remote costs one probe per TTL, not one per request')

  // The remote comes back, but the verdict is still fresh.
  up = true
  now += 14_999
  assert.equal(await cache.check(REMOTE, probe), false)
  assert.equal(probes, 1)

  // TTL elapsed: the next request notices by itself.
  now += 1
  assert.equal(await cache.check(REMOTE, probe), true)
  assert.equal(probes, 2)
})

test('a probe that throws counts as unreachable', async () => {
  const cache = new ReachabilityCache()
  assert.equal(
    await cache.check(REMOTE, async () => {
      throw new Error('boom')
    }),
    false
  )
  assert.equal(cache.peek(REMOTE), false)
})

test('concurrent checks share one probe', async () => {
  let probes = 0
  let release: (value: boolean) => void = () => {}
  const cache = new ReachabilityCache()
  const probe = () =>
    new Promise<boolean>((resolve) => {
      probes++
      release = resolve
    })

  const a = cache.check(REMOTE, probe)
  const b = cache.check(REMOTE, probe)
  release(true)
  assert.deepEqual(await Promise.all([a, b]), [true, true])
  assert.equal(probes, 1)
})

test('a verdict for one URL is never reused for another', async () => {
  const cache = new ReachabilityCache()
  cache.set(REMOTE, false)
  assert.equal(cache.peek('http://other:11434'), undefined)
  assert.equal(await cache.check('http://other:11434', async () => true), true)
  // Only one entry is kept: the newer URL replaced the older verdict.
  assert.equal(cache.peek(REMOTE), undefined)
})

test('set() overrides a fresh verdict, and clear() forgets it', () => {
  const cache = new ReachabilityCache()
  cache.set(REMOTE, true)
  cache.set(REMOTE, false)
  assert.equal(cache.peek(REMOTE), false)
  cache.clear()
  assert.equal(cache.peek(REMOTE), undefined)
})

test('isConnectionError recognises socket-level failures, including wrapped ones', () => {
  assert.equal(isConnectionError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), true)
  assert.equal(isConnectionError(Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })), true)
  // fetch/undici: TypeError('fetch failed') with the socket error as its cause.
  const fetchFailed = new TypeError('fetch failed')
  ;(fetchFailed as any).cause = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
  assert.equal(isConnectionError(fetchFailed), true)
  assert.equal(isConnectionError(new TypeError('fetch failed')), true)
  // SDK wrappers.
  const sdk = new Error('Connection error.')
  sdk.name = 'APIConnectionError'
  assert.equal(isConnectionError(sdk), true)
  const wrapped = new Error('outer')
  ;(wrapped as any).cause = fetchFailed
  assert.equal(isConnectionError(wrapped), true)
  // axios with no response.
  assert.equal(isConnectionError({ isAxiosError: true, response: undefined }), true)
})

test('isConnectionError ignores errors a live server sent back', () => {
  assert.equal(isConnectionError({ isAxiosError: true, response: { status: 404 } }), false)
  assert.equal(
    isConnectionError(Object.assign(new Error('model not found'), { status: 404 })),
    false
  )
  assert.equal(isConnectionError(new Error('anything else')), false)
  assert.equal(isConnectionError(new TypeError('x is not a function')), false)
  assert.equal(isConnectionError(undefined), false)
  assert.equal(isConnectionError(null), false)
})

test('the fallback notice names both models only when a swap happened', () => {
  const swapped = fallbackNoticeMessage({
    requestedModel: 'qwen3.8:27b',
    answeredBy: 'phi4:14b',
    substituted: true,
  })
  assert.match(swapped, /phi4:14b/)
  assert.match(swapped, /qwen3\.8:27b/)

  const same = fallbackNoticeMessage({
    requestedModel: 'phi4:14b',
    answeredBy: 'phi4:14b',
    substituted: false,
  })
  assert.match(same, /phi4:14b/)
  assert.doesNotMatch(same, /instead of/)
  assert.doesNotMatch(same, /Knowledge Base/)
})

test('the fallback notice says when the Knowledge Base could not be searched', () => {
  const notice = fallbackNoticeMessage({
    requestedModel: 'qwen3.8:27b',
    answeredBy: 'phi4:14b',
    substituted: true,
    missingEmbeddingModel: 'nomic-embed-text:v1.5',
  })
  assert.match(notice, /instead of "qwen3\.8:27b"/)
  assert.match(notice, /Knowledge Base could not be searched/)
  assert.match(notice, /nomic-embed-text:v1\.5/)
  for (const missingEmbeddingModel of [null, undefined, '']) {
    assert.doesNotMatch(
      fallbackNoticeMessage({
        requestedModel: 'a',
        answeredBy: 'a',
        substituted: false,
        missingEmbeddingModel,
      }),
      /Knowledge Base/
    )
  }
})

test('holdsEmbeddingModel applies the test RagService applies before a search', () => {
  const embedding = 'nomic-embed-text:v1.5'
  assert.equal(holdsEmbeddingModel(['phi4:14b', 'nomic-embed-text:v1.5'], embedding), true)
  // Another tag of the same model is what RagService falls back to.
  assert.equal(holdsEmbeddingModel(['nomic-embed-text:latest'], embedding), true)
  assert.equal(holdsEmbeddingModel(['phi4:14b', 'llama3.2:3b'], embedding), false)
  assert.equal(holdsEmbeddingModel([], embedding), false)
})

test('an outage is reported once when it starts, not on every resolve', () => {
  const log = new OutageLog()
  // One small ZIM in the queue worker resolves the backend dozens of times.
  const reports = Array.from({ length: 39 }, () => log.changed(REMOTE, 'fallback'))
  assert.deepEqual(reports.filter(Boolean).length, 1)
  assert.equal(reports[0], true)
})

test('a remote that was never down is not news; its return after an outage is', () => {
  const log = new OutageLog()
  assert.equal(log.changed(REMOTE, 'remote'), false)
  assert.equal(log.changed(REMOTE, 'remote'), false)
  assert.equal(log.changed(REMOTE, 'fallback'), true)
  assert.equal(log.changed(REMOTE, 'remote'), true, 'the return is reported once')
  assert.equal(log.changed(REMOTE, 'remote'), false)
})

test('a change of outage state, or of server, is reported again', () => {
  const log = new OutageLog()
  assert.equal(log.changed(REMOTE, 'fallback'), true)
  // The local container stopped answering too: a different thing to know.
  assert.equal(log.changed(REMOTE, 'unavailable'), true)
  assert.equal(log.changed(REMOTE, 'fallback'), true)
  // A different server that is up carries no outage of its own to end.
  assert.equal(log.changed('http://other:11434', 'remote'), false)
  assert.equal(log.changed('http://other:11434', 'fallback'), true)
  log.clear()
  assert.equal(log.changed('http://other:11434', 'fallback'), true)
})
