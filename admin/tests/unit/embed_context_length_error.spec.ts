/**
 * The embed truncate-and-retry has to recognize llama.cpp's context errors (#1684).
 *
 * isContextLengthError only matched Ollama's wording, so on a llama-server backend an
 * oversized chunk failed the whole batch of 8 instead of being retried hard-capped.
 * The error shapes below are the OpenAI SDK's APIError as thrown for llama-server
 * responses (message prefixed with the status, body on `.error`).
 *
 * A Japa spec: OllamaService imports the Adonis logger at module scope. Run with
 * `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { test } from '@japa/runner'
import { OllamaService } from '../../app/services/ollama_service.js'

function apiError(status: number, body: Record<string, unknown>): Error {
  const err = new Error(`${status} ${String(body.message)}`) as Error & {
    error: unknown
    status: number
  }
  err.status = status
  err.error = body
  return err
}

test('matches Ollama "input length exceeds the context length"', () => {
  const err = new Error('the input length exceeds the context length')
  assert.equal(OllamaService.isContextLengthError(err), true)
})

test('matches llama.cpp exceed_context_size_error (400)', () => {
  const err = apiError(400, {
    code: 400,
    message: 'input (2454 tokens) is larger than the max context size (2048 tokens). skipping',
    type: 'exceed_context_size_error',
    n_prompt_tokens: 2454,
    n_ctx: 2048,
  })
  assert.equal(OllamaService.isContextLengthError(err), true)
})

test('matches llama.cpp physical batch size error (500)', () => {
  const err = apiError(500, {
    code: 500,
    message:
      'input (2111 tokens) is too large to process. increase the physical batch size (current batch size: 2048)',
    type: 'server_error',
  })
  assert.equal(OllamaService.isContextLengthError(err), true)
})

test('matches the native /api/embed axios error shape', () => {
  const err = Object.assign(new Error('Request failed with status code 400'), {
    response: {
      data: {
        error: 'input (3000 tokens) is larger than the max context size (2048 tokens). skipping',
      },
    },
  })
  assert.equal(OllamaService.isContextLengthError(err), true)
})

test('does not match unrelated embed failures', () => {
  const surrogate = apiError(400, {
    code: 400,
    message:
      '[json.exception.parse_error.101] parse error at line 1, column 292: syntax error while parsing value - invalid string: surrogate U+D800..U+DBFF must be followed by U+DC00..U+DFFF',
    type: 'invalid_request_error',
  })
  const noEmbeddings = apiError(501, {
    code: 501,
    message: 'This server does not support embeddings. Start it with `--embeddings`',
    type: 'not_supported_error',
  })
  assert.equal(OllamaService.isContextLengthError(surrogate), false)
  assert.equal(OllamaService.isContextLengthError(noEmbeddings), false)
  assert.equal(OllamaService.isContextLengthError(new Error('other side closed')), false)
  assert.equal(OllamaService.isContextLengthError(undefined), false)
})
