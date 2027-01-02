import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_COMBINED_INDEX_SIZE,
  MAX_SEARCH_URL_LENGTH,
  buildKiwixMultiBookSearchUrl,
  groupSearchableBooksByLanguage,
  keepFullestVersions,
  kiwixBookNameFromPath,
  lacksFullTextIndex,
  maxBooksPerSearch,
  parseBookLanguages,
  pickDefaultSearchLanguage,
  type SearchableBook,
} from '../../app/utils/kiwix_search.js'

const BASE = 'http://nomad.local:8090'
// The largest book in the library measured for #1846.
const STACK_OVERFLOW_ARTICLES = 30_594_570

function book(name: string, language: string | null, articleCount?: number): SearchableBook {
  return { name, title: name, language, articleCount }
}

// --- kiwixBookNameFromPath: must match libkiwix getHumanReadableIdFromPath ---

test('book name is the ZIM basename without extension, date kept', () => {
  assert.equal(
    kiwixBookNameFromPath('/data/wikipedia_en_all_maxi_2024-01.zim'),
    'wikipedia_en_all_maxi_2024-01'
  )
})

test('book name is lowercased, unaccented, spaces to _ and + to plus', () => {
  assert.equal(kiwixBookNameFromPath('/data/Café Notes+Extra.zim'), 'cafe_notesplusextra')
})

test('book name drops split-archive extensions like .zimaa', () => {
  assert.equal(kiwixBookNameFromPath('/data/big_book_2025-01.zimaa'), 'big_book_2025-01')
})

// --- parseBookLanguages ---

test('parses single, multi and missing language attributes', () => {
  assert.deepEqual(parseBookLanguages('eng'), ['eng'])
  assert.deepEqual(parseBookLanguages('eng, fra,,deu'), ['eng', 'fra', 'deu'])
  assert.deepEqual(parseBookLanguages(''), [])
  assert.deepEqual(parseBookLanguages(null), [])
  assert.deepEqual(parseBookLanguages(undefined), [])
})

// --- groupSearchableBooksByLanguage ---

test('groups by language, dominant language first, largest books first', () => {
  const groups = groupSearchableBooksByLanguage([
    book('gardening_en', 'eng', 100),
    book('wikipedia_fr', 'fra', 5_000_000),
    book('wikipedia_en', 'eng', 6_000_000),
    book('appropedia_en', 'eng', 2_000),
  ])
  assert.deepEqual(groups, [
    {
      language: 'eng',
      bookNames: ['wikipedia_en', 'appropedia_en', 'gardening_en'],
      largestArticleCount: 6_000_000,
    },
    { language: 'fra', bookNames: ['wikipedia_fr'], largestArticleCount: 5_000_000 },
  ])
})

test('leaves out multi-language and language-less books (confusion-of-tongues)', () => {
  const groups = groupSearchableBooksByLanguage([
    book('ted_mul_a', 'eng,fra,spa'),
    book('no_lang', null),
    book('empty_lang', ''),
    book('wikibooks_en', 'eng'),
  ])
  assert.deepEqual(groups, [
    { language: 'eng', bookNames: ['wikibooks_en'], largestArticleCount: 0 },
  ])
})

test('de-duplicates names and skips nameless books', () => {
  const groups = groupSearchableBooksByLanguage([
    book('dup', 'eng'),
    book('dup', 'eng'),
    book('', 'eng'),
  ])
  assert.deepEqual(groups, [{ language: 'eng', bookNames: ['dup'], largestArticleCount: 0 }])
})

test('empty library gives no groups', () => {
  assert.deepEqual(groupSearchableBooksByLanguage([]), [])
})

// --- keepFullestVersions: one book per title (#1846) ---

/** A book as the library lists it; the Kiwix name is the same for every version. */
function version(
  name: string,
  kiwixName: string | null,
  flavour: string | null = null,
  date: string | null = null
): SearchableBook {
  return { name, title: name, language: 'eng', kiwixName, flavour, date }
}

function kept(books: SearchableBook[]): string[] {
  return keepFullestVersions(books).map((b) => b.name)
}

test('keeps the fullest version: full, maxi, no flavour, nopic, mini', () => {
  const fullestFirst = [
    version('wiki_en_all_full_2020-01', 'wiki_en_all', 'full'),
    version('wiki_en_all_maxi_2021-01', 'wiki_en_all', 'maxi'),
    version('wiki_en_all_2022-01', 'wiki_en_all'),
    version('wiki_en_all_nopic_2023-01', 'wiki_en_all', 'nopic'),
    version('wiki_en_all_mini_2024-01', 'wiki_en_all', 'mini'),
  ]
  for (let i = 0; i < fullestFirst.length; i++) {
    const installed = fullestFirst.slice(i)
    assert.deepEqual(kept(installed), [fullestFirst[i].name])
    assert.deepEqual(kept([...installed].reverse()), [fullestFirst[i].name])
  }
})

test('reads the flavour from the file name when it is missing, and accepts _maxi', () => {
  assert.deepEqual(
    kept([
      version('wiki_en_all_nopic_2026-12', 'wiki_en_all'),
      version('wiki_en_all_maxi_2021-03', 'wiki_en_all', '_maxi'),
      version('wiki_en_all_mini_2026-12', 'wiki_en_all', ''),
    ]),
    ['wiki_en_all_maxi_2021-03']
  )
})

test('keeps the newest of the same flavour, including a second edition in one month', () => {
  const march = version('books_en_2026-03', 'books_en', null, '2026-03-06')
  const november = version('books_en_2026-11', 'books_en', null, '2026-11-02')
  const novemberA = version('books_en_2026-11a', 'books_en', null, '2026-11-13')
  assert.deepEqual(kept([november, novemberA, march]), ['books_en_2026-11a'])
  assert.deepEqual(kept([march, november]), ['books_en_2026-11'])
})

test('uses the date of the book when the file name has none', () => {
  assert.deepEqual(
    kept([
      version('renamed', 'books_en', null, '2026-11-13'),
      version('books_en_2026-03', 'books_en', null, '2026-03-06'),
    ]),
    ['renamed']
  )
})

test('recognises a title by its file name when the book has no Kiwix name', () => {
  assert.deepEqual(
    kept([version('wiki_en_all_nopic_2026-12', null), version('wiki_en_all_maxi_2026-01', null)]),
    ['wiki_en_all_maxi_2026-01']
  )
})

test('topic selections and unknown flavours stay, as titles of their own', () => {
  const books = [
    version('wikipedia_en_all_maxi_2026-12', 'wikipedia_en_all', 'maxi'),
    version('wikipedia_en_movies_maxi_2026-10', 'wikipedia_en_movies', 'maxi'),
    version('wikipedia_en_all_special_2026-10', 'wikipedia_en_all', 'special'),
  ]
  assert.deepEqual(
    kept(books),
    books.map((b) => b.name)
  )
})

test('grouping searches one version per title, separately for each language', () => {
  const groups = groupSearchableBooksByLanguage([
    { ...version('wiki_all_nopic_2026-01', 'wiki_all', 'nopic'), articleCount: 900 },
    { ...version('wiki_all_maxi_2026-01', 'wiki_all', 'maxi'), articleCount: 800 },
    { ...version('wiki_all_mini_2026-01', 'wiki_all', 'mini'), language: 'fra', articleCount: 700 },
  ])
  assert.deepEqual(groups, [
    { language: 'eng', bookNames: ['wiki_all_maxi_2026-01'], largestArticleCount: 800 },
    { language: 'fra', bookNames: ['wiki_all_mini_2026-01'], largestArticleCount: 700 },
  ])
})

// --- books without a full-text index (#1846) ---

test('only a clear _ftindex:no says a book has no full-text index', () => {
  assert.equal(lacksFullTextIndex('maps;_category:maps;_ftindex:no'), true)
  assert.equal(lacksFullTextIndex('_ftindex:no; maps'), true)
  // The older form without a value means there is an index.
  for (const tags of ['wikipedia;_ftindex', '_ftindex:yes;_ftindex', '_ftindex:no;_ftindex:yes']) {
    assert.equal(lacksFullTextIndex(tags), false, tags)
  }
  for (const tags of [null, undefined, '', 'maps;_pictures:no', 'my_ftindex:no']) {
    assert.equal(lacksFullTextIndex(tags), false, String(tags))
  }
})

test('books without a full-text index take no places and are not counted as left out', () => {
  const groups = groupSearchableBooksByLanguage([
    { ...book('maps_en_big', 'eng', STACK_OVERFLOW_ARTICLES), tags: '_ftindex:no' },
    { ...book('maps_fr', 'fra', 10), tags: 'maps;_ftindex:no' },
    { ...book('maps_guide_en', 'eng', 20), tags: 'maps' },
    { ...book('wikibooks_en', 'eng', 30), tags: '_ftindex:yes' },
  ])
  assert.deepEqual(groups, [
    { language: 'eng', bookNames: ['wikibooks_en', 'maps_guide_en'], largestArticleCount: 30 },
  ])
  const result = buildKiwixMultiBookSearchUrl({ baseUrl: BASE, pattern: 'x', ...groups[0] })
  assert.equal(result?.includedCount, 2)
  assert.equal(result?.omittedCount, 0)
})

test('a smaller version is searched when the fullest has no full-text index', () => {
  const [group] = groupSearchableBooksByLanguage([
    { ...version('wiki_all_maxi_2026-01', 'wiki_all', 'maxi'), tags: '_ftindex:no' },
    { ...version('wiki_all_nopic_2026-01', 'wiki_all', 'nopic'), tags: '_ftindex:yes' },
  ])
  assert.deepEqual(group.bookNames, ['wiki_all_nopic_2026-01'])
})

// --- pickDefaultSearchLanguage ---

const GROUPS = [
  { language: 'eng', bookNames: ['a', 'b'], largestArticleCount: 0 },
  { language: 'fra', bookNames: ['c'], largestArticleCount: 0 },
]

test('defaults to the viewer language when installed, matching 2- and 3-letter codes', () => {
  assert.equal(pickDefaultSearchLanguage(GROUPS, ['fr-CA', 'en-US']), 'fra')
})

test('falls back to the dominant language', () => {
  assert.equal(pickDefaultSearchLanguage(GROUPS, ['de-DE']), 'eng')
  assert.equal(pickDefaultSearchLanguage(GROUPS), 'eng')
  assert.equal(pickDefaultSearchLanguage(GROUPS, ['not a locale!']), 'eng')
})

test('no groups means no default', () => {
  assert.equal(pickDefaultSearchLanguage([], ['en-US']), null)
})

// --- buildKiwixMultiBookSearchUrl ---

test('names every book and the pattern', () => {
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: ['wikipedia_en_all_maxi_2024-01', 'gardening_en'],
    pattern: 'carrot',
  })
  assert.deepEqual(result, {
    url: `${BASE}/search?books.name=wikipedia_en_all_maxi_2024-01&books.name=gardening_en&pattern=carrot`,
    includedCount: 2,
    omittedCount: 0,
  })
})

test('encodes the pattern and trims it', () => {
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: ['a'],
    pattern: '  tomato blight & "carrot fly"?#  ',
  })
  assert.equal(
    result?.url,
    `${BASE}/search?books.name=a&pattern=tomato%20blight%20%26%20%22carrot%20fly%22%3F%23`
  )
})

test('encodes book names', () => {
  const result = buildKiwixMultiBookSearchUrl({ baseUrl: BASE, bookNames: ['a&b=c'], pattern: 'x' })
  assert.equal(result?.url, `${BASE}/search?books.name=a%26b%3Dc&pattern=x`)
})

test('works under a custom URL with a path and trailing slash', () => {
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: 'https://kiwix.example.lan/library/',
    bookNames: ['a'],
    pattern: 'x',
  })
  assert.equal(result?.url, 'https://kiwix.example.lan/library/search?books.name=a&pattern=x')
})

test('drops the query and fragment of a custom URL copied from the browser', () => {
  for (const baseUrl of ['http://kiwix.lan:8090/#lang=eng', 'http://kiwix.lan:8090/?lang=eng']) {
    const result = buildKiwixMultiBookSearchUrl({ baseUrl, bookNames: ['a'], pattern: 'x' })
    assert.equal(result?.url, 'http://kiwix.lan:8090/search?books.name=a&pattern=x')
  }
})

test('returns null for a blank pattern or no books', () => {
  assert.equal(buildKiwixMultiBookSearchUrl({ baseUrl: BASE, bookNames: ['a'], pattern: '' }), null)
  assert.equal(
    buildKiwixMultiBookSearchUrl({ baseUrl: BASE, bookNames: ['a'], pattern: '   ' }),
    null
  )
  assert.equal(buildKiwixMultiBookSearchUrl({ baseUrl: BASE, bookNames: [], pattern: 'x' }), null)
})

test('de-duplicates book names', () => {
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: ['a', 'a'],
    pattern: 'x',
  })
  assert.equal(result?.url, `${BASE}/search?books.name=a&pattern=x`)
  assert.equal(result?.includedCount, 1)
})

test('keeps the URL within the length limit, dropping the trailing (smallest) books', () => {
  const names = Array.from({ length: 400 }, (_, i) => `book_number_${i}_en_all_maxi_2025-01`)
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: names,
    pattern: 'carrot',
  })
  assert.ok(result)
  assert.ok(result.url.length <= MAX_SEARCH_URL_LENGTH)
  assert.ok(result.includedCount > 0 && result.includedCount < names.length)
  assert.equal(result.includedCount + result.omittedCount, names.length)
  // Order is preserved, so the first (largest) books are the ones kept.
  assert.ok(result.url.includes('books.name=book_number_0_en_all_maxi_2025-01&'))
  assert.ok(!result.url.includes(`books.name=${names[names.length - 1]}&`))
})

test('72 typical English books fit comfortably (the #1519 measurement)', () => {
  const names = Array.from({ length: 72 }, (_, i) => `some_book_en_all_maxi_${i}_2025-01`)
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: names,
    pattern: 'carrot',
  })
  assert.equal(result?.includedCount, 72)
  assert.equal(result?.omittedCount, 0)
})

test('returns null when not even one book fits the limit', () => {
  assert.equal(
    buildKiwixMultiBookSearchUrl({
      baseUrl: BASE,
      bookNames: ['a'],
      pattern: 'x',
      maxUrlLength: 10,
    }),
    null
  )
})

// --- combined index limit (#1846) ---

test('the measured library stays below the 140 books that worked', () => {
  const max = maxBooksPerSearch(STACK_OVERFLOW_ARTICLES)
  assert.ok(max > 100 && max < 140, String(max))
  assert.ok(max * STACK_OVERFLOW_ARTICLES <= MAX_COMBINED_INDEX_SIZE)
  assert.ok(MAX_COMBINED_INDEX_SIZE < 2 ** 32)
})

test('caps the number of books by the largest book, and counts the rest as left out', () => {
  const names = Array.from({ length: 171 }, (_, i) => `b${i}`)
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: names,
    pattern: 'x',
    largestArticleCount: STACK_OVERFLOW_ARTICLES,
  })
  const max = maxBooksPerSearch(STACK_OVERFLOW_ARTICLES)
  assert.equal(result?.includedCount, max)
  assert.equal(result?.omittedCount, 171 - max)
  assert.ok(result?.url.includes(`books.name=b${max - 1}&`))
  assert.ok(!result?.url.includes(`books.name=b${max}&`))
})

test('the URL limit still applies when it is the tighter one', () => {
  const result = buildKiwixMultiBookSearchUrl({
    baseUrl: BASE,
    bookNames: ['a', 'b', 'c'],
    pattern: 'x',
    largestArticleCount: 10,
    maxUrlLength: `${BASE}/search?books.name=a&books.name=b&pattern=x`.length,
  })
  assert.equal(result?.includedCount, 2)
  assert.equal(result?.omittedCount, 1)
})

test('books without an article count do not break the calculation', () => {
  for (const unknown of [0, null, undefined, Number.NaN]) {
    assert.equal(maxBooksPerSearch(unknown), Infinity)
  }
  const [group] = groupSearchableBooksByLanguage([
    { ...book('a', 'eng'), articleCount: Number.NaN },
    { ...book('b', 'eng'), articleCount: null },
    book('c', 'eng', 5),
  ])
  assert.deepEqual(group, { language: 'eng', bookNames: ['c', 'a', 'b'], largestArticleCount: 5 })
})

test('one huge book can still be searched on its own', () => {
  assert.equal(maxBooksPerSearch(2 ** 33), 1)
})
