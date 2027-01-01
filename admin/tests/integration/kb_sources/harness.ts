/**
 * Shared test doubles for the source-preservation integration specs.
 *
 * The real EmbedFileJob class is loaded with its outside edges replaced: the
 * ingest-state model (MySQL), the embedding service (Ollama + Qdrant), the
 * Docker lookup and the logger. Files on disk are real. The queue is either a
 * small fake (embed_file_job_sources.spec.ts) or real BullMQ on real Redis
 * (embed_file_job_redis.spec.ts).
 *
 * Replacing modules needs Node's module mocks, which CI's plain
 * `node --test` run does not enable. These specs therefore live outside
 * tests/unit and are run on purpose:
 *
 *   npm run test:kb-sources          (no services needed)
 *   npm run test:kb-sources:redis    (needs KB_TEST_REDIS_URL)
 *
 * Run without the flag they fail with an explanation. They never skip quietly.
 */
import { mock } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'

export function requireModuleMocks(): void {
  if (typeof (mock as any).module !== 'function') {
    throw new Error(
      'These specs replace modules and need Node started with --experimental-test-module-mocks. ' +
        'Use `npm run test:kb-sources` or `npm run test:kb-sources:redis`.'
    )
  }
}

export interface StateRow {
  file_path: string
  state: string
  chunks_embedded: number
  collection: string | null
  active: boolean
  last_error: string | null
}

export interface EmbedResult {
  success: boolean
  message: string
  chunks?: number
  hasMoreBatches?: boolean
  articlesProcessed?: number
  totalArticles?: number
}

/** Everything the doubles record, plus the switches tests flip. */
export const world = {
  states: new Map<string, StateRow>(),
  /** Simulated vector store: one entry per stored point. */
  points: [] as { id: string; source: string; text: string }[],
  embedCalls: [] as { filePath: string; args: unknown[] }[],
  stateWritesFail: false,
  /** Runs inside createIfMissing between the lookup and the insert. */
  beforeStateInsert: null as null | ((path: string) => Promise<void>),
  /** What the next embedding call does. */
  embed: (async () => ({ success: true, message: 'ok', chunks: 3 })) as (
    filePath: string,
    batchOffset: number | undefined
  ) => Promise<EmbedResult>,
  reset() {
    this.states.clear()
    this.points.length = 0
    this.embedCalls.length = 0
    this.stateWritesFail = false
    this.beforeStateInsert = null
    this.embed = async () => ({ success: true, message: 'ok', chunks: 3 })
  },
}

export function pointsFor(source: string) {
  return world.points.filter((p) => p.source === source)
}

/** What "Retry" and "Re-embed" do first in the app: clear the file's old vectors. */
export function deletePointsBySource(source: string) {
  world.points = world.points.filter((p) => p.source !== source)
}

/** What RagService.deleteFileBySource does: vectors, then the file, then the row. */
export async function explicitDelete(source: string) {
  deletePointsBySource(source)
  await rm(source, { force: true })
  world.states.delete(source)
}

export async function sha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

function guard() {
  if (world.stateWritesFail) throw new Error('synthetic database outage')
}

function newRow(path: string, state: string, collection?: string | null): StateRow {
  return {
    file_path: path,
    state,
    chunks_embedded: 0,
    collection: collection ?? null,
    active: true,
    last_error: null,
  }
}

/** Mirrors app/models/kb_ingest_state.ts, including what each call leaves alone. */
const KbIngestStateDouble = {
  async findBy(_column: string, path: string) {
    return world.states.get(path) ?? null
  },
  async getOrCreate(path: string, collection?: string) {
    guard()
    if (!world.states.has(path))
      world.states.set(path, newRow(path, 'pending_decision', collection))
    return world.states.get(path)!
  },
  async markIndexed(path: string, chunks: number, collection?: string) {
    const row = await this.getOrCreate(path, collection)
    row.state = 'indexed'
    row.chunks_embedded = chunks
    row.last_error = null
    if (collection) row.collection = collection
  },
  async markFailed(path: string, error: string, collection?: string) {
    const row = await this.getOrCreate(path, collection)
    row.state = 'failed'
    row.last_error = error
  },
  async markStalled(path: string, collection?: string) {
    const row = await this.getOrCreate(path, collection)
    row.state = 'stalled'
  },
  async createIfMissing(
    path: string,
    attrs: { state: string; collection?: string | null; lastError?: string | null }
  ) {
    guard()
    const existing = world.states.get(path)
    if (existing) return { row: existing, created: false }
    if (world.beforeStateInsert) await world.beforeStateInsert(path)
    const raced = world.states.get(path)
    if (raced) return { row: raced, created: false }
    const row = newRow(path, attrs.state, attrs.collection)
    row.last_error = attrs.lastError ?? null
    world.states.set(path, row)
    return { row, created: true }
  },
  async remove(path: string) {
    guard()
    world.states.delete(path)
  },
}

/**
 * Stands in for RagService. Writes points the way the real one does (a fresh
 * random id per chunk, so embedding the same file twice doubles its points).
 *
 * `args` is whatever followed the file path. The version under review passed a
 * "delete after embedding" boolean first; when a caller still passes `true`
 * there, this double deletes the file as the real service of that version did,
 * so the same spec shows the old behaviour when run against the old code.
 */
class RagServiceDouble {
  static UPLOADS_STORAGE_PATH = 'storage/kb_uploads'
  async processAndEmbedFile(filePath: string, ...args: unknown[]): Promise<EmbedResult> {
    world.embedCalls.push({ filePath, args })
    const legacyDelete = args[0] === true
    const batchOffset = (typeof args[0] === 'boolean' ? args[1] : args[0]) as number | undefined
    const result = await world.embed(filePath, batchOffset)
    if (result.success) {
      for (let i = 0; i < (result.chunks ?? 0); i++) {
        world.points.push({ id: randomUUID(), source: filePath, text: `${batchOffset ?? 0}:${i}` })
      }
      if (legacyDelete && !result.hasMoreBatches) await rm(filePath, { force: true })
    }
    return result
  }
}

/** Install every double except the queue. Call before importing the job. */
export function installDoubles(): void {
  requireModuleMocks()
  const m = mock as any
  m.module('#services/rag_service', { namedExports: { RagService: RagServiceDouble } })
  m.module('#services/docker_service', {
    namedExports: {
      DockerService: class {
        async getServiceURL() {
          return 'http://synthetic.invalid'
        }
      },
    },
  })
  m.module('#services/ollama_service', {
    namedExports: {
      OllamaService: class {
        static isContextLengthError() {
          return false
        }
        async getModels() {
          return []
        }
        async isEmbeddingGpuAccelerated() {
          return true
        }
      },
    },
  })
  m.module('#models/kb_ingest_state', { defaultExport: KbIngestStateDouble })
  const quiet = () => {}
  m.module('@adonisjs/core/services/logger', {
    defaultExport: { info: quiet, warn: quiet, error: quiet, debug: quiet },
  })
}

/** A promise a test resolves by hand, to hold a worker at an exact point. */
export function gate<T = void>() {
  let open!: (value: T) => void
  const closed = new Promise<T>((resolve) => (open = resolve))
  return { closed, open }
}
