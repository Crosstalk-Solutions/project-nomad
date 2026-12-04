import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  extractStructuredContent,
  isCitationList,
  isNonContentHeading,
  tableToText,
} from '../../app/utils/zim_html.js'
import * as cheerio from 'cheerio'

test('isNonContentHeading flags boilerplate headings, case-insensitive', () => {
  assert.equal(isNonContentHeading('References'), true)
  assert.equal(isNonContentHeading('see also'), true)
  assert.equal(isNonContentHeading('EXTERNAL LINKS'), true)
  assert.equal(isNonContentHeading('Further reading'), true)
})

test('isNonContentHeading keeps real content headings', () => {
  assert.equal(isNonContentHeading('Uses'), false)
  assert.equal(isNonContentHeading('Side effects'), false)
  assert.equal(isNonContentHeading('History'), false)
})

test('extractStructuredContent drops non-content sections at emit time (#902)', () => {
  const html = `<body>
        <h1>Aspirin</h1>
        <p>Aspirin is a medication used to reduce pain and fever.</p>
        <h2>Uses</h2>
        <p>It is used to treat fever, pain, and inflammation.</p>
        <h2>References</h2>
        <ul><li>Smith 2020</li><li>Jones 2019</li></ul>
        <h2>See also</h2>
        <p>Ibuprofen, Paracetamol</p>
        <h2>External links</h2>
        <p>https://example.com/aspirin</p>
    </body>`

  const { sections } = extractStructuredContent(html)
  const headings = sections.map((s) => s.heading)

  assert.deepEqual(headings, ['Introduction', 'Uses'])
  assert.equal(
    sections.some((s) => /Smith 2020|Ibuprofen|example\.com/.test(s.text)),
    false,
    'boilerplate-section content must not reach any emitted chunk'
  )
})

test('extractStructuredContent keeps real sections including their content', () => {
  const html = `<body>
        <h1>Aspirin</h1>
        <p>Intro text here.</p>
        <h2>Side effects</h2>
        <p>May cause stomach upset.</p>
    </body>`

  const { sections } = extractStructuredContent(html)
  const sideEffects = sections.find((s) => s.heading === 'Side effects')

  assert.ok(sideEffects, 'real content section should be emitted')
  assert.match(sideEffects.text, /stomach upset/)
})

test('tableToText renders rows as delimited text, not concatenated cell soup (#902)', () => {
  const html = `<table>
        <tr><th>Age</th><th>Dose</th></tr>
        <tr><td>Adult</td><td>500 mg</td></tr>
        <tr><td>Child</td><td>250 mg</td></tr>
    </table>`
  const $ = cheerio.load(html)
  const out = tableToText($, $('table').get(0))

  assert.match(out, /Age \| Dose/)
  assert.match(out, /Adult \| 500 mg/)
  assert.match(out, /Child \| 250 mg/)
  assert.ok(out.includes('\n'), 'rows should be newline-separated')
  assert.equal(
    /AgeDose|Adult500/.test(out),
    false,
    'cells must not be concatenated without separators'
  )
})

test('extractStructuredContent keeps table structure inside a content section', () => {
  const html = `<body>
        <h2>Dosage</h2>
        <table>
            <tr><th>Age</th><th>Dose</th></tr>
            <tr><td>Adult</td><td>500 mg</td></tr>
        </table>
    </body>`

  const { sections } = extractStructuredContent(html)
  const dosage = sections.find((s) => s.heading === 'Dosage')

  assert.ok(dosage, 'section with a table should be emitted')
  assert.match(dosage.text, /Age \| Dose/)
  assert.match(dosage.text, /Adult \| 500 mg/)
})

test('extractStructuredContent drops a reference list under a non-English heading (#1453)', () => {
  const html = `<body>
        <h1>Intoxicación por paracetamol</h1>
        <p>El paracetamol es un analgésico de uso frecuente.</p>
        <h2>Tratamiento</h2>
        <p>La N-acetilcisteína es el antídoto.</p>
        <h2>Referencias</h2>
        <ol class="references">
          <li><a href="#cite_ref-1">↑</a> Smilkstein MJ, et al. Efficacy of oral N-acetylcysteine.</li>
          <li><a href="#cite_ref-2">↑</a> Prescott LF. Treatment of paracetamol poisoning.</li>
        </ol>
    </body>`

  const { sections, fullText } = extractStructuredContent(html)

  assert.deepEqual(
    sections.map((s) => s.heading),
    ['Introduction', 'Tratamiento']
  )
  assert.ok(!fullText.includes('Smilkstein'))
})

test('isCitationList recognizes citation lists by shape, in any language', () => {
  const check = (html: string, selector: string) => {
    const $ = cheerio.load(html)
    return isCitationList($, $(selector).get(0))
  }

  // MediaWiki's own class.
  assert.equal(check('<ol class="references"><li>Smith 2020</li></ol>', 'ol'), true)
  // Back-link markers, "↑" or English Wikipedia's "^".
  assert.equal(check('<ol><li>↑ Smith 2020</li><li>↑ Jones 2019</li></ol>', 'ol'), true)
  assert.equal(check('<ul><li>^ Smith 2020</li><li>^ a b Jones 2019</li></ul>', 'ul'), true)
  // Flattened into numbered paragraphs.
  assert.equal(check('<p>1. ↑ Smilkstein MJ, et al.</p>', 'p'), true)
})

test('isCitationList leaves ordinary lists and paragraphs alone', () => {
  const check = (html: string, selector: string) => {
    const $ = cheerio.load(html)
    return isCitationList($, $(selector).get(0))
  }

  assert.equal(check('<ul><li>2 lb lamb stew meat</li><li>1 onion</li></ul>', 'ul'), false)
  assert.equal(check('<ol><li>Call for help</li><li>Apply pressure</li></ol>', 'ol'), false)
  assert.equal(check('<p>Give 150 mg/kg over one hour.</p>', 'p'), false)
  // One stray marker does not make a list of steps a reference list.
  assert.equal(
    check('<ol><li>↑ Raise the limb</li><li>Apply pressure</li><li>Call for help</li></ol>', 'ol'),
    false
  )
  assert.equal(check('<ul></ul>', 'ul'), false)
})
