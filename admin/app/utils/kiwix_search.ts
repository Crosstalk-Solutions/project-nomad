/**
 * Pure helpers for "Search all books" (#1519): build a kiwix-serve multi-book full-text
 * search URL (`/search?books.name=A&books.name=B&...&pattern=...`) from the books in
 * NOMAD's Kiwix library.
 *
 * kiwix-serve already searches many ZIMs in one request; it only refuses a request that
 * breaks one of its rules, and every refusal is a 400 page with no results, so each rule
 * is honoured here rather than left for the user to discover:
 *
 * - Books must be named. A bare `/search?pattern=x` is `invalid-request`, and a name
 *   kiwix-serve does not know (`no-such-book`) fails the whole search, not just that
 *   book. So names are derived exactly the way kiwix-serve derives them (see
 *   `kiwixBookNameFromPath`), never from the ZIM's `Name` metadata.
 * - Every named book must share one language. kiwix-serve unions the languages of all
 *   the named books and answers `confusion-of-tongues` unless exactly one remains. A
 *   multi-language ZIM (`ted_mul_*` lists "eng,fra,...") trips that even next to
 *   single-language books in one of its languages, and so does a book with no language
 *   at all (zero languages is not one). Those books are left out, and the rest are
 *   grouped by language so the user searches one language at a time.
 * - `--searchLimit` caps books per search. NOMAD does not pass it (KIWIX_LIBRARY_CMD),
 *   so it is unlimited; the cap that does bite on large libraries is URL length, since
 *   every book adds `books.name=<name>&` to the request line. A reverse proxy in front
 *   of Kiwix (custom URL) commonly rejects request lines over 8 KB (nginx's default),
 *   so the URL is kept under `MAX_SEARCH_URL_LENGTH` by dropping the smallest books
 *   first, and the caller is told how many were left out.
 * - The combined index numbers its entries with 32 bits. Once (entries in the largest
 *   book) x (number of books) passes 2^32, many searches answer with an error page
 *   (#1846), so the number of books is capped as well (`maxBooksPerSearch`).
 *
 * Books whose tags say they have no full-text index (map ZIMs, for example) can't be
 * searched at all. They are left out before anything is counted, so they take no places.
 *
 * Kiwix publishes many titles in several versions (with pictures, without, shortened).
 * Searching more than one lists the same article several times and uses up places, so
 * only the fullest installed version of each title is searched.
 */

/** One book from the Kiwix library XML, as the search box needs it. */
export interface SearchableBook {
  /** kiwix-serve's URL name for the book (`kiwixBookNameFromPath`). */
  name: string
  title: string
  /** Raw `language` attribute: ISO-639-3, comma-separated for multi-language ZIMs. */
  language?: string | null
  /** Used to decide which books to keep when not all of them can be searched at once. */
  articleCount?: number | null
  /** The ZIM's own `Name`, e.g. `wikipedia_en_all`: the same for every version of a title. */
  kiwixName?: string | null
  /** The ZIM's `Flavour`, e.g. `maxi`. Often missing, sometimes written `_maxi`. */
  flavour?: string | null
  /** The ZIM's `Date`, e.g. `2026-12-11`. */
  date?: string | null
  /** Raw `tags` attribute, separated by semicolons: `wikipedia;_pictures:no;_ftindex:yes`. */
  tags?: string | null
}

export interface SearchLanguageGroup {
  /** ISO-639-3 code, e.g. `eng`. */
  language: string
  /** Book names in this language, one per title, largest first, de-duplicated. */
  bookNames: string[]
  /** Article count of the largest book, 0 when no book has one. */
  largestArticleCount: number
}

/**
 * Conservative request-line budget. nginx rejects request lines over 8 KB by default
 * (`large_client_header_buffers 4 8k`), and a custom Kiwix URL is often a reverse proxy.
 * kiwix-serve itself (libmicrohttpd) allows more. #1519 measured 72 English books,
 * including Wikipedia, at roughly 3 KB, so this only bites on very large libraries.
 */
export const MAX_SEARCH_URL_LENGTH = 8000

/**
 * Budget for (articles in the largest book) x (number of books). The hard limit is 2^32:
 * with a largest book of 30,594,570 articles, 140 books worked and 150 failed (#1846).
 * 10% is kept free because a book's index can hold slightly more entries than its
 * `articleCount` says.
 */
export const MAX_COMBINED_INDEX_SIZE = Math.floor(2 ** 32 * 0.9)

/** How many books one search can hold when the largest has `largestArticleCount` articles. */
export function maxBooksPerSearch(largestArticleCount: number | null | undefined): number {
  // An unknown count says nothing about the limit, so only the URL length applies.
  if (!largestArticleCount || !(largestArticleCount > 0)) return Infinity
  return Math.max(1, Math.floor(MAX_COMBINED_INDEX_SIZE / largestArticleCount))
}

/**
 * kiwix-serve's URL name for a book, mirroring libkiwix `Book::getHumanReadableIdFromPath()`:
 * lowercase and strip accents, take the file's basename, drop the `.zim` extension, then
 * spaces become `_` and `+` becomes `plus`. This is the name kiwix-serve's own viewer uses
 * for in-book search (`/search?books.name=${currentBook}`), and it is always mapped, unlike
 * the date-less alias, which collides when two editions of a book are installed.
 */
export function kiwixBookNameFromPath(path: string): string {
  const unaccented = path.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC')
  return unaccented
    .replace(/^.*\//, '')
    .replace(/\.zim[a-z]*$/, '')
    .replace(/ /g, '_')
    .replace(/\+/g, 'plus')
}

/** Split a library `language` attribute ("eng" or "eng,fra") into trimmed, non-empty codes. */
export function parseBookLanguages(language: string | null | undefined): string[] {
  return (language ?? '')
    .split(',')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
}

/**
 * True when a book's tags clearly say it has no full-text index. The older `_ftindex`,
 * without a value, means it has one (libkiwix `convertTags`). libkiwix reads a missing tag
 * as "no index", but many searchable ZIMs never got the tag, so those are kept.
 */
export function lacksFullTextIndex(tags: string | null | undefined): boolean {
  const values = (tags ?? '')
    .split(';')
    .map((tag) => tag.trim())
    .filter((tag) => tag === '_ftindex' || tag.startsWith('_ftindex:'))
  return values.length > 0 && values.every((tag) => tag === '_ftindex:no')
}

/** Fullest first. A book without a flavour is usually complete, but `full`/`maxi` say so. */
const FLAVOUR_ORDER = ['full', 'maxi', '', 'nopic', 'mini']

/** `<title>[_<flavour>][_<YYYY-MM>[letter]]`, e.g. `wikipedia_en_all_maxi_2026-12`. */
const BOOK_NAME_PARTS = /^(.*?)(?:_(full|maxi|nopic|mini))?(?:_(\d{4}-\d{2})([a-z]?))?$/

/** What decides which books are versions of one title, and which version is the fullest. */
function describeVersion(book: SearchableBook) {
  const [, stem, fileFlavour = '', month, letter] = BOOK_NAME_PARTS.exec(book.name) ?? []
  const attribute = (book.flavour ?? '').trim().toLowerCase().replace(/^_+/, '')
  const flavour = attribute || fileFlavour
  const rank = FLAVOUR_ORDER.indexOf(flavour)
  const date = book.date ?? ''
  return {
    // A flavour not listed above can't be ranked, so such a book counts as its own title.
    title: JSON.stringify([
      (book.kiwixName ?? '').trim().toLowerCase() || stem || book.name,
      rank < 0 ? flavour : '',
    ]),
    rank,
    // Sorts as text. The letter tells apart two editions made in the same month.
    edition: `${month ?? (date.slice(0, 7) || '0000-00')}${letter || ' '}${date}`,
  }
}

/**
 * Keep one book per title: the fullest version, and the newest of that. Expects books in
 * one language, since a title is a Kiwix name in a language.
 */
export function keepFullestVersions(books: readonly SearchableBook[]): SearchableBook[] {
  const best = new Map<string, { book: SearchableBook; rank: number; edition: string }>()
  for (const book of books) {
    const { title, rank, edition } = describeVersion(book)
    const kept = best.get(title)
    if (
      !kept ||
      rank < kept.rank ||
      (rank === kept.rank &&
        (edition > kept.edition || (edition === kept.edition && book.name < kept.book.name)))
    ) {
      best.set(title, { book, rank, edition })
    }
  }
  return [...best.values()].map((b) => b.book)
}

/**
 * Group books by their single language, leaving out multi-language and language-less
 * books (either makes kiwix-serve answer `confusion-of-tongues`) and books without a
 * full-text index. Groups are ordered by
 * book count, most first (ties by code), so the first group is the dominant language.
 * Within a group only the fullest version of each title is kept, and books are ordered
 * largest first so that small books are the ones dropped when not all can be searched.
 */
export function groupSearchableBooksByLanguage(
  books: readonly SearchableBook[]
): SearchLanguageGroup[] {
  const byLanguage = new Map<string, SearchableBook[]>()
  for (const book of books) {
    if (!book.name || lacksFullTextIndex(book.tags)) continue
    const languages = parseBookLanguages(book.language)
    if (languages.length !== 1) continue
    const [language] = languages
    const list = byLanguage.get(language) ?? []
    list.push(book)
    byLanguage.set(language, list)
  }

  const groups: SearchLanguageGroup[] = []
  for (const [language, list] of byLanguage) {
    const sorted = keepFullestVersions(list).sort(
      (a, b) => articles(b) - articles(a) || a.name.localeCompare(b.name)
    )
    groups.push({
      language,
      bookNames: [...new Set(sorted.map((b) => b.name))],
      largestArticleCount: articles(sorted[0]),
    })
  }

  groups.sort(
    (a, b) => b.bookNames.length - a.bookNames.length || a.language.localeCompare(b.language)
  )
  return groups
}

/** A book's article count, 0 when it is missing or not a number. */
function articles(book: SearchableBook): number {
  return book.articleCount && book.articleCount > 0 ? book.articleCount : 0
}

/** Primary language subtag in canonical (2-letter where one exists) form: `eng` -> `en`. */
function primaryLanguage(code: string): string | null {
  try {
    const [canonical] = Intl.getCanonicalLocales(code)
    return canonical ? canonical.split('-')[0].toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * Pick the language group to search by default: the first of the viewer's preferred
 * locales (e.g. `navigator.languages`, BCP-47 like `en-US`) that matches an installed
 * group, else the dominant group. Returns null when there are no groups.
 */
export function pickDefaultSearchLanguage(
  groups: readonly SearchLanguageGroup[],
  preferredLocales: readonly string[] = []
): string | null {
  if (groups.length === 0) return null
  for (const locale of preferredLocales) {
    const wanted = primaryLanguage(locale)
    if (!wanted) continue
    const match = groups.find((g) => primaryLanguage(g.language) === wanted)
    if (match) return match.language
  }
  return groups[0].language
}

export interface KiwixSearchUrlResult {
  url: string
  /** Books named in the URL. */
  includedCount: number
  /** Books left out to stay within the URL length and combined index limits. */
  omittedCount: number
}

/**
 * Build the multi-book search URL against `baseUrl` (the Kiwix service link, which may
 * be a custom URL with a path prefix). Returns null when there is nothing to search:
 * a blank pattern, no books, or a limit too small for even one book.
 */
export function buildKiwixMultiBookSearchUrl(params: {
  baseUrl: string
  bookNames: readonly string[]
  pattern: string
  /** Article count of the largest book in `bookNames`; caps the number of books. */
  largestArticleCount?: number | null
  maxUrlLength?: number
}): KiwixSearchUrlResult | null {
  const pattern = params.pattern.trim()
  const names = [...new Set(params.bookNames.filter((n) => n.length > 0))]
  if (!pattern || names.length === 0) return null

  const maxUrlLength = params.maxUrlLength ?? MAX_SEARCH_URL_LENGTH
  const maxBooks = maxBooksPerSearch(params.largestArticleCount)
  // A Kiwix address copied from the browser carries kiwix-serve's `#lang=...` filter.
  const searchBase = `${params.baseUrl.replace(/[?#].*$/, '').replace(/\/+$/, '')}/search?`
  const patternParam = `pattern=${encodeURIComponent(pattern)}`

  // Add books in the order given (largest first) until the next one would break a limit.
  let length = searchBase.length + patternParam.length
  const included: string[] = []
  for (const name of names) {
    const param = `books.name=${encodeURIComponent(name)}&`
    if (included.length >= maxBooks || length + param.length > maxUrlLength) break
    included.push(param)
    length += param.length
  }
  if (included.length === 0) return null

  return {
    url: searchBase + included.join('') + patternParam,
    includedCount: included.length,
    omittedCount: names.length - included.length,
  }
}
