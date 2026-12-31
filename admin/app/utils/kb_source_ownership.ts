import { realpath, unlink } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

/**
 * Who owns the file an embedding job points at.
 *
 * An embedding job only *reads* a document. The document itself belongs to
 * whoever put it there: an upload in `kb_uploads`, a ZIM in the library, or
 * NOMAD's own docs. Those are durable sources. Failing, retrying, cancelling or
 * clearing a job says something about the job, never about the document, so
 * none of those may remove a durable source. The only thing that removes one is
 * the user deleting the document (RagService.deleteFileBySource).
 *
 * A job-owned temporary is the narrow opposite: a file that exists only for one
 * job, sits outside every durable root, and whose job data asks for it to be
 * removed (`isFinalBatch: true`, the long-standing "delete when done" flag). A
 * job may remove that, whether it finishes or is thrown away.
 *
 * Anything that cannot be proven temporary is kept.
 */
export type KbSourceOwnership = 'durable_source' | 'job_temporary'

export interface EmbedJobFileData {
  filePath?: string
  isFinalBatch?: boolean
}

function inside(path: string, root: string): boolean {
  const base = resolve(root)
  const target = resolve(path)
  // The separator stops a sibling such as `kb_uploads_archive` from matching.
  return target === base || target.startsWith(base + sep)
}

/** Lexical check: does the path sit in one of the durable roots? `..` is normalised first. */
export function isInDurableRoot(filePath: string, durableRoots: string[]): boolean {
  return durableRoots.some((root) => inside(filePath, root))
}

/**
 * Decide ownership for one job. Checks the path as written and then again with
 * symlinks resolved, so a link or an alias into a durable root is still durable.
 * A check that cannot be completed keeps the file.
 */
export async function classifyJobFile(
  data: EmbedJobFileData,
  durableRoots: string[]
): Promise<KbSourceOwnership> {
  const filePath = data.filePath
  if (!filePath || data.isFinalBatch !== true) return 'durable_source'
  if (isInDurableRoot(filePath, durableRoots)) return 'durable_source'

  let realFile: string
  try {
    realFile = await realpath(filePath)
  } catch (err: any) {
    // Nothing on disk means nothing to protect or to remove.
    return err?.code === 'ENOENT' ? 'job_temporary' : 'durable_source'
  }
  for (const root of durableRoots) {
    let realRoot: string
    try {
      realRoot = await realpath(root)
    } catch (err: any) {
      if (err?.code === 'ENOENT') continue
      return 'durable_source'
    }
    if (inside(realFile, realRoot)) return 'durable_source'
  }
  return 'job_temporary'
}

export interface JobFileRelease {
  /** Job-owned temporaries removed from disk. */
  filesDeleted: number
  /** Durable sources left exactly where they were. */
  keptSources: string[]
}

/**
 * Called when jobs are being discarded (failed-job cleanup, cancel all).
 * Removes job-owned temporaries, leaves every durable source alone, and reports
 * which sources were kept so the caller can record them.
 */
export async function releaseJobFiles(
  jobs: EmbedJobFileData[],
  durableRoots: string[],
  remove: (path: string) => Promise<void> = unlink
): Promise<JobFileRelease> {
  let filesDeleted = 0
  const kept = new Set<string>()
  for (const data of jobs) {
    if (!data.filePath) continue
    if ((await classifyJobFile(data, durableRoots)) === 'durable_source') {
      kept.add(data.filePath)
      continue
    }
    try {
      await remove(data.filePath)
      filesDeleted++
    } catch {
      // Already gone, which is the outcome we wanted.
    }
  }
  return { filesDeleted, keptSources: [...kept] }
}
