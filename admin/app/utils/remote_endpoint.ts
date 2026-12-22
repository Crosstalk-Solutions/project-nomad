/**
 * Probe a remote AI server through the OpenAI-compatible /v1/models endpoint
 * (works with Ollama, LM Studio, llama.cpp, etc.).
 *
 * Redirects are not followed: the URL guard only checked the original host. A
 * redirect comes back as a 3xx response, so `ok` is false.
 */
export function probeRemoteEndpoint(remoteUrl: string, timeoutMs: number): Promise<Response> {
  return fetch(`${remoteUrl.replace(/\/$/, '')}/v1/models`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
}
