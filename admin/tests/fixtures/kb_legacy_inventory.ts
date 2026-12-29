import type {
  FileFact,
  IndexRecipe,
  JobFact,
  LegacyInventory,
  RowFact,
  VectorFact,
} from '../../app/utils/kb_legacy_inventory.js'

// Positive defaults describe a hypothetical verified index. Legacy rows and paths
// cannot establish prior access, exclusions, current/built identity or reader safety.
// Every observation has its own token. No fixture reads files or captures a clock.
const shape: IndexRecipe = {
  model: 'm1',
  digest: 'd1',
  dimension: 3,
  metric: 'cosine',
  extractor: 'e1',
  chunker: 'c1',
  transform: 'prefix+a',
}
function identity() {
  return { document: 10, revision: 2, generation: 4, fingerprint: 'b1', recipe: { ...shape } }
}

const source = { root: 1, origin: 'upload', alias: 'alpha' } as const

export function file(changes: Partial<FileFact> = {}): FileFact {
  return {
    ...source,
    id: 1,
    normalized: 'alpha',
    source: 'alpha',
    fingerprint: 'b1',
    current: identity(),
    intent: 'unknown',
    priorAccess: 'allowed',
    exclusionsVerified: true,
    safeLegacyReader: false,
    ...changes,
  }
}

export function row(changes: Partial<RowFact> = {}): RowFact {
  return { ...source, id: 2, state: 'indexed', active: true, collection: null, ...changes }
}

export function vector(changes: Partial<VectorFact> = {}): VectorFact {
  return {
    ...source,
    id: 3,
    payload: 'active',
    active: true,
    collection: null,
    points: 3,
    chunks: 3,
    complete: true,
    built: identity(),
    ...changes,
  }
}

export function job(changes: Partial<JobFact> = {}): JobFact {
  return { ...source, id: 4, state: 'queued', revision: 2, ...changes }
}

export function store<T>(...items: T[]) {
  return { status: 'complete' as const, total: items.length, items }
}

export function pages(...groups: (readonly VectorFact[])[]): LegacyInventory['vectors'] {
  const all = groups.flat()
  return {
    status: 'complete',
    total: all.length,
    pageCount: groups.length,
    pages: groups.map((items, i) => ({ number: i + 1, groups: items })),
    points: all.reduce((n, v) => n + (v.points ?? 0), 0),
    chunks: all.reduce((n, v) => n + (v.chunks ?? 0), 0),
  }
}

export function inventory(changes: Partial<LegacyInventory> = {}): LegacyInventory {
  return {
    version: 'sample',
    schema: 'applied',
    roots: [{ id: 1, state: 'readable' }],
    settings: { policy: 'unset', globalRag: true, provider: 'local' },
    headroom: 'sufficient',
    files: store(file()),
    rows: store(row()),
    vectors: pages([vector()]),
    jobs: store<JobFact>(),
    tombstones: [],
    ...changes,
  }
}

export function empty(): LegacyInventory {
  return inventory({ files: store<FileFact>(), rows: store<RowFact>(), vectors: pages([]) })
}

export function mixed(): LegacyInventory {
  return inventory({
    files: store(
      file(),
      file({
        id: 5,
        alias: 'beta',
        source: 'beta',
        normalized: 'beta',
        current: undefined,
        priorAccess: 'unknown',
        exclusionsVerified: false,
      })
    ),
    rows: store(row(), row({ id: 6, alias: 'beta', state: 'failed' })),
    vectors: pages(
      [vector()],
      [vector({ id: 7, alias: 'gamma', origin: 'eval', built: undefined })]
    ),
    jobs: store(job({ id: 8, alias: 'delta', state: 'stale' })),
  })
}
