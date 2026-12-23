import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { assertNotPrivateUrl } from '../../app/validators/common.js'

const expectBlocked = (url: string) => {
  assert.throws(() => assertNotPrivateUrl(url), /loopback or link-local/)
}

const expectAllowed = (url: string) => {
  assert.doesNotThrow(() => assertNotPrivateUrl(url))
}

test('blocks loopback and unspecified IPv4 literals', () => {
  expectBlocked('http://127.0.0.1/file.zim')
  expectBlocked('http://127.1.2.3/file.zim')
  expectBlocked('http://0.0.0.0/file.zim')
  // Alternate encodings normalized to 127.0.0.1 / 0.0.0.0 by the WHATWG URL parser
  expectBlocked('http://0177.0.0.1/file.zim')
  expectBlocked('http://2130706433/file.zim')
  expectBlocked('http://0/file.zim')
})

test('blocks link-local IPv4 literals including cloud metadata', () => {
  expectBlocked('http://169.254.169.254/latest/meta-data/')
  expectBlocked('http://169.254.1.1/file.zim')
})

test('blocks IPv6 loopback, link-local, unspecified, and IPv4-mapped loopback', () => {
  expectBlocked('http://[::1]/file.zim')
  expectBlocked('http://[fe80::1]/file.zim')
  expectBlocked('http://[::]/file.zim')
  expectBlocked('http://[::ffff:127.0.0.1]/file.zim')
  expectBlocked('http://[::ffff:7f00:1]/file.zim')
})

test('blocks IPv6 transition addresses that can embed a blocked IPv4', () => {
  for (const host of [
    '64:ff9b::7f00:1', // NAT64
    '64:ff9b::a9fe:a9fe',
    '64:ff9b:1::7f00:1', // NAT64 local-use prefix
    '2002:7f00:1::', // 6to4
    '2001:0:1:2:3:4:80ff:fffe', // Teredo
  ]) {
    assert.throws(() => assertNotPrivateUrl(`http://[${host}]/file.zim`), /IPv6 transition address/)
  }
})

test('allows ordinary IPv6 literals', () => {
  expectAllowed('http://[2606:4700:4700::1111]/file.zim')
  expectAllowed('http://[fd12:3456::10]/file.zim')
})

test('blocks localhost, including mixed-case and trailing-root-dot forms (#911)', () => {
  expectBlocked('http://localhost/file.zim')
  expectBlocked('http://LOCALHOST/file.zim')
  expectBlocked('http://localhost./file.zim')
  expectBlocked('http://LocalHost./file.zim')
})

test('allows RFC1918 LAN literals, bare LAN hostnames, and public FQDNs', () => {
  expectAllowed('http://10.0.0.2/file.zim')
  expectAllowed('http://172.16.0.2/file.zim')
  expectAllowed('http://192.168.1.10/file.zim')
  expectAllowed('http://nomad3/file.zim')
  expectAllowed('http://my-nas.local/file.zim')
  expectAllowed('https://downloads.example.com/file.zim')
  // A mapped *public* IP must not be blocked
  expectAllowed('http://[::ffff:8.8.8.8]/file.zim')
})
