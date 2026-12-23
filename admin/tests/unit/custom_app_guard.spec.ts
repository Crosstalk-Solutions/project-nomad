import * as assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  evaluateBindMounts,
  evaluateImageReference,
  getProtectedHostPaths,
} from '../../app/services/custom_app_guard.js'

// ── Bind mounts ──────────────────────────────────────────────────────────────
// These assume the default storage root (/opt/project-nomad/storage), i.e. NOMAD_STORAGE_PATH unset.

test('evaluateBindMounts hard-blocks the Docker socket', () => {
  const { blocked } = evaluateBindMounts([
    { host_path: '/var/run/docker.sock', container_path: '/var/run/docker.sock' },
  ])
  assert.equal(blocked.length, 1)
})

test('evaluateBindMounts hard-blocks core system directories', () => {
  for (const dir of [
    '/etc',
    '/proc/foo',
    '/sys',
    '/boot',
    '/dev/sda',
    '/root',
    '/root/.ssh',
    '/var/spool/cron',
    '/var/lib/docker/volumes',
    '/var/lib/containerd',
    '/usr/lib/systemd/system',
    '/bin',
    '/lib64',
    '/snap',
    // Parents that contain a blocked directory
    '/var',
    '/var/lib',
    '/var/spool',
  ]) {
    const { blocked } = evaluateBindMounts([{ host_path: dir, container_path: '/data' }])
    assert.equal(blocked.length, 1, `${dir} should be blocked`)
  }
})

test('evaluateBindMounts hard-blocks mounting at or above the install tree', () => {
  for (const dir of ['/', '/opt', '/opt/project-nomad']) {
    const { blocked } = evaluateBindMounts([{ host_path: dir, container_path: '/data' }])
    assert.equal(blocked.length, 1, `${dir} should be blocked`)
  }
})

test('evaluateBindMounts hard-blocks compose files and databases wherever they live', () => {
  const labels = {
    'com.docker.compose.project': 'nomad',
    'com.docker.compose.project.config_files': '/home/me/compose.yml',
  }
  const bind = (Source: string, Destination: string) => ({ Type: 'bind', Source, Destination })
  const admin = { Labels: labels, Mounts: [bind('/mnt/big/storage', '/app/storage')] } as any
  const mysql = { Labels: labels, Mounts: [bind('/mnt/db/mysql', '/var/lib/mysql')] } as any
  const unrelated = { Labels: {}, Mounts: [bind('/srv/other', '/data')] } as any

  const paths = getProtectedHostPaths(admin, [admin, mysql, unrelated])
  assert.deepEqual(paths, ['/home/me/compose.yml', '/mnt/db/mysql'])
  assert.deepEqual(getProtectedHostPaths({ Labels: {} } as any, [unrelated]), [])

  const isBlocked = (dir: string) =>
    evaluateBindMounts([{ host_path: dir, container_path: '/x' }], paths).blocked.length === 1
  for (const dir of ['/home/me', '/home/me/compose.yml', '/mnt/db', '/mnt/db/mysql/nomad']) {
    assert.ok(isBlocked(dir), `${dir} should be blocked`)
  }
  for (const dir of ['/home/me/media', '/mnt/db/other', '/srv/other']) {
    assert.ok(!isBlocked(dir), `${dir} should not be blocked`)
  }
})

test('evaluateBindMounts allows paths under the storage root without warning', () => {
  const { blocked, warnings } = evaluateBindMounts([
    { host_path: '/opt/project-nomad/storage/myapp', container_path: '/data' },
  ])
  assert.equal(blocked.length, 0)
  assert.equal(warnings.length, 0)
})

test('evaluateBindMounts blocks storage paths that escape through a symlink', () => {
  const view = mkdtempSync(join(tmpdir(), 'nomad-guard-'))
  try {
    mkdirSync(join(view, 'app-a'))
    symlinkSync('/', join(view, 'app-a', 'root'))
    symlinkSync('/only-on-the-host', join(view, 'app-a', 'dangling'))
    symlinkSync(join(view, 'app-a'), join(view, 'inside'))

    const isBlocked = (path: string) =>
      evaluateBindMounts(
        [{ host_path: `/opt/project-nomad/storage/${path}`, container_path: '/data' }],
        [],
        view
      ).blocked.length === 1
    for (const path of ['app-a/root', 'app-a/root/etc', 'app-a/dangling', 'app-a/dangling/sub']) {
      assert.ok(isBlocked(path), `${path} should be blocked`)
    }
    for (const path of ['', 'app-a', 'app-a/new/folder', 'inside/new']) {
      assert.ok(!isBlocked(path), `${path} should not be blocked`)
    }
  } finally {
    rmSync(view, { recursive: true, force: true })
  }
})

test('evaluateBindMounts warns (but allows) paths outside the storage root', () => {
  const { blocked, warnings } = evaluateBindMounts([
    { host_path: '/home/user/data', container_path: '/data' },
  ])
  assert.equal(blocked.length, 0)
  assert.equal(warnings.length, 1)
})

test('evaluateBindMounts resolves .. before matching (no traversal escape)', () => {
  // Normalizes to /etc, which must still be blocked despite the dressing-up.
  const { blocked } = evaluateBindMounts([
    { host_path: '/srv/../etc/shadow', container_path: '/data' },
  ])
  assert.equal(blocked.length, 1)
})

test('evaluateBindMounts requires absolute container paths', () => {
  const { blocked } = evaluateBindMounts([
    { host_path: '/opt/project-nomad/storage/x', container_path: 'relative' },
  ])
  assert.equal(blocked.length, 1)
})

test('evaluateBindMounts hard-blocks a colon in the host path', () => {
  // Without this, Docker would re-split "/etc:foo" on the colon and mount /etc — bypassing the
  // system-directory block, which only matches the string as a whole path.
  const { blocked } = evaluateBindMounts([
    { host_path: '/etc:foo', container_path: '/data' },
  ])
  assert.equal(blocked.length, 1)
})

test('evaluateBindMounts hard-blocks a colon in the container path', () => {
  const { blocked } = evaluateBindMounts([
    { host_path: '/opt/project-nomad/storage/x', container_path: '/data:ro' },
  ])
  assert.equal(blocked.length, 1)
})

// ── Image references ─────────────────────────────────────────────────────────

test('evaluateImageReference warns on the latest tag', () => {
  const { blocked, warnings } = evaluateImageReference('nginx:latest')
  assert.equal(blocked.length, 0)
  assert.ok(warnings.some((w) => w.includes('moving tag')))
})

test('evaluateImageReference warns when no tag is given', () => {
  const { warnings } = evaluateImageReference('nginx')
  assert.ok(warnings.some((w) => w.includes('moving tag')))
})

test('evaluateImageReference is clean for a pinned image from a trusted registry', () => {
  const { blocked, warnings } = evaluateImageReference('ghcr.io/stirling-tools/s-pdf:0.30.1')
  assert.equal(blocked.length, 0)
  assert.equal(warnings.length, 0)
})

test('evaluateImageReference warns on an untrusted registry', () => {
  const { warnings } = evaluateImageReference('myregistry.example.com/app:1.0.0')
  assert.ok(warnings.some((w) => w.includes('trusted registries')))
})

test('evaluateImageReference blocks a malformed reference', () => {
  const { blocked } = evaluateImageReference('not a valid image!!')
  assert.equal(blocked.length, 1)
})

test('evaluateImageReference accepts a digest-pinned image without a moving-tag warning', () => {
  const { blocked, warnings } = evaluateImageReference(
    'ghcr.io/org/app@sha256:' + 'a'.repeat(64)
  )
  assert.equal(blocked.length, 0)
  assert.equal(warnings.length, 0)
})
