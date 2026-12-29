import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  classifyLegacyInventory as classify,
  type LegacyInventory,
  type VectorFact,
} from '../../app/utils/kb_legacy_inventory.js'
import { sanitizeFilename } from '../../app/utils/fs.js'
import {
  empty,
  file,
  inventory,
  job,
  mixed,
  pages,
  row,
  store,
  vector,
} from '../fixtures/kb_legacy_inventory.js'

function check(
  input: LegacyInventory,
  expected: ReturnType<typeof classify>['records'][number]['disposition'],
  reason: string
) {
  const report = classify(input)
  assert.equal(report.records.length, 1)
  const record = report.records[0]
  assert.equal(record.disposition, expected)
  assert.ok(record.reasons.includes(reason), JSON.stringify(record.reasons))
  assert.equal(report.grantsCreated, 0)
  assert.equal(report.futureAutomaticAi, false)
  assert.equal(report.legacyTextChoice, 'pending')
  if (['hold', 'unavailable', 'conflict'].includes(expected))
    assert.equal(report.readyToProceed, false)
  return record
}

const noRows = empty().rows
const noFiles = empty().files
const noVectors = pages([])
const withVector = (changes: Partial<VectorFact>) =>
  inventory({ vectors: pages([vector(changes)]) })
const built = vector().built!

test('U01 complete exact evidence can preserve local retrieval without inferring intent', () => {
  const record = check(inventory(), 'reuse_candidate', 'verified_index')
  assert.equal(record.intent, 'unknown')
  assert.equal(record.priorAccess, 'allowed')
  assert.equal(classify(inventory()).readyToProceed, true)
  check(withVector({ built: undefined }), 'hold', 'revision_unproven')
  check(inventory({ files: store(file({ current: undefined })) }), 'hold', 'revision_unproven')
})

test('U02 unknown recipe requires an affirmative restricted local proof', () => {
  const input = withVector({ built: { ...built, recipe: null } })
  check(input, 'hold', 'recipe_unknown')
  const restricted = file({ safeLegacyReader: true })
  check(
    { ...input, files: store(restricted) },
    'legacy_local_candidate',
    'restricted_reader_verified'
  )
  for (const override of [{ exclusionsVerified: false }, { priorAccess: 'unknown' as const }]) {
    check({ ...input, files: store({ ...restricted, ...override }) }, 'hold', 'scope_unproven')
  }
  check(
    { ...input, files: store({ ...restricted, fingerprint: null }) },
    'hold',
    'revision_unproven'
  )
})

test('U03 model, digest, metric, dimension, extraction, chunking and actual input must agree', () => {
  for (const change of [
    { model: 'm2' },
    { digest: 'd2' },
    { dimension: 5 },
    { metric: 'dot' },
    { extractor: 'e2' },
    { chunker: 'c2' },
    { transform: 'truncated' },
  ]) {
    const recipe = { ...built.recipe!, ...change }
    const input = withVector({ built: { ...built, recipe } })
    check({ ...input, files: store(file({ safeLegacyReader: true })) }, 'hold', 'recipe_mismatch')
  }
})

test('U04 partial evidence stays held even with matching counts', () => {
  check(withVector({ complete: false }), 'hold', 'partial_index')
  check(withVector({ points: 0, chunks: 0 }), 'hold', 'partial_index')
})

test('U04 claimed completeness cannot override missing, excess or zero points and chunks', () => {
  for (const points of [1, 9]) {
    check(withVector({ points, chunks: 3 }), 'hold', 'count_mismatch')
  }
  check(withVector({ points: 0 }), 'hold', 'partial_index')
  check(withVector({ chunks: 0 }), 'hold', 'partial_index')
  check(withVector({ points: null }), 'unavailable', 'incomplete_inventory')
  check(withVector({ chunks: null }), 'unavailable', 'incomplete_inventory')
  const restricted = file({ safeLegacyReader: true })
  const input = withVector({ points: 1, built: { ...built, recipe: null } })
  check({ ...input, files: store(restricted) }, 'hold', 'count_mismatch')
})

test('U05 indexed row without vectors is held without requeue', () => {
  check(inventory({ vectors: noVectors }), 'hold', 'vectors_missing')
})

test('U06 no row alone proves neither compatibility nor incompatibility', () => {
  check(inventory({ rows: noRows }), 'reuse_candidate', 'verified_index')
  check({ ...withVector({ built: undefined }), rows: noRows }, 'hold', 'revision_unproven')
  check(
    { ...withVector({ active: null, payload: 'collection' }), rows: noRows },
    'hold',
    'active_unknown'
  )
})

test('U06 older payloads cannot supply active flags or inherit them from SQL', () => {
  for (const payload of ['early', 'collection'] as const) {
    check(withVector({ payload }), 'hold', 'flag_absent_in_payload')
    const inactive = withVector({ payload, active: false })
    check({ ...inactive, rows: store(row({ active: false })) }, 'hold', 'flag_absent_in_payload')
  }
  const early = withVector({ payload: 'early', active: null, collection: undefined })
  check({ ...early, rows: noRows }, 'hold', 'active_unknown')
  check(
    { ...withVector({ payload: 'early', active: null }), rows: noRows },
    'hold',
    'flag_absent_in_payload'
  )
  check(
    { ...withVector({ payload: 'early', built: undefined }), rows: noRows },
    'hold',
    'flag_absent_in_payload'
  )
  check({ ...withVector({ active: null }), rows: noRows }, 'hold', 'scope_unproven')
  check({ ...withVector({ active: undefined }), rows: noRows }, 'hold', 'scope_unproven')
})

test('U07 disk only preserves unknown intent and makes no historical claim', () => {
  const input = { ...empty(), files: store(file({ current: undefined, priorAccess: 'unknown' })) }
  assert.equal(check(input, 'no_prior_ai', 'disk_only').intent, 'unknown')
})

for (const [id, state] of [
  ['U08', 'pending_decision'],
  ['U09', 'failed'],
  ['U10', 'browse_only'],
  ['U10', 'stalled'],
] as const) {
  test(id + ' retains ' + state + ' without inferring a new choice', () => {
    const rows = store(row({ state }))
    const result = check(inventory({ rows, vectors: noVectors }), 'no_prior_ai', state)
    assert.deepEqual(result.observations.states, [state])
    check(inventory({ rows }), 'conflict', 'state_drift')
  })
}

test('U11 historical vector only, path removal and unknown cause do not establish deletion', () => {
  for (const changes of [
    { payload: 'early' as const, built: undefined },
    { remnant: 'removed' as const },
    {},
  ]) {
    const input = { ...withVector(changes), files: noFiles, rows: noRows }
    check(input, 'hold', 'original_missing')
    assert.deepEqual(classify(input).confirmedDeleted, [])
    check(
      { ...input, roots: [{ id: 1, state: 'unmounted' }] },
      'unavailable',
      'incomplete_inventory'
    )
  }
})

test('U12 retains the unmatched SQL row even if no original or points remain', () => {
  const result = check({ ...empty(), rows: store(row()) }, 'hold', 'unmapped')
  assert.deepEqual(result.observations.rows, [2])
})

test('U13 U14 same name and bytes in distinct roots preserve independent choices and identities', () => {
  const second = file({ id: 5, root: 2, current: { ...built, document: 11 }, intent: 'off' })
  const input = inventory({
    roots: [
      { id: 1, state: 'readable' },
      { id: 2, state: 'readable' },
    ],
    files: store(file(), second),
    vectors: pages([vector(), vector({ id: 6, root: 2, built: second.current })]),
  })
  const r = classify(input)
  assert.equal(r.documentCandidates, 2)
  assert.deepEqual(
    r.records.map((x) => x.disposition),
    ['reuse_candidate', 'hold']
  )
  assert.ok(r.records[1].reasons.includes('ai_off'))
  assert.deepEqual(
    r.records.map((x) => x.observations.vectors),
    [[3], [6]]
  )
})

test('U15 only a verified move links the previous alias, and changed bytes break proof', () => {
  const moved = file({ alias: 'bravo', source: 'bravo', normalized: 'bravo' })
  const unknown = classify(inventory({ files: store(moved) }))
  assert.equal(unknown.unmapped, 2)
  assert.equal(unknown.readyToProceed, false)
  const verifiedMoveFrom = { alias: 'alpha', source: 'alpha' }
  check(
    inventory({ files: store({ ...moved, verifiedMoveFrom }) }),
    'reuse_candidate',
    'verified_move'
  )
  check(inventory({ files: store(file({ fingerprint: 'b2' })) }), 'hold', 'revision_unproven')
  const reused = classify(inventory({ files: store(file({ risk: 'path_reused' })) }))
  assert.equal(reused.documentCandidates, 0)
  assert.equal(reused.records[0].disposition, 'conflict')
})

test('lossy Unicode, normalization and case collisions never merge records or grants', () => {
  // RagService.sanitizeText is private. These are observed input/output pairs,
  // not a second implementation of the sanitizer. The upload helper is importable.
  assert.equal(sanitizeFilename('a b.txt'), sanitizeFilename('a_b.txt'))
  for (const [left, right, normalized, a, b] of [
    ['x📚.txt', 'x.txt', false, 'x.txt', 'x.txt'],
    ['Résumé', 'Re\u0301sume\u0301', true, 'p', 'q'],
    ['Case', 'case', true, 'p', 'q'],
  ] as const) {
    const files = [left, right].map((alias, i) =>
      file({
        id: 10 + i,
        alias,
        normalized: normalized ? alias.normalize().toLowerCase() : alias,
        source: i === 0 ? a : b,
        current: { ...built, document: i + 20 },
      })
    )
    const r = classify(
      inventory({
        files: store(...files, file()),
        vectors: pages([vector(), vector({ id: 7, alias: a })]),
      })
    )
    assert.equal(r.documentCandidates, 1)
    assert.equal(r.ambiguous, 3)
    assert.equal(r.records[0].disposition, 'reuse_candidate')
    assert.equal(r.records.filter((x) => x.disposition === 'conflict').length, 3)
    assert.equal(r.grantsCreated, 0)
    assert.equal(r.readyToProceed, false)
  }
})

function zim(changes: Partial<VectorFact> = {}) {
  return inventory({
    files: store(file({ origin: 'zim' })),
    rows: store(row({ origin: 'zim' })),
    vectors: pages([vector({ origin: 'zim', ...changes })]),
  })
}

test('Z01 Z02 ZIMs need independent archive completion even with complete chunk counts', () => {
  const r = zim({ archiveComplete: true })
  check(r, 'reuse_candidate', 'verified_index')
  assert.equal(classify(r).documentCandidates, 0)
  check(zim(), 'hold', 'partial_index')
  check(zim({ archiveComplete: false }), 'hold', 'partial_index')
  check(zim({ archiveComplete: true, complete: false }), 'hold', 'partial_index')
})

test('Z03 Z04 replaced and removed ZIM remnants stay held', () => {
  for (const remnant of ['replaced', 'removed'] as const) {
    const r = zim({ remnant, archiveComplete: true })
    check(r, 'hold', remnant)
    check({ ...r, files: noFiles, rows: noRows }, 'hold', remnant)
  }
})

test('Z05 never-indexed ZIM remains separately managed', () => {
  const input = { ...zim(), rows: noRows, vectors: noVectors }
  assert.equal(check(input, 'no_prior_ai', 'disk_only').origin, 'zim')
  assert.equal(classify(input).documentCandidates, 0)
})

test('S01 S02 system and evaluation data count toward stores, never user adoption', () => {
  for (const origin of ['system', 'eval'] as const) {
    const input = inventory({
      files: store(file({ origin })),
      rows: store(row({ origin })),
      vectors: pages([vector({ origin })]),
    })
    check(input, origin, 'separate')
    const r = classify(input)
    assert.equal(r.documentCandidates, 0)
    assert.deepEqual(
      Object.values(r.totals).map((s) => s.total),
      [1, 1, 1, 3, 3, 0]
    )
    check({ ...input, files: noFiles, rows: noRows }, origin, 'separate')
  }
})

test('P01 P02 unset, Always and Manual are evidence only, unavailable is distinct', () => {
  for (const policy of ['unset', 'Always', 'Manual', 'unavailable'] as const) {
    const input = inventory({ settings: { ...inventory().settings, policy } })
    const r = classify(input)
    assert.equal(r.settings.policy, policy)
    assert.equal(r.readyToProceed, policy !== 'unavailable')
    assert.equal(r.futureAutomaticAi, false)
    assert.equal(r.grantsCreated, 0)
  }
})

test('P03 E01 remote or disabled AI cannot establish local reuse', () => {
  for (const provider of ['remote', 'disabled'] as const) {
    const settings = { ...inventory().settings, provider }
    check(inventory({ settings }), 'hold', 'local_provider_unavailable')
    check({ ...empty(), settings, files: store(file()) }, 'no_prior_ai', 'disk_only')
  }
})

const globalOff = { ...inventory().settings, globalRag: false }
const inactive = { ...withVector({ active: false }), rows: store(row({ active: false })) }

test('verified exclusions stay excluded without blocking an otherwise complete assessment', () => {
  for (const [input, reason] of [
    [inventory({ settings: globalOff }), 'global_off'],
    [inventory({ files: store(file({ priorAccess: 'denied' })) }), 'prior_denial'],
    [inactive, 'inactive'],
  ] as const) {
    const record = check(input, 'exclusion_preserved', reason)
    assert.ok(record.reasons.includes('exclusion_preserved'))
    const r = classify(input)
    assert.equal(r.unresolved, 0)
    assert.equal(r.readyToProceed, true)
  }
})

test('unknown scope and SQL/vector contradictions cannot establish a preserved exclusion', () => {
  for (const facts of [{ priorAccess: 'unknown' as const }, { exclusionsVerified: false }]) {
    const files = store(file(facts))
    check(inventory({ files }), 'hold', 'scope_unproven')
    check(inventory({ files, settings: globalOff }), 'hold', 'scope_unproven')
    check({ ...inactive, files }, 'hold', 'scope_unproven')
  }
  const files = store(file({ intent: 'off' }))
  check(inventory({ files, settings: globalOff }), 'hold', 'scope_unproven')
  check(withVector({ active: false }), 'conflict', 'flag_drift')
  check(inventory({ rows: store(row({ active: false })) }), 'conflict', 'flag_drift')
  check(withVector({ collection: 'other' }), 'conflict', 'flag_drift')
  check(withVector({ active: null }), 'conflict', 'active_unknown')
  check({ ...withVector({ collection: undefined }), rows: noRows }, 'hold', 'scope_unproven')
})

test('exclusions never hide independent identity, storage, lifecycle or index problems', () => {
  for (const input of [inactive, inventory({ settings: globalOff })]) {
    const v = input.vectors.pages[0].groups[0]
    const changed = (overrides: Partial<VectorFact>) => ({
      ...input,
      vectors: pages([{ ...v, ...overrides }]),
    })
    check({ ...input, jobs: store(job()) }, 'hold', 'lifecycle_unresolved')
    check(
      { ...input, roots: [{ id: 1, state: 'unmounted' }] },
      'unavailable',
      'incomplete_inventory'
    )
    check({ ...input, vectors: noVectors }, 'hold', 'vectors_missing')
    check(changed({ points: 1 }), 'hold', 'count_mismatch')
    check(changed({ complete: false }), 'hold', 'partial_index')
    check(changed({ built: { ...built, revision: 1 } }), 'hold', 'revision_unproven')
    check(changed({ built: { ...built, generation: 3 } }), 'hold', 'stale_generation')
    check(
      changed({ built: { ...built, recipe: { ...built.recipe!, digest: 'other' } } }),
      'hold',
      'recipe_mismatch'
    )
    const missing = changed({ built: { ...built, recipe: null } })
    check({ ...missing, files: store(file({ safeLegacyReader: true })) }, 'hold', 'recipe_unknown')
    check(changed({ collection: 'other' }), 'conflict', 'flag_drift')
    const low = classify({ ...input, headroom: 'insufficient' })
    assert.equal(low.readyToProceed, false)
    assert.ok(low.issues.includes('headroom_insufficient'))
  }
})

test('E02 partial files or unavailable roots provide observed subtotals only', () => {
  const second = file({ id: 5, alias: 'b', normalized: 'b', source: 'b', current: undefined })
  const files = store(file(), second)
  for (const input of [
    inventory({ files: { ...files, status: 'truncated' } }),
    inventory({ files, roots: [{ id: 1, state: 'unmounted' }] }),
    inventory({ files, rows: { ...noRows, status: 'truncated' } }),
  ]) {
    const r = classify(input)
    assert.equal(r.observedDocumentCandidates, 2)
    assert.equal(r.documentCandidates, null)
    assert.equal(r.readyToProceed, false)
  }
  const r = classify({ ...empty(), files: { ...noFiles, status: 'unavailable' } })
  assert.equal(r.observedDocumentCandidates, 0)
  assert.equal(r.documentCandidates, null)
  assert.equal(classify(empty()).documentCandidates, 0)
})

test('E02 verified empty differs from unwalked, missing or unmounted storage', () => {
  const zero = classify(empty())
  assert.equal(zero.readyToProceed, true)
  assert.ok(Object.values(zero.totals).every((s) => s.total === 0))
  for (const state of ['unknown', 'missing', 'unreadable', 'unmounted'] as const) {
    const r = classify({ ...empty(), roots: [{ id: 1, state }] })
    assert.equal(r.readyToProceed, false)
    assert.equal(r.totals.files.total, null)
    assert.ok(r.issues.includes('root_unverified'))
  }
  assert.equal(classify({ ...empty(), roots: [] }).readyToProceed, false)
})

test('E03 missing or insufficient headroom blocks the diagnostic even after reconciliation', () => {
  for (const headroom of ['unknown', 'insufficient'] as const) {
    const r = classify(inventory({ headroom }))
    assert.equal(r.readyToProceed, false)
    assert.deepEqual(r.issues, ['headroom_' + headroom])
  }
})

const deletion = { id: 9, document: 10, root: 1, origin: 'upload', alias: 'alpha' } as const

test('J01 queued, running, stale and failed cleanup jobs hold the affected input', () => {
  for (const state of ['queued', 'running', 'stale', 'failed_cleanup'] as const) {
    const input = inventory({ jobs: store(job({ state, revision: 1 })) })
    const record = check(input, 'hold', state)
    assert.ok(record.reasons.includes('job_revision_unverified'))
    assert.deepEqual(record.observations.jobs, [4])
  }
})

test('late work cannot revive a tombstone or an inactive replacement', () => {
  const jobs = store(job({ state: 'stale', revision: 1 }))
  const removed = inventory({ tombstones: [deletion], jobs })
  check(removed, 'deleted', 'stale')
  assert.equal(classify(removed).documentCandidates, 0)
  assert.equal(classify(removed).readyToProceed, false)
  const files = store(file({ risk: 'replaced', priorAccess: 'denied' }))
  check(inventory({ files, jobs }), 'hold', 'prior_denial')
  check(inventory({ files: store(file({ risk: 'cleanup_failed' })) }), 'hold', 'cleanup_failed')
  const keywordOnly = file({ intent: 'off', risk: 'legacy_scan' })
  check({ ...empty(), files: store(keywordOnly) }, 'hold', 'legacy_scan')
})

test('D01 no evidence is unobservable, explicit tombstone survives deliberate re-import', () => {
  assert.deepEqual(classify(empty()).records, [])
  assert.deepEqual(classify(empty()).confirmedDeleted, [])
  const tombstones = [deletion]
  assert.deepEqual(classify({ ...empty(), tombstones }).confirmedDeleted, [9])
  const reimport = file({ current: { ...built, document: 20 } })
  check(inventory({ tombstones, files: store(reimport) }), 'hold', 'revision_unproven')
  check({ ...empty(), tombstones, files: store(reimport) }, 'no_prior_ai', 'disk_only')
  check(
    { ...empty(), tombstones, files: store(file({ current: undefined })) },
    'conflict',
    'ambiguous_alias'
  )
})

test('a job remains unresolved even for separately accounted system content', () => {
  const origin = 'system'
  const input = inventory({
    files: store(file({ origin })),
    rows: store(row({ origin })),
    vectors: pages([vector({ origin })]),
    jobs: store(job({ origin })),
  })
  const report = classify(input)
  assert.equal(report.records[0].disposition, 'system')
  assert.equal(report.unresolved, 1)
  assert.equal(report.readyToProceed, false)
})

test('D01 surviving evidence stays unresolved without assuming a path proves identity', () => {
  const tombstones = [deletion]
  assert.equal(classify({ ...empty(), tombstones }).readyToProceed, true)
  for (const input of [
    inventory({ tombstones }),
    { ...empty(), files: store(file()), tombstones },
  ]) {
    check(input, 'deleted', 'evidence_after_tombstone')
    assert.equal(classify(input).unresolved, 1)
    assert.equal(classify(input).readyToProceed, false)
  }
  const orphan = { ...empty(), tombstones }
  check(
    { ...orphan, vectors: pages([vector({ alias: 'other' })]) },
    'hold',
    'evidence_after_tombstone'
  )
  check({ ...orphan, jobs: store(job()) }, 'hold', 'tombstoned_path')
  const stale = inventory({
    files: store(file({ current: undefined, alias: 'new' })),
    rows: noRows,
    tombstones: [{ ...deletion, alias: 'old' }],
  })
  check(stale, 'hold', 'evidence_after_tombstone')
  check({ ...orphan, rows: store(row()) }, 'hold', 'tombstoned_path')
  const reimport = file({ current: { ...built, document: 20 } })
  const reusedPath = inventory({ files: store(reimport), tombstones })
  check(reusedPath, 'hold', 'evidence_after_tombstone')
  const fresh = { ...reusedPath, vectors: pages([vector({ built: reimport.current })]) }
  check(fresh, 'reuse_candidate', 'verified_index')
  assert.equal(classify(fresh).readyToProceed, true)
})

test('D02 disk evidence alone cannot distinguish previous removal from never indexed', () => {
  const disk = file({ intent: 'unknown', current: undefined, priorAccess: 'unknown' })
  const r = classify({ ...empty(), files: store(disk) })
  assert.equal(r.records[0].disposition, 'no_prior_ai')
  assert.equal(r.records[0].priorAccess, 'unknown')
  assert.deepEqual(r.confirmedDeleted, [])
})

test('V01 observed pre-table, empty table and failed SQL remain distinct regardless of version', () => {
  const pre = inventory({ version: null, schema: 'pre_table', rows: noRows })
  const applied = inventory({ rows: noRows })
  assert.equal(classify(pre).schema, 'pre_table')
  assert.equal(classify(applied).schema, 'applied')
  const failure = classify({ ...applied, rows: { ...noRows, status: 'error' } })
  assert.equal(failure.totals.rows.total, null)
  assert.equal(failure.readyToProceed, false)
  assert.equal(classify({ ...pre, rows: store(row()) }).readyToProceed, false)
  assert.equal(classify({ ...applied, schema: 'unknown' }).readyToProceed, false)
})

test('10,001 distinct paged sources, missing middle, capped page and duplicate page', () => {
  const groups = Array.from({ length: 10001 }, (_, i) =>
    vector({
      id: i + 1,
      alias: 's' + i,
      built: undefined,
      points: 2,
      chunks: 1,
    })
  )
  const vectors = pages(groups.slice(0, 5000), groups.slice(5000, 10000), groups.slice(10000))
  const r = classify({ ...empty(), vectors })
  assert.equal(r.unmapped, 10001)
  assert.equal(r.documentCandidates, 0)
  assert.deepEqual(r.totals.groups, { observed: 10001, accounted: 10001, total: 10001 })
  assert.equal(r.totals.points.total, 20002)
  assert.equal(r.totals.chunks.total, 10001)
  assert.equal(r.issues.length, 0)
  const [a, b, c] = vectors.pages
  for (const partial of [
    { ...vectors, pages: [a, c] },
    { ...vectors, pages: [a, a, c] },
    { ...pages(a.groups, b.groups), status: 'truncated' as const },
  ]) {
    const report = classify({ ...empty(), vectors: partial })
    assert.equal(report.totals.groups.total, null)
    assert.equal(report.totals.points.total, null)
    assert.equal(report.totals.chunks.total, null)
    assert.equal(report.readyToProceed, false)
  }
})

test('unavailable or partial stores and failed independent count checks cannot report success', () => {
  for (const name of ['files', 'rows', 'jobs', 'vectors'] as const) {
    for (const status of ['truncated', 'unavailable', 'error'] as const) {
      const input = empty()
      const r = classify({ ...input, [name]: { ...input[name], status } })
      assert.equal(r.totals[name === 'vectors' ? 'groups' : name].total, null)
      assert.equal(r.readyToProceed, false)
    }
    const input = inventory()
    const r = classify({ ...input, [name]: { ...input[name], total: 7 } })
    assert.equal(r.readyToProceed, false)
    assert.equal(r.records[0].disposition, 'unavailable')
  }
  for (const field of ['points', 'chunks'] as const) {
    const input = inventory()
    const r = classify({ ...input, vectors: { ...input.vectors, [field]: 30 } })
    assert.equal(r.totals[field].total, null)
    assert.equal(r.readyToProceed, false)
    assert.equal(classify(withVector({ [field]: null })).totals[field].total, null)
  }
})

test('unmatched inputs reconcile once per store, including jobs and non-user groups', () => {
  const input = mixed()
  const r = classify({
    ...input,
    rows: store(...input.rows.items, row({ id: 11, alias: 'orphan' })),
  })
  assert.deepEqual(
    Object.values(r.totals).map((t) => t.total),
    [2, 3, 2, 6, 6, 1]
  )
  assert.equal(r.documentCandidates, 2)
  assert.equal(r.unmapped, 3)
  assert.ok(Object.values(r.totals).every((s) => s.total === s.accounted && s.total === s.observed))
  assert.equal(r.readyToProceed, false)
  const ids = r.records.flatMap(({ observations: o }) => [
    ...(o.file === null ? [] : [o.file]),
    ...o.rows,
    ...o.vectors,
    ...o.jobs,
  ])
  assert.deepEqual(
    ids.sort((a, b) => a - b),
    [1, 2, 3, 5, 6, 7, 8, 11]
  )
})

test('J02 repeated and permuted assessments preserve frozen inputs, counts, reasons and opaque output', () => {
  function freeze(value: unknown) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze)
      Object.freeze(value)
    }
  }
  const input = mixed()
  input.jobs = store(...input.jobs.items, job({ id: 12 }), job({ id: 13, state: 'running' }))
  const before = structuredClone(input)
  freeze(input)
  const baseline = classify(input)
  assert.deepEqual(classify(input), baseline)
  assert.deepEqual(input, before)
  const flipped = classify({
    ...input,
    files: store(...[...input.files.items].reverse()),
    rows: store(...[...input.rows.items].reverse()),
    vectors: { ...input.vectors, pages: [...input.vectors.pages].reverse() },
    jobs: store(...[...input.jobs.items].reverse()),
  })
  assert.deepEqual(flipped, baseline)
  assert.doesNotMatch(JSON.stringify(baseline), /alpha|beta|gamma|delta|prefix\+a|b1/)
})

// Extra synthetic claims model an untrusted caller. They cannot change the
// inventory or manufacture a grant. Actual retrieval enforcement is out of scope.
test('extra grant-shaped properties are ignored for stale revisions, profiles and generations', () => {
  for (const stale of [
    { ...built, revision: 1 },
    { ...built, generation: 3 },
    { ...built, recipe: { ...built.recipe!, digest: 'old' } },
  ]) {
    const evidence = withVector({ built: stale })
    const supplied = { ...evidence, grant: { ...stale, audience: 'a', operation: 'ask' } }
    const r = classify(supplied)
    assert.deepEqual(r, classify(evidence))
    assert.equal(r.records[0].disposition, 'hold')
    assert.equal(r.grantsCreated, 0)
    assert.equal(r.readyToProceed, false)
  }
})

test('extra audience, operation and authority properties are ignored, without testing authorization', () => {
  const claim = { audience: 'a', verified: true, operation: 'ask', authorized: true }
  const evidence = withVector({ built: undefined })
  for (const change of [
    { audience: '' },
    { audience: '   ' },
    { verified: false },
    { operation: 'find' },
    { authorized: false },
    { authorized: undefined },
  ]) {
    const grant = { ...claim, ...change }
    const supplied = { ...evidence, grant }
    const r = classify(supplied)
    const verifiedLocal = { ...inventory(), grant }
    assert.deepEqual(classify(verifiedLocal), classify(inventory()))
    assert.equal(classify(verifiedLocal).grantsCreated, 0)
    assert.deepEqual(r, classify(evidence))
    assert.equal(r.records[0].disposition, 'hold')
    assert.equal(r.grantsCreated, 0)
    assert.equal(r.readyToProceed, false)
  }
})

test('unknown payload, malformed proof and duplicate evidence cannot establish readiness', () => {
  check(withVector({ payload: 'unknown' }), 'hold', 'payload_unknown')
  const invalid = { ...built, generation: 0 }
  check(
    { ...withVector({ built: invalid }), files: store(file({ current: invalid })) },
    'hold',
    'revision_unproven'
  )
  const incomplete = { ...built, recipe: { ...built.recipe!, digest: '', model: 'm2' } }
  check(
    { ...withVector({ built: incomplete }), files: store(file({ safeLegacyReader: true })) },
    'hold',
    'recipe_mismatch'
  )
  const a = vector({ id: 8, alias: 's1' })
  const b = vector({ id: 8, alias: 's2', payload: 'early' })
  const r = classify({ ...empty(), vectors: pages([a], [b]) })
  assert.equal(r.readyToProceed, false)
  assert.equal(r.totals.groups.total, null)
  assert.ok(r.issues.includes('duplicate_observation'))
  assert.equal(r.totals.files.total, 0)
  assert.equal(r.totals.rows.total, 0)
  assert.equal(r.totals.jobs.total, 0)
  assert.deepEqual(r, classify({ ...empty(), vectors: pages([b], [a]) }))
})

test('multiple matches, origin conflicts and stale document IDs keep all independent evidence', () => {
  const rows = store(row(), row({ id: 9, state: 'failed' }))
  const conflict = check(inventory({ rows }), 'conflict', 'multiple_matches')
  assert.deepEqual(conflict.observations.rows, [2, 9])
  check(
    inventory({ vectors: pages([vector()], [vector({ id: 10 })]) }),
    'conflict',
    'multiple_matches'
  )
  check(withVector({ origin: 'eval' }), 'conflict', 'origin_drift')
  check(withVector({ built: { ...built, document: 999 } }), 'hold', 'revision_unproven')
  const duplicate = file({ id: 20, alias: 'other', normalized: 'other', source: 'other' })
  const result = classify({ ...empty(), files: store(file(), duplicate) })
  assert.equal(result.documentCandidates, 0)
  assert.equal(result.ambiguous, 2)
})

test('current and producing fingerprints must each agree with a nonblank file fingerprint', () => {
  const stale = { ...built, fingerprint: 'old' }
  check(withVector({ built: stale }), 'hold', 'revision_unproven')
  check(inventory({ files: store(file({ current: stale })) }), 'hold', 'revision_unproven')
  const blank = { ...built, fingerprint: ' ' }
  const files = store(file({ current: blank, fingerprint: blank.fingerprint }))
  check({ ...withVector({ built: blank }), files }, 'hold', 'revision_unproven')
})

test('identical recipes with an empty digest cannot prove compatibility', () => {
  const current = { ...built, recipe: { ...built.recipe!, digest: '' } }
  const files = store(file({ current }))
  check({ ...withVector({ built: current }), files }, 'hold', 'recipe_mismatch')
})

test('raw collisions and each blank alias are ambiguous independent of other keys', () => {
  const twin = file({
    id: 5,
    normalized: 'other',
    source: 'other',
    current: { ...built, document: 11 },
  })
  const r = classify({ ...empty(), files: store(file(), twin) })
  assert.deepEqual(
    r.records.map((item) => item.disposition),
    ['conflict', 'conflict']
  )
  for (const field of ['alias', 'source', 'normalized']) {
    const files = store(file({ [field]: '  ' }))
    check({ ...empty(), files }, 'conflict', 'ambiguous_alias')
  }
})

test('observations outside declared roots or with repeated IDs cannot inflate candidate totals', () => {
  const outside = classify({ ...empty(), files: store(file({ root: 7 })) })
  assert.ok(outside.issues.includes('root_unverified'))
  assert.equal(outside.documentCandidates, null)
  const repeated = classify(inventory({ rows: store(row({ id: 1 })) }))
  assert.equal(repeated.observedDocumentCandidates, 0)
  assert.equal(repeated.documentCandidates, null)
  assert.ok(repeated.issues.includes('duplicate_observation'))
})

test('page metadata must reconcile even when group, point and chunk totals agree', () => {
  const vectors = pages([vector()], [vector({ id: 5, alias: 'b' })])
  for (const [pageCount, first, second] of [
    [3, 1, 2],
    [2, 1, 3],
    [2, 0, 1],
    [1, 1, 1],
  ]) {
    const numbered = vectors.pages.map((page, i) => ({ ...page, number: i ? second : first }))
    const report = classify({ ...empty(), vectors: { ...vectors, pages: numbered, pageCount } })
    assert.ok(report.issues.includes('page_gap_or_duplicate'))
    assert.equal(report.totals.groups.observed, 2)
    assert.equal(report.totals.groups.total, null)
    assert.equal(report.readyToProceed, false)
  }
})

test('settings and store failures leave precise diagnostic evidence', () => {
  for (const settings of [
    { ...inventory().settings, provider: 'unknown' as const },
    { ...inventory().settings, globalRag: null },
  ]) {
    const r = classify(inventory({ settings }))
    assert.deepEqual(r.issues, ['settings_unavailable'])
    assert.equal(r.readyToProceed, false)
  }
  const partial = { ...inventory().vectors, status: 'truncated' as const }
  const r = classify(inventory({ vectors: partial }))
  assert.deepEqual(r.totals.points, { observed: 3, accounted: 3, total: null })
  assert.equal(r.records[0].disposition, 'unavailable')
})
