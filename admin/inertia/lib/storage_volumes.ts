import type { SystemInformationResponse } from '../../types/system'

export type StorageVolume = {
  name: string
  device: string
  usedBytes: number
  totalBytes: number
  percent: number
  holds: string
}

const NETWORK_FS = new Set(['nfs', 'nfs4', 'cifs', 'smbfs', 'smb2', 'smb3'])

/**
 * The drives the Storage widget shows. Two bars when NOMAD's content storage
 * (/app/storage) lives on a different drive from the operating system, one bar
 * when it is all one drive. Decided 2026-11-09: System + Content.
 */
export function getStorageVolumes(info: SystemInformationResponse | undefined): StorageVolume[] {
  if (!info) return []
  const disks = (info.disk ?? []).filter((d) => d.totalSize > 0)
  const storageFs = info.fsSize?.find((f) => f.mount === '/app/storage' && f.size > 0)

  const systemDisk = disks.find((d) => d.filesystems?.some((f) => f.mount === '/'))
  const contentDisk = storageFs
    ? disks.find((d) => d.filesystems?.some((f) => f.fs === storageFs.fs))
    : undefined

  const fromDisk = (d: (typeof disks)[number], name: string, holds: string): StorageVolume => ({
    name,
    device: describeDevice(d.model, d.tran, d.totalSize),
    usedBytes: d.totalUsed,
    totalBytes: d.totalSize,
    percent: Math.round(d.percentUsed || 0),
    holds,
  })

  // Content on a network share: it never appears in the block-device list.
  if (storageFs && NETWORK_FS.has(storageFs.type?.toLowerCase())) {
    const nas: StorageVolume = {
      name: 'Content drive',
      device: `Network share (${storageFs.type})`,
      usedBytes: storageFs.used,
      totalBytes: storageFs.size,
      percent: Math.round(storageFs.use || 0),
      holds: 'Library, maps, AI models, documents',
    }
    return systemDisk
      ? [fromDisk(systemDisk, 'System drive', 'Operating system, NOMAD, apps'), nas]
      : [nas]
  }

  if (systemDisk && contentDisk && systemDisk.name !== contentDisk.name) {
    return [
      fromDisk(systemDisk, 'System drive', 'Operating system, NOMAD, apps'),
      fromDisk(contentDisk, 'Content drive', 'Library, maps, AI models, documents'),
    ]
  }

  const only = contentDisk ?? systemDisk ?? disks[0]
  if (only) return [fromDisk(only, 'Storage', 'Everything: system, apps and content')]

  // No block-device data (e.g. the disk collector isn't running): use the storage mount.
  if (storageFs) {
    return [
      {
        name: 'Storage',
        device: storageFs.fs,
        usedBytes: storageFs.used,
        totalBytes: storageFs.size,
        percent: Math.round(storageFs.use || 0),
        holds: 'Everything: system, apps and content',
      },
    ]
  }
  return []
}

function describeDevice(model: string | undefined, tran: string | undefined, bytes: number) {
  const size = formatSize(bytes)
  const kind =
    tran === 'nvme'
      ? 'NVMe'
      : tran === 'usb'
        ? 'USB drive'
        : tran === 'sata'
          ? 'SATA drive'
          : 'drive'
  const cleanModel = (model || '').trim()
  return cleanModel ? `${size} ${kind} (${cleanModel})` : `${size} ${kind}`
}

export function formatSize(bytes: number): string {
  if (!bytes || bytes < 0) return '0 GB'
  const gb = bytes / 1e9
  if (gb >= 1000) return `${(gb / 1000).toFixed(gb >= 10000 ? 0 : 1)} TB`
  if (gb >= 10) return `${Math.round(gb)} GB`
  return `${gb.toFixed(1)} GB`
}

/** Bars turn orange at this fill level, matching the mockup. */
export const STORAGE_WARN_PERCENT = 75
