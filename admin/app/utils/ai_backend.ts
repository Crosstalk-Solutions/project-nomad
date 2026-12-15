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

export type AiBackend = {
  /** Base URL with no trailing slash. */
  baseUrl: string
  /**
   * True when NOMAD's own nomad_ollama container serves requests: NOMAD owns its lifecycle, image,
   * models and memory. False for a server set in `ai.remoteOllamaUrl` (another machine, or an Ollama
   * installed on this host outside NOMAD), which other programs may share.
   */
  managed: boolean
}

export function normalizeBaseUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const trimmed = url.trim().replace(/\/+$/, '')
  return trimmed === '' ? null : trimmed
}

/**
 * A configured remote server always wins over the local container. Null when there is nothing to
 * talk to: no remote configured and no local container installed.
 */
export function chooseAiBackend(remoteUrl: unknown, localUrl: unknown): AiBackend | null {
  const remote = normalizeBaseUrl(remoteUrl)
  if (remote) return { baseUrl: remote, managed: false }
  const local = normalizeBaseUrl(localUrl)
  return local ? { baseUrl: local, managed: true } : null
}
