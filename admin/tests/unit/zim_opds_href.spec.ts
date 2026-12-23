import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { zimUrlFromOpdsHref } from '../../util/zim.js'

test('zimUrlFromOpdsHref keeps a direct .zim href intact', () => {
  const href = 'https://lb.download.kiwix.org/zim/devdocs/devdocs_en_influxdata_2026-10.zim'
  assert.equal(zimUrlFromOpdsHref(href), href)
})

test('zimUrlFromOpdsHref strips a .meta4 suffix', () => {
  assert.equal(
    zimUrlFromOpdsHref('https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_mini_2026-06.zim.meta4'),
    'https://download.kiwix.org/zim/wikipedia/wikipedia_en_all_mini_2026-06.zim'
  )
})
