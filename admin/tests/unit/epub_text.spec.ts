import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import JSZip from 'jszip'

import { extractEpubChapters } from '../../app/utils/epub_text.js'

const page = (text: string, head = '<title>Book</title>') =>
  `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body><p>${text}</p></body></html>`

/** Build an EPUB from `hrefs` (spine order) and the ZIP entries that hold the chapters. */
async function epub(
  hrefs: string[],
  entries: Record<string, string>,
  { opfPath = 'OEBPS/content.opf', prefix = '' } = {}
): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    'META-INF/container.xml',
    `<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
      <rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles>
    </container>`
  )
  const items = hrefs.map(
    (href, i) => `<${prefix}item id="c${i}" href="${href}" media-type="application/xhtml+xml"/>`
  )
  const refs = hrefs.map((_, i) => `<${prefix}itemref idref="c${i}"/>`)
  const xmlns = prefix ? `xmlns:${prefix.slice(0, -1)}` : 'xmlns'
  zip.file(
    opfPath,
    `<?xml version="1.0"?>
    <${prefix}package ${xmlns}="http://www.idpf.org/2007/opf" version="2.0">
      <${prefix}manifest>${items.join('')}</${prefix}manifest>
      <${prefix}spine>${refs.join('')}</${prefix}spine>
    </${prefix}package>`
  )
  for (const [name, content] of Object.entries(entries)) zip.file(name, content)
  return zip.generateAsync({ type: 'nodebuffer' })
}

test('reads chapters in spine order', async () => {
  const book = await epub(['two.xhtml', 'one.xhtml'], {
    'OEBPS/one.xhtml': page('First'),
    'OEBPS/two.xhtml': page('Second'),
  })
  assert.deepEqual(await extractEpubChapters(book), ['Second', 'First'])
})

test('follows percent-encoded hrefs', async () => {
  const book = await epub(['chapter%201.xhtml', '%E8%AE%BA%E8%AF%AD.xhtml'], {
    'OEBPS/chapter 1.xhtml': page('Water'),
    'OEBPS/论语.xhtml': page('学而时习之'),
  })
  assert.deepEqual(await extractEpubChapters(book), ['Water', '学而时习之'])
})

test('reads files whose real name contains a percent sign', async () => {
  const book = await epub(['a%20b.xhtml', '100%.xhtml'], {
    'OEBPS/a%20b.xhtml': page('Encoded name'),
    'OEBPS/100%.xhtml': page('Stray percent'),
  })
  assert.deepEqual(await extractEpubChapters(book), ['Encoded name', 'Stray percent'])
})

test('resolves hrefs relative to the folder of the OPF file', async () => {
  const chapters = { 'text/ch1.xhtml': page('Shelter') }
  const nested = await epub(['../text/ch1.xhtml'], chapters, { opfPath: 'metadata/content.opf' })
  assert.deepEqual(await extractEpubChapters(nested), ['Shelter'])
  const atRoot = await epub(['./text/ch1.xhtml'], chapters, { opfPath: 'content.opf' })
  assert.deepEqual(await extractEpubChapters(atRoot), ['Shelter'])
})

test('keeps the text of chapters with self-closed head elements', async () => {
  const heads = ['<title/>', '<title />', '<script src="book.js"/>', '<style type="text/css"/>']
  const names = heads.map((_, i) => `ch${i}.xhtml`)
  const book = await epub(
    names,
    Object.fromEntries(heads.map((head, i) => [`OEBPS/ch${i}.xhtml`, page(`Chapter ${i}`, head)]))
  )
  assert.deepEqual(await extractEpubChapters(book), [
    'Chapter 0',
    'Chapter 1',
    'Chapter 2',
    'Chapter 3',
  ])
})

test('leaves out scripts and styles', async () => {
  const book = await epub(['ch1.xhtml'], {
    'OEBPS/ch1.xhtml': page('Text<script>var a = 1</script><style>p { margin: 0 }</style>'),
  })
  assert.deepEqual(await extractEpubChapters(book), ['Text'])
})

test('reads an OPF file with namespace prefixes', async () => {
  const book = await epub(
    ['ch1.xhtml'],
    { 'OEBPS/ch1.xhtml': page('First aid') },
    { prefix: 'opf:' }
  )
  assert.deepEqual(await extractEpubChapters(book), ['First aid'])
})

test('skips a chapter that is missing from the archive', async () => {
  const book = await epub(['gone.xhtml', 'ch1.xhtml'], { 'OEBPS/ch1.xhtml': page('Still here') })
  assert.deepEqual(await extractEpubChapters(book), ['Still here'])
})

test('rejects a ZIP that is not an EPUB', async () => {
  const zip = new JSZip().file('hello.txt', 'hi')
  await assert.rejects(
    extractEpubChapters(await zip.generateAsync({ type: 'nodebuffer' })),
    /missing META-INF\/container\.xml/
  )
})
