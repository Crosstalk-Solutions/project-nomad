import axios from 'axios'
import { stdSerializers } from '@adonisjs/core/logger'

/**
 * pino's err serializer copies every enumerable field of the error. On an
 * AxiosError that includes config (headers, request body such as a subscriber
 * email), the Node ClientRequest and the response, so strip those and keep the
 * method and URL that make the line useful.
 */
export function serializeError(err: unknown) {
  const out = stdSerializers.err(err as Error) as Record<string, unknown>
  if (axios.isAxiosError(err)) {
    delete out.config
    delete out.request
    delete out.response
    out.method = err.config?.method
    out.url = err.config?.url
  }
  return out
}
