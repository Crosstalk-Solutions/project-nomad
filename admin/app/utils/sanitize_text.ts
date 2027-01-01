/* eslint-disable no-control-regex -- this sanitizer intentionally strips control characters */
/**
 * Makes text safe for JSON encoding and Qdrant storage.
 *
 * Removes the characters that cause "unexpected end of hex escape" / strict
 * JSON errors:
 * - Null bytes (\x00)
 * - Control characters (except newlines, tabs, and carriage returns)
 * - Unpaired UTF-16 surrogates
 *
 * Only *unpaired* surrogates are removed. A complete high+low pair is a valid
 * astral character (emoji, CJK Extension B and later, mathematical
 * alphanumerics) and encodes as well-formed JSON, so it must survive. Stripping
 * the whole \uD800-\uDFFF range instead deleted every such character from the
 * stored payload and from the retrieval context shown to the model (#1632).
 */
export function sanitizeText(text: string): string {
  return (
    text
      // Null bytes
      .replace(/\x00/g, '')
      // Problematic control characters (keep \n, \r, \t)
      .replace(/[\x01-\x08\x0B-\x0C\x0E-\x1F\x7F]/g, '')
      // Lone surrogates: a high one with no low one after it, or a low one with
      // no high one before it. Complete pairs are kept intact.
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      // Trim extra whitespace
      .trim()
  )
}
