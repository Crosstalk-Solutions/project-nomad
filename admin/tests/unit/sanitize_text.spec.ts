import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sanitizeText } from '../../app/utils/sanitize_text.js'

test('complete surrogate pairs survive', () => {
  // #1632: the whole \uD800-\uDFFF range used to be stripped, which deleted
  // every astral character from the text stored in Qdrant.
  for (const s of [
    'Wash hands \u{1F9FC} then dry',
    '\u{1F600}',
    'CJK Extension B: \u{20000}\u{2A6D6}',
    'math: \u{1D49C}\u{1D4B7}',
    'family: \u{1F468}‍\u{1F469}‍\u{1F467}',
  ]) {
    assert.equal(sanitizeText(s), s, JSON.stringify(s))
  }
})

test('lone surrogates are removed', () => {
  // A chunk boundary that splits an emoji leaves one half behind. That half
  // cannot be encoded as well-formed JSON, so it still has to go.
  assert.equal(sanitizeText('cut here \uD83D'), 'cut here')
  assert.equal(sanitizeText('\uDE00 continues'), 'continues')
  assert.equal(sanitizeText('a\uD83Db'), 'ab')
  assert.equal(sanitizeText('a\uDE00b'), 'ab')
  // Two high halves in a row: both are unpaired.
  assert.equal(sanitizeText('a\uD83D\uD83Db'), 'ab')
  // Low half before high half is two lone surrogates, not a pair.
  assert.equal(sanitizeText('a\uDE00\uD83Db'), 'ab')
})

test('a lone surrogate beside a complete pair only loses the lone half', () => {
  assert.equal(sanitizeText('\uD83D\u{1F600}'), '\u{1F600}')
  assert.equal(sanitizeText('\u{1F600}\uDE00'), '\u{1F600}')
})

test('the result is always well-formed', () => {
  // encodeURIComponent throws a URIError on any unpaired surrogate, which makes
  // it a strict well-formedness check that needs no ES2024 lib.
  for (const s of ['\uD83D', 'x\uDE00', '\u{1F600}\uD83D\u{1F9FC}\uDC00', 'plain']) {
    assert.doesNotThrow(() => encodeURIComponent(sanitizeText(s)), JSON.stringify(s))
  }
})

test('null bytes and control characters are still removed', () => {
  assert.equal(sanitizeText('a\x00b'), 'ab')
  assert.equal(sanitizeText('a\x01\x08\x0B\x0C\x0E\x1F\x7Fb'), 'ab')
})

test('newlines, tabs and carriage returns are kept, and the ends are trimmed', () => {
  assert.equal(sanitizeText('  line one\n\tline two\r\n  '), 'line one\n\tline two')
})
