import type { KbIngestStateValue } from '../../types/kb_ingest_state.js'

// Synthetic observations only. Numeric IDs are opaque fixture tokens, unique across
// stores. Paths, fingerprints, collection names and profiles never enter the report.
type Origin = 'upload' | 'zim' | 'system' | 'eval'
type Intent = 'on' | 'off' | 'unknown'
type Status = 'complete' | 'truncated' | 'unavailable' | 'error'
type Store<T> = { status: Status; total: number | null; items: readonly T[] }
type Source = { id: number; root: number; origin: Origin; alias: string }
type Flags = { active: boolean | null; collection: string | null | undefined }

export interface IndexRecipe {
  model: string
  digest: string
  dimension: number
  metric: string
  extractor: string
  chunker: string
  transform: string
}

// Current identity and validation facts are hypothetical. Never derive them from
// a legacy row, sampled vector, version string or a matching path.
interface Identity {
  document: number
  revision: number
  generation: number
  fingerprint: string
  recipe: IndexRecipe | null
}

export interface FileFact extends Source {
  normalized: string
  source: string
  fingerprint: string | null
  current?: Identity
  verifiedMoveFrom?: { alias: string; source: string }
  risk?: 'path_reused' | 'legacy_scan' | 'cleanup_failed' | 'replaced'
  intent: Intent
  priorAccess: 'allowed' | 'denied' | 'unknown'
  exclusionsVerified: boolean
  safeLegacyReader: boolean
}

export interface RowFact extends Source, Flags {
  state: KbIngestStateValue
}

export interface VectorFact extends Source, Flags {
  // alias is the observed vector source, which can be lossy.
  payload: 'early' | 'collection' | 'active' | 'unknown'
  // Observed points and independently expected chunks in this source generation.
  // Each expected chunk needs one point. Equal counts cannot prove completion.
  points: number | null
  chunks: number | null
  complete: boolean
  archiveComplete?: boolean
  built?: Identity
  remnant?: 'replaced' | 'removed'
}

export interface JobFact extends Source {
  state: 'queued' | 'running' | 'stale' | 'failed_cleanup'
  revision: number | null
}

export interface LegacyInventory {
  version: string | null
  schema: 'pre_table' | 'applied' | 'unknown'
  roots: readonly {
    id: number
    state: 'readable' | 'unmounted' | 'missing' | 'unreadable' | 'unknown'
  }[]
  settings: {
    policy: 'Always' | 'Manual' | 'unset' | 'unavailable'
    globalRag: boolean | null
    provider: 'local' | 'remote' | 'disabled' | 'unknown'
  }
  headroom: 'sufficient' | 'insufficient' | 'unknown'
  files: Store<FileFact>
  rows: Store<RowFact>
  jobs: Store<JobFact>
  vectors: Omit<Store<VectorFact>, 'items'> & {
    pageCount: number | null
    pages: readonly { number: number; groups: readonly VectorFact[] }[]
    points: number | null
    chunks: number | null
  }
  tombstones: readonly (Source & { document: number })[]
}

type Disposition =
  | 'reuse_candidate'
  | 'legacy_local_candidate'
  | 'exclusion_preserved'
  | 'hold'
  | 'no_prior_ai'
  | 'unavailable'
  | 'conflict'
  | 'deleted'
  | 'system'
  | 'eval'

interface Group {
  file?: FileFact
  rows: RowFact[]
  vectors: VectorFact[]
  jobs: JobFact[]
  ambiguous: boolean
}

function group(file?: FileFact): Group {
  return { file, rows: [], vectors: [], jobs: [], ambiguous: false }
}

const key = (root: number, alias: string) => JSON.stringify([root, alias])

// Keep independent files even when several claim a single alias. Assign each
// other observation exactly once, including observations with no unique match.
function match(input: LegacyInventory, vectors: readonly VectorFact[]) {
  const groups = input.files.items.map(group)
  const raw = new Map<string, Group>()
  const normalized = new Map<string, Group>()
  const sources = new Map<string, Group>()
  const documents = new Map<string, Group>()

  function index(map: Map<string, Group>, id: string, target: Group) {
    const previous = map.get(id)
    if (previous && previous !== target) {
      previous.ambiguous = target.ambiguous = true
    } else map.set(id, target)
  }

  for (const target of groups) {
    const file = target.file!
    index(raw, key(file.root, file.alias), target)
    index(normalized, key(file.root, file.normalized), target)
    index(sources, key(file.root, file.source), target)
    if (file.current) index(documents, String(file.current.document), target)
    if (file.verifiedMoveFrom) {
      index(raw, key(file.root, file.verifiedMoveFrom.alias), target)
      index(sources, key(file.root, file.verifiedMoveFrom.source), target)
    }
    if (!file.alias.trim() || !file.source.trim() || !file.normalized.trim())
      target.ambiguous = true
  }

  function locate(map: Map<string, Group>, fact: Source) {
    const target = map.get(key(fact.root, fact.alias))
    if (target && !target.ambiguous) return target
    const exception = group()
    exception.ambiguous = !!target
    groups.push(exception)
    return exception
  }

  for (const row of input.rows.items) locate(raw, row).rows.push(row)
  for (const vector of vectors) locate(sources, vector).vectors.push(vector)
  for (const job of input.jobs.items) locate(raw, job).jobs.push(job)
  return groups
}

function validCount(n: number | null): n is number {
  return n !== null && Number.isSafeInteger(n) && n >= 0
}

function compareRecipe(required: IndexRecipe | null, built: IndexRecipe | null) {
  if (!required || !built) return 'unknown'
  const keys = ['model', 'digest', 'metric', 'extractor', 'chunker', 'transform'] as const
  if (
    !validCount(required.dimension) ||
    required.dimension === 0 ||
    keys.some((k) => !required[k]?.trim() || !built[k]?.trim())
  )
    return 'invalid'
  return required.dimension === built.dimension && keys.every((k) => required[k] === built[k])
    ? 'match'
    : 'mismatch'
}

// This assesses a possible local index only. No grants, job descriptions or
// credentials are accepted or produced.
function assess(
  g: Group,
  input: LegacyInventory,
  complete: boolean,
  deletedDocs: ReadonlySet<number>,
  deletedPaths: ReadonlySet<string>
) {
  const { file, rows, vectors, jobs } = g
  const row = rows[0]
  const vector = vectors[0]
  const current = file?.current
  const built = vector?.built
  const facts = [...(file ? [file] : []), ...rows, ...vectors, ...jobs]
  const first = facts[0]
  const reasons = new Set<string>()
  const { globalRag, provider } = input.settings
  if (globalRag === false) reasons.add('global_off')
  if (file?.priorAccess === 'denied') reasons.add('prior_denial')
  if (file?.intent === 'off') reasons.add('ai_off')
  if (!file || file.intent === 'unknown') reasons.add('intent_unknown')
  if (file?.risk) reasons.add(file.risk)
  if (file?.verifiedMoveFrom) reasons.add('verified_move')
  for (const job of jobs) {
    reasons.add(job.state)
    if (current && job.revision !== current.revision) reasons.add('job_revision_unverified')
  }
  for (const v of vectors) {
    if (v.remnant) reasons.add(v.remnant)
    if (typeof v.active !== 'boolean') reasons.add('active_unknown')
  }
  if ([...rows, ...vectors].some((r) => r.active === false)) reasons.add('inactive')
  if (!file) reasons.add('unmapped')
  // A tombstone follows the document. A path alone is a clue, never proof
  // against an independently identified re-import at the same location.
  const doc = current?.document
  const deleted = doc !== undefined && deletedDocs.has(doc)
  if (deleted || vectors.some((v) => v.built && deletedDocs.has(v.built.document))) {
    reasons.add('evidence_after_tombstone')
  }
  if (doc === undefined && facts.some((f) => deletedPaths.has(key(f.root, f.alias)))) {
    reasons.add('tombstoned_path')
    if (file) g.ambiguous = true
  }
  if (deleted && jobs.length) reasons.add('late_work')
  if (!complete) reasons.add('incomplete_inventory')

  function result(disposition: Disposition, reason: string) {
    reasons.add(reason)
    return {
      id: first.id,
      origin: first.origin,
      observations: {
        file: file?.id ?? null,
        rows: rows.map((r) => r.id).sort(numeric),
        vectors: vectors.map((v) => v.id).sort(numeric),
        jobs: jobs.map((j) => j.id).sort(numeric),
        states: rows.map((r) => r.state).sort(),
        payloads: vectors.map((v) => v.payload).sort(),
      },
      intent: file?.intent ?? 'unknown',
      priorAccess: file?.priorAccess ?? 'unknown',
      disposition,
      reasons: [...reasons].sort(),
    }
  }

  if (deleted) return result('deleted', 'tombstone')
  if (g.ambiguous || file?.risk === 'path_reused') return result('conflict', 'ambiguous_alias')
  if (facts.some((f) => f.origin !== first.origin)) return result('conflict', 'origin_drift')
  if (first.origin === 'system' || first.origin === 'eval') return result(first.origin, 'separate')
  if (rows.length > 1 || vectors.length > 1) return result('conflict', 'multiple_matches')
  if (!complete) return result('unavailable', 'incomplete_inventory')
  if (!file) return result('hold', 'original_missing')
  if (row && vector && (row.active !== vector.active || row.collection !== vector.collection)) {
    return result('conflict', 'flag_drift')
  }
  if (jobs.length || file.risk || vector?.remnant) return result('hold', 'lifecycle_unresolved')
  if (!vector) {
    if (row?.state === 'indexed') return result('hold', 'vectors_missing')
    return result('no_prior_ai', row?.state ?? 'disk_only')
  }
  if (row && row.state !== 'indexed') return result('conflict', 'state_drift')
  if (provider !== 'local') return result('hold', 'local_provider_unavailable')
  if (vector.payload === 'unknown') return result('hold', 'payload_unknown')
  // Early payloads had neither field. Collection-era payloads had no active flag.
  // null is an absent active observation, undefined an unobserved collection.
  if (
    (vector.payload === 'early' && vector.collection !== undefined) ||
    (vector.payload !== 'active' && vector.active !== null)
  ) {
    return result('hold', 'flag_absent_in_payload')
  }

  // Ingestion intent alone cannot prove exclusion from retrieval. Global off
  // must not resolve an otherwise unproven per-document scope.
  const documentExcluded = vector.active === false || file.priorAccess === 'denied'
  const excluded = globalRag === false || documentExcluded
  if (
    typeof vector.active !== 'boolean' ||
    vector.collection === undefined ||
    (file.priorAccess !== 'allowed' && file.priorAccess !== 'denied') ||
    !file.exclusionsVerified ||
    (!documentExcluded && file.intent === 'off')
  ) {
    return result('hold', 'scope_unproven')
  }
  if (
    !vector.complete ||
    !vector.points ||
    !vector.chunks ||
    (file.origin === 'zim' && !vector.archiveComplete)
  )
    return result('hold', 'partial_index')
  if (vector.points !== vector.chunks) return result('hold', 'count_mismatch')
  if (
    !current ||
    !built ||
    !file.fingerprint?.trim() ||
    ![current.document, current.revision, current.generation].every(
      (n) => validCount(n) && n > 0
    ) ||
    current.document !== built.document ||
    current.revision !== built.revision ||
    current.fingerprint !== file.fingerprint ||
    built.fingerprint !== file.fingerprint
  )
    return result('hold', 'revision_unproven')
  if (current.generation !== built.generation) return result('hold', 'stale_generation')
  const recipe = compareRecipe(current.recipe, built.recipe)
  // Preserve a verified exclusion only after checking the index independently.
  // A restricted reader cannot resolve missing provenance for an excluded index.
  if (excluded) {
    if (recipe === 'match') return result('exclusion_preserved', 'exclusion_preserved')
  } else if (recipe === 'match') {
    return result('reuse_candidate', 'verified_index')
  } else if (recipe === 'unknown' && file.safeLegacyReader) {
    return result('legacy_local_candidate', 'restricted_reader_verified')
  }
  return result('hold', recipe === 'unknown' ? 'recipe_unknown' : 'recipe_mismatch')
}

const numeric = (a: number, b: number) => a - b

export function classifyLegacyInventory(input: LegacyInventory) {
  const { files, rows, vectors, jobs, roots, settings, tombstones } = input
  const allVectors = vectors.pages.flatMap((p) => p.groups)
  const observations = [...files.items, ...rows.items, ...allVectors, ...jobs.items, ...tombstones]
  const matched = match(input, allVectors)
  const issues: string[] = []
  const mounted = new Set(roots.filter((r) => r.state === 'readable').map((r) => r.id))
  const rootOk =
    roots.length > 0 &&
    mounted.size === roots.length &&
    observations.every((f) => mounted.has(f.root))
  if (!rootOk) issues.push('root_unverified')
  if (input.schema === 'unknown' || (input.schema === 'pre_table' && rows.items.length)) {
    issues.push('schema_unverified')
  }
  if (
    settings.policy === 'unavailable' ||
    typeof settings.globalRag !== 'boolean' ||
    settings.provider === 'unknown'
  )
    issues.push('settings_unavailable')
  const seen = new Set<number>()
  const repeated = new Set<number>()
  for (const { id } of observations) {
    if (seen.has(id)) repeated.add(id)
    seen.add(id)
  }
  if (repeated.size) issues.push('duplicate_observation')
  const distinct = (items: readonly Source[]) => !items.some((item) => repeated.has(item.id))

  const pageNumbers = new Set(vectors.pages.map((p) => p.number))
  const pagesOk =
    pageNumbers.size === vectors.pageCount &&
    pageNumbers.size === vectors.pages.length &&
    vectors.pages.every(
      (p) => Number.isInteger(p.number) && p.number >= 1 && p.number <= pageNumbers.size
    )
  if (!pagesOk) issues.push('page_gap_or_duplicate')

  // Check both the independent store total and the number actually assigned to
  // records (including exceptions). A partial observation is never a final total.
  function count(
    name: string,
    store: { status: Status; total: number | null },
    observed: number,
    accounted: number,
    valid = true
  ) {
    const reconciled =
      valid &&
      store.status === 'complete' &&
      validCount(observed) &&
      observed === store.total &&
      observed === accounted
    if (!reconciled)
      issues.push(name + '_' + (store.status === 'complete' ? 'unreconciled' : store.status))
    return { observed, accounted, total: reconciled ? observed : null }
  }
  const assigned = matched.flatMap((g) => g.vectors)
  const groups = count(
    'groups',
    vectors,
    allVectors.length,
    assigned.length,
    pagesOk && distinct(allVectors)
  )
  function sum(field: 'points' | 'chunks') {
    const known = allVectors.every((v) => validCount(v[field]))
    const add = (n: number, v: VectorFact) => n + (validCount(v[field]) ? v[field] : 0)
    return count(
      field,
      { status: vectors.status, total: vectors[field] },
      allVectors.reduce(add, 0),
      assigned.reduce(add, 0),
      known && groups.total !== null
    )
  }
  const totals = {
    files: count(
      'files',
      files,
      files.items.length,
      matched.filter((g) => g.file).length,
      rootOk && distinct(files.items)
    ),
    rows: count(
      'rows',
      rows,
      rows.items.length,
      matched.reduce((n, g) => n + g.rows.length, 0),
      distinct(rows.items)
    ),
    groups,
    points: sum('points'),
    chunks: sum('chunks'),
    jobs: count(
      'jobs',
      jobs,
      jobs.items.length,
      matched.reduce((n, g) => n + g.jobs.length, 0),
      distinct(jobs.items)
    ),
  }
  const complete = issues.length === 0
  const deletedDocs = new Set(tombstones.map((t) => t.document))
  const deletedPaths = new Set(tombstones.map((t) => key(t.root, t.alias)))
  const records = matched
    .map((g) => assess(g, input, complete, deletedDocs, deletedPaths))
    .sort((a, b) => {
      if (a.id !== b.id) return a.id - b.id
      // Keep even invalid, duplicated observations reproducible.
      const x = JSON.stringify(a)
      const y = JSON.stringify(b)
      return x < y ? -1 : x > y ? 1 : 0
    })

  const unresolved = records.filter(
    (r) =>
      r.observations.jobs.length > 0 ||
      r.reasons.includes('evidence_after_tombstone') ||
      r.reasons.includes('tombstoned_path') ||
      ['conflict', 'hold', 'unavailable'].includes(r.disposition)
  )
  const observedDocumentCandidates = records.filter(
    (r) =>
      r.observations.file !== null &&
      r.origin === 'upload' &&
      !repeated.has(r.id) &&
      !['conflict', 'deleted'].includes(r.disposition)
  ).length
  if (input.headroom !== 'sufficient') issues.push('headroom_' + input.headroom)
  return {
    schema: input.schema,
    versionKnown: !!input.version,
    settings: {
      policy: settings.policy,
      globalRag: settings.globalRag,
      provider: settings.provider,
    },
    legacyTextChoice: 'pending',
    futureAutomaticAi: false,
    grantsCreated: 0,
    totals,
    confirmedDeleted: tombstones.map((t) => t.id).sort(numeric),
    observedDocumentCandidates,
    documentCandidates: complete ? observedDocumentCandidates : null,
    ambiguous: records.filter((r) => r.disposition === 'conflict').length,
    unmapped: records.filter((r) => r.observations.file === null).length,
    unresolved: unresolved.length,
    issues,
    // Fixture diagnostic only. A real cutover also requires separate recovery evidence.
    readyToProceed: issues.length === 0 && unresolved.length === 0,
    records,
  }
}
