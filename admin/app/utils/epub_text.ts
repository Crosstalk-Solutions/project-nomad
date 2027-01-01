import { posix } from 'node:path'
import JSZip from 'jszip'
import * as cheerio from 'cheerio'

/**
 * Load a package file (container.xml, OPF) without namespace prefixes, so the
 * same selectors match `<item>` and `<opf:item>`.
 */
function loadPackageXml(xml: string): cheerio.CheerioAPI {
  return cheerio.load(xml.replace(/<(\/?)[\w.-]+:/g, '<$1'), { xml: true })
}

/**
 * Find the ZIP entry a manifest href points to. An href is a URL relative to the
 * OPF file: it can climb out of its folder (`../Text/ch1.xhtml`) and is usually
 * percent-encoded (`chapter%201.xhtml`), while ZIP entry names are neither.
 */
function findEntry(zip: JSZip, opfDir: string, href: string): JSZip.JSZipObject | null {
  const literal = zip.file(posix.join(opfDir, href))
  if (literal) return literal
  try {
    return zip.file(posix.join(opfDir, decodeURIComponent(href)))
  } catch {
    return null // stray % in the href
  }
}

/**
 * Text of one XHTML chapter. XHTML may write empty elements as `<title/>` or
 * `<script src="x.js"/>`. An HTML parser takes those for opening tags and
 * swallows the rest of the chapter, so close them first.
 */
function chapterText(xhtml: string): string {
  const $ = cheerio.load(
    xhtml.replace(/<(title|script|style|iframe|textarea)\b([^<>]*)\/>/gi, '<$1$2></$1>')
  )
  $('script, style').remove()
  return $('body').text().trim()
}

/**
 * Extract the text of every chapter of an EPUB, in reading order.
 * EPUBs are ZIP archives containing XHTML content files. The OPF manifest lists
 * the files and its spine gives the order.
 */
export async function extractEpubChapters(fileBuffer: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(fileBuffer)

  // Read container.xml to find the OPF file path
  const containerXml = await zip.file('META-INF/container.xml')?.async('text')
  if (!containerXml) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml')
  }

  const opfPath = loadPackageXml(containerXml)('rootfile').attr('full-path')
  if (!opfPath) {
    throw new Error('Invalid EPUB: no rootfile found in container.xml')
  }

  const opfContent = await zip.file(opfPath)?.async('text')
  if (!opfContent) {
    throw new Error(`Invalid EPUB: OPF file not found at ${opfPath}`)
  }

  const $opf = loadPackageXml(opfContent)

  // Build a map of manifest items (id -> href)
  const manifestItems = new Map<string, string>()
  $opf('manifest item').each((_, el) => {
    const id = $opf(el).attr('id')
    const href = $opf(el).attr('href')
    const mediaType = $opf(el).attr('media-type') || ''
    // Only include XHTML/HTML content documents
    if (id && href && (mediaType.includes('html') || mediaType.includes('xml'))) {
      manifestItems.set(id, href)
    }
  })

  // Get the reading order from the spine
  const spineOrder: string[] = []
  $opf('spine itemref').each((_, el) => {
    const idref = $opf(el).attr('idref')
    if (idref && manifestItems.has(idref)) {
      spineOrder.push(manifestItems.get(idref)!)
    }
  })

  // If no spine found, fall back to all manifest items
  const contentFiles = spineOrder.length > 0 ? spineOrder : Array.from(manifestItems.values())

  const chapters: string[] = []
  for (const href of contentFiles) {
    const content = await findEntry(zip, posix.dirname(opfPath), href)?.async('text')
    const text = content ? chapterText(content) : ''
    if (text) chapters.push(text)
  }
  return chapters
}
