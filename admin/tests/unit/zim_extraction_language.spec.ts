/**
 * A ZIM that ships translations beside its articles indexes only the language
 * it declares, unless asked for all of them (#1453).
 *
 * Builds a small archive in the WikEM layout (`<Title>/<language>` subpages)
 * rather than committing a binary fixture.
 *
 * A Japa spec, not a plain `node:test` file: ZIMExtractionService imports
 * '@adonisjs/core/services/logger' at module scope and needs a booted app.
 * Run with `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { Creator, StringItem } from '@openzim/libzim'
import { ZIMExtractionService } from '../../app/services/zim_extraction_service.js'

const WIKIPEDIA = fileURLToPath(
  new URL('../../../install/wikipedia_en_100_mini_2026-01.zim', import.meta.url)
)

const ARTICLES = ['Abdominal_pain', 'Acetaminophen_toxicity', 'Burns', 'Croup', 'Dehydration']
const TRANSLATIONS = ['de', 'es', 'fr', 'ja', 'pl']
// Pages that end in a language code without being translations.
const LOOKALIKES = ['c', 'c/io', 'c/string']

const ENGLISH_PATHS = [...ARTICLES, ...LOOKALIKES].sort()
const ALL_PATHS = [
  ...ARTICLES.flatMap((title) => [
    title,
    ...TRANSLATIONS.map((language) => `${title}/${language}`),
  ]),
  ...LOOKALIKES,
].sort()

function page(title: string) {
  return `<html lang="en"><body><h1>${title}</h1><p>Text of ${title}, long enough to be kept.</p></body></html>`
}

async function buildArchive(dir: string, language: string): Promise<string> {
  const file = join(dir, `translated_${language.replace(/,/g, '-')}.zim`)
  const creator = new Creator()
    .configNbWorkers(1)
    .configIndexing(false, 'en')
    .startZimCreation(file)
  // The service reads all of these and falls back to defaults if one is missing.
  creator.addMetadata('Title', 'Translated fixture')
  creator.addMetadata('Creator', 'NOMAD tests')
  creator.addMetadata('Publisher', 'NOMAD tests')
  creator.addMetadata('Date', '2026-01-01')
  creator.addMetadata('Description', 'Articles with translation subpages')
  creator.addMetadata('Language', language)
  for (const path of ALL_PATHS) {
    await creator.addItem(new StringItem(path, 'text/html', path, { FRONT_ARTICLE: 1 }, page(path)))
  }
  creator.setMainPath(ARTICLES[0])
  await creator.finishZimCreation()
  return file
}

function articlePaths(chunks: { articlePath: string }[]) {
  return [...new Set(chunks.map((c) => c.articlePath))].sort()
}

test.group('ZIM extraction and translation subpages', (group) => {
  let dir: string
  let english: string
  let multilingual: string

  group.setup(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nomad-zim-language-'))
    english = await buildArchive(dir, 'eng')
    multilingual = await buildArchive(dir, 'eng,spa')
  })

  group.teardown(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('by default the extractor reads every entry', async () => {
    const service = new ZIMExtractionService()
    const result = await service.extractZIMContent(english)

    assert.deepEqual(articlePaths(result.chunks), ALL_PATHS)
    assert.equal(result.otherLanguageSkipped, 0)
    assert.equal(result.articlesProcessed, ALL_PATHS.length)
  }).timeout(30000)

  test('skipOtherLanguages keeps the declared language and counts the rest', async () => {
    const service = new ZIMExtractionService()
    const result = await service.extractZIMContent(english, { skipOtherLanguages: true })

    assert.deepEqual(articlePaths(result.chunks), ENGLISH_PATHS)
    assert.equal(result.otherLanguageSkipped, ARTICLES.length * TRANSLATIONS.length)
    // Skipped entries still count as consumed, so batch offsets cover them.
    assert.equal(result.articlesProcessed, ALL_PATHS.length)
  }).timeout(30000)

  test('an archive that declares several languages is left alone', async () => {
    const service = new ZIMExtractionService()
    const result = await service.extractZIMContent(multilingual, { skipOtherLanguages: true })

    assert.deepEqual(articlePaths(result.chunks), ALL_PATHS)
    assert.equal(result.otherLanguageSkipped, 0)
  }).timeout(30000)

  test('an ordinary single-language archive loses nothing', async () => {
    const service = new ZIMExtractionService()
    const everything = await service.extractZIMContent(WIKIPEDIA)
    const filtered = await service.extractZIMContent(WIKIPEDIA, { skipOtherLanguages: true })

    assert.equal(filtered.otherLanguageSkipped, 0)
    assert.deepEqual(articlePaths(filtered.chunks), articlePaths(everything.chunks))
  }).timeout(60000)

  test('chained batches cover the kept articles exactly once and skip the same entries', async () => {
    const service = new ZIMExtractionService()
    const BATCH = 2

    const batched: string[] = []
    let skipped = 0
    let startOffset = 0
    let resumeAtDirent: number | undefined
    let batches = 0
    for (;;) {
      const r = await service.extractZIMContent(english, {
        startOffset,
        batchSize: BATCH,
        resumeAtDirent,
        skipOtherLanguages: true,
      })
      batches++
      batched.push(...articlePaths(r.chunks))
      skipped += r.otherLanguageSkipped
      startOffset += r.articlesProcessed
      // The job stops on a batch that consumed fewer articles than it asked for.
      if (r.articlesProcessed < BATCH) break
      resumeAtDirent = r.resumeAtDirent
    }

    assert.ok(batches > 2, 'expected several batches')
    assert.deepEqual(batched.sort(), ENGLISH_PATHS)
    assert.equal(skipped, ARTICLES.length * TRANSLATIONS.length)
    assert.equal(startOffset, ALL_PATHS.length)
  }).timeout(30000)

  test('a legacy job without a cursor resumes at the same place', async () => {
    const service = new ZIMExtractionService()
    const BATCH = 2
    const first = await service.extractZIMContent(english, {
      batchSize: BATCH,
      skipOtherLanguages: true,
    })

    const seek = await service.extractZIMContent(english, {
      startOffset: first.articlesProcessed,
      batchSize: BATCH,
      resumeAtDirent: first.resumeAtDirent,
      skipOtherLanguages: true,
    })
    const legacy = await service.extractZIMContent(english, {
      startOffset: first.articlesProcessed,
      batchSize: BATCH,
      skipOtherLanguages: true,
    })

    assert.deepEqual(articlePaths(legacy.chunks), articlePaths(seek.chunks))
    assert.equal(legacy.resumeAtDirent, seek.resumeAtDirent)
    assert.equal(legacy.otherLanguageSkipped, seek.otherLanguageSkipped)
  }).timeout(30000)
})
