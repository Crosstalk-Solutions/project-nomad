import { readdir, readFile, access } from 'node:fs/promises'
import { join } from 'node:path'

/** Linux reports /sys/block/<dev>/stat sector counts in fixed 512-byte units. */
const SECTOR_BYTES = 512

export type DiskCounters = { readBytes: number; writeBytes: number }

/**
 * Parse the contents of /sys/block/<dev>/stat. Field 3 is sectors read and
 * field 7 is sectors written (see Documentation/block/stat.rst). Returns null
 * for anything that doesn't look like that file.
 */
export function parseBlockDeviceStat(content: string): DiskCounters | null {
  const fields = content.trim().split(/\s+/)
  if (fields.length < 7) return null
  const sectorsRead = Number(fields[2])
  const sectorsWritten = Number(fields[6])
  if (!Number.isFinite(sectorsRead) || !Number.isFinite(sectorsWritten)) return null
  return { readBytes: sectorsRead * SECTOR_BYTES, writeBytes: sectorsWritten * SECTOR_BYTES }
}

/**
 * Turn two cumulative counter snapshots into bytes/sec. Returns null when the
 * interval is unusable or a counter went backwards (device removed/reset).
 */
export function computeDiskRates(
  prev: DiskCounters,
  curr: DiskCounters,
  elapsedMs: number
): { readBytesPerSec: number; writeBytesPerSec: number } | null {
  if (!(elapsedMs > 0)) return null
  const dRead = curr.readBytes - prev.readBytes
  const dWrite = curr.writeBytes - prev.writeBytes
  if (dRead < 0 || dWrite < 0) return null
  return {
    readBytesPerSec: (dRead / elapsedMs) * 1000,
    writeBytesPerSec: (dWrite / elapsedMs) * 1000,
  }
}

/**
 * Sum the read/write byte counters of every physical disk under `sysBlockDir`.
 *
 * Only entries with a `device` link are counted, which skips loop, ram, dm-* and
 * md* devices so LVM/RAID stacks aren't counted twice. Unlike
 * `systeminformation.fsStats()` this does not depend on a disk being mounted in
 * the current mount namespace, so it works inside the admin container.
 * Returns null if /sys/block is unreadable or has no physical disks.
 */
export async function readPhysicalDiskCounters(
  sysBlockDir = '/sys/block'
): Promise<DiskCounters | null> {
  let entries: string[]
  try {
    entries = await readdir(sysBlockDir)
  } catch {
    return null
  }

  let found = false
  const total: DiskCounters = { readBytes: 0, writeBytes: 0 }
  for (const dev of entries) {
    try {
      await access(join(sysBlockDir, dev, 'device'))
      const parsed = parseBlockDeviceStat(await readFile(join(sysBlockDir, dev, 'stat'), 'utf8'))
      if (!parsed) continue
      total.readBytes += parsed.readBytes
      total.writeBytes += parsed.writeBytes
      found = true
    } catch {
      // Virtual device or one that vanished mid-read: skip it.
    }
  }
  return found ? total : null
}
