/**
 * Find an Ollama already running on this machine, and keep the knowledge base's embedding model identical
 * when NOMAD switches AI server (upstream #1700). Rules in app/utils/host_ai.ts.
 *
 * The embedder is copied offline: NOMAD's own Ollama keeps its models under storage/ollama, which the admin container
 * can read, so the weights, parameters and licence are uploaded to the other server (/api/blobs, then /api/create)
 * — no registry, no internet. Measured by hand on one install before this existed: the copy embeds identically
 * (cosine 1.000000 against the original), so existing vectors stay valid.
 */
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import logger from '@adonisjs/core/services/logger'
import { DockerService } from '#services/docker_service'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import { EMBEDDING_MODEL_NAME } from '../../constants/ollama.js'
import KVStore from '#models/kv_store'
import {
  PROBE_TEXT,
  blobPath,
  compareEmbedder,
  cosine,
  createBody,
  describeEmbedder,
  hostCandidates,
  manifestLayers,
  manifestPath,
  weightsDigestFromModelfile,
  type EmbedderStatus,
} from '../utils/host_ai.js'

const MODELS_DIR = join(process.cwd(), 'storage', 'ollama', 'models')
const PROBE_MS = 4000

export type ProbedServer = {
  url: string
  reachable: boolean
  version?: string
  models?: number
  embedder?: EmbedderStatus
  advice?: string
  ownContainer?: boolean
}

export class HostAiService {
  constructor(private modelsDir = MODELS_DIR) {}

  /** The weights digest of NOMAD's own copy of the embedder, or null when it has none. */
  async localEmbedderDigest(name = EMBEDDING_MODEL_NAME): Promise<string | null> {
    try {
      const manifest = JSON.parse(await readFile(manifestPath(this.modelsDir, name), 'utf8'))
      return manifestLayers(manifest).model?.digest ?? null
    } catch {
      return null
    }
  }

  /** The weights digest of a model on a server, read from the FROM line /api/show reports; null when absent. */
  async remoteWeightsDigest(url: string, name = EMBEDDING_MODEL_NAME): Promise<string | null> {
    const res = await fetch(`${url}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: name }),
      signal: AbortSignal.timeout(PROBE_MS),
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`the server answered ${res.status} for its model details`)
    return weightsDigestFromModelfile(((await res.json()) as { modelfile?: string }).modelfile)
  }

  /** One embedding of `text` from a server, or null. */
  async embed(
    url: string,
    text = PROBE_TEXT,
    name = EMBEDDING_MODEL_NAME
  ): Promise<number[] | null> {
    try {
      const res = await fetch(`${url.replace(/\/+$/, '')}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: name, input: text }),
        signal: AbortSignal.timeout(60_000),
      })
      if (!res.ok) return null
      const body = (await res.json()) as { embeddings?: number[][] }
      return body.embeddings?.[0] ?? null
    } catch {
      return null
    }
  }

  /** NOMAD's own AI container as reachable from here (its ports published on the host). */
  async ownOllamaUrls(): Promise<string[]> {
    try {
      const containers = await new DockerService().docker.listContainers({ all: false })
      const ollama = containers.find((c) => c.Names.includes(`/${SERVICE_NAMES.OLLAMA}`))
      return (ollama?.Ports || [])
        .filter((p) => p.PublicPort)
        .map((p) => `http://host.docker.internal:${p.PublicPort}`)
    } catch {
      return []
    }
  }

  /**
   * The output the knowledge base's embedder gives for PROBE_TEXT: from NOMAD's own AI container when it runs
   * (remembered in `rag.embedderFingerprint`), else the remembered one, else null.
   */
  async referenceVector(): Promise<number[] | null> {
    for (const url of await this.ownOllamaUrls()) {
      const v = await this.embed(url)
      if (v) {
        await KVStore.setValue('rag.embedderFingerprint', JSON.stringify(v)).catch(() => {})
        return v
      }
    }
    try {
      const saved = await KVStore.getValue('rag.embedderFingerprint')
      return saved ? (JSON.parse(String(saved)) as number[]) : null
    } catch {
      return null
    }
  }

  /** Same weights, or the same output when the files differ (a rebuilt copy has a new hash). */
  async embedderStatus(url: string): Promise<EmbedderStatus> {
    const [local, remote] = await Promise.all([
      this.localEmbedderDigest(),
      this.remoteWeightsDigest(url),
    ])
    if (!local || !remote || local === remote) return compareEmbedder(local, remote)
    const [ref, theirs] = await Promise.all([this.referenceVector(), this.embed(url)])
    return compareEmbedder(local, remote, ref && theirs ? cosine(ref, theirs) : null)
  }

  /** Version, model count and embedder status of one server; never throws. */
  async probe(rawUrl: string): Promise<ProbedServer> {
    const url = rawUrl.replace(/\/+$/, '')
    try {
      const v = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(PROBE_MS) })
      if (!v.ok) return { url, reachable: false }
      const version = ((await v.json()) as { version?: string }).version
      const tags = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(PROBE_MS) })
      const models = tags.ok
        ? (((await tags.json()) as { models?: unknown[] }).models?.length ?? 0)
        : undefined
      const embedder = await this.embedderStatus(url)
      return {
        url,
        reachable: true,
        version,
        models,
        embedder,
        advice: describeEmbedder(embedder, EMBEDDING_MODEL_NAME),
      }
    } catch {
      return { url, reachable: false }
    }
  }

  /** Ollama servers on this machine that NOMAD could use instead of installing its own. */
  async detect(): Promise<ProbedServer[]> {
    const own: number[] = []
    try {
      const containers = await new DockerService().docker.listContainers({ all: false })
      const ollama = containers.find((c) => c.Names.includes(`/${SERVICE_NAMES.OLLAMA}`))
      for (const p of ollama?.Ports || []) if (p.PublicPort) own.push(p.PublicPort)
    } catch (error) {
      logger.warn(
        `[HostAi] could not list containers: ${error instanceof Error ? error.message : error}`
      )
    }
    const found: ProbedServer[] = []
    for (const c of hostCandidates(own)) {
      if (c.ownContainer) continue // NOMAD's own AI container published on the host is not "another" server
      const p = await this.probe(c.url)
      if (p.reachable) found.push(p)
    }
    return found
  }

  /** Copy NOMAD's embedder to another server, offline. Resolves with the server's embedder status afterwards. */
  async copyEmbedder(
    rawUrl: string,
    name = EMBEDDING_MODEL_NAME
  ): Promise<{ copied: boolean; bytes: number; status: EmbedderStatus; message: string }> {
    const url = rawUrl.replace(/\/+$/, '')
    const manifest = JSON.parse(await readFile(manifestPath(this.modelsDir, name), 'utf8'))
    const layers = manifestLayers(manifest)
    if (!layers.model) throw new Error(`NOMAD has no local copy of ${name} to copy`)
    let bytes = 0
    for (const layer of [
      layers.model,
      layers.params,
      layers.license,
      layers.template,
      layers.system,
    ]) {
      if (!layer) continue
      const head = await fetch(`${url}/api/blobs/${layer.digest}`, {
        method: 'HEAD',
        signal: AbortSignal.timeout(PROBE_MS),
      })
      if (head.ok) continue // already there
      const file = blobPath(this.modelsDir, layer.digest)
      const { size } = await stat(file)
      // a streamed body: Node's fetch needs `duplex: 'half'`, which its RequestInit type does not list
      const upload: Record<string, unknown> = {
        method: 'POST',
        body: createReadStream(file),
        headers: { 'Content-Length': String(size) },
        duplex: 'half',
        signal: AbortSignal.timeout(30 * 60_000),
      }
      const up = await fetch(`${url}/api/blobs/${layer.digest}`, upload as RequestInit)
      if (!up.ok) throw new Error(`uploading ${layer.digest.slice(0, 19)}… answered ${up.status}`)
      bytes += size
    }
    const small = async (l: { digest: string } | null) =>
      l ? readFile(blobPath(this.modelsDir, l.digest), 'utf8') : null
    const paramsText = await small(layers.params)
    const create = await fetch(`${url}/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        createBody(name, layers.model.digest, {
          parameters: paramsText ? JSON.parse(paramsText) : null,
          license: await small(layers.license),
          template: await small(layers.template),
          system: await small(layers.system),
        })
      ),
      signal: AbortSignal.timeout(5 * 60_000),
    })
    if (!create.ok) {
      const why = await create.text()
      throw new Error(`creating ${name} answered ${create.status}: ${why.slice(0, 200)}`)
    }
    const status = await this.embedderStatus(url)
    const copied = status.status === 'same'
    logger.info(
      `[HostAi] copied ${name} to ${new URL(url).host}: ${bytes} bytes uploaded, now ${status.status}`
    )
    return {
      copied,
      bytes,
      status,
      message: copied
        ? `Copied the search model (${name}) to the AI server; it now matches your knowledge base.`
        : `The copy finished but the server still reports "${status.status}" for ${name}.`,
    }
  }
}
