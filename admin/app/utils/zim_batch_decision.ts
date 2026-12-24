/**
 * Decision for whether a batched ZIM ingestion should dispatch a continuation.
 *
 * This is the pure, I/O-free core of the batch loop in
 * `RagService.processZIMFile` (mirrors `decideScanAction` in
 * `kb_ingest_decision.ts`).
 *
 * The signal MUST be the number of articles the extractor *consumed*, never the
 * number that produced chunks. An article yields zero chunks whenever its text
 * is empty after HTML cleaning — redirect stubs, category listings, image/video
 * wrappers, PDF containers. Those are perfectly normal ZIM entries, but they are
 * invisible to any count derived from the returned chunks.
 *
 * Gating on chunk-derived counts silently truncates ingestion the first time a
 * window of `batchSize` articles happens to contain mostly empty ones: the
 * continuation is never dispatched and every remaining article in the archive is
 * skipped. That is not a rare edge case — it is the norm for scraped-site and
 * media-heavy archives, where the opening entries are usually navigation pages.
 *
 * `articlesProcessed < batchSize` means the extractor's iterator ran dry, which
 * is the only reliable end-of-archive signal available: `archive.articleCount`
 * cannot serve as an upper bound, because `iterByPath()` legitimately yields
 * more article entries than that figure for some archives.
 *
 * The consumed count includes entries skipped as other-language translations
 * (#1453), which do not count against `batchSize`, so it can exceed it. A batch
 * that ran dry after skipping that many also gets the one extra dispatch below.
 *
 * A full final batch costs one extra dispatch that extracts nothing and stops.
 * That is deliberate: over-running by a single empty batch is cheap, while
 * stopping one batch early loses the remainder of the archive.
 */
export interface ZimBatchProgress {
  /** Articles the extractor consumed in this batch (not articles that produced chunks). */
  articlesProcessed: number
  /** The article ceiling requested for this batch. */
  batchSize: number
}

export function hasMoreArticleBatches({
  articlesProcessed,
  batchSize,
}: ZimBatchProgress): boolean {
  return articlesProcessed >= batchSize
}

/**
 * Whether a ZIM batch failed outright: it had text to embed and none of it was
 * stored.
 *
 * `embedAndStoreText` returns null for a single chunk that can't be embedded,
 * and `processZIMFile` skips those so one bad article doesn't stall an archive.
 * But when *every* chunk fails, the cause is the embedding backend itself — the
 * embedding model isn't available on a remote host, or the host doesn't serve
 * embeddings at all. Counting that as a successful batch of 0 chunks walks the
 * whole archive storing nothing and then marks the file `indexed` (#1683).
 *
 * A batch that extracted no text (all redirect stubs, say) is not a failure.
 */
export interface ZimBatchEmbedOutcome {
  /** Chunks this batch tried to embed. */
  chunksAttempted: number
  /** Of those, chunks whose embed-and-store returned nothing. */
  chunksFailed: number
}

export function zimBatchEmbedFailed({
  chunksAttempted,
  chunksFailed,
}: ZimBatchEmbedOutcome): boolean {
  return chunksAttempted > 0 && chunksFailed >= chunksAttempted
}
