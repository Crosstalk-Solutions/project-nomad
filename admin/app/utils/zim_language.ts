/**
 * Telling a ZIM's own articles apart from translations shipped beside them (#1453).
 *
 * Some wiki exports publish every article again as `<Title>/<language code>`
 * subpages, the layout MediaWiki's Translate extension produces. WikEM does
 * this for 15 machine-translated languages, so 95.6% of an archive whose
 * `Language` metadata says `eng` is not English. The pages themselves cannot be
 * told apart by markup (`<html lang="en">` is on all of them); the path is the
 * signal.
 *
 * Everything here is pure: the archive lookup is passed in, so the rule can be
 * tested without a ZIM file.
 */

// `Title/es`, `Title/pt-br`, `Title/zh-hans`. Lowercase only: MediaWiki language
// codes are lowercase, which keeps titles like `AC/DC` out.
const TRANSLATION_SUBPAGE = /^(.+)\/([a-z]{2})(?:-[a-z0-9]{2,8})?$/

/**
 * Languages probed to confirm that a page really has translations beside it.
 * A lone `c/io` (DevDocs' C input/output page, where `io` is also the code for
 * Ido) has no `c/es` or `c/fr` next to it; a translated article does.
 */
const SIBLING_PROBE_LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'ru', 'zh', 'ja', 'ar', 'it']

let languageNames: Intl.DisplayNames | null | undefined

/** True when `code` is a two-letter language code the runtime knows. */
export function isKnownLanguageCode(code: string): boolean {
  if (!/^[a-z]{2}$/.test(code)) return false
  if (languageNames === undefined) {
    try {
      languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' })
    } catch {
      languageNames = null
    }
  }
  if (!languageNames) return false
  try {
    return languageNames.of(code) !== undefined
  } catch {
    return false
  }
}

/**
 * The two-letter code for an archive that declares exactly one language, or
 * null when the filter must stay out of the way: several languages (`eng,fra`),
 * none, `mul`, or a language with no two-letter code.
 *
 * ZIM `Language` metadata is ISO 639-3 (`eng`); translation subpages use the
 * two-letter form (`en`). Intl canonicalizes one to the other.
 */
export function singleArchiveLanguage(metadataLanguage: string | null | undefined): string | null {
  const declared = (metadataLanguage ?? '')
    .split(',')
    .map((code) => code.trim().toLowerCase())
    .filter((code) => code.length > 0)
  if (declared.length !== 1) return null

  try {
    const language = new Intl.Locale(declared[0]).language
    return isKnownLanguageCode(language) ? language : null
  } catch {
    return null
  }
}

/** Splits `Title/es` into its base page and language, or null for any other path. */
export function parseTranslationSubpage(path: string): { base: string; language: string } | null {
  const match = TRANSLATION_SUBPAGE.exec(path)
  if (!match) return null
  return { base: match[1], language: match[2] }
}

/**
 * Builds the per-archive test "is this entry a translation into a language the
 * archive does not declare?". Returns null when the archive does not declare a
 * single language, in which case nothing is ever skipped.
 *
 * An entry is skipped only when all of these hold:
 *   - its path ends in a known language code other than the archive's own;
 *   - the base page it would translate exists in the archive;
 *   - the base page has translations in at least two widely used languages.
 * Any doubt keeps the entry.
 */
export function createOtherLanguageFilter(
  metadataLanguage: string | null | undefined,
  hasEntry: (path: string) => boolean
): ((path: string) => boolean) | null {
  const archiveLanguage = singleArchiveLanguage(metadataLanguage)
  if (!archiveLanguage) return null

  // Entries arrive in path order, so the translations of one page are
  // consecutive and one remembered answer covers all of them.
  let lastBase: string | null = null
  let lastBaseIsTranslated = false

  const baseIsTranslated = (base: string): boolean => {
    if (base === lastBase) return lastBaseIsTranslated
    let translated = false
    try {
      if (hasEntry(base)) {
        let found = 0
        for (const language of SIBLING_PROBE_LANGUAGES) {
          if (hasEntry(`${base}/${language}`)) found++
          // Two, because one of them may be the entry being tested.
          if (found >= 2) break
        }
        translated = found >= 2
      }
    } catch {
      translated = false
    }
    lastBase = base
    lastBaseIsTranslated = translated
    return translated
  }

  return (path: string): boolean => {
    const subpage = parseTranslationSubpage(path)
    if (!subpage) return false
    if (subpage.language === archiveLanguage) return false
    if (!isKnownLanguageCode(subpage.language)) return false
    return baseIsTranslated(subpage.base)
  }
}

/**
 * Interpret the stored `rag.indexAllLanguages` setting. Off unless explicitly
 * on: an archive that says it is English is indexed as English, and embedding
 * its translations as well is the deliberate choice.
 */
export function isIndexAllLanguagesEnabled(raw: unknown): boolean {
  return raw === true || raw === 'true'
}
