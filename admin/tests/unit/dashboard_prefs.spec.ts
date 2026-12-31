import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addPin,
  DEFAULT_DASHBOARD_PREFS,
  MAX_PINNED_APPS,
  missingPins,
  movePin,
  parseDashboardPrefs,
  removePin,
} from '../../inertia/lib/dashboard_prefs.js'

const ids = (n: number) => Array.from({ length: n }, (_, i) => `service:app${i + 1}`)

test('parseDashboardPrefs: unset, malformed and non-object values give the defaults', () => {
  assert.equal(DEFAULT_DASHBOARD_PREFS.layout, 'grouped')
  assert.equal(DEFAULT_DASHBOARD_PREFS.sidebar.enabled, true)
  for (const raw of [undefined, null, '', 'not json', '[]', '42', [], 7]) {
    assert.deepEqual(parseDashboardPrefs(raw), DEFAULT_DASHBOARD_PREFS)
  }
})

test('parseDashboardPrefs: keeps valid fields, drops duplicates and caps the stored pins', () => {
  const parsed = parseDashboardPrefs(
    JSON.stringify({
      layout: 'launcher',
      pinned: ['a', 'a', 3, ...ids(20)],
      widgets: { clock: false, storage: 'yes' },
      sidebar: { enabled: true, side: 'left' },
      clock24h: true,
    })
  )
  assert.equal(parsed.layout, 'launcher')
  assert.equal(parsed.pinned.length, MAX_PINNED_APPS)
  assert.deepEqual(parsed.pinned.slice(0, 2), ['a', 'service:app1'])
  assert.deepEqual(parsed.widgets, { internet: true, downloads: true, storage: true, clock: false })
  assert.deepEqual(parsed.sidebar, { enabled: true, side: 'left' })
  assert.equal(parsed.clock24h, true)
})

test('addPin: the 13th pin is refused and no existing pin is dropped', () => {
  const full = ids(MAX_PINNED_APPS)
  const result = addPin(full, 'service:extra')
  assert.equal(result.outcome, 'full')
  assert.deepEqual(result.pinned, full)

  const room = addPin(ids(MAX_PINNED_APPS - 1), 'service:extra')
  assert.equal(room.outcome, 'added')
  assert.equal(room.pinned.at(-1), 'service:extra')
  assert.equal(room.pinned.length, MAX_PINNED_APPS)
})

test('addPin and removePin: repeats change nothing and inputs are not mutated', () => {
  const pinned = Object.freeze(['a', 'b']) as readonly string[]
  assert.deepEqual(addPin(pinned, 'a'), { pinned: ['a', 'b'], outcome: 'already' })
  assert.deepEqual(removePin(pinned, 'a'), ['b'])
  assert.deepEqual(removePin(pinned, 'zz'), ['a', 'b'])
})

test('movePin: one press changes the visible order even with a hidden pin in between', () => {
  // "missing" is pinned but its app is not installed, so it is not on screen.
  const visible = new Set(['a', 'b', 'c'])
  assert.deepEqual(movePin(['a', 'missing', 'b'], 'b', -1, visible), ['b', 'missing', 'a'])
  assert.deepEqual(movePin(['a', 'missing', 'b'], 'a', 1, visible), ['b', 'missing', 'a'])
  assert.deepEqual(movePin(['a', 'b', 'c'], 'b', 1, visible), ['a', 'c', 'b'])
})

test('movePin: the ends, hidden-only neighbours and unknown ids are left alone', () => {
  const visible = new Set(['a', 'b'])
  assert.deepEqual(movePin(['a', 'b'], 'a', -1, visible), ['a', 'b'])
  assert.deepEqual(movePin(['a', 'b'], 'b', 1, visible), ['a', 'b'])
  assert.deepEqual(movePin(['missing', 'a', 'b'], 'a', -1, visible), ['missing', 'a', 'b'])
  assert.deepEqual(movePin(['a', 'b', 'missing'], 'b', 1, visible), ['a', 'b', 'missing'])
  assert.deepEqual(movePin(['a', 'b'], 'zz', 1, visible), ['a', 'b'])
})

test('missingPins: lists stored pins that are not on the dashboard', () => {
  assert.deepEqual(missingPins(['a', 'gone', 'b', 'old'], new Set(['a', 'b'])), ['gone', 'old'])
  assert.deepEqual(missingPins(['a'], new Set(['a'])), [])
})
