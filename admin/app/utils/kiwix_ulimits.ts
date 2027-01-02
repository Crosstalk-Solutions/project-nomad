/**
 * Open-file limit for the Kiwix container.
 *
 * kiwix-serve keeps several files open per book, and containers commonly start with a
 * soft limit of 1,024. On a large library a few "Search all books" searches use that up,
 * and then ordinary books stop opening too (#1846).
 *
 * Kept pure so it runs under bare `node --test`, like log_rotation.ts.
 */

export const KIWIX_OPEN_FILE_LIMIT = 65536

export type Ulimit = { Name?: string; Soft?: number; Hard?: number }

/** -1 means unlimited. */
function atLeastLimit(value: number | undefined): number {
  return value === -1 ? -1 : Math.max(value ?? 0, KIWIX_OPEN_FILE_LIMIT)
}

/**
 * Return `hostConfig` with a `nofile` limit of at least KIWIX_OPEN_FILE_LIMIT. A higher
 * limit is kept, and so are other ulimits. A lower one is raised, since an inspected
 * container can carry the daemon's default as if it had been set on the container.
 */
export function withKiwixOpenFileLimit<T extends Record<string, any>>(
  hostConfig: T
): T & { Ulimits: Ulimit[] } {
  const ulimits: Ulimit[] = hostConfig.Ulimits ?? []
  const current = ulimits.find((u) => u.Name === 'nofile')
  return {
    ...hostConfig,
    Ulimits: [
      ...ulimits.filter((u) => u.Name !== 'nofile'),
      { Name: 'nofile', Soft: atLeastLimit(current?.Soft), Hard: atLeastLimit(current?.Hard) },
    ],
  }
}
