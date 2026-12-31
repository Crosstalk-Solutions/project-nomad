import assert from 'node:assert/strict'
import test from 'node:test'
import Migration from '../../database/migrations/1786200000001_preserve_dashboard_defaults_for_upgrades.js'

const upgradeDefaults = {
  layout: 'grid',
  pinned: [],
  widgets: { internet: true, downloads: true, storage: true, clock: true },
  sidebar: { enabled: false, side: 'right' },
  clock24h: false,
}

async function runMigration(hasCatalog: boolean, initial: string | null | undefined) {
  let row = initial === undefined ? null : { key: 'ui.dashboard', value: initial }
  let writes = 0
  const db = {
    from: (table: string) => ({
      select: (_column: string) => ({ first: async () => (hasCatalog ? { id: 1 } : undefined) }),
      where: (_column: string, _value: string) => ({
        first: async () => (table === 'kv_store' ? row : undefined),
        update: async (change: { value: string }) => {
          assert.equal(table, 'kv_store')
          assert.ok(row)
          row = { key: 'ui.dashboard', value: change.value }
          writes++
        },
      }),
    }),
    table: (table: string) => ({
      insert: async (value: { key: string; value: string }) => {
        assert.equal(table, 'kv_store')
        assert.equal(value.key, 'ui.dashboard')
        row = value
        writes++
      },
    }),
  }

  let deferred: ((client: typeof db) => void | Promise<void>) | undefined
  const migration = Object.create(Migration.prototype) as Migration
  ;(
    migration as unknown as {
      defer: (callback: (client: typeof db) => void | Promise<void>) => void
    }
  ).defer = (callback) => {
    deferred = callback
  }
  await migration.up()
  assert.ok(deferred)
  await deferred(db)
  return { row, writes }
}

test('fresh installation leaves no saved row for Grouped/sidebar-on defaults', async () => {
  assert.deepEqual(await runMigration(false, undefined), { row: null, writes: 0 })
})

test('upgrade without preferences stores Grid/sidebar-off defaults', async () => {
  const result = await runMigration(true, undefined)
  assert.equal(result.writes, 1)
  assert.deepEqual(JSON.parse(result.row!.value!), upgradeDefaults)
})

test('upgrade with a cleared preference row stores Grid/sidebar-off defaults', async () => {
  for (const empty of [null, '']) {
    const result = await runMigration(true, empty)
    assert.equal(result.writes, 1)
    assert.deepEqual(JSON.parse(result.row!.value!), upgradeDefaults)
  }
})

test('upgrade with saved preferences preserves the exact value', async () => {
  const saved = JSON.stringify({
    layout: 'launcher',
    sidebar: { enabled: true, side: 'left' },
    pinned: ['page:/maps'],
    widgets: { internet: false },
  })
  assert.deepEqual(await runMigration(true, saved), {
    row: { key: 'ui.dashboard', value: saved },
    writes: 0,
  })
})
