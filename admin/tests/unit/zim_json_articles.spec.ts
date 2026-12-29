import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  getSharedJsonPageId,
  parseSharedJsonPages,
  readSharedJsonArticle,
} from '../../app/utils/zim_json_articles.js'

test('parseSharedJsonPages reads mindtouch page metadata by id', () => {
  const pages = parseSharedJsonPages(
    JSON.stringify({
      pages: [
        { id: '101', title: 'Algebra Basics', path: 'math/algebra' },
        { id: 202, title: 'Geometry Basics', path: 'math/geometry' },
      ],
    })
  )

  assert.ok(pages)
  assert.deepEqual(pages.get('101'), { title: 'Algebra Basics', path: 'math/algebra' })
  assert.deepEqual(pages.get('202'), { title: 'Geometry Basics', path: 'math/geometry' })
})

test('parseSharedJsonPages rejects payloads without a pages list', () => {
  assert.equal(parseSharedJsonPages('not json'), null)
  assert.equal(parseSharedJsonPages('{}'), null)
  assert.equal(parseSharedJsonPages('{"pages":"not-an-array"}'), null)
})

test('getSharedJsonPageId only matches page content JSON paths', () => {
  assert.equal(getSharedJsonPageId('content/page_content_42.json'), '42')
  assert.equal(getSharedJsonPageId('content/shared.json'), null)
  assert.equal(getSharedJsonPageId('index/page_42'), null)
  assert.equal(getSharedJsonPageId('content/page_content_42.json.bak'), null)
  assert.equal(getSharedJsonPageId('other/page_content_42.json'), null)
})

test('readSharedJsonArticle extracts htmlBody and shared title/path', () => {
  const pages = parseSharedJsonPages(
    JSON.stringify({
      pages: [{ id: '42', title: 'Cell Structure', path: 'biology/cells' }],
    })
  )!

  const article = readSharedJsonArticle(
    JSON.stringify({ htmlBody: '<h1>Cells</h1><p>Cells contain organelles.</p>' }),
    'content/page_content_42.json',
    '',
    pages
  )

  assert.equal(article.htmlBody, '<h1>Cells</h1><p>Cells contain organelles.</p>')
  assert.equal(article.title, 'Cell Structure')
  assert.equal(article.path, 'biology/cells')
})

test('readSharedJsonArticle falls back safely for missing metadata or invalid JSON', () => {
  const article = readSharedJsonArticle('{invalid', 'content/page_content_99.json', '', new Map())

  assert.equal(article.htmlBody, '')
  assert.equal(article.title, 'content/page_content_99.json')
  assert.equal(article.path, 'content/page_content_99.json')
})
