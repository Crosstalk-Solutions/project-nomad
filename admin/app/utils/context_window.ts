/**
 * Pure helpers for deciding how large a model's context window should be.
 *
 * Kept out of OllamaService so they can run under bare `node --test` with no
 * Ollama, Docker, or MySQL — the same convention as `rag_prompt.ts`. The service
 * supplies the facts (what /api/show said, how much memory is free); everything
 * here is a function of its arguments.
 */

/**
 * Ladder of context sizes we're willing to request.
 *
 * Snapping to a ladder is not cosmetic. Ollama unloads and reloads a model
 * whenever a request asks for a different `num_ctx` than the loaded instance, so
 * a continuously-varying window would stall a turn and throw away the KV cache
 * every time the conversation grew. Snapping (plus per-model memoization in the
 * resolver) keeps the value constant for a session.
 */
export const CONTEXT_LADDER = [4096, 8192, 16384, 32768, 65536, 131072] as const

/** Never go below this: it is roughly a system prompt plus a few real turns. */
export const MIN_CONTEXT = 4096

/**
 * Fallback window when the backend can't tell us anything — a non-Ollama
 * OpenAI-compatible server, or /api/show unavailable. Deliberately modest:
 * budgeting too small wastes capacity, budgeting too large silently truncates.
 */
export const UNKNOWN_BACKEND_CONTEXT = 8192

/**
 * Share of system RAM assumed available for CPU inference. The rest of the NOMAD
 * stack (MySQL, Redis, Qdrant, Kiwix, the admin app itself) lives in the same
 * pool, and a machine that starts swapping is worse than one with a small window.
 */
export const CPU_RAM_SHARE = 0.5

/**
 * How much memory the inference backend has for a model, in bytes — or
 * `undefined` when we have no way of knowing.
 *
 * "No way of knowing" is the remote case (#1547, #1764). When `ai.remoteOllamaUrl`
 * points at another machine, or at an Ollama installed on this host outside
 * NOMAD, nothing NOMAD measures describes it: not the local Ollama container's
 * VRAM line (that container isn't doing the inference, even if it happens to
 * still be running) and not this host's RAM. A 4 GB NOMAD VM in front of a 24 GB
 * GPU box used to be budgeted as a 2 GB CPU-only machine and pinned to the 4k
 * floor, and a host Ollama on an 8 GB card was budgeted at half of 32 GB of RAM.
 * Returning `undefined` makes the resolver drop the memory ceiling instead of
 * inventing one.
 */
export function inferenceMemoryBudget(inputs: {
  /** True when chat inference runs on a backend configured via `ai.remoteOllamaUrl`. */
  remoteBackend: boolean
  /** VRAM the local Ollama container reported at startup, in bytes. */
  localVramBytes?: number
  /** Total RAM of the host NOMAD runs on, in bytes. */
  hostTotalBytes: number
}): number | undefined {
  if (inputs.remoteBackend) return undefined
  if (inputs.localVramBytes && inputs.localVramBytes > 0) return inputs.localVramBytes
  return inputs.hostTotalBytes * CPU_RAM_SHARE
}

/**
 * Read the trained context length out of an /api/show `model_info` blob.
 *
 * Keys are architecture-prefixed (`llama.context_length`, `qwen3.context_length`,
 * `gemma3.context_length`, ...), so prefer the prefix named by
 * `general.architecture` and fall back to any `*.context_length` key. Ollama's
 * client types this as a Map but the wire format is a plain object; handle both.
 */
export function readContextLength(modelInfo: unknown): number | undefined {
  if (!modelInfo) return undefined
  const entries: [string, any][] =
    modelInfo instanceof Map
      ? [...modelInfo.entries()]
      : typeof modelInfo === 'object'
        ? Object.entries(modelInfo as Record<string, any>)
        : []
  if (entries.length === 0) return undefined

  const lookup = new Map(entries)
  const arch = lookup.get('general.architecture')
  if (typeof arch === 'string') {
    const exact = lookup.get(`${arch}.context_length`)
    if (typeof exact === 'number' && exact > 0) return exact
  }

  for (const [key, value] of entries) {
    if (key.endsWith('.context_length') && typeof value === 'number' && value > 0) {
      return value
    }
  }
  return undefined
}

/**
 * Pull `num_ctx` out of the `parameters` string /api/show returns (the modelfile
 * PARAMETER lines, e.g. `num_ctx                        8192`). When a model
 * author baked in a window, that is a deliberate signal worth respecting as a
 * ceiling hint.
 */
export function readModelfileNumCtx(parameters: unknown): number | undefined {
  if (typeof parameters !== 'string') return undefined
  const match = parameters.match(/^\s*num_ctx\s+(\d+)\s*$/m)
  if (!match) return undefined
  const value = Number.parseInt(match[1], 10)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * Parse Ollama's `details.parameter_size` ("8.0B", "1.5B", "70B") into billions.
 * Falls back to the tag-name regex — which is what the codebase used to rely on
 * exclusively, and which guesses wrong on names like "phi3" that carry no size.
 */
export function parseParameterBillions(
  parameterSize: string | undefined,
  modelName?: string
): number | undefined {
  const fromDetails = parameterSize?.match(/([\d.]+)\s*B/i)
  if (fromDetails) {
    const value = Number.parseFloat(fromDetails[1])
    if (Number.isFinite(value)) return value
  }
  const fromName = modelName?.match(/(\d+\.?\d*)\s*[bB](?![a-zA-Z])/)
  if (fromName) {
    const value = Number.parseFloat(fromName[1])
    if (Number.isFinite(value)) return value
  }
  return undefined
}

/** Round a token count down to the largest ladder rung that fits. */
export function snapToLadder(tokens: number): number {
  let chosen = MIN_CONTEXT
  for (const rung of CONTEXT_LADDER) {
    if (rung <= tokens) chosen = rung
  }
  return chosen
}

// ---------------------------------------------------------------------------
// How much memory a context window actually costs
// ---------------------------------------------------------------------------

/**
 * Bytes per element in the KV cache.
 *
 * Budgeted at f16 (2 bytes) even though the Ollama container is started with
 * `OLLAMA_KV_CACHE_TYPE=q8_0`. Ollama silently falls back to f16 on
 * architectures that don't support cache quantization, so treating q8_0 as
 * guaranteed would double the real cost of every window we hand out. Quantized
 * cache is headroom, not a budgeting assumption.
 */
const KV_BYTES_PER_ELEMENT = 2

/**
 * How a model's KV cache is laid out, per layer, from its GGUF metadata.
 *
 * Three kinds of layer show up in the models NOMAD runs:
 *   - full attention: caches every token in the window, so its cost grows with
 *     the context. This is the only kind most models have.
 *   - sliding window (Gemma 3, Gemma 4): caches at most the last `sliding_window`
 *     tokens, so past that its cost is fixed however large the window gets (#1446).
 *   - no cache at all: the linear-attention layers of hybrid models such as
 *     qwen3.5, listed with 0 KV heads or skipped by `full_attention_interval`
 *     (#1406), and the trailing layers of Gemma 4 E2B/E4B that share an earlier
 *     layer's cache (`shared_kv_layers`).
 */
type KvLayout = {
  /** Bytes each extra token of context costs, summed over the full-attention layers. */
  perTokenBytes: number
  /** Bytes the sliding-window layers hold once their window is full. */
  slidingWindowBytes: number
}

/**
 * Gemma 3 GGUFs give `sliding_window` but no per-layer pattern: the layout lives
 * in the inference code, where every 6th layer is global and the other five are
 * local. Gemma 4 writes the pattern into the file as `sliding_window_pattern`.
 */
const IMPLIED_GLOBAL_LAYER_INTERVAL: Record<string, number> = { gemma3: 6 }

function readModelInfo(modelInfo: unknown): Map<string, any> | undefined {
  if (!modelInfo) return undefined
  const entries: [string, any][] =
    modelInfo instanceof Map
      ? [...modelInfo.entries()]
      : typeof modelInfo === 'object'
        ? Object.entries(modelInfo as Record<string, any>)
        : []
  return entries.length > 0 ? new Map(entries) : undefined
}

function computeKvLayout(modelInfo: unknown): KvLayout | undefined {
  const info = readModelInfo(modelInfo)
  if (!info) return undefined

  const arch = info.get('general.architecture')
  if (typeof arch !== 'string') return undefined
  const num = (suffix: string): number | undefined => {
    const value = info.get(`${arch}.${suffix}`)
    return typeof value === 'number' && value > 0 ? value : undefined
  }

  const layers = num('block_count')
  if (!layers) return undefined

  // KV heads per layer, 0 where a layer keeps no cache. Hybrid models either list
  // head_count_kv per layer (qwen3.5:122b, Gemma 4) or give a scalar plus
  // full_attention_interval, where only every Nth layer is full attention.
  let kvHeads: number[]
  const perLayer = info.get(`${arch}.attention.head_count_kv`)
  if (
    Array.isArray(perLayer) &&
    perLayer.length === layers &&
    perLayer.every(isNonNegative)
  ) {
    kvHeads = [...perLayer]
  } else {
    // Grouped-query attention means KV heads are usually far fewer than attention
    // heads; using head_count here would overestimate cost several-fold.
    const heads = num('attention.head_count_kv') ?? num('attention.head_count')
    if (!heads) return undefined
    const interval = num('full_attention_interval')
    kvHeads = Array.from({ length: layers }, (_, i) =>
      !interval || (i + 1) % interval === 0 ? heads : 0
    )
  }

  // Gemma 4's small models (E2B/E4B) end with shared_kv_layers layers that reuse
  // the cache of an earlier layer and keep none of their own.
  const sharedKvLayers = num('attention.shared_kv_layers')
  if (sharedKvLayers && sharedKvLayers < layers) {
    for (let i = layers - sharedKvLayers; i < layers; i++) kvHeads[i] = 0
  }

  // Which layers attend over a sliding window. Without a pattern (or a known one)
  // every layer is charged as full attention: an overestimate, never an OOM.
  const slidingWindow = num('attention.sliding_window')
  let sliding: boolean[] = new Array(layers).fill(false)
  if (slidingWindow) {
    const pattern = info.get(`${arch}.attention.sliding_window_pattern`)
    const globalInterval = IMPLIED_GLOBAL_LAYER_INTERVAL[arch]
    if (Array.isArray(pattern) && pattern.length === layers && pattern.every(isBoolean)) {
      sliding = pattern
    } else if (globalInterval) {
      sliding = Array.from({ length: layers }, (_, i) => (i + 1) % globalInterval !== 0)
    }
  }

  // Bytes of K plus V per KV head. Prefer explicit lengths; otherwise derive
  // head_dim from the embedding width and the attention head count. Gemma gives
  // its sliding-window layers a narrower head (key_length_swa).
  let keyLength = num('attention.key_length')
  if (!keyLength) {
    const embedding = num('embedding_length')
    const heads = num('attention.head_count')
    if (embedding && heads) keyLength = embedding / heads
  }
  if (!keyLength) return undefined
  const valueLength = num('attention.value_length') ?? keyLength
  const keyLengthSwa = num('attention.key_length_swa') ?? keyLength
  const valueLengthSwa = num('attention.value_length_swa') ?? valueLength
  const fullHeadBytes = (keyLength + valueLength) * KV_BYTES_PER_ELEMENT
  const slidingHeadBytes = (keyLengthSwa + valueLengthSwa) * KV_BYTES_PER_ELEMENT

  let perTokenBytes = 0
  let slidingWindowBytes = 0
  for (let i = 0; i < layers; i++) {
    if (sliding[i]) slidingWindowBytes += kvHeads[i] * slidingHeadBytes * slidingWindow!
    else perTokenBytes += kvHeads[i] * fullHeadBytes
  }
  if (perTokenBytes === 0 && slidingWindowBytes === 0) return undefined
  return { perTokenBytes, slidingWindowBytes }
}

/**
 * Exact KV-cache cost per token, from the model's own GGUF metadata.
 *
 *     2 (K and V) x layers x kv_heads x head_dim x bytes_per_element
 *
 * where layers counts only the full-attention layers: those are the ones whose
 * cache grows with the context. Sliding-window layers are a fixed cost, from
 * `computeSlidingWindowKvBytes`.
 *
 * For llama3:8b that is 2 x 32 x 8 x 128 x 2 = 128 KiB per token, so an 8k
 * window costs 1 GiB — which is why "just set num_ctx high" is not free advice
 * on the hardware NOMAD targets.
 *
 * Returns undefined when the metadata is missing (non-Ollama backend, or an
 * architecture that names its keys differently), leaving the caller to fall back
 * to `estimateKvBytesPerToken`.
 */
export function computeKvBytesPerToken(modelInfo: unknown): number | undefined {
  return computeKvLayout(modelInfo)?.perTokenBytes
}

/**
 * Bytes the sliding-window layers' KV cache holds once full, which does not grow
 * with the context window. 0 for models without sliding-window attention, or
 * when the metadata can't say which layers use it (they are then costed per
 * token by `computeKvBytesPerToken` instead).
 */
export function computeSlidingWindowKvBytes(modelInfo: unknown): number {
  return computeKvLayout(modelInfo)?.slidingWindowBytes ?? 0
}

function isNonNegative(value: unknown): value is number {
  return typeof value === 'number' && value >= 0
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean'
}

/**
 * The model_info keys holding per-layer arrays that /api/show left out.
 *
 * Without `verbose`, Ollama before 0.34.1 (including the 0.33.3 NOMAD installs)
 * returns every metadata array as null, and later versions return arrays past
 * 1024 entries as []. Two such arrays decide what the KV cache costs: a hybrid
 * model's per-layer head_count_kv, and Gemma 4's sliding_window_pattern. When
 * either is withheld the caller has to ask again with `verbose`.
 */
export function withheldKvLayoutKeys(modelInfo: unknown): string[] {
  if (!modelInfo || typeof modelInfo !== 'object') return []
  const info = modelInfo as Record<string, unknown>
  const arch = info['general.architecture']
  if (typeof arch !== 'string') return []
  return [`${arch}.attention.head_count_kv`, `${arch}.attention.sliding_window_pattern`].filter(
    (key) => {
      const value = info[key]
      return value === null || (Array.isArray(value) && value.length === 0)
    }
  )
}

/**
 * Fallback KV cost per token when GGUF metadata is unavailable, interpolated
 * from the common architectures at each size. Deliberately pessimistic — an
 * overestimate costs a smaller window, an underestimate costs an OOM at load.
 */
export function estimateKvBytesPerToken(paramBillions: number | undefined): number {
  const b = paramBillions ?? 8
  if (b <= 1.5) return 32 * 1024
  if (b <= 4) return 64 * 1024
  if (b <= 9) return 128 * 1024
  if (b <= 15) return 192 * 1024
  if (b <= 35) return 256 * 1024
  return 512 * 1024
}

/**
 * Fraction of memory left free for weights-adjacent overhead: compute buffers,
 * activations, the graph, and whatever else shares the device. Without this the
 * arithmetic says a window fits right up to the byte and the model fails to load.
 */
const MEMORY_SAFETY_FRACTION = 0.8

export type ContextWindowInputs = {
  /** Trained context length from /api/show. The hard ceiling. */
  modelMaxCtx?: number
  /** num_ctx baked into the modelfile, treated as an author's ceiling hint. */
  modelfileNumCtx?: number
  /** Cost of one token of KV cache, exact or estimated. */
  kvBytesPerToken: number
  /** Memory available for the model, in bytes (VRAM, or a share of system RAM). */
  availableBytes?: number
  /** On-disk size of the weights, in bytes — they occupy the same pool. */
  modelBytes?: number
  /**
   * KV cache that does not grow with the window: the sliding-window layers of
   * Gemma-style models, once their window is full (#1446).
   */
  kvFixedBytes?: number
  /**
   * User choice from `ai.contextWindow`. Against a known memory budget it only
   * ever lowers the result. When the budget is unknown (`availableBytes`
   * undefined — a remote backend) it is the only statement anyone has made about
   * what that machine can hold, so it is honoured up to the model's own limits.
   */
  userCap?: number
  /**
   * Window to settle on when the memory budget is unknown *and* the user has not
   * chosen one. Without it an unknown budget would resolve to the model's full
   * trained context (often 128k+), which is a multi-gigabyte KV cache on a
   * machine we cannot see.
   */
  unknownMemoryDefault?: number
}

export type ContextWindowDecision = {
  contextWindow: number
  /** Which constraint actually bound the result — surfaced in logs and the UI. */
  limitedBy: 'user' | 'model' | 'memory' | 'floor' | 'default'
  affordableTokens?: number
}

/**
 * Decide the context window for a model.
 *
 * The result must be *stable for the life of the process*: Ollama unloads and
 * reloads a model whenever a request asks for a different num_ctx than the
 * loaded instance, which stalls the turn and discards the KV cache. Callers
 * memoize per model; this function is pure so that memoization is safe.
 */
export function resolveContextWindow(inputs: ContextWindowInputs): ContextWindowDecision {
  const ceilings: Array<{ value: number; source: ContextWindowDecision['limitedBy'] }> = []

  if (inputs.modelMaxCtx && inputs.modelMaxCtx > 0) {
    ceilings.push({ value: inputs.modelMaxCtx, source: 'model' })
  }
  if (inputs.modelfileNumCtx && inputs.modelfileNumCtx > 0) {
    ceilings.push({ value: inputs.modelfileNumCtx, source: 'model' })
  }
  if (inputs.userCap && inputs.userCap > 0) {
    ceilings.push({ value: inputs.userCap, source: 'user' })
  }

  let affordableTokens: number | undefined
  if (inputs.availableBytes && inputs.availableBytes > 0 && inputs.kvBytesPerToken > 0) {
    const forKv =
      inputs.availableBytes * MEMORY_SAFETY_FRACTION -
      (inputs.modelBytes ?? 0) -
      (inputs.kvFixedBytes ?? 0)
    affordableTokens = Math.max(0, Math.floor(forKv / inputs.kvBytesPerToken))
    ceilings.push({ value: affordableTokens, source: 'memory' })
  } else if (
    inputs.unknownMemoryDefault &&
    inputs.unknownMemoryDefault > 0 &&
    !(inputs.userCap && inputs.userCap > 0)
  ) {
    // Nothing known about the backend's memory and no instruction from the user:
    // stay modest rather than hand out the model's whole trained context.
    ceilings.push({ value: inputs.unknownMemoryDefault, source: 'default' })
  }

  if (ceilings.length === 0) {
    return { contextWindow: UNKNOWN_BACKEND_CONTEXT, limitedBy: 'default' }
  }

  const binding = ceilings.reduce((lowest, c) => (c.value < lowest.value ? c : lowest))
  const snapped = snapToLadder(binding.value)

  // The floor wins over a *memory* shortfall: a window under 4k is not worth
  // having, and Ollama will offload to host RAM rather than refuse. It must
  // never win over the model itself, though — asking for more than the trained
  // context pushes RoPE past what the weights ever saw and degrades output.
  // tinyllama (trained 2048) is the case that catches this.
  const hardCeiling = Math.min(
    ...[inputs.modelMaxCtx, inputs.modelfileNumCtx, inputs.userCap].filter(
      (v): v is number => typeof v === 'number' && v > 0
    ),
    Number.POSITIVE_INFINITY
  )

  if (snapped <= MIN_CONTEXT) {
    const floored = Math.min(MIN_CONTEXT, hardCeiling)
    return {
      contextWindow: floored,
      limitedBy: floored < MIN_CONTEXT ? 'model' : 'floor',
      affordableTokens,
    }
  }

  return { contextWindow: snapped, limitedBy: binding.source, affordableTokens }
}

/** Parse the `ai.contextWindow` setting. "auto"/unset/garbage all mean "no cap". */
export function parseUserContextCap(raw: string | null | undefined): number | undefined {
  if (!raw || raw === 'auto') return undefined
  const value = Number.parseInt(raw, 10)
  return Number.isFinite(value) && value >= MIN_CONTEXT ? value : undefined
}
