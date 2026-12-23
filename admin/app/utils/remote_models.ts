/**
 * Model management on a remote AI server (#1699).
 *
 * When `ai.remoteOllamaUrl` points at an Ollama that NOMAD does not own (the host's own Ollama, a GPU box other
 * tools use), deleting a model there removes it for every program on that server, and the chat page's
 * "one chat model at a time" sweep unloads their models too. Both are allowed only when the user turns on
 * `ai.manageRemoteModels`, as are pulls NOMAD starts by itself (the embedding model, the benchmark model). A
 * download the user asks for on the Models page is always allowed. NOMAD's own Ollama container is unaffected.
 */

import type { AiBackend } from './ai_backend.js'

/** A URL's host for messages, never its path or credentials (a path can hold a token). */
export function remoteHost(url: string): string {
  try {
    return new URL(url).host || 'the remote server'
  } catch {
    return 'the remote server'
  }
}

/** True when a server NOMAD does not own is serving and managing its models has not been allowed. */
export function remoteModelsProtected(
  backend: Pick<AiBackend, 'managed'> | null,
  manageRemoteModels: unknown
): boolean {
  return backend?.managed === false && manageRemoteModels !== true
}

export function remotePullRefusal(modelName: string, remoteUrl: string): string {
  return `"${modelName}" is not on the remote AI server (${remoteHost(remoteUrl)}), and NOMAD does not download models onto a server other programs may share. Load it there, or turn on "Manage models on the remote server" in AI settings.`
}

export function remoteDeleteRefusal(modelName: string, remoteUrl: string): string {
  return `"${modelName}" is on the remote AI server (${remoteHost(remoteUrl)}), which other programs may share. It was not deleted. To manage models there, turn on "Manage models on the remote server" in AI settings.`
}
