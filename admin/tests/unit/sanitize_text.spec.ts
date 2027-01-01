import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { sanitizeText } from '../../app/utils/sanitize_text.js'

test('keeps a complete surrogate pair (emoji) intact (#1632)', () => {
  const emoji = '\uD83D\uDE00'
  assert.equal(sanitizeText(`hello ${emoji} world`), `hello ${emoji} world`)
})

test('keeps astral CJK Extension B characters intact (#1632)', () => {
  const astral = String.fromCodePoint(0x20000)
  assert.equal(astral.length, 2)
  assert.equal(sanitizeText(`a${astral}b`), `a${astral}b`)
})

test('removes lone high and lone low surrogates', () => {
  assert.equal(sanitizeText('a\uD800b'), 'ab')
  assert.equal(sanitizeText('a\uDC00b'), 'ab')
  assert.equal(sanitizeText('\uD800'), '')
  assert.equal(sanitizeText('\uDC00'), '')
})

test('removes a lone half beside a complete pair but keeps the pair', () => {
  const emoji = '\uD83D\uDE00'
  assert.equal(sanitizeText(`\uD83D${emoji}`), emoji)
  assert.equal(sanitizeText(`${emoji}\uDC00`), emoji)
  assert.equal(sanitizeText(`${emoji}\uD800${emoji}`), `${emoji}${emoji}`)
  assert.equal(sanitizeText('\uD83D\uD83D\uDE00'), emoji)
})

test('output is always well-formed UTF-16 (no lone surrogates)', () => {
  const inputs = [
    'plain text',
    '\uD83D\uDE00',
    'x\uD800y',
    'x\uDC00y',
    '\uD83D\uD83D\uDE00',
    '\uDE00\uD83D',
    'mix \uD83D\uDE00 and \uD800 lone',
  ]
  for (const input of inputs) {
    const out = sanitizeText(input)
    // A lone surrogate is replaced with U+FFFD on UTF-8 encoding; a clean
    // round-trip proves none remains.
    assert.equal(Buffer.from(out, 'utf8').toString('utf8'), out)
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out))
  }
})

test('keeps existing null-byte, control-character and trim behaviour', () => {
  assert.equal(sanitizeText('\u0000hello\u0001\u0008world\u007F'), 'helloworld')
  assert.equal(sanitizeText('  line one\n\tline two\r  '), 'line one\n\tline two')
})
