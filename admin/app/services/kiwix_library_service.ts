import { XMLBuilder, XMLParser } from 'fast-xml-parser'
import { readFile, writeFile, rename, readdir, stat } from 'fs/promises'
import { join } from 'path'
import { Archive } from '@openzim/libzim'
import { KIWIX_LIBRARY_XML_PATH, ZIM_STORAGE_PATH, ensureDirectoryExists, isValidZimFile } from '../utils/fs.js'
import logger from '@adonisjs/core/services/logger'
import { randomUUID } from 'node:crypto'
import { kiwixBookNameFromPath, type SearchableBook } from '../utils/kiwix_search.js'

const CONTAINER_DATA_PATH = '/data'
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'

interface KiwixBook {
  id: string
  path: string
  title: string
  description?: string
  language?: string
  creator?: string
  publisher?: string
  name?: string
  flavour?: string
  tags?: string
  faviconMimeType?: string
  favicon?: string
  date?: string
  articleCount?: number
  mediaCount?: number
  size?: number
}

export class KiwixLibraryService {
  getLibraryFilePath(): string {
    return join(process.cwd(), KIWIX_LIBRARY_XML_PATH)
  }

  containerLibraryPath(): string {
    return '/data/kiwix-library.xml'
  }

  private _filenameToTitle(filename: string): string {
    const withoutExt = filename.endsWith('.zim') ? filename.slice(0, -4) : filename
    const parts = withoutExt.split('_')
    // Drop last segment if it looks like a date (YYYY-MM)
    const lastPart = parts[parts.length - 1]
    const isDate = /^\d{4}-\d{2}$/.test(lastPart)
    const titleParts = isDate && parts.length > 1 ? parts.slice(0, -1) : parts
    return titleParts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ')
  }

  /**
   * Reads all kiwix-manage-compatible metadata from a ZIM file, including the internal UUID,
   * rich text fields, and the base64-encoded favicon. Kiwix-serve uses the UUID for OPDS
   * catalog entries and illustration URLs (/catalog/v2/illustration/{uuid}).
   *
   * Returns null on any error so callers can fall back gracefully.
   */
  private async _readZimMetadata(zimFilePath: string): Promise<Partial<KiwixBook> | null> {
    try {
      if (!(await isValidZimFile(zimFilePath))) {
        logger.warn(`[KiwixLibraryService] Skipping invalid/corrupted ZIM file: ${zimFilePath}`)
        return null
      }
      const archive = new Archive(zimFilePath)

      const getMeta = (key: string): string | undefined => {
        try {
          return archive.getMetadata(key) || undefined
        } catch {
          return undefined
        }
      }

      let favicon: string | undefined
      let faviconMimeType: string | undefined
      try {
        if (archive.illustrationSizes.size > 0) {
          const size = archive.illustrationSizes.has(48)
            ? 48
            : ([...archive.illustrationSizes][0] as number)
          const item = archive.getIllustrationItem(size)
          favicon = item.data.data.toString('base64')
          faviconMimeType = item.mimetype || undefined
        }
      } catch {
        // ZIM has no illustration — that's fine
      }

      const rawFilesize =
        typeof archive.filesize === 'bigint' ? Number(archive.filesize) : archive.filesize

      return {
        id: archive.uuid || undefined,
        title: getMeta('Title'),
        description: getMeta('Description'),
        language: getMeta('Language'),
        creator: getMeta('Creator'),
        publisher: getMeta('Publisher'),
        name: getMeta('Name'),
        flavour: getMeta('Flavour'),
        tags: getMeta('Tags'),
        date: getMeta('Date'),
        articleCount: archive.articleCount,
        mediaCount: archive.mediaCount,
        size: Math.floor(rawFilesize / 1024),
        favicon,
        faviconMimeType,
      }
    } catch {
      return null
    }
  }

  private _buildXml(books: KiwixBook[]): string {
    const builder = new XMLBuilder({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      format: true,
      suppressEmptyNode: false,
    })

    const obj: Record<string, any> = {
      library: {
        '@_version': '20110515',
        ...(books.length > 0 && {
          book: books.map((b) => ({
            '@_id': b.id,
            '@_path': b.path,
            '@_title': b.title,
            ...(b.description !== undefined && { '@_description': b.description }),
            ...(b.language !== undefined && { '@_language': b.language }),
            ...(b.creator !== undefined && { '@_creator': b.creator }),
            ...(b.publisher !== undefined && { '@_publisher': b.publisher }),
            ...(b.name !== undefined && { '@_name': b.name }),
            ...(b.flavour !== undefined && { '@_flavour': b.flavour }),
            ...(b.tags !== undefined && { '@_tags': b.tags }),
            ...(b.faviconMimeType !== undefined && { '@_faviconMimeType': b.faviconMimeType }),
            ...(b.favicon !== undefined && { '@_favicon': b.favicon }),
            ...(b.date !== undefined && { '@_date': b.date }),
            ...(b.articleCount !== undefined && { '@_articleCount': b.articleCount }),
            ...(b.mediaCount !== undefined && { '@_mediaCount': b.mediaCount }),
            ...(b.size !== undefined && { '@_size': b.size }),
          })),
        }),
      },
    }

    return XML_DECLARATION + builder.build(obj)
  }

  private async _atomicWrite(content: string): Promise<void> {
    const filePath = this.getLibraryFilePath()
    const tmpPath = `${filePath}.tmp.${randomUUID()}`
    await writeFile(tmpPath, content, 'utf-8')
    await rename(tmpPath, filePath)
  }

  private _parseExistingBooks(xmlContent: string): KiwixBook[] {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      isArray: (name) => name === 'book',
    })

    const parsed = parser.parse(xmlContent)
    const books: any[] = parsed?.library?.book ?? []

    return books
      .map((b) => ({
        id: b['@_id'] ?? '',
        path: b['@_path'] ?? '',
        title: b['@_title'] ?? '',
        description: b['@_description'],
        language: b['@_language'],
        creator: b['@_creator'],
        publisher: b['@_publisher'],
        name: b['@_name'],
        flavour: b['@_flavour'],
        tags: b['@_tags'],
        faviconMimeType: b['@_faviconMimeType'],
        favicon: b['@_favicon'],
        date: b['@_date'],
        articleCount:
          b['@_articleCount'] !== undefined ? Number(b['@_articleCount']) : undefined,
        mediaCount: b['@_mediaCount'] !== undefined ? Number(b['@_mediaCount']) : undefined,
        size: b['@_size'] !== undefined ? Number(b['@_size']) : undefined,
      }))
      .filter((b) => b.id && b.path)
  }

  /**
   * Returns the number of books currently listed in the library XML, or 0 if the
   * file doesn't exist yet. Used to report a before/after delta on a manual rescan.
   */
  async getBookCount(): Promise<number> {
    try {
      const content = await readFile(this.getLibraryFilePath(), 'utf-8')
      return this._parseExistingBooks(content).length
    } catch (err: any) {
      if (err.code === 'ENOENT') return 0
      throw err
    }
  }

  /**
   * The books kiwix-serve is serving, as "Search all books" needs them (#1519). Read from
   * the library XML rather than the ZIM directory because kiwix-serve only searches books
   * in its library, and named from the path because that is how kiwix-serve names them.
   * Returns [] when the library file does not exist yet.
   */
  async listSearchableBooks(): Promise<SearchableBook[]> {
    let content: string
    try {
      content = await readFile(this.getLibraryFilePath(), 'utf-8')
    } catch (err: any) {
      if (err.code === 'ENOENT') return []
      throw err
    }
    return this._parseExistingBooks(content).map((b) => ({
      name: kiwixBookNameFromPath(b.path),
      title: b.title,
      language: b.language ?? null,
      articleCount: b.articleCount ?? null,
      kiwixName: b.name ?? null,
      flavour: b.flavour ?? null,
      date: b.date ?? null,
      tags: b.tags ?? null,
    }))
  }

  /**
   * True if the library XML parses and has a <library> root. A truncated or
   * corrupt file (e.g. an interrupted write) fails this even though it exists,
   * so the caller can rebuild rather than leave Kiwix serving a broken library.
   * An empty-but-well-formed library is considered valid (nothing to repair).
   */
  private _isValidLibraryXml(xmlContent: string): boolean {
    try {
      const parser = new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: '@_',
        isArray: (name) => name === 'book',
      })
      const parsed = parser.parse(xmlContent)
      return parsed?.library !== undefined && parsed?.library !== null
    } catch {
      return false
    }
  }

  /**
   * Boot-time safety net: if the library XML is missing or unparseable, rebuild
   * it from the ZIM files on disk so Kiwix (running in library mode with
   * --monitorLibrary) doesn't come up serving an empty/broken library with no
   * path to recovery. This covers files lost or corrupted outside the normal
   * download flow (storage relocation, interrupted write, manual deletion).
   *
   * Returns true if a rebuild was performed. Filesystem errors other than
   * "not found" are surfaced rather than masked by a rebuild.
   */
  async ensureLibraryXmlHealthy(): Promise<boolean> {
    let content: string
    try {
      content = await readFile(this.getLibraryFilePath(), 'utf-8')
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        logger.warn('[KiwixLibraryService] Library XML missing on startup; rebuilding from disk.')
        await this.rebuildFromDisk()
        return true
      }
      throw err
    }

    if (this._isValidLibraryXml(content)) return false

    logger.warn('[KiwixLibraryService] Library XML present but invalid; rebuilding from disk.')
    await this.rebuildFromDisk()
    return true
  }

  /**
   * The books in the current library XML, keyed by container path. Empty if the
   * XML is missing or can't be parsed, so a rebuild then reads every file.
   */
  private async _readKnownBooks(): Promise<Map<string, KiwixBook>> {
    try {
      const content = await readFile(this.getLibraryFilePath(), 'utf-8')
      return new Map(this._parseExistingBooks(content).map((b) => [b.path, b]))
    } catch {
      return new Map()
    }
  }

  /**
   * With `reuseUnchanged`, a ZIM whose entry in the current XML has the same size
   * (in KiB, as _readZimMetadata stores it) keeps that entry instead of being
   * reopened. libzim's Archive has no close(), so each open holds native memory
   * until the wrapper is garbage collected; without this, the rebuild after every
   * finished download reopens every ZIM on disk.
   */
  async rebuildFromDisk(opts?: {
    excludeFilenames?: string[]
    reuseUnchanged?: boolean
  }): Promise<number> {
    const dirPath = join(process.cwd(), ZIM_STORAGE_PATH)
    await ensureDirectoryExists(dirPath)

    let entries: string[] = []
    try {
      entries = await readdir(dirPath)
    } catch {
      entries = []
    }

    const excludeSet = new Set(opts?.excludeFilenames ?? [])
    const zimFiles = entries.filter((name) => name.endsWith('.zim') && !excludeSet.has(name))
    const knownBooks = opts?.reuseUnchanged
      ? await this._readKnownBooks()
      : new Map<string, KiwixBook>()

    const books: KiwixBook[] = []
    let reused = 0
    for (const filename of zimFiles) {
      const containerPath = `${CONTAINER_DATA_PATH}/${filename}`
      const known = knownBooks.get(containerPath)
      if (known?.size !== undefined) {
        const sizeKiB = await stat(join(dirPath, filename))
          .then((s) => Math.floor(s.size / 1024))
          .catch(() => undefined)
        if (sizeKiB === known.size) {
          books.push(known)
          reused++
          continue
        }
      }

      const meta = await this._readZimMetadata(join(dirPath, filename))
      if (meta === null) {
        logger.warn(`[KiwixLibraryService] Skipping unreadable ZIM file: ${filename}`)
        continue
      }
      books.push({
        ...meta,
        // Override fields that must be derived locally, not from ZIM metadata
        id: meta?.id ?? filename.slice(0, -4),
        path: containerPath,
        title: meta?.title ?? this._filenameToTitle(filename),
      })
    }

    const xml = this._buildXml(books)
    await this._atomicWrite(xml)
    logger.info(
      `[KiwixLibraryService] Rebuilt library XML with ${books.length} book(s)` +
        (reused > 0 ? ` (${reused} unchanged, not reopened).` : '.')
    )
    return books.length
  }

  async addBook(filename: string): Promise<void> {
    const zimFilename = filename.endsWith('.zim') ? filename : `${filename}.zim`
    const containerPath = `${CONTAINER_DATA_PATH}/${zimFilename}`

    const filePath = this.getLibraryFilePath()
    let existingBooks: KiwixBook[] = []

    try {
      const content = await readFile(filePath, 'utf-8')
      existingBooks = this._parseExistingBooks(content)
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        // XML doesn't exist yet — rebuild from disk; the completed download is already there
        await this.rebuildFromDisk()
        return
      }
      throw err
    }

    if (existingBooks.some((b) => b.path === containerPath)) {
      logger.info(`[KiwixLibraryService] ${zimFilename} already in library, skipping.`)
      return
    }

    const fullPath = join(process.cwd(), ZIM_STORAGE_PATH, zimFilename)
    const meta = await this._readZimMetadata(fullPath)

    if (meta === null) {
      logger.error(`[KiwixLibraryService] Cannot add ${zimFilename}: file is invalid or corrupted.`)
      return
    }

    existingBooks.push({
      ...meta,
      id: meta?.id ?? zimFilename.slice(0, -4),
      path: containerPath,
      title: meta?.title ?? this._filenameToTitle(zimFilename),
    })

    const xml = this._buildXml(existingBooks)
    await this._atomicWrite(xml)
    logger.info(`[KiwixLibraryService] Added ${zimFilename} to library XML.`)
  }

  async removeBook(filename: string): Promise<void> {
    const zimFilename = filename.endsWith('.zim') ? filename : `${filename}.zim`
    const containerPath = `${CONTAINER_DATA_PATH}/${zimFilename}`

    const filePath = this.getLibraryFilePath()
    let existingBooks: KiwixBook[] = []

    try {
      const content = await readFile(filePath, 'utf-8')
      existingBooks = this._parseExistingBooks(content)
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        logger.warn(`[KiwixLibraryService] Library XML not found, nothing to remove.`)
        return
      }
      throw err
    }

    const filtered = existingBooks.filter((b) => b.path !== containerPath)

    if (filtered.length === existingBooks.length) {
      logger.info(`[KiwixLibraryService] ${zimFilename} not found in library, nothing to remove.`)
      return
    }

    const xml = this._buildXml(filtered)
    await this._atomicWrite(xml)
    logger.info(`[KiwixLibraryService] Removed ${zimFilename} from library XML.`)
  }
}
