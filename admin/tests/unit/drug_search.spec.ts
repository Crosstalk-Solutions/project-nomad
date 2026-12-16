import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { nameSearchOrderBy, toPrefixBooleanQuery } from '../../util/drug_search.js'

test('each word matches whole or as a prefix', () => {
  assert.equal(toPrefixBooleanQuery('amox'), 'amox amox*')
  assert.equal(toPrefixBooleanQuery('amox clav'), 'amox amox* clav clav*')
})

test('a full word still matches itself, so whole-word hits are kept', () => {
  assert.equal(toPrefixBooleanQuery('amoxicillin'), 'amoxicillin amoxicillin*')
})

test('drops words below the FULLTEXT minimum token length', () => {
  assert.equal(toPrefixBooleanQuery('vitamin b 12'), 'vitamin vitamin*')
  assert.equal(toPrefixBooleanQuery('ab cd'), null)
})

test('stopwords get no prefix term ("for*" would match "formula")', () => {
  assert.equal(
    toPrefixBooleanQuery('pain relief for kids'),
    'pain pain* relief relief* for kids kids*'
  )
})

test('repeated words appear once', () => {
  assert.equal(toPrefixBooleanQuery('tylenol tylenol'), 'tylenol tylenol*')
})

test('never passes boolean operators through', () => {
  // normalizeDrugName already strips them; this guards direct callers.
  assert.equal(toPrefixBooleanQuery('+amox -clav "x" (y)'), 'amox amox* clav clav*')
})

test('a query with no word of 3+ characters has no FULLTEXT query (it goes to LIKE)', () => {
  assert.equal(toPrefixBooleanQuery(''), null)
  assert.equal(toPrefixBooleanQuery('***'), null)
  assert.equal(toPrefixBooleanQuery('+ - " ( )'), null)
})

test('name-search order ends with a unique tiebreaker so pages never overlap', () => {
  assert.equal(nameSearchOrderBy('relevance'), 'relevance DESC, prefix_relevance DESC, MIN(id) ASC')
  assert.equal(nameSearchOrderBy(undefined), 'relevance DESC, prefix_relevance DESC, MIN(id) ASC')
  assert.equal(nameSearchOrderBy('name'), 'COALESCE(brand_name, generic_name) ASC, MIN(id) ASC')
})
