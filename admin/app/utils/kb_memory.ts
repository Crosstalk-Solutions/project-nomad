/**
 * How much memory the knowledge base's vector store needs, and whether it fits this machine.
 *
 * Why: NOMAD stores every chunk's vector as 768 float32 numbers meant to be held in memory (Qdrant's default
 * `InRamChunkedMmap`). On one install, 18.3 million chunks needed ~59 GB on a 30 GB machine: every search read
 * vectors back from disk and timed out at Qdrant's 60 s limit, so the assistant waited a minute for nothing on every
 * chat. "Compact" storage keeps a one-byte (int8) copy of each number in memory for the search and the full vectors
 * on disk to re-score the few best hits — about a quarter of the memory, with near-identical results.
 *
 * Pure: no I/O, so the numbers can be tested and shown before anything is indexed.
 */

/** HNSW links kept in memory per point: level 0 holds 2·m neighbour ids (u32), upper levels add ~15 %. */
export const graphBytesPerPoint = (m = 16) => Math.round(m * 2 * 4 * 1.15)

/** Memory one stored chunk needs, by storage mode. Payload text is on disk in NOMAD (`on_disk_payload`). */
export function ramBytesPerChunk(dimensions: number, compact: boolean, m = 16): number {
  const vector = compact ? dimensions + 4 /* int8 values + per-vector offset */ : dimensions * 4
  return vector + graphBytesPerPoint(m)
}

/** Share of the machine's memory the vector store may use; the rest is the OS, the app, maps, Kiwix and Ollama. */
export const MEMORY_BUDGET_SHARE = 0.6
export const memoryBudget = (totalMemoryBytes: number) =>
  Math.floor(totalMemoryBytes * MEMORY_BUDGET_SHARE)

export type KbStorageVerdict = {
  /** ok: fits as stored · use_compact: does not fit, would fit compact · too_large: does not fit even compact */
  level: 'ok' | 'use_compact' | 'too_large'
  chunks: number
  compact: boolean
  neededBytes: number
  compactBytes: number
  fullBytes: number
  budgetBytes: number
  message: string
}

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`

/** The verdict for `chunks` stored vectors (already stored plus any about to be added). */
export function kbStorageVerdict(input: {
  chunks: number
  dimensions: number
  compact: boolean
  totalMemoryBytes: number
  m?: number
}): KbStorageVerdict {
  const chunks = Math.max(0, Math.floor(input.chunks))
  const fullBytes = chunks * ramBytesPerChunk(input.dimensions, false, input.m)
  const compactBytes = chunks * ramBytesPerChunk(input.dimensions, true, input.m)
  const neededBytes = input.compact ? compactBytes : fullBytes
  const budgetBytes = memoryBudget(input.totalMemoryBytes)
  const base = { chunks, compact: input.compact, neededBytes, compactBytes, fullBytes, budgetBytes }
  if (neededBytes <= budgetBytes) {
    return {
      ...base,
      level: 'ok',
      message: `The knowledge base needs about ${gb(neededBytes)} of memory; ${gb(budgetBytes)} is available for it.`,
    }
  }
  if (!input.compact && compactBytes <= budgetBytes) {
    return {
      ...base,
      level: 'use_compact',
      message:
        `The knowledge base needs about ${gb(fullBytes)} of memory, more than the ${gb(budgetBytes)} this machine ` +
        `can give it, so searches would be very slow or time out. Compact storage needs about ${gb(compactBytes)}.`,
    }
  }
  return {
    ...base,
    level: 'too_large',
    message:
      `The knowledge base needs about ${gb(neededBytes)} of memory${input.compact ? ' even in compact storage' : ''} ` +
      `(${gb(compactBytes)} compact), more than the ${gb(budgetBytes)} this machine can give it. Searches will be ` +
      `slow. Index fewer files, or switch document search off and rely on the offline library.`,
  }
}

/** Whether a Qdrant collection's config already uses compact storage (int8 kept in memory, vectors on disk). */
export function isCompactCollection(config: any): boolean {
  const vectors = config?.params?.vectors
  const onDisk = vectors?.on_disk ?? vectors?.['']?.on_disk
  return Boolean(config?.quantization_config?.scalar && onDisk)
}

/** Settings for a new collection in compact storage. */
export const COMPACT_CREATE = {
  quantization_config: { scalar: { type: 'int8' as const, quantile: 0.99, always_ram: true } },
  hnsw_config: { on_disk: false },
}

/**
 * The PATCH that converts an existing collection. Qdrant rebuilds each segment in the background (hours for millions
 * of chunks); nothing is deleted, and the full vectors stay on disk, so `FULL_PATCH` undoes it.
 */
export const COMPACT_PATCH = {
  vectors: { '': { on_disk: true } },
  ...COMPACT_CREATE,
}
export const FULL_PATCH = {
  vectors: { '': { on_disk: false } },
  quantization_config: 'Disabled' as const,
}

/** Search parameters for compact storage: score with int8, then re-score the best 2× with the full vectors. */
export const COMPACT_SEARCH_PARAMS = { quantization: { rescore: true, oversampling: 2 } }

/**
 * The machine's usable memory: the smaller of what the OS reports and a container memory limit
 * (cgroup v2 `memory.max` / v1 `memory.limit_in_bytes`, given as text). "max" or a huge number means no limit.
 */
export function usableMemory(osTotalBytes: number, cgroupLimitText: string | null): number {
  const limit = Number(String(cgroupLimitText ?? '').trim())
  if (Number.isFinite(limit) && limit > 0 && limit < osTotalBytes) return limit
  return osTotalBytes
}
