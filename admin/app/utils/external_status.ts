import { SERVICE_NAMES } from '../../constants/service_names.js'

/**
 * Status for installed services that have no local container: a remote AI Assistant
 * (ai.remoteOllamaUrl) and dashboard link tiles. Docker can't report on these, so they
 * get an HTTP reachability probe instead of falling through to 'unknown' (which the
 * Supply Depot draws as "Stopped" even when the service is up).
 */
export type ExternalProbeTarget = {
  serviceName: string
  urls: string[]
  /** Which HTTP status codes count as "up" for this target. */
  okStatus: (code: number) => boolean
}

type ProbeableService = {
  service_name: string
  installed: boolean
  is_link_tile: boolean
  custom_url: string | null
}

/** True when the AI Assistant is served by ai.remoteOllamaUrl rather than a local container. */
export function isRemoteOllama(
  serviceName: string,
  containerNames: string[],
  remoteOllamaUrl: string | null | undefined
): boolean {
  return (
    serviceName === SERVICE_NAMES.OLLAMA &&
    !!remoteOllamaUrl?.trim() &&
    !containerNames.includes(SERVICE_NAMES.OLLAMA)
  )
}

export function buildExternalProbeTargets(
  services: ProbeableService[],
  containerNames: string[],
  remoteOllamaUrl: string | null | undefined
): ExternalProbeTarget[] {
  const targets: ExternalProbeTarget[] = []
  for (const service of services) {
    if (!service.installed) continue
    if (isRemoteOllama(service.service_name, containerNames, remoteOllamaUrl)) {
      const base = remoteOllamaUrl!.trim().replace(/\/$/, '')
      // Native Ollama answers /api/tags; OpenAI-compatible servers (llama.cpp, LM Studio,
      // vLLM, proxies) answer /v1/models. A 2xx from either means the AI backend is up.
      targets.push({
        serviceName: service.service_name,
        urls: [`${base}/api/tags`, `${base}/v1/models`],
        okStatus: (code) => code >= 200 && code < 300,
      })
    } else if (service.is_link_tile && service.custom_url) {
      // Any HTTP answer (even 401/404/405) proves the target is up; only a connection
      // failure or timeout counts as unreachable.
      targets.push({
        serviceName: service.service_name,
        urls: [service.custom_url],
        okStatus: () => true,
      })
    }
  }
  return targets
}
