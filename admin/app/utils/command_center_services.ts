import { SERVICE_NAMES } from '../../constants/service_names.js'
import type { ServiceSlim } from '../../types/services.js'

export function isCommandCenterServiceAvailable(
  service: Pick<ServiceSlim, 'service_name' | 'status' | 'is_link_tile'>,
  remoteOllamaConfigured: boolean
): boolean {
  return (
    !['exited', 'created', 'dead', 'paused'].includes(service.status ?? '') ||
    Boolean(service.is_link_tile) ||
    (service.service_name === SERVICE_NAMES.OLLAMA && remoteOllamaConfigured)
  )
}
