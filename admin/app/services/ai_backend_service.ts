import logger from '@adonisjs/core/services/logger'
import KVStore from '#models/kv_store'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import {
  OutageLog,
  REMOTE_PROBE_TIMEOUT_MS,
  ReachabilityCache,
  chooseAiBackend,
  normalizeBaseUrl,
  type AiBackend,
} from '../utils/ai_backend.js'

/**
 * Reachability verdicts live at module scope rather than on a service instance, for the reason
 * spelled out in rag_relevance.ts: NOMAD's services are `@inject()` but not singletons, so instance
 * state dies with the request. One chat turn resolves the backend several times (controller, RAG
 * pipeline, context-window resolver); they must all agree, and a dead remote must not cost each of
 * them its own probe timeout.
 */
const remoteReachability = new ReachabilityCache()
const localReachability = new ReachabilityCache()
const outageLog = new OutageLog()

/** Whether `baseUrl` answers at all. /v1/models is served by Ollama, LM Studio, llama.cpp and vLLM alike. */
async function probeBackend(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/v1/models`, {
      signal: AbortSignal.timeout(REMOTE_PROBE_TIMEOUT_MS),
    })
    return response.ok
  } catch {
    return false
  }
}

/** URL of the nomad_ollama container, whatever `ai.remoteOllamaUrl` says. Null when it isn't installed. */
export async function getLocalOllamaUrl(): Promise<string | null> {
  // Lazy: docker_service imports this module, and pulls in most of the app.
  const { DockerService } = await import('./docker_service.js')
  return normalizeBaseUrl(await new DockerService().getLocalServiceURL(SERVICE_NAMES.OLLAMA))
}

export async function isRemoteFallbackEnabled(): Promise<boolean> {
  return (await KVStore.getValue('ai.remoteFallbackEnabled')) === true
}

/**
 * The backend serving AI requests right now, or null when no AI is configured (#1766).
 *
 * Callers test `backend?.managed === false` for "a server NOMAD does not own is serving". Null means
 * no AI at all and must never be read as unmanaged.
 *
 * With `ai.remoteFallbackEnabled` on, a configured remote that does not answer is replaced by the
 * nomad_ollama container until it answers again (#1645). That result is `managed: true`, so every
 * caller treats it as the local backend it is; `kind: 'fallback'` is there for the two places that
 * need to know a stand-in is answering. With the switch off nothing is probed and the answer is
 * exactly what it was before the fallback existed.
 */
export async function resolveAiBackend(): Promise<AiBackend | null> {
  const remoteUrl = normalizeBaseUrl(await KVStore.getValue('ai.remoteOllamaUrl'))
  if (!remoteUrl) return chooseAiBackend(null, await getLocalOllamaUrl())

  if (!(await isRemoteFallbackEnabled())) return chooseAiBackend(remoteUrl, null)

  const localUrl = await getLocalOllamaUrl()
  if (!localUrl) return chooseAiBackend(remoteUrl, null)

  if (await remoteReachability.check(remoteUrl, probeBackend)) {
    if (outageLog.changed(remoteUrl, 'remote')) {
      logger.info(`[AiBackend] Remote AI server ${remoteUrl} is reachable again; using it.`)
    }
    return chooseAiBackend(remoteUrl, localUrl)
  }

  // The remote is down. Only stand in for it if the local container is really there to answer.
  // Otherwise the user trades an accurate "remote server unreachable" for a confusing error about
  // a container that is stopped.
  const standIn = await localReachability.check(localUrl, probeBackend)
  if (outageLog.changed(remoteUrl, standIn ? 'fallback' : 'unavailable')) {
    if (standIn) {
      logger.info(
        `[AiBackend] Remote AI server ${remoteUrl} is unreachable; using the local Ollama container until it returns.`
      )
    } else {
      logger.warn(
        `[AiBackend] Remote AI server ${remoteUrl} is unreachable and the local Ollama container did not answer either; fallback is not possible.`
      )
    }
  }
  return chooseAiBackend(remoteUrl, localUrl, standIn)
}

/**
 * Record that a request to the remote failed at the connection level, so the next request falls
 * back immediately instead of waiting out a stale "reachable" verdict.
 */
export function markRemoteUnreachable(url: string): void {
  const normalized = normalizeBaseUrl(url)
  if (normalized) remoteReachability.set(normalized, false)
}

/**
 * Record that the remote just answered, so a fallback ends at once rather than when the cached
 * "unreachable" verdict expires.
 */
export function markRemoteReachable(url: string): void {
  const normalized = normalizeBaseUrl(url)
  if (normalized) remoteReachability.set(normalized, true)
}

/** Forget cached verdicts. Call when the remote URL or the fallback switch changes. */
export function invalidateAiBackendCache(): void {
  remoteReachability.clear()
  localReachability.clear()
  outageLog.clear()
}
