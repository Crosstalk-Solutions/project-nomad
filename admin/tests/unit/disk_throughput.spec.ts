import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  computeDiskRates,
  parseBlockDeviceStat,
  readPhysicalDiskCounters,
} from '../../app/utils/disk_throughput.js'

// Real /sys/block/<dev>/stat line: field 3 = sectors read, field 7 = sectors written.
const STAT = '  100  0  2000  50  200  0  4000  80  0  100  130  0  0  0  0  0  0'

test('parses sectors read/written as 512-byte units', () => {
  assert.deepEqual(parseBlockDeviceStat(STAT), { readBytes: 2000 * 512, writeBytes: 4000 * 512 })
})

test('rejects malformed stat content', () => {
  assert.equal(parseBlockDeviceStat(''), null)
  assert.equal(parseBlockDeviceStat('1 2 3'), null)
  assert.equal(parseBlockDeviceStat('1 2 x 4 5 6 y'), null)
})

test('computes bytes/sec from two snapshots', () => {
  const rates = computeDiskRates(
    { readBytes: 0, writeBytes: 1000 },
    { readBytes: 5_000_000, writeBytes: 3_001_000 },
    2000
  )
  assert.deepEqual(rates, { readBytesPerSec: 2_500_000, writeBytesPerSec: 1_500_000 })
})

test('returns null for a zero interval or counters that went backwards', () => {
  const a = { readBytes: 10, writeBytes: 10 }
  assert.equal(computeDiskRates(a, a, 0), null)
  assert.equal(computeDiskRates(a, { readBytes: 5, writeBytes: 20 }, 1000), null)
})

test('sums only physical disks (those with a device link)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sysblock-'))
  try {
    for (const dev of ['sda', 'nvme0n1', 'loop0', 'dm-0']) {
      await mkdir(join(dir, dev))
      await writeFile(join(dir, dev, 'stat'), STAT)
    }
    for (const dev of ['sda', 'nvme0n1']) await symlink(dir, join(dir, dev, 'device'))
    assert.deepEqual(await readPhysicalDiskCounters(dir), {
      readBytes: 2 * 2000 * 512,
      writeBytes: 2 * 4000 * 512,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('returns null when there is no readable physical disk', async () => {
  assert.equal(await readPhysicalDiskCounters('/nonexistent/sys/block'), null)
  const dir = await mkdtemp(join(tmpdir(), 'sysblock-'))
  try {
    await mkdir(join(dir, 'loop0'))
    await writeFile(join(dir, 'loop0', 'stat'), STAT)
    assert.equal(await readPhysicalDiskCounters(dir), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
