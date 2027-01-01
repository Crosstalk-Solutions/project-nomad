import { DateTime } from 'luxon'
import { BaseModel, column, SnakeCaseNamingStrategy } from '@adonisjs/lucid/orm'
import type { KbIngestStateValue } from '../../types/kb_ingest_state.js'

const LAST_ERROR_MAX_LEN = 1024

/**
 * Tracks the per-file decision and outcome of AI knowledge-base ingestion.
 *
 * The row exists for any embeddable file the scanner has seen and is independent
 * of `installed_resources` (which only covers curated downloads). Replaces the
 * earlier "any chunks in qdrant ⇒ embedded" binary check, which conflated
 * partially-stalled ingestions with fully-indexed files. See RFC #883.
 */
export default class KbIngestState extends BaseModel {
  static table = 'kb_ingest_state'
  static namingStrategy = new SnakeCaseNamingStrategy()

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare file_path: string

  @column()
  declare state: KbIngestStateValue

  @column()
  declare chunks_embedded: number

  @column()
  declare collection: string | null

  @column()
  declare active: boolean

  @column()
  declare last_error: string | null

  @column.dateTime({ autoCreate: true })
  declare created_at: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updated_at: DateTime

  static async getOrCreate(filePath: string, collection?: string): Promise<KbIngestState> {
    return this.firstOrCreate(
      { file_path: filePath },
      { file_path: filePath, state: 'pending_decision', chunks_embedded: 0, collection: collection ?? null, active: true }
    )
  }

  static async markIndexed(filePath: string, chunksEmbedded: number, collection?: string): Promise<void> {
    const row = await this.getOrCreate(filePath, collection)
    row.state = 'indexed'
    row.chunks_embedded = chunksEmbedded
    row.last_error = null
    if (collection) row.collection = collection
    await row.save()
  }

  static async markFailed(
    filePath: string,
    errorMessage: string,
    collection?: string
  ): Promise<void> {
    // `collection` only seeds a row that does not exist yet, so a document that
    // fails on its first attempt keeps the collection it was uploaded into.
    const row = await this.getOrCreate(filePath, collection)
    row.state = 'failed'
    row.last_error = errorMessage.slice(0, LAST_ERROR_MAX_LEN)
    await row.save()
  }

  static async markBrowseOnly(filePath: string): Promise<void> {
    const row = await this.getOrCreate(filePath)
    row.state = 'browse_only'
    await row.save()
  }

  static async markStalled(filePath: string, collection?: string): Promise<void> {
    const row = await this.getOrCreate(filePath, collection)
    row.state = 'stalled'
    await row.save()
  }

  /**
   * Give a document a row only if it has none. An existing row is returned
   * untouched, so its state, chunk count, collection and active flag survive.
   *
   * Used when a job is thrown away (failed-job cleanup, cancel) and the document
   * it pointed at stays on disk: the row is what keeps that document visible in
   * Stored Files. Whatever a newer job has already recorded wins.
   */
  static async createIfMissing(
    filePath: string,
    attrs: { state: KbIngestStateValue; collection?: string | null; lastError?: string | null }
  ): Promise<{ row: KbIngestState; created: boolean }> {
    const existing = await this.findBy('file_path', filePath)
    if (existing) return { row: existing, created: false }
    try {
      const row = await this.create({
        file_path: filePath,
        state: attrs.state,
        chunks_embedded: 0,
        collection: attrs.collection ?? null,
        active: true,
        last_error: attrs.lastError ? attrs.lastError.slice(0, LAST_ERROR_MAX_LEN) : null,
      })
      return { row, created: true }
    } catch (error) {
      // file_path is unique. Losing that race means a worker recorded the
      // document between the lookup and the insert, which is the outcome wanted.
      const raced = await this.findBy('file_path', filePath)
      if (raced) return { row: raced, created: false }
      throw error
    }
  }

  static async remove(filePath: string): Promise<void> {
    await this.query().where('file_path', filePath).delete()
  }
}
