/**
 * Small pure rules shared by the embedding job and the Knowledge Base
 * controller. Kept free of imports so they can be tested without the app.
 *
 * An embedding job only reads a document. Nothing in the embedding path
 * removes one: not a failure, a retry, a cleanup, a cancel or a finished
 * embed. The only thing that removes a document is the user deleting it
 * (RagService.deleteFileBySource).
 */

/** Redis key holding the time (ms since epoch) of the last "Cancel All Jobs". */
export const EMBED_CANCEL_REQUESTED_KEY = 'nomad:file-embeddings:cancel-requested-at'

export function parseCancelRequestedAt(raw: unknown): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Was this attempt already running when the user cancelled?
 *
 * Cancel All removes queued jobs but leaves a running one alone, because a
 * worker cannot be stopped half way through a write. Instead the cancel time
 * is recorded, and an attempt that started at or before it knows it was
 * cancelled: it finishes the file or batch in hand and queues nothing further.
 * An attempt that started after the cancel is new work and is unaffected.
 */
export function attemptWasCancelled(
  cancelRequestedAt: number | null,
  attemptStartedAt: number
): boolean {
  return cancelRequestedAt !== null && cancelRequestedAt >= attemptStartedAt
}

export interface KeptDocuments {
  /** Documents confirmed on disk that have a Stored Files record. */
  filesKept: number
  /** Documents confirmed on disk whose record could not be written. */
  filesUnlisted: number
}

/** Says where the documents went, and only claims what was established. */
export function keptDocumentsNote({ filesKept, filesUnlisted }: KeptDocuments): string {
  let note = ''
  if (filesKept === 1) {
    note += ' The document was kept and is listed under Stored Files.'
  } else if (filesKept > 1) {
    note += ` The ${filesKept} documents were kept and are listed under Stored Files.`
  }
  if (filesUnlisted === 1) {
    note +=
      ' 1 document was kept on disk but could not be added to Stored Files. Use Sync Storage to list it.'
  } else if (filesUnlisted > 1) {
    note += ` ${filesUnlisted} documents were kept on disk but could not be added to Stored Files. Use Sync Storage to list them.`
  }
  return note
}

export function stillRunningNote(stillRunning: number): string {
  if (stillRunning <= 0) return ''
  return stillRunning === 1
    ? ' 1 job was already running and was left in place. It finishes its current file, or the current batch of a large ZIM, and then stops. If it is still listed after a restart, it clears on its own in about 30 minutes and can then be cancelled.'
    : ` ${stillRunning} jobs were already running and were left in place. Each finishes its current file, or the current batch of a large ZIM, and then stops. Any still listed after a restart clear on their own in about 30 minutes and can then be cancelled.`
}
