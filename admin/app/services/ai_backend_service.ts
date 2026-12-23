import KVStore from '#models/kv_store'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import { chooseAiBackend, normalizeBaseUrl, type AiBackend } from '../utils/ai_backend.js'

/**
 * The backend serving AI requests right now, or null when no AI is configured (#1766).
 *
 * Callers test `backend?.managed === false` for "a server NOMAD does not own is serving". Null means
 * no AI at all and must never be read as unmanaged.
 */
export async function resolveAiBackend(): Promise<AiBackend | null> {
  const remoteUrl = await KVStore.getValue('ai.remoteOllamaUrl')
  if (normalizeBaseUrl(remoteUrl)) return chooseAiBackend(remoteUrl, null)

  // Lazy: docker_service imports this module, and pulls in most of the app.
  const { DockerService } = await import('./docker_service.js')
  const localUrl = await new DockerService().getLocalServiceURL(SERVICE_NAMES.OLLAMA)
  return chooseAiBackend(null, localUrl)
}
