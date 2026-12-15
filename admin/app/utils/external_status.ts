import { SERVICE_NAMES } from '../../constants/service_names.js'
import type { AiBackend } from './ai_backend.js'

/**
 * Status for installed services with no local container (#1714): the AI Assistant while a server
 * NOMAD doesn't own serves it, and dashboard link tiles. Docker can't report on these, so they get an
 * HTTP reachability probe instead of falling through to 'unknown', which the Supply Depot draws as
 * "Stopped" even when the service is up.
 */
export type ExternalProbeTarget = {
  urls: string[]
  /** Which HTTP status codes count as "up". */
  okStatus: (code: number) => boolean
  maxRedirects: number
}

type ProbeableService = {
  service_name: string
  installed: boolean
  is_link_tile: boolean
  custom_url: string | null
}

export function externalProbeTarget(
  service: ProbeableService,
  aiBackend: AiBackend | null
): ExternalProbeTarget | null {
  if (!service.installed) return null
  if (service.service_name === SERVICE_NAMES.OLLAMA) {
    // NOMAD's own container is reported by Docker like every other app.
    if (aiBackend?.managed !== false) return null
    // Native Ollama answers /api/tags; OpenAI-compatible servers (llama.cpp, LM Studio, vLLM,
    // proxies) answer /v1/models. A 2xx from either means the AI server is up.
    return {
      urls: [`${aiBackend.baseUrl}/api/tags`, `${aiBackend.baseUrl}/v1/models`],
      okStatus: (code) => code >= 200 && code < 300,
      maxRedirects: 3,
    }
  }
  if (service.is_link_tile && service.custom_url) {
    // Any HTTP answer (even 401/404/405) proves the target is up. Redirects are not followed, so a
    // tile's URL can't steer this server-side request somewhere else.
    return { urls: [service.custom_url], okStatus: () => true, maxRedirects: 0 }
  }
  return null
}
