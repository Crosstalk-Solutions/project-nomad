/**
 * LibreTexts / mindtouch ZIMs store article HTML in JSON while the HTML entries
 * are empty search stubs (#1783).
 *
 * A Japa spec because ZIMExtractionService imports the AdonisJS logger service.
 * Run with `node ace test unit`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { Creator, StringItem } from '@openzim/libzim'
import { ZIMExtractionService } from '../../app/services/zim_extraction_service.js'

type FixturePage = {
  id: string
  title: string
  path: string
  htmlBody: string
}

const COMPRESSED = { COMPRESS: 1 }
const FRONT_ARTICLE = { COMPRESS: 1, FRONT_ARTICLE: 1 }

function indexStubHtml(path: string) {
  return `<html><head><meta http-equiv="refresh" content="0;URL='../index.html#/${path}'" /></head><body></body></html>`
}

async function createLibreTextsFixture(pages: FixturePage[], includeHtmlArticle = false) {
  const dir = await mkdtemp(join(tmpdir(), 'nomad-libretexts-'))
  const file = join(dir, 'libretexts-test.zim')
  const creator = new Creator()
    .configNbWorkers(1)
    .configIndexing(false, 'en')
    .configClusterSize(2048)

  creator.startZimCreation(file)
  creator.addMetadata('Title', 'LibreTexts fixture')
  creator.addMetadata('Creator', 'mindtouch2zim')
  creator.addMetadata('Publisher', 'openZIM')
  creator.addMetadata('Date', '2026-01-01')
  creator.addMetadata('Language', 'eng')

  await creator.addItem(
    new StringItem(
      'content/shared.json',
      'application/json',
      '',
      COMPRESSED,
      JSON.stringify({
        logoPath: 'content/logo.png',
        rootPagePath: pages[0].path,
        libraryOnlineUrl: 'https://example.org',
        pages: pages.map(({ id, title, path }) => ({ id, title, path })),
      })
    )
  )

  for (const page of pages) {
    await creator.addItem(
      new StringItem(
        `content/page_content_${page.id}.json`,
        'application/json',
        '',
        COMPRESSED,
        JSON.stringify({ htmlBody: page.htmlBody })
      )
    )
    await creator.addItem(
      new StringItem(
        `index/page_${page.id}`,
        'text/html',
        page.title,
        FRONT_ARTICLE,
        indexStubHtml(page.path)
      )
    )
  }

  if (includeHtmlArticle) {
    await creator.addItem(
      new StringItem(
        'index/page_field-guide',
        'text/html',
        'Field guide',
        FRONT_ARTICLE,
        '<html><head><title>Field guide</title></head><body><p>Notes from a field survey.</p></body></html>'
      )
    )
  }

  creator.setMainPath(`index/page_${pages[0].id}`)
  await creator.finishZimCreation()
  return { dir, file }
}

test('extracts LibreTexts article HTML from JSON content and shared metadata', async () => {
  const pages: FixturePage[] = [
    {
      id: '101',
      title: 'Algebra Basics',
      path: 'math/algebra',
      htmlBody:
        '<h1>Algebra Basics</h1><h2>Variables</h2><p>Variables represent unknown values in equations.</p><h2>Linear Equations</h2><p>An equation asserts two expressions are equal.</p>',
    },
    {
      id: '102',
      title: 'Geometry Basics',
      path: 'math/geometry',
      htmlBody:
        '<h1>Geometry Basics</h1><h2>Angles</h2><p>An angle is formed by two rays meeting at a common endpoint.</p>',
    },
  ]
  const { dir, file } = await createLibreTextsFixture(pages)

  try {
    const result = await new ZIMExtractionService().extractZIMContent(file)

    assert.equal(result.articlesProcessed, 2)
    const byPath = new Map<string, { titles: Set<string>; text: string }>()
    for (const chunk of result.chunks) {
      const entry = byPath.get(chunk.articlePath) ?? { titles: new Set<string>(), text: '' }
      entry.titles.add(chunk.articleTitle)
      entry.text += ` ${chunk.text}`
      byPath.set(chunk.articlePath, entry)
    }

    assert.deepEqual([...byPath.keys()].sort(), ['math/algebra', 'math/geometry'])
    assert.deepEqual([...byPath.get('math/algebra')!.titles], ['Algebra Basics'])
    assert.match(byPath.get('math/algebra')!.text, /Variables represent unknown values/)
    assert.match(byPath.get('math/geometry')!.text, /two rays meeting at a common endpoint/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}).timeout(60000)

test('batched LibreTexts extraction visits every JSON article exactly once', async () => {
  const pages: FixturePage[] = ['1', '2', '3'].map((id) => ({
    id,
    title: `Page ${id}`,
    path: `course/page-${id}`,
    htmlBody: `<h1>Page ${id}</h1><p>Unique body text for article ${id}.</p>`,
  }))
  const { dir, file } = await createLibreTextsFixture(pages)

  try {
    const service = new ZIMExtractionService()
    const paths: string[] = []
    let startOffset = 0
    let resumeAtDirent: number | undefined

    for (;;) {
      const result = await service.extractZIMContent(file, {
        startOffset,
        batchSize: 1,
        resumeAtDirent,
      })
      paths.push(...result.chunks.map((chunk) => chunk.articlePath))
      if (result.articlesProcessed < 1) break
      startOffset += result.articlesProcessed
      resumeAtDirent = result.resumeAtDirent
    }

    assert.deepEqual(paths, ['course/page-1', 'course/page-2', 'course/page-3'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}).timeout(60000)

test('mixed archives retain real HTML articles and skip empty search stubs', async () => {
  const { dir, file } = await createLibreTextsFixture(
    [
      {
        id: '42',
        title: 'Algebra',
        path: 'math/algebra',
        htmlBody: '<p>Equations have unknowns.</p>',
      },
    ],
    true
  )

  try {
    const service = new ZIMExtractionService()
    const first = await service.extractZIMContent(file, { batchSize: 1 })
    const resumed = await service.extractZIMContent(file, {
      batchSize: 1,
      startOffset: 1,
      resumeAtDirent: first.resumeAtDirent,
    })
    const recounted = await service.extractZIMContent(file, { batchSize: 1, startOffset: 1 })

    assert.equal(first.articlesProcessed, 1)
    assert.deepEqual(
      first.chunks.map((chunk) => chunk.articlePath),
      ['math/algebra']
    )
    for (const result of [resumed, recounted]) {
      assert.equal(result.articlesProcessed, 1)
      assert.deepEqual(
        result.chunks.map((chunk) => chunk.articlePath),
        ['index/page_field-guide']
      )
      assert.match(result.chunks[0].text, /Notes from a field survey/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}).timeout(60000)

test('normal HTML ZIM extraction is unchanged when shared.json is absent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nomad-html-zim-'))
  const file = join(dir, 'html-test.zim')
  const creator = new Creator()
    .configNbWorkers(1)
    .configIndexing(false, 'en')
    .configClusterSize(2048)

  creator.startZimCreation(file)
  await creator.addItem(
    new StringItem(
      'articles/water',
      'text/html',
      'Safe Water',
      FRONT_ARTICLE,
      '<html><head><title>Safe Water</title></head><body><h1>Safe Water</h1><p>Boiling water kills pathogens.</p></body></html>'
    )
  )
  creator.setMainPath('articles/water')
  await creator.finishZimCreation()

  try {
    const result = await new ZIMExtractionService().extractZIMContent(file)
    assert.equal(result.chunks.length, 1)
    assert.equal(result.chunks[0].articlePath, 'articles/water')
    assert.equal(result.chunks[0].articleTitle, 'Safe Water')
    assert.match(result.chunks[0].text, /Boiling water kills pathogens/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}).timeout(60000)
