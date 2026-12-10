import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildKbSearchFilter } from '../../app/utils/kb_search_filter.js'

test('no inactive sources, no collection → empty filter (search everything)', () => {
  assert.deepEqual(buildKbSearchFilter([], undefined), {})
  assert.deepEqual(buildKbSearchFilter([], null), {})
  assert.deepEqual(buildKbSearchFilter([], ''), {})
})

test('inactive sources are excluded by source, not by a per-point active flag', () => {
  const filter = buildKbSearchFilter(['/app/storage/zim/a.zim', '/app/storage/zim/b.zim'])
  assert.deepEqual(filter, {
    must_not: [
      { key: 'source', match: { any: ['/app/storage/zim/a.zim', '/app/storage/zim/b.zim'] } },
    ],
  })
  assert.equal(JSON.stringify(filter).includes('"active"'), false)
})

test('collection scope adds a must clause and does not add must_not when nothing is inactive', () => {
  assert.deepEqual(buildKbSearchFilter([], 'debug'), {
    must: [{ key: 'collection', match: { value: 'debug' } }],
  })
})

test('collection scope and inactive sources combine', () => {
  assert.deepEqual(buildKbSearchFilter(['/x/y.pdf'], 'm5-ops'), {
    must_not: [{ key: 'source', match: { any: ['/x/y.pdf'] } }],
    must: [{ key: 'collection', match: { value: 'm5-ops' } }],
  })
})

test('an inactive source is never turned into an allowlist (unknown sources stay searchable)', () => {
  const filter = buildKbSearchFilter(['/only/this.zim'])
  assert.equal(filter.must, undefined)
})
