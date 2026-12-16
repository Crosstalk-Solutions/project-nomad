import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createOtherLanguageFilter,
  isIndexAllLanguagesEnabled,
  isKnownLanguageCode,
  parseTranslationSubpage,
  singleArchiveLanguage,
} from '../../app/utils/zim_language.js'

function archiveOf(paths: string[]) {
  const set = new Set(paths)
  const lookups: string[] = []
  return {
    lookups,
    hasEntry: (path: string) => {
      lookups.push(path)
      return set.has(path)
    },
  }
}

// The WikEM layout from #1453: each article again under /<language>.
const WIKEM = [
  'Acetaminophen_toxicity',
  'Acetaminophen_toxicity/de',
  'Acetaminophen_toxicity/es',
  'Acetaminophen_toxicity/fr',
  'Acetaminophen_toxicity/ja',
  'Acetaminophen_toxicity/pl',
]

test('singleArchiveLanguage maps ZIM metadata to the two-letter code', () => {
  assert.equal(singleArchiveLanguage('eng'), 'en')
  assert.equal(singleArchiveLanguage('fra'), 'fr')
  assert.equal(singleArchiveLanguage(' DEU '), 'de')
  assert.equal(singleArchiveLanguage('en'), 'en')
})

test('singleArchiveLanguage declines anything that is not one known language', () => {
  assert.equal(singleArchiveLanguage('eng,fra'), null)
  assert.equal(singleArchiveLanguage('mul'), null)
  assert.equal(singleArchiveLanguage('Unknown'), null)
  assert.equal(singleArchiveLanguage(''), null)
  assert.equal(singleArchiveLanguage(undefined), null)
})

test('isKnownLanguageCode accepts real codes only', () => {
  assert.equal(isKnownLanguageCode('es'), true)
  assert.equal(isKnownLanguageCode('ja'), true)
  assert.equal(isKnownLanguageCode('xx'), false)
  assert.equal(isKnownLanguageCode('ES'), false)
  assert.equal(isKnownLanguageCode('spa'), false)
})

test('parseTranslationSubpage reads the base page and language', () => {
  assert.deepEqual(parseTranslationSubpage('Abd_pain/ja'), { base: 'Abd_pain', language: 'ja' })
  assert.deepEqual(parseTranslationSubpage('A/B/pt-br'), { base: 'A/B', language: 'pt' })
  assert.deepEqual(parseTranslationSubpage('Page/zh-hans'), { base: 'Page', language: 'zh' })
  assert.equal(parseTranslationSubpage('Abd_pain'), null)
  assert.equal(parseTranslationSubpage('AC/DC'), null)
  assert.equal(parseTranslationSubpage('es'), null)
  assert.equal(parseTranslationSubpage('Input/output'), null)
})

test('translations into other languages are skipped; the articles are kept', () => {
  const archive = archiveOf(WIKEM)
  const isOtherLanguage = createOtherLanguageFilter('eng', archive.hasEntry)
  assert.ok(isOtherLanguage)

  assert.equal(isOtherLanguage('Acetaminophen_toxicity'), false)
  for (const language of ['de', 'es', 'fr', 'ja', 'pl']) {
    assert.equal(isOtherLanguage(`Acetaminophen_toxicity/${language}`), true, language)
  }
})

test("a subpage in the archive's own language is kept", () => {
  const archive = archiveOf([...WIKEM, 'Acetaminophen_toxicity/en'])
  const isOtherLanguage = createOtherLanguageFilter('eng', archive.hasEntry)!
  assert.equal(isOtherLanguage('Acetaminophen_toxicity/en'), false)
  assert.equal(isOtherLanguage('Acetaminophen_toxicity/es'), true)

  // The same file declared as Spanish keeps /es and drops the rest.
  const spanish = createOtherLanguageFilter('spa', archiveOf(WIKEM).hasEntry)!
  assert.equal(spanish('Acetaminophen_toxicity/es'), false)
  assert.equal(spanish('Acetaminophen_toxicity/de'), true)
})

test('a page that merely ends in a language code is kept', () => {
  // DevDocs: `c/io` is C's input/output page and `io` is the code for Ido.
  const archive = archiveOf(['c', 'c/io', 'c/string', 'man1', 'man1/id', 'man1/tr', 'S', 'S/he'])
  const isOtherLanguage = createOtherLanguageFilter('eng', archive.hasEntry)!
  for (const path of ['c/io', 'man1/id', 'man1/tr', 'S/he']) {
    assert.equal(isOtherLanguage(path), false, path)
  }
})

test('a translation with no base page, or only one sibling, is kept', () => {
  const orphan = createOtherLanguageFilter('eng', archiveOf(['Page/es', 'Page/fr']).hasEntry)!
  assert.equal(orphan('Page/es'), false)

  const lone = createOtherLanguageFilter('eng', archiveOf(['Page', 'Page/es']).hasEntry)!
  assert.equal(lone('Page/es'), false)
})

test('no filter when the archive does not declare exactly one language', () => {
  const archive = archiveOf(WIKEM)
  assert.equal(createOtherLanguageFilter('eng,spa', archive.hasEntry), null)
  assert.equal(createOtherLanguageFilter('mul', archive.hasEntry), null)
  assert.equal(createOtherLanguageFilter('Unknown', archive.hasEntry), null)
})

test('the translations of one page share a single archive probe', () => {
  const archive = archiveOf(WIKEM)
  const isOtherLanguage = createOtherLanguageFilter('eng', archive.hasEntry)!
  isOtherLanguage('Acetaminophen_toxicity/de')
  const afterFirst = archive.lookups.length
  isOtherLanguage('Acetaminophen_toxicity/es')
  isOtherLanguage('Acetaminophen_toxicity/pl')
  assert.equal(archive.lookups.length, afterFirst)
})

test('a failing archive lookup keeps the entry', () => {
  const isOtherLanguage = createOtherLanguageFilter('eng', () => {
    throw new Error('native lookup failed')
  })!
  assert.equal(isOtherLanguage('Acetaminophen_toxicity/es'), false)
})

test('isIndexAllLanguagesEnabled is off unless explicitly on', () => {
  assert.equal(isIndexAllLanguagesEnabled(true), true)
  assert.equal(isIndexAllLanguagesEnabled('true'), true)
  assert.equal(isIndexAllLanguagesEnabled(null), false)
  assert.equal(isIndexAllLanguagesEnabled(undefined), false)
  assert.equal(isIndexAllLanguagesEnabled(false), false)
  assert.equal(isIndexAllLanguagesEnabled('false'), false)
})
