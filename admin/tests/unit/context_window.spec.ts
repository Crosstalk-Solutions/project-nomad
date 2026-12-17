import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MIN_CONTEXT,
  UNKNOWN_BACKEND_CONTEXT,
  CPU_RAM_SHARE,
  computeKvBytesPerToken,
  computeSlidingWindowKvBytes,
  estimateKvBytesPerToken,
  inferenceMemoryBudget,
  parseParameterBillions,
  parseUserContextCap,
  readContextLength,
  readModelfileNumCtx,
  resolveContextWindow,
  snapToLadder,
  withheldKvLayoutKeys,
} from '../../app/utils/context_window.js'

const GB = 2 ** 30
const KIB = 1024

/** Real /api/show model_info for llama3:8b, trimmed to the keys we read. */
const LLAMA3_8B_INFO = {
  'general.architecture': 'llama',
  'llama.attention.head_count': 32,
  'llama.attention.head_count_kv': 8,
  'llama.block_count': 32,
  'llama.context_length': 8192,
  'llama.embedding_length': 4096,
}

test('reads context length via the architecture prefix', () => {
  assert.equal(readContextLength(LLAMA3_8B_INFO), 8192)
})

test('falls back to any *.context_length when architecture is missing', () => {
  assert.equal(readContextLength({ 'qwen3.context_length': 32768 }), 32768)
})

test('readContextLength copes with a Map, and with nothing', () => {
  assert.equal(readContextLength(new Map(Object.entries(LLAMA3_8B_INFO))), 8192)
  assert.equal(readContextLength(undefined), undefined)
  assert.equal(readContextLength({}), undefined)
  assert.equal(readContextLength({ 'llama.block_count': 32 }), undefined)
})

test('reads num_ctx out of the modelfile parameters block', () => {
  assert.equal(readModelfileNumCtx('num_keep 24\nnum_ctx                        16384\nstop "<|eot_id|>"'), 16384)
  assert.equal(readModelfileNumCtx('num_keep 24\nstop "<|eot_id|>"'), undefined)
  assert.equal(readModelfileNumCtx(undefined), undefined)
})

test('computes exact KV bytes per token from GGUF metadata', () => {
  // 2 (K+V) * 32 layers * 8 kv-heads * 128 head_dim * 2 bytes = 128 KiB/token,
  // which puts an 8k window at exactly 1 GiB.
  assert.equal(computeKvBytesPerToken(LLAMA3_8B_INFO), 128 * KIB)
  assert.equal(computeKvBytesPerToken(LLAMA3_8B_INFO)! * 8192, 1 * GB)
})

test('uses grouped-query KV head count, not attention head count', () => {
  // head_count 32 vs head_count_kv 8: using the wrong one overstates cost 4x and
  // would hand every GQA model a quarter of the window it can afford.
  const noGqa = { ...LLAMA3_8B_INFO, 'llama.attention.head_count_kv': 32 }
  assert.equal(computeKvBytesPerToken(noGqa), 4 * computeKvBytesPerToken(LLAMA3_8B_INFO)!)
})

/** GGUF metadata for qwen3.5:0.8b: a scalar KV head count, full attention every 4th layer. */
const QWEN35_08B_INFO = {
  'general.architecture': 'qwen35',
  'qwen35.attention.head_count': 8,
  'qwen35.attention.head_count_kv': 2,
  'qwen35.attention.key_length': 256,
  'qwen35.block_count': 24,
  'qwen35.full_attention_interval': 4,
}

/** GGUF metadata for qwen3.5:122b: KV heads listed per layer, 0 on the linear-attention layers. */
const QWEN35_122B_INFO = {
  'general.architecture': 'qwen35moe',
  'qwen35moe.attention.head_count': 32,
  'qwen35moe.attention.head_count_kv': Array.from({ length: 48 }, (_, i) => (i % 4 === 3 ? 2 : 0)),
  'qwen35moe.attention.key_length': 256,
  'qwen35moe.block_count': 48,
  'qwen35moe.full_attention_interval': 4,
}

test('hybrid attention: only every Nth layer keeps a KV cache (#1406)', () => {
  // 2 (K+V) * 6 full-attention layers * 2 kv-heads * 256 head_dim * 2 bytes.
  assert.equal(computeKvBytesPerToken(QWEN35_08B_INFO), 12 * KIB)
})

test('hybrid attention: per-layer KV head counts are summed (#1406)', () => {
  // 2 (K+V) * (12 layers * 2 kv-heads) * 256 head_dim * 2 bytes. Charging all 48
  // layers at head_count 32 came to 1.5 MiB/token and held the 122b to 8K.
  assert.equal(computeKvBytesPerToken(QWEN35_122B_INFO), 24 * KIB)
})

test('flags the per-layer arrays that /api/show withheld', () => {
  const key = 'qwen35moe.attention.head_count_kv'
  assert.deepEqual(withheldKvLayoutKeys({ ...QWEN35_122B_INFO, [key]: null }), [key])
  assert.deepEqual(withheldKvLayoutKeys({ ...QWEN35_122B_INFO, [key]: [] }), [key])
  assert.deepEqual(withheldKvLayoutKeys(QWEN35_122B_INFO), [])
  assert.deepEqual(withheldKvLayoutKeys(LLAMA3_8B_INFO), [])
  assert.deepEqual(withheldKvLayoutKeys(undefined), [])
  // Gemma 4 through plain /api/show on Ollama 0.33.3: both arrays come back null.
  assert.deepEqual(
    withheldKvLayoutKeys({
      ...GEMMA4_12B_INFO,
      'gemma4.attention.head_count_kv': null,
      'gemma4.attention.sliding_window_pattern': null,
    }),
    ['gemma4.attention.head_count_kv', 'gemma4.attention.sliding_window_pattern']
  )
})

test('a withheld KV head array still counts only full-attention layers', () => {
  const withheld = { ...QWEN35_122B_INFO, 'qwen35moe.attention.head_count_kv': null }
  // Falls back to head_count (32) over the 12 full-attention layers.
  assert.equal(computeKvBytesPerToken(withheld), 2 * 12 * 32 * 256 * 2)
})

/** Every 6th layer global, the other five sliding-window: Gemma 4's layout. */
const GEMMA_PATTERN = (layers: number) => Array.from({ length: layers }, (_, i) => (i + 1) % 6 !== 0)

/** Verbose /api/show model_info for gemma4:12b-it-qat, trimmed to the keys we read. */
const GEMMA4_12B_INFO = {
  'general.architecture': 'gemma4',
  'gemma4.attention.head_count': 16,
  'gemma4.attention.head_count_kv': Array.from({ length: 48 }, (_, i) => ((i + 1) % 6 === 0 ? 1 : 8)),
  'gemma4.attention.key_length': 512,
  'gemma4.attention.key_length_swa': 256,
  'gemma4.attention.shared_kv_layers': 0,
  'gemma4.attention.sliding_window': 1024,
  'gemma4.attention.sliding_window_pattern': GEMMA_PATTERN(48),
  'gemma4.attention.value_length': 512,
  'gemma4.attention.value_length_swa': 256,
  'gemma4.block_count': 48,
  'gemma4.context_length': 262144,
}

/** Verbose /api/show model_info for gemma4:e4b: scalar KV heads, last 18 layers share a cache. */
const GEMMA4_E4B_INFO = {
  'general.architecture': 'gemma4',
  'gemma4.attention.head_count': 8,
  'gemma4.attention.head_count_kv': 2,
  'gemma4.attention.key_length': 512,
  'gemma4.attention.key_length_swa': 256,
  'gemma4.attention.shared_kv_layers': 18,
  'gemma4.attention.sliding_window': 512,
  'gemma4.attention.sliding_window_pattern': GEMMA_PATTERN(42),
  'gemma4.attention.value_length': 512,
  'gemma4.attention.value_length_swa': 256,
  'gemma4.block_count': 42,
  'gemma4.context_length': 131072,
}

/** /api/show model_info for gemma3:4b: a sliding window but no per-layer pattern. */
const GEMMA3_4B_INFO = {
  'general.architecture': 'gemma3',
  'gemma3.attention.head_count': 8,
  'gemma3.attention.head_count_kv': 4,
  'gemma3.attention.key_length': 256,
  'gemma3.attention.sliding_window': 1024,
  'gemma3.attention.value_length': 256,
  'gemma3.block_count': 34,
  'gemma3.context_length': 131072,
}

const MIB = 2 ** 20

test('sliding window: only the global layers grow with the context (#1446)', () => {
  // 2 (K+V) * 8 global layers * 1 kv-head * 512 head_dim * 2 bytes. Charging all
  // 48 layers at head_count 16 came to 1.5 MiB/token and floored the 12b at 4K.
  assert.equal(computeKvBytesPerToken(GEMMA4_12B_INFO), 16 * KIB)
  // The 40 sliding-window layers hold 1024 tokens of 8 kv-heads at 256 apiece.
  assert.equal(computeSlidingWindowKvBytes(GEMMA4_12B_INFO), 40 * 8 * (256 + 256) * 2 * 1024)
  assert.equal(computeSlidingWindowKvBytes(GEMMA4_12B_INFO), 320 * MIB)
})

test('sliding window: layers sharing an earlier cache keep none (#1446)', () => {
  // Layers 24-41 reuse earlier caches. Of layers 0-23, 4 are global and 20 slide.
  // Measured on an RTX 5060 at f16: ~18 KiB/token from 4K to 64K.
  assert.equal(computeKvBytesPerToken(GEMMA4_E4B_INFO), 4 * 2 * (512 + 512) * 2)
  assert.equal(computeKvBytesPerToken(GEMMA4_E4B_INFO), 16 * KIB)
  assert.equal(computeSlidingWindowKvBytes(GEMMA4_E4B_INFO), 20 * 2 * (256 + 256) * 2 * 512)
})

test('sliding window: Gemma 3 has no pattern key, so its fixed 5:1 layout is assumed', () => {
  // 5 global layers of 34. Measured on an RTX 5060 at f16: ~21 KiB/token.
  assert.equal(computeKvBytesPerToken(GEMMA3_4B_INFO), 5 * 4 * (256 + 256) * 2)
  assert.equal(computeKvBytesPerToken(GEMMA3_4B_INFO), 20 * KIB)
  assert.equal(computeSlidingWindowKvBytes(GEMMA3_4B_INFO), 29 * 4 * (256 + 256) * 2 * 1024)
})

test('sliding window: a withheld pattern charges every layer per token, never less', () => {
  const withheld = { ...GEMMA4_12B_INFO, 'gemma4.attention.sliding_window_pattern': null }
  // #1432's number: all 48 layers, 328 kv-heads in total, at the global head size.
  assert.equal(computeKvBytesPerToken(withheld), 2 * (40 * 8 + 8 * 1) * 512 * 2)
  assert.equal(computeSlidingWindowKvBytes(withheld), 0)
})

test('models without a sliding window have no fixed KV cost', () => {
  assert.equal(computeSlidingWindowKvBytes(LLAMA3_8B_INFO), 0)
  assert.equal(computeSlidingWindowKvBytes(QWEN35_122B_INFO), 0)
  assert.equal(computeSlidingWindowKvBytes(undefined), 0)
})

test('KV computation returns undefined on incomplete metadata', () => {
  assert.equal(computeKvBytesPerToken({ 'general.architecture': 'llama' }), undefined)
  assert.equal(computeKvBytesPerToken({}), undefined)
  assert.equal(computeKvBytesPerToken(undefined), undefined)
})

test('sliding-window KV is taken off the memory before dividing by the per-token cost', () => {
  const inputs = { modelMaxCtx: 262144, kvBytesPerToken: 16 * KIB, availableBytes: 4 * GB }
  const without = resolveContextWindow(inputs)
  const withFixed = resolveContextWindow({ ...inputs, kvFixedBytes: 320 * MIB })
  assert.equal(without.affordableTokens, Math.floor((4 * GB * 0.8) / (16 * KIB)))
  assert.equal(withFixed.affordableTokens, Math.floor((4 * GB * 0.8 - 320 * MIB) / (16 * KIB)))
})

test('gemma4:12b on the #1446 reporter\'s 12 GB card gets a usable window', () => {
  // The reporter's log: "1536 KiB/token KV, ~2007 affordable", so ~2.9 GiB was left
  // for the KV cache after the weights.
  const forKv = 2007 * 1536 * KIB
  const d = resolveContextWindow({
    modelMaxCtx: 262144,
    kvBytesPerToken: computeKvBytesPerToken(GEMMA4_12B_INFO)!,
    kvFixedBytes: computeSlidingWindowKvBytes(GEMMA4_12B_INFO),
    availableBytes: forKv / 0.8,
  })
  assert.equal(d.contextWindow, 131072)
  assert.equal(d.limitedBy, 'memory')
})

test('KV estimate falls back by parameter size, monotonically', () => {
  assert.ok(estimateKvBytesPerToken(1) < estimateKvBytesPerToken(8))
  assert.ok(estimateKvBytesPerToken(8) < estimateKvBytesPerToken(70))
  // Unknown size is treated as mid-range rather than free.
  assert.equal(estimateKvBytesPerToken(undefined), estimateKvBytesPerToken(8))
})

test('parses parameter size from details, falling back to the tag name', () => {
  assert.equal(parseParameterBillions('8.0B'), 8)
  assert.equal(parseParameterBillions('1.5B'), 1.5)
  assert.equal(parseParameterBillions(undefined, 'qwen2.5:0.5b'), 0.5)
  assert.equal(parseParameterBillions(undefined, 'llama3.2:3b'), 3)
  // The case the old name-regex got wrong: no size in the name at all. Better to
  // say "unknown" than to silently assume 8B.
  assert.equal(parseParameterBillions(undefined, 'phi3'), undefined)
})

test('snaps down to a ladder rung', () => {
  assert.equal(snapToLadder(9000), 8192)
  assert.equal(snapToLadder(8192), 8192)
  assert.equal(snapToLadder(100), MIN_CONTEXT)
})

test('the model trained context is a hard ceiling', () => {
  const d = resolveContextWindow({
    modelMaxCtx: 8192,
    kvBytesPerToken: 128 * KIB,
    availableBytes: 80 * GB,
  })
  assert.equal(d.contextWindow, 8192)
  assert.equal(d.limitedBy, 'model')
})

test('never exceeds trained context even to reach the floor', () => {
  // tinyllama trains to 2048. Requesting 4096 pushes RoPE past anything the
  // weights saw; a smaller-than-floor window is the correct answer here.
  const d = resolveContextWindow({
    modelMaxCtx: 2048,
    kvBytesPerToken: 22 * KIB,
    availableBytes: 8 * GB,
  })
  assert.equal(d.contextWindow, 2048)
  assert.equal(d.limitedBy, 'model')
})

test('memory limits the window when the model would allow more', () => {
  // gemma-class KV cost against a small card.
  const d = resolveContextWindow({
    modelMaxCtx: 262144,
    kvBytesPerToken: 1536 * KIB,
    availableBytes: 24 * GB,
    modelBytes: 7.6 * GB,
  })
  assert.ok(d.contextWindow < 262144)
  assert.ok(d.contextWindow >= MIN_CONTEXT)
})

test('a user cap only ever lowers the result', () => {
  const capped = resolveContextWindow({
    modelMaxCtx: 131072,
    kvBytesPerToken: 112 * KIB,
    availableBytes: 24 * GB,
    userCap: 8192,
  })
  assert.equal(capped.contextWindow, 8192)
  assert.equal(capped.limitedBy, 'user')

  // A cap above what the model or memory allows must not raise anything.
  const notRaised = resolveContextWindow({
    modelMaxCtx: 8192,
    kvBytesPerToken: 128 * KIB,
    availableBytes: 24 * GB,
    userCap: 131072,
  })
  assert.equal(notRaised.contextWindow, 8192)
})

test('weights are subtracted from the memory pool', () => {
  const inputs = { modelMaxCtx: 131072, kvBytesPerToken: 128 * KIB, availableBytes: 8 * GB }
  const withoutWeights = resolveContextWindow(inputs)
  const withWeights = resolveContextWindow({ ...inputs, modelBytes: 5 * GB })
  assert.ok(withWeights.contextWindow < withoutWeights.contextWindow)
})

test('falls back to a conservative default when nothing is known', () => {
  const d = resolveContextWindow({ kvBytesPerToken: 128 * KIB })
  assert.equal(d.contextWindow, UNKNOWN_BACKEND_CONTEXT)
  assert.equal(d.limitedBy, 'default')
})

test('the resolver is deterministic — the same inputs give the same window', () => {
  // Stability is the whole point: a window that varies between requests makes
  // Ollama unload and reload the model, stalling the turn and dropping the KV cache.
  const inputs = {
    modelMaxCtx: 131072,
    kvBytesPerToken: 128 * KIB,
    availableBytes: 8 * GB,
    modelBytes: 4.7 * GB,
  }
  const first = resolveContextWindow(inputs)
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(resolveContextWindow(inputs), first)
  }
})

test('parses the user context cap setting', () => {
  assert.equal(parseUserContextCap('16384'), 16384)
  assert.equal(parseUserContextCap('auto'), undefined)
  assert.equal(parseUserContextCap(null), undefined)
  assert.equal(parseUserContextCap(''), undefined)
  assert.equal(parseUserContextCap('nonsense'), undefined)
  // Below the floor is meaningless; treat it as unset rather than crippling chat.
  assert.equal(parseUserContextCap('512'), undefined)
})

// ---------------------------------------------------------------------------
// Remote backends (#1547): this host's memory says nothing about the machine
// that is actually running the model.
// ---------------------------------------------------------------------------

test('a local backend budgets against VRAM, else a share of host RAM', () => {
  assert.equal(
    inferenceMemoryBudget({
      remoteBackend: false,
      localVramBytes: 12 * GB,
      hostTotalBytes: 64 * GB,
    }),
    12 * GB
  )
  assert.equal(
    inferenceMemoryBudget({ remoteBackend: false, hostTotalBytes: 16 * GB }),
    16 * GB * CPU_RAM_SHARE
  )
  assert.equal(
    inferenceMemoryBudget({ remoteBackend: false, localVramBytes: 0, hostTotalBytes: 16 * GB }),
    16 * GB * CPU_RAM_SHARE
  )
})

test('a remote backend has no memory budget this host can measure', () => {
  assert.equal(inferenceMemoryBudget({ remoteBackend: true, hostTotalBytes: 4 * GB }), undefined)
  // A local Ollama container left running beside a remote URL is not the one
  // doing inference, so its VRAM must not leak into the budget either.
  assert.equal(
    inferenceMemoryBudget({
      remoteBackend: true,
      localVramBytes: 16 * GB,
      hostTotalBytes: 32 * GB,
    }),
    undefined
  )
})

/** qwen-class 9B at Q4: ~6 GiB of weights, 128k trained context. */
const REMOTE_9B = { modelMaxCtx: 131072, kvBytesPerToken: 144 * KIB, modelBytes: 6 * GB }

test('regression #1547: a small NOMAD host used to pin a remote model to the floor', () => {
  // What the old code computed for a 4 GB NOMAD VM in front of a remote GPU box:
  // half of host RAM as the budget, minus 6 GiB of weights, leaves nothing.
  const before = resolveContextWindow({
    ...REMOTE_9B,
    availableBytes: 4 * GB * CPU_RAM_SHARE,
    userCap: 32768,
  })
  assert.equal(before.contextWindow, MIN_CONTEXT)
  assert.equal(before.limitedBy, 'floor')

  // With the budget correctly reported as unknown, the user's choice stands.
  const after = resolveContextWindow({
    ...REMOTE_9B,
    availableBytes: inferenceMemoryBudget({ remoteBackend: true, hostTotalBytes: 4 * GB }),
    userCap: 32768,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.equal(after.contextWindow, 32768)
  assert.equal(after.limitedBy, 'user')
  assert.equal(after.affordableTokens, undefined)
})

test('a remote backend on "auto" settles on the modest default, not the trained maximum', () => {
  const d = resolveContextWindow({
    ...REMOTE_9B,
    availableBytes: undefined,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.equal(d.contextWindow, UNKNOWN_BACKEND_CONTEXT)
  assert.equal(d.limitedBy, 'default')
})

test('a remote backend still never exceeds what the model was trained for', () => {
  // The user's choice is honoured only up to the trained context...
  const capped = resolveContextWindow({
    modelMaxCtx: 8192,
    kvBytesPerToken: 128 * KIB,
    availableBytes: undefined,
    userCap: 131072,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.equal(capped.contextWindow, 8192)
  assert.equal(capped.limitedBy, 'model')

  // ...a modelfile num_ctx is still respected as the author's ceiling...
  const modelfile = resolveContextWindow({
    modelMaxCtx: 131072,
    modelfileNumCtx: 16384,
    kvBytesPerToken: 128 * KIB,
    availableBytes: undefined,
    userCap: 65536,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.equal(modelfile.contextWindow, 16384)
  assert.equal(modelfile.limitedBy, 'model')

  // ...and the tinyllama case holds on "auto" too: below the default and the floor.
  const tiny = resolveContextWindow({
    modelMaxCtx: 2048,
    kvBytesPerToken: 22 * KIB,
    availableBytes: undefined,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.equal(tiny.contextWindow, 2048)
  assert.equal(tiny.limitedBy, 'model')
})

test('the unknown-memory default never applies when the budget is known', () => {
  // Local backend with plenty of VRAM: the default must not drag the window down.
  const d = resolveContextWindow({
    modelMaxCtx: 131072,
    kvBytesPerToken: 128 * KIB,
    availableBytes: 24 * GB,
    modelBytes: 5 * GB,
    unknownMemoryDefault: UNKNOWN_BACKEND_CONTEXT,
  })
  assert.ok(d.contextWindow > UNKNOWN_BACKEND_CONTEXT)
  assert.equal(d.limitedBy, 'memory')
})
