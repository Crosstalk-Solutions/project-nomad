/**
 * What discoverNomadDocs() should do with Nomad's bundled docs (README.md + docs/).
 *
 * - `skip_already_queued`: the docs were queued before and nobody asked to redo it.
 * - `defer_until_qdrant`: Qdrant is not installed, so every EmbedFileJob would fail at once
 *   with an UnrecoverableError and never retry. Queue nothing and leave `rag.docsEmbedded`
 *   unset, so the discovery that runs when Qdrant finishes installing picks the docs up.
 * - `dispatch`: queue an EmbedFileJob per doc and record that it was done.
 */
export type NomadDocsDiscoveryAction = 'skip_already_queued' | 'defer_until_qdrant' | 'dispatch'

export interface NomadDocsDiscoveryInput {
  /** KV `rag.docsEmbedded` is set. */
  alreadyQueued: boolean
  /** Caller asked to queue the docs again whatever the flag says. */
  force: boolean
  qdrantInstalled: boolean
}

export function decideNomadDocsDiscovery(input: NomadDocsDiscoveryInput): NomadDocsDiscoveryAction {
  if (input.alreadyQueued && !input.force) return 'skip_already_queued'
  // Checked after the flag so an install that already has its docs stays quiet,
  // and before dispatch so a forced run cannot queue doomed jobs either.
  if (!input.qdrantInstalled) return 'defer_until_qdrant'
  return 'dispatch'
}
