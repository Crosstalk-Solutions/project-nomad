import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join, normalize, relative } from 'node:path'
import type { ContainerInfo } from 'dockerode'
import env from '#start/env'

/**
 * Security guardrails for user-defined ("custom app") containers.
 *
 * project-nomad runs containers as host siblings via the mounted Docker socket (DooD), so a
 * misconfigured bind mount or image is a real host-takeover vector. The posture here is
 * "guardrails with warnings": hard-block the genuinely catastrophic, warn-but-allow the merely
 * risky so a trusted admin keeps their power without an easy foot-gun.
 */

export interface GuardEvaluation {
  /** Hard rejections — the install cannot proceed until these are fixed. */
  blocked: string[]
  /** Advisory warnings — overridable via the "install anyway" force flag. */
  warnings: string[]
}

/** Absolute host directories that must never be bind-mounted into a custom container. */
const SYSTEM_BLOCK_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/boot',
  '/dev',
  '/run',
  '/var/run',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/libx32',
  '/snap',
  '/root',
  '/var/spool/cron',
  '/var/lib/docker',
  '/var/lib/containerd',
]

/** Where the admin container sees the storage root (the `/app/storage` bind in compose). */
const ADMIN_STORAGE_VIEW = '/app/storage'

/** Where the MySQL and Redis containers keep their data, inside the container. */
const DATABASE_MOUNT_DESTINATIONS = ['/var/lib/mysql', '/data']

/** Registries we ship curated apps from; anything else is allowed but warned on. */
const TRUSTED_REGISTRIES = ['docker.io', 'registry-1.docker.io', 'ghcr.io', 'lscr.io', 'quay.io']

/** Resolve the managed storage root (where bind mounts are expected to live). */
export function getStorageRoot(): string {
  return normalize(env.get('NOMAD_STORAGE_PATH', '/opt/project-nomad/storage')).replace(/\/+$/, '')
}

/** Normalize an absolute path: collapse `..`/`.` segments and strip any trailing slash. */
function normalizeHostPath(p: string): string {
  return normalize(p).replace(/\/+$/, '') || '/'
}

/** True when `child` equals `ancestor` or sits beneath it. */
function isWithin(child: string, ancestor: string): boolean {
  return child === ancestor || child.startsWith(ancestor + '/')
}

/**
 * True when a host path under the storage root stays inside it once symlinks are resolved. Another
 * container can write into storage, so `storage/app-a/x -> /` must not let a second app mount `/`.
 * Checked through the admin's own view of storage. A path that does not exist yet is judged by its
 * nearest existing ancestor, since Docker creates the rest as plain directories.
 */
function staysInsideStorage(host: string, storageRoot: string, storageView: string): boolean {
  let viewRoot: string
  try {
    viewRoot = realpathSync(storageView)
  } catch {
    return true // not running inside the admin container: nothing to resolve
  }
  let local = join(viewRoot, relative(storageRoot, host))
  while (local !== viewRoot) {
    // Anything present that does not resolve (e.g. a link to a host-only path) counts as escaping.
    if (lstatSync(local, { throwIfNoEntry: false })) {
      try {
        return isWithin(realpathSync(local), viewRoot)
      } catch {
        return false
      }
    }
    local = dirname(local)
  }
  return true
}

/**
 * Host paths of NOMAD's own compose files and database folders, read from Docker because users who
 * run their own compose file put them anywhere. The whole install directory is deliberately not
 * included: for a compose file in /home/me, that would block /home/me/media.
 */
export function getProtectedHostPaths(
  admin: ContainerInfo | undefined,
  containers: ContainerInfo[]
): string[] {
  const project = admin?.Labels?.['com.docker.compose.project']
  if (!admin || !project) return []

  const composeFiles = admin.Labels['com.docker.compose.project.config_files']?.split(',') ?? []
  const databaseDirs = containers
    .filter((c) => c.Labels?.['com.docker.compose.project'] === project)
    .flatMap((c) => c.Mounts ?? [])
    .filter((m) => m.Type === 'bind' && DATABASE_MOUNT_DESTINATIONS.includes(m.Destination))
    .map((m) => m.Source)

  return [...composeFiles, ...databaseDirs]
    .filter((p) => p.startsWith('/'))
    .map(normalizeHostPath)
}

/**
 * Evaluate user-supplied bind mounts. Hard-blocks the Docker socket, core system directories and
 * their parents, storage paths that escape through a symlink, any mount at or above project-nomad's
 * own install tree (which would expose its code/data), and any mount overlapping `protectedPaths`
 * (see getProtectedHostPaths).
 * Warns on any host path outside the managed storage root.
 */
export function evaluateBindMounts(
  volumes: { host_path: string; container_path: string }[],
  protectedPaths: string[] = [],
  storageView: string = ADMIN_STORAGE_VIEW
): GuardEvaluation {
  const blocked: string[] = []
  const warnings: string[] = []

  const storageRoot = getStorageRoot()
  // The install tree is the parent of the storage root (e.g. /opt/project-nomad). Mounting it —
  // or any ancestor, up to and including `/` — would hand a container project-nomad's own files.
  const installRoot = dirname(storageRoot)

  for (const { host_path: hostPath, container_path: containerPath } of volumes) {
    const host = normalizeHostPath(hostPath)

    if (!hostPath.startsWith('/')) {
      blocked.push(`Volume host path "${hostPath}" must be an absolute path.`)
      continue
    }
    if (!containerPath.startsWith('/')) {
      blocked.push(`Volume container path "${containerPath}" must be an absolute path.`)
      continue
    }

    // A colon is Docker's bind delimiter (host:container:options). A path containing one would be
    // re-split by Docker into a different mount than the one validated here — reject it outright so
    // the checks below can't be bypassed by a parse-differential. (The validator blocks this too;
    // this keeps the guard self-defending for any caller that skips validation.)
    if (hostPath.includes(':') || containerPath.includes(':')) {
      blocked.push(`Volume paths must not contain a colon (":"): "${hostPath}" → "${containerPath}".`)
      continue
    }

    // The Docker socket is the most dangerous mount of all — full control of the host daemon.
    if (host.endsWith('docker.sock') || /\/docker\.sock$/.test(host)) {
      blocked.push(
        `Mounting the Docker socket ("${hostPath}") is not allowed — it grants full host control.`
      )
      continue
    }

    // Core system directories, and parents that would expose them (`/var` contains `/var/lib/docker`).
    // Storage is exempt: Docker Desktop puts it under /run/desktop/mnt/host.
    const inStorage = isWithin(host, storageRoot)
    if (
      host === '/' ||
      (!inStorage && SYSTEM_BLOCK_PREFIXES.some((p) => isWithin(host, p) || isWithin(p, host)))
    ) {
      blocked.push(`Mounting system directory "${hostPath}" is not allowed.`)
      continue
    }

    // At or above project-nomad's own install tree (covers `/`, `/opt`, `/opt/project-nomad`), or
    // overlapping its compose files or database folders.
    if (
      isWithin(installRoot, host) ||
      protectedPaths.some((p) => isWithin(host, p) || isWithin(p, host))
    ) {
      blocked.push(
        `Mounting "${hostPath}" would expose project-nomad's own files and is not allowed.`
      )
      continue
    }

    if (inStorage && !staysInsideStorage(host, storageRoot, storageView)) {
      blocked.push(
        `Volume "${hostPath}" leads outside the storage folder through a symbolic link and is not allowed.`
      )
      continue
    }

    // Anything outside the managed storage root is allowed but flagged.
    if (!inStorage) {
      warnings.push(
        `Volume "${hostPath}" is outside the managed storage root (${storageRoot}). Make sure you trust this image with access to that path.`
      )
    }
  }

  return { blocked, warnings }
}

/**
 * Evaluate a Docker image reference. Hard-blocks malformed references; warns on moving tags
 * (`:latest`/untagged) and images from registries outside the trusted set.
 */
export function evaluateImageReference(image: string): GuardEvaluation {
  const blocked: string[] = []
  const warnings: string[] = []

  const ref = image.trim()
  // Loose validity check: no whitespace/control chars, and a sane character set for an image ref.
  if (!ref || /\s/.test(ref) || !/^[\w./:@-]+$/.test(ref)) {
    blocked.push(`"${image}" is not a valid image reference.`)
    return { blocked, warnings }
  }

  // Split off any digest, then any tag, to inspect the registry and tag.
  const [nameAndTag] = ref.split('@')
  const firstSegment = nameAndTag.split('/')[0]
  const hasRegistryHost =
    nameAndTag.includes('/') && (firstSegment.includes('.') || firstSegment.includes(':'))
  const registry = hasRegistryHost ? firstSegment.split(':')[0] : 'docker.io'

  if (!TRUSTED_REGISTRIES.includes(registry)) {
    warnings.push(
      `Image is from "${registry}", which is outside project-nomad's trusted registries. Only install images you trust.`
    )
  }

  // Determine the tag (ignore a colon that's part of a registry host:port in the first segment).
  const remainder = hasRegistryHost ? nameAndTag.slice(firstSegment.length + 1) : nameAndTag
  const tag = remainder.includes(':') ? remainder.split(':').pop() : undefined
  const hasDigest = ref.includes('@sha256:')
  if (!hasDigest && (!tag || tag === 'latest')) {
    warnings.push(
      `Image "${image}" uses a moving tag (${tag ? ':latest' : 'no tag'}). Pin a specific version for reproducible installs.`
    )
  }

  return { blocked, warnings }
}

/** Combine bind-mount and image evaluations into a single result. */
export function evaluateCustomApp(input: {
  image?: string
  volumes?: { host_path: string; container_path: string }[]
  protectedPaths?: string[]
}): GuardEvaluation {
  const bind = evaluateBindMounts(input.volumes ?? [], input.protectedPaths)
  const img = input.image ? evaluateImageReference(input.image) : { blocked: [], warnings: [] }
  return {
    blocked: [...bind.blocked, ...img.blocked],
    warnings: [...bind.warnings, ...img.warnings],
  }
}

/** Default resource caps applied to custom containers unless the user overrides them. */
export const DEFAULT_MEMORY_MB = 1024
export const DEFAULT_CPUS = 1
