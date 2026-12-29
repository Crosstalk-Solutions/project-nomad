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
    check(
      { ...input, files: store({ ...restricted, ...override }) },
      'hold',
      'scope_unproven_or_denied'
    )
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

test('U05 indexed row without vectors is held without requeue', () => {
  check(inventory({ vectors: noVectors }), 'hold', 'vectors_missing')
})

test('U06 no row alone proves neither compatibility nor incompatibility', () => {
  check(inventory({ rows: noRows }), 'reuse_candidate', 'verified_index')
  check(
    { ...withVector({ built: undefined, payload: 'early' }), rows: noRows },
    'hold',
    'revision_unproven'
  )
  check(
    { ...withVector({ active: null, payload: 'collection' }), rows: noRows },
    'hold',
    'active_unknown'
  )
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

test('global off, prior denial, inactive or missing flags and SQL/vector drift', () => {
  const settings = { ...inventory().settings, globalRag: false }
  check(inventory({ settings }), 'hold', 'global_off')
  check(inventory({ files: store(file({ priorAccess: 'denied' })) }), 'hold', 'prior_denial')
  check(
    { ...withVector({ active: false }), rows: store(row({ active: false })) },
    'hold',
    'inactive'
  )
  check(withVector({ active: false }), 'conflict', 'flag_drift')
  check(inventory({ rows: store(row({ active: false })) }), 'conflict', 'flag_drift')
  check(withVector({ collection: 'other' }), 'conflict', 'flag_drift')
  check(withVector({ active: null }), 'conflict', 'active_unknown')
  check(
    { ...withVector({ collection: undefined }), rows: noRows },
    'hold',
    'scope_unproven_or_denied'
  )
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
test('stale revision, profile or generation cannot be rescued by a matching grant', () => {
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

test('blank or unverified audiences, wrong operations and missing authority confer no access', () => {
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
