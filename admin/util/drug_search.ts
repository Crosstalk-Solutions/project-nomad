/**
 * Drug Reference search — pure query helpers (no Lucid / AdonisJS imports).
 */

/** InnoDB's minimum FULLTEXT token length (innodb_ft_min_token_size default). */
export const FT_MIN_TOKEN = 3

/**
 * InnoDB's default FULLTEXT stopword list. A plain stopword is ignored by a
 * boolean query, but one with the `*` operator is not ("for*" would match
 * "formula"), so stopwords never get a prefix term.
 */
const INNODB_STOPWORDS = new Set([
  'a',
  'about',
  'an',
  'are',
  'as',
  'at',
  'be',
  'by',
  'com',
  'de',
  'en',
  'for',
  'from',
  'how',
  'i',
  'in',
  'is',
  'it',
  'la',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'what',
  'when',
  'where',
  'who',
  'will',
  'with',
  'und',
  'www',
])

/**
 * Boolean-mode FULLTEXT query that matches each word as a whole word OR as the
 * start of a word, so a partial name finds the drug: "amox" → "amox amox*"
 * matches amoxicillin, "lisino" matches lisinopril.
 *
 * Terms carry no `+`, so like NATURAL LANGUAGE MODE a row matches if any word
 * does. Every row the natural-language query matches is still matched (the
 * plain word term is kept), so whole-word results are a subset of these and
 * can be ranked first by their natural-language relevance.
 *
 * Takes the output of `normalizeDrugName` (lower-case `[a-z0-9 ]` tokens), so no
 * boolean operators can come from user input. Returns null when there is no
 * token of at least FT_MIN_TOKEN characters.
 */
export function toPrefixBooleanQuery(normalized: string): string | null {
  const tokens = normalized
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= FT_MIN_TOKEN)
  if (tokens.length === 0) return null

  const terms: string[] = []
  for (const token of new Set(tokens)) {
    terms.push(token)
    if (!INNODB_STOPWORDS.has(token)) terms.push(`${token}*`)
  }
  return terms.join(' ')
}

/**
 * ORDER BY for grouped name-search rows (FULLTEXT path). Prefix-only hits often
 * tie on relevance, and MySQL may return tied rows in any order, so "Load more"
 * pages could repeat or skip results; MIN(id) is unique per group and makes the
 * order total.
 */
export function nameSearchOrderBy(sort?: 'relevance' | 'name'): string {
  const primary =
    sort === 'name'
      ? 'COALESCE(brand_name, generic_name) ASC'
      : 'relevance DESC, prefix_relevance DESC'
  return `${primary}, MIN(id) ASC`
}
