/**
 * Pure rules for using an Ollama that already runs on this machine (upstream #1700), and for keeping the
 * knowledge base's embedding model identical when the AI server changes. Kept apart from HostAiService so plain-node
 * unit tests can load them.
 *
 * Why the embedder matters: every vector in the knowledge base was made by one embedding model. A server with no
 * copy of it cannot search; a server with a different build of it searches nonsense, with no error anywhere. The
 * model is identified by its weights blob (the sha256 on its FROM line), not by its name: two installs can share a
 * name and differ in weights, and a copy made from the same blob has a different manifest but the same weights.
 */
import { join } from 'node:path'

export type EmbedderStatus =
  | { status: 'same'; by: 'weights' | 'output'; digest: string; cosine?: number }
  | { status: 'missing'; localDigest: string | null }
  | { status: 'different'; localDigest: string; remoteDigest: string; cosine: number }
  | { status: 'unverified'; localDigest: string; remoteDigest: string }
  | { status: 'no-local'; remoteDigest: string | null }

/**
 * Identity is decided by output, not only by file: Ollama rewrites a model's weights file when it rebuilds it from
 * uploaded blobs (seen live: an offline copy of nomic-embed-text:v1.5 got a new sha256 and embedded with cosine
 * 1.000000 against the original). Equal hashes prove sameness; different hashes are settled by embedding PROBE_TEXT
 * on both and comparing.
 */
export const PROBE_TEXT = 'Boil water for at least one minute to make it safe to drink.'
export const SAME_OUTPUT = 0.9999

/** Cosine similarity of two vectors; 0 when either is empty or their lengths differ. Pure. */
export function cosine(a: number[], b: number[]): number {
  if (!a?.length || a.length !== b?.length) return 0
  let d = 0
  let na = 0
  let nb = 0
  for (const [i, element] of a.entries()) {
    d += element * b[i]
    na += element * element
    nb += b[i] * b[i]
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0
}

/** "nomic-embed-text:v1.5" → its manifest under an Ollama models directory. Pure. */
export function manifestPath(modelsDir: string, name: string): string {
  const [base, tag = 'latest'] = name.split(':')
  return join(modelsDir, 'manifests', 'registry.ollama.ai', 'library', base, tag)
}

/** A blob file in an Ollama models directory ("sha256:ab…" → blobs/sha256-ab…). Pure. */
export function blobPath(modelsDir: string, digest: string): string {
  return join(modelsDir, 'blobs', digest.replace(':', '-'))
}

type Layer = { mediaType: string; digest: string; size: number }
/** The layers of a manifest by kind: the weights, and the small params/license/template/system layers. Pure. */
export function manifestLayers(manifest: { layers?: Layer[] }) {
  const by = (kind: string) =>
    (manifest.layers || []).find((l) => l.mediaType === `application/vnd.ollama.image.${kind}`) ||
    null
  return {
    model: by('model'),
    params: by('params'),
    license: by('license'),
    template: by('template'),
    system: by('system'),
  }
}

/** The weights digest on a modelfile's FROM line ("FROM /root/.ollama/models/blobs/sha256-ab…"). Pure. */
export function weightsDigestFromModelfile(modelfile: string | undefined | null): string | null {
  const m = String(modelfile || '').match(/^FROM\s+\S*sha256[-:]([0-9a-f]{64})\s*$/m)
  return m ? `sha256:${m[1]}` : null
}

/** Compare the local embedder's weights with the remote server's. Pure. */
export function compareEmbedder(
  localDigest: string | null,
  remoteDigest: string | null,
  outputCosine: number | null = null
): EmbedderStatus {
  if (!localDigest) return { status: 'no-local', remoteDigest }
  if (!remoteDigest) return { status: 'missing', localDigest }
  if (localDigest === remoteDigest) return { status: 'same', by: 'weights', digest: localDigest }
  if (outputCosine === null) return { status: 'unverified', localDigest, remoteDigest }
  return outputCosine >= SAME_OUTPUT
    ? { status: 'same', by: 'output', digest: remoteDigest, cosine: outputCosine }
    : { status: 'different', localDigest, remoteDigest, cosine: outputCosine }
}

/** What to tell the user about an embedder status, in plain words. Pure. */
export function describeEmbedder(e: EmbedderStatus, name: string): string {
  switch (e.status) {
    case 'same':
      return `It has the same search model as before (${name}), so your knowledge base keeps working as it is.`
    case 'missing':
      return e.localDigest
        ? `It does not have the search model your knowledge base was built with (${name}). Copy it from this NOMAD (no internet needed) before relying on document search.`
        : `It does not have the search model (${name}).`
    case 'different':
      return `It has a different build of the search model (${name}) than the one your knowledge base was built with. Searches would quietly return the wrong documents until the knowledge base is re-indexed.`
    case 'unverified':
      return `It has a search model named ${name}, but its file differs from the one your knowledge base was built with and NOMAD could not compare their output (its own AI is not running). If searches return the wrong documents, re-index the knowledge base.`
    case 'no-local':
      return e.remoteDigest
        ? `It has the search model (${name}).`
        : `It does not have the search model (${name}); it will be needed before documents can be indexed.`
  }
}

/**
 * Addresses where an Ollama on this machine answers from inside the admin container, marking those that are really
 * NOMAD's own AI container published on the host (which would otherwise "discover" itself). Pure.
 */
export function hostCandidates(
  ownHostPorts: number[],
  ports = [11434]
): { url: string; ownContainer: boolean }[] {
  return ports.map((p) => ({
    url: `http://host.docker.internal:${p}`,
    ownContainer: ownHostPorts.includes(p),
  }))
}

/**
 * The /api/create body that rebuilds a model on another server from blobs already uploaded there: the same weights
 * file, the same parameters, licence, template and system prompt. Pure.
 */
export function createBody(
  name: string,
  modelDigest: string,
  extra: {
    parameters?: Record<string, unknown> | null
    license?: string | null
    template?: string | null
    system?: string | null
  }
) {
  const body: Record<string, unknown> = {
    model: name,
    files: { 'model.gguf': modelDigest },
    stream: false,
  }
  if (extra.parameters && Object.keys(extra.parameters).length) body.parameters = extra.parameters
  if (extra.license) body.license = extra.license
  if (extra.template) body.template = extra.template
  if (extra.system) body.system = extra.system
  return body
}
