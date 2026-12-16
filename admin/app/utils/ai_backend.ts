/**
 * Which inference backend serves AI requests, and whether NOMAD owns it (#1766).
 *
 * Every question about the AI backend (where to send a request, whether its models may be pulled or
 * deleted, whether it has a container to update or restart, whose memory sizes the context window)
 * comes down to this one answer. Ask it through resolveAiBackend() in ai_backend_service.ts, never
 * by reading `ai.remoteOllamaUrl` or looking for the nomad_ollama container directly.
 *
 * Kept free of KVStore, Docker and HTTP so it runs under bare `node --test`.
 */

/**
 * How the backend was arrived at. Call sites that decide what NOMAD may do to the backend test
 * `managed`; `kind` only tells a fallback apart from an ordinary local backend, for the notice
 * under a reply and for the stand-in model (#1645).
 *
 * - `local`: no remote server configured; the nomad_ollama container serves.
 * - `remote`: the server set in `ai.remoteOllamaUrl` serves.
 * - `fallback`: a remote server is configured but unreachable, and the nomad_ollama container is
 *   standing in for it until it returns (`ai.remoteFallbackEnabled`).
 */
export type AiBackendKind = 'local' | 'remote' | 'fallback'

export type AiBackend = {
  /** Base URL with no trailing slash. */
  baseUrl: string
  /**
   * True when NOMAD's own nomad_ollama container serves requests: NOMAD owns its lifecycle, image,
   * models and memory. False for a server set in `ai.remoteOllamaUrl` (another machine, or an Ollama
   * installed on this host outside NOMAD), which other programs may share. True during a fallback:
   * the container doing the work is NOMAD's own, so everything that holds for `local` holds for it.
   */
  managed: boolean
  kind: AiBackendKind
}

/** How long a reachability answer is trusted before the remote is probed again. */
export const REMOTE_REACHABILITY_TTL_MS = 15_000

/** Probe timeout. Short: every chat turn behind a dead remote waits this long at most once per TTL. */
export const REMOTE_PROBE_TIMEOUT_MS = 2_500

export function normalizeBaseUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim().replace(/\/+$/, '')
  return trimmed === '' ? null : trimmed
}

/**
 * A configured remote server wins over the local container, except while `standIn` is set: the
 * remote did not answer, `ai.remoteFallbackEnabled` is on and the local container did. Null when
 * there is nothing to talk to: no remote configured and no local container installed.
 *
 * The remote wins again as soon as `standIn` is false, which is what makes the return automatic:
 * there is no state to reset, the next request after the remote comes back simply resolves to it.
 * `standIn` with no local container changes nothing, so the failure the user sees still names the
 * server they configured.
 */
export function chooseAiBackend(
  remoteUrl: unknown,
  localUrl: unknown,
  standIn: boolean = false
): AiBackend | null {
  const remote = normalizeBaseUrl(remoteUrl)
  const local = normalizeBaseUrl(localUrl)
  if (remote) {
    if (standIn && local) return { baseUrl: local, managed: true, kind: 'fallback' }
    return { baseUrl: remote, managed: false, kind: 'remote' }
  }
  return local ? { baseUrl: local, managed: true, kind: 'local' } : null
}

/**
 * Which model answers while the local container stands in for the remote.
 *
 * The two machines hold different models: the point of a remote server is usually that it runs
 * something this host cannot. So the model the user picked may not exist locally:
 *
 *   1. the requested model, when it is installed locally too;
 *   2. otherwise the configured stand-in (`ai.remoteFallbackModel`), when that is installed locally;
 *   3. otherwise the requested model unchanged, so the backend's own "model not found" error
 *      surfaces rather than a silent swap to something arbitrary.
 */
export function pickFallbackModel(inputs: {
  requested: string
  localModels: string[]
  standIn: string | null | undefined
}): { model: string; substituted: boolean } {
  const { requested, localModels } = inputs
  if (localModels.includes(requested)) {
    return { model: requested, substituted: false }
  }
  const standIn = typeof inputs.standIn === 'string' ? inputs.standIn.trim() : ''
  if (standIn && localModels.includes(standIn)) {
    return { model: standIn, substituted: standIn !== requested }
  }
  return { model: requested, substituted: false }
}

/**
 * Whether `installed` holds the embedding model, by the test RagService applies before a search:
 * the exact name, or any other tag of the same model. Used to say so under a fallback reply when
 * the local container cannot search the Knowledge Base.
 */
export function holdsEmbeddingModel(installed: string[], embeddingModel: string): boolean {
  const family = embeddingModel.split(':')[0].toLowerCase()
  return installed.some((name) => name === embeddingModel || name.toLowerCase().includes(family))
}

/**
 * Remembers whether the remote answered recently, so a dead remote costs one probe timeout per TTL
 * rather than one per request, and so that a remote that comes back is noticed within one TTL
 * without anyone resetting anything.
 *
 * Keyed by URL: changing `ai.remoteOllamaUrl` must not inherit the previous server's verdict.
 */
export class ReachabilityCache {
  private entry: { url: string; reachable: boolean; expiresAt: number } | null = null
  private inFlight: { url: string; promise: Promise<boolean> } | null = null

  constructor(
    private ttlMs: number = REMOTE_REACHABILITY_TTL_MS,
    private now: () => number = Date.now
  ) {}

  /** Cached verdict for `url`, or undefined when there is none or it has expired. */
  peek(url: string): boolean | undefined {
    if (!this.entry || this.entry.url !== url) return undefined
    if (this.now() >= this.entry.expiresAt) return undefined
    return this.entry.reachable
  }

  set(url: string, reachable: boolean): void {
    this.entry = { url, reachable, expiresAt: this.now() + this.ttlMs }
  }

  /**
   * Cached verdict if fresh, otherwise run `probe` once. Concurrent callers for the same URL share
   * a single probe.
   */
  async check(url: string, probe: (url: string) => Promise<boolean>): Promise<boolean> {
    const cached = this.peek(url)
    if (cached !== undefined) return cached
    if (this.inFlight && this.inFlight.url === url) return this.inFlight.promise

    const promise = (async () => {
      let reachable = false
      try {
        reachable = await probe(url)
      } catch {
        reachable = false
      }
      this.set(url, reachable)
      return reachable
    })()
    this.inFlight = { url, promise }
    try {
      return await promise
    } finally {
      if (this.inFlight?.promise === promise) this.inFlight = null
    }
  }

  clear(): void {
    this.entry = null
    this.inFlight = null
  }
}

/**
 * What resolveAiBackend() found for a configured remote with the fallback on:
 * - `remote`: the remote answered.
 * - `fallback`: it did not, and the local container is standing in.
 * - `unavailable`: neither answered, so no fallback is possible.
 */
export type OutageState = 'remote' | 'fallback' | 'unavailable'

/**
 * Says when an outage state is news. resolveAiBackend() runs on every request (one small ZIM in the
 * queue worker resolves dozens of times), so a line per resolve buries the log. A state is reported
 * once when it starts and not again until it changes.
 *
 * A remote that has only ever been reachable is not news either, so the first `remote` is silent;
 * `remote` after an outage is reported, which is how the log shows the return.
 */
export class OutageLog {
  private last: { url: string; state: OutageState } | null = null

  /** True when `state` for `url` differs from what was last reported and is worth a log line. */
  changed(url: string, state: OutageState): boolean {
    const previous = this.last
    if (previous && previous.url === url && previous.state === state) return false
    this.last = { url, state }
    if (state !== 'remote') return true
    // Back to the remote: news only if this same server was reported down before.
    return previous !== null && previous.url === url
  }

  clear(): void {
    this.last = null
  }
}

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
])

/**
 * Whether an error means "could not reach the server" as opposed to "the server answered with an
 * error". Only the former says anything about reachability: a 404 for a missing model or a 500
 * from a bad request comes from a live server.
 *
 * Walks `cause` because fetch (undici) wraps the socket error in a TypeError ("fetch failed"), and
 * the OpenAI and Ollama SDKs wrap that again.
 */
export function isConnectionError(error: unknown): boolean {
  let current: any = error
  for (let depth = 0; current && depth < 5; depth++) {
    if (typeof current.code === 'string' && CONNECTION_ERROR_CODES.has(current.code)) return true
    // axios: a request was made but no response arrived.
    if (current.isAxiosError === true && current.response === undefined) return true
    // OpenAI SDK connection failures.
    const name = typeof current.name === 'string' ? current.name : ''
    if (name === 'APIConnectionError' || name === 'APIConnectionTimeoutError') return true
    if (current instanceof TypeError && current.message === 'fetch failed') return true
    current = current.cause
  }
  return false
}

/**
 * One-line explanation shown under an answer the stand-in produced.
 *
 * `missingEmbeddingModel` names the embedding model when the Knowledge Base was wanted for this
 * reply but the local container does not hold that model: the reply then carries no sources, and
 * without this sentence nothing but the server log says why.
 */
export function fallbackNoticeMessage(inputs: {
  requestedModel: string
  answeredBy: string
  substituted: boolean
  missingEmbeddingModel?: string | null
}): string {
  const base = inputs.substituted
    ? `The remote AI server could not be reached, so this reply came from "${inputs.answeredBy}" on this machine instead of "${inputs.requestedModel}".`
    : `The remote AI server could not be reached, so this reply came from "${inputs.answeredBy}" on this machine.`
  if (!inputs.missingEmbeddingModel) return base
  return `${base} The Knowledge Base could not be searched, because the embedding model "${inputs.missingEmbeddingModel}" is not installed on this machine.`
}
