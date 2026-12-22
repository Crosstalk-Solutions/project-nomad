import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import vine from '@vinejs/vine'

import {
  UnsafeUrlError,
  assertNotPrivateUrl,
  isBlockedAddress,
  publicOnlyLookup,
  safeRedirectGuard,
} from '../../app/validators/common.js'
import { creatorPacksSpecSchema } from '../../app/validators/curated_collections.js'

test('isBlockedAddress: loopback, link-local, unspecified and metadata are blocked; LAN/public allowed', () => {
  for (const ip of ['127.0.0.1', '::1', '169.254.169.254', 'fe80::1', '0.0.0.0', '::ffff:127.0.0.1', 'fd00:ec2::254']) {
    assert.equal(isBlockedAddress(ip), true, ip)
  }
  for (const ip of ['192.168.1.10', '10.0.0.5', '8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(ip), false, ip)
  }
  assert.equal(isBlockedAddress('not-an-ip'), true)
})

test('isBlockedAddress: NAT64 is judged by its embedded IPv4, 6to4 and Teredo are blocked', () => {
  for (const ip of ['64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::a9fe:a9fe', '2002:7f00:1::', '2001:0:1:2:3:4:80ff:fffe']) {
    assert.equal(isBlockedAddress(ip), true, ip)
  }
  // What DNS64 returns for 8.8.8.8 on an IPv6-only network
  assert.equal(isBlockedAddress('64:ff9b::808:808'), false)
})

test('guard errors carry status 400 so the controllers answer 400, not 500', () => {
  assert.throws(
    () => assertNotPrivateUrl('http://127.0.0.1/a.zim'),
    (e: any) => e instanceof UnsafeUrlError && e.status === 400
  )
})

test('publicOnlyLookup refuses names that resolve to loopback', async () => {
  const err = await new Promise<Error | null>((res) => publicOnlyLookup('localhost', {}, (e) => res(e)))
  assert.ok(err instanceof UnsafeUrlError)
})

test('safeRedirectGuard re-checks every redirect target', () => {
  assert.throws(() => safeRedirectGuard({ href: 'http://169.254.169.254/latest/meta-data/' }), UnsafeUrlError)
  assert.throws(() => safeRedirectGuard({ href: 'http://[::1]/' }), UnsafeUrlError)
  assert.throws(() => safeRedirectGuard({ href: 'file:///etc/passwd' }), /non-HTTP/)
  assert.throws(() => safeRedirectGuard({}))
  assert.doesNotThrow(() => safeRedirectGuard({ href: 'https://mirror.example.org/a.zim' }))
})

test('creator pack manifest rejects path separators in id / version / resource_id', async () => {
  const validate = vine.compile(creatorPacksSpecSchema)
  const pack = {
    id: 'pack-1', name: 'n', creator: 'c', description: 'd', version: '1.0.0',
    resource_id: 'creator_pack-1', video_count: 1, size_mb: 1, license_id: 'l',
  }
  await validate.validate({ spec_version: '1', packs: [pack] })
  for (const field of ['id', 'version', 'resource_id']) {
    await assert.rejects(validate.validate({ spec_version: '1', packs: [{ ...pack, [field]: '../../x' }] }), field)
  }
})
