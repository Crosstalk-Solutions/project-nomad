import { test } from '@japa/runner'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDiskBytes } from '../../app/services/benchmark_telemetry.js'

// A fake /sys/block: `stat` holds 11 counters; sectors read is field 3, sectors written field 7.
async function fakeSysBlock(devices: Record<string, { physical: boolean; sectorsRead: number; sectorsWritten: number }>) {
  const root = await mkdtemp(join(tmpdir(), 'sysblock-'))
  for (const [dev, d] of Object.entries(devices)) {
    await mkdir(join(root, dev), { recursive: true })
    if (d.physical) await mkdir(join(root, dev, 'device'))
    await writeFile(join(root, dev, 'stat'), `   10 0 ${d.sectorsRead} 5   20 0 ${d.sectorsWritten} 7 0 9 12\n`)
  }
  return root
}

test.group('readDiskBytes', () => {
  test('sums physical disks and skips loop and device-mapper devices', async ({ assert }) => {
    const root = await fakeSysBlock({
      sda: { physical: true, sectorsRead: 1000, sectorsWritten: 2000 },
      nvme0n1: { physical: true, sectorsRead: 10, sectorsWritten: 20 },
      'dm-0': { physical: false, sectorsRead: 999999, sectorsWritten: 999999 },
      loop0: { physical: false, sectorsRead: 555, sectorsWritten: 555 },
    })
    try {
      assert.deepEqual(await readDiskBytes(root), { read: 1010 * 512, written: 2020 * 512 })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('returns null when /sys/block is unreadable', async ({ assert }) => {
    assert.isNull(await readDiskBytes('/nonexistent/sys/block'))
  })
})
