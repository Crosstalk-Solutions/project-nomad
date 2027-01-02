import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { KIWIX_OPEN_FILE_LIMIT, withKiwixOpenFileLimit } from '../../app/utils/kiwix_ulimits.js'

const RAISED = { Name: 'nofile', Soft: KIWIX_OPEN_FILE_LIMIT, Hard: KIWIX_OPEN_FILE_LIMIT }

/** Regression: #1846. At 1,024 open files, books stopped opening after a few searches. */
test('a Kiwix container gets a higher open-file limit, and keeps the rest', () => {
  const hostConfig = { Binds: ['/zim:/data'] }
  assert.deepEqual(withKiwixOpenFileLimit(hostConfig), {
    Binds: ['/zim:/data'],
    Ulimits: [RAISED],
  })
  assert.deepEqual(hostConfig, { Binds: ['/zim:/data'] })
})

test('a container created before the limit existed gets it', () => {
  // What `docker inspect` reports for a container created without ulimits.
  for (const Ulimits of [null, undefined, []]) {
    assert.deepEqual(withKiwixOpenFileLimit({ Ulimits }).Ulimits, [RAISED])
  }
})

test('a lower limit is raised, a higher or unlimited one is kept', () => {
  const limit = (Soft: number, Hard: number) =>
    withKiwixOpenFileLimit({ Ulimits: [{ Name: 'nofile', Soft, Hard }] }).Ulimits
  assert.deepEqual(limit(1024, 524288), [{ ...RAISED, Hard: 524288 }])
  assert.deepEqual(limit(1024, 4096), [RAISED])
  assert.deepEqual(limit(200000, 300000), [{ Name: 'nofile', Soft: 200000, Hard: 300000 }])
  assert.deepEqual(limit(-1, -1), [{ Name: 'nofile', Soft: -1, Hard: -1 }])
})

test('other ulimits are kept, and applying it twice changes nothing', () => {
  const core = { Name: 'core', Soft: 0, Hard: 0 }
  const once = withKiwixOpenFileLimit({ Ulimits: [core] })
  assert.deepEqual(once.Ulimits, [core, RAISED])
  assert.deepEqual(withKiwixOpenFileLimit(once), once)
})
