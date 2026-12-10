
export const KIWIX_LIBRARY_CMD = '--library /data/kiwix-library.xml --monitorLibrary --address=all'

/** `browse.library.kiwix.org` is Kiwix's *human* browsing host. On 2026-08-29 it grew an
* anti-crawler interstitial that answers HTTP 200 with an HTML "Please confirm..." page
* requiring JS + a cookie, so every catalog request here returned unparseable HTML.
* `parseZimEntries` swallows that as an empty feed, which reads as "no updates available"
* -- a silent, permanent stall of ZIM auto-update. `opds.library.kiwix.org` is the
* machine-facing host for the same API and is not gated; `library.kiwix.org` now 301s to
* it. Keep catalog traffic off the browse host.
*/
export const KIWIX_CATALOG_BASE_URL = 'https://opds.library.kiwix.org/catalog/v2/entries'

/**
 * Information Library dark mode. kiwix-serve has no dark theme, but it serves replacement
 * files for its own UI listed in the file named by KIWIX_SERVE_CUSTOMIZED_RESOURCES. NOMAD
 * keeps that list and a replacement /skin/polyfills.js (which every Kiwix page loads) in
 * this folder inside storage/zim, which Kiwix sees as /data.
 */
export const KIWIX_THEME_DIR_NAME = '.nomad-kiwix-theme'
export const KIWIX_THEME_ENV_NAME = 'KIWIX_SERVE_CUSTOMIZED_RESOURCES'
export const KIWIX_THEME_ENV = `${KIWIX_THEME_ENV_NAME}=/data/${KIWIX_THEME_DIR_NAME}/resources.list`
