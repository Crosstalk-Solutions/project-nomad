import * as assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { inventory, mixed } from '../fixtures/kb_legacy_inventory.js'

// A fresh test process imports the classifier only after installing the guard.
// Block the dependency itself before any provider, service or I/O module can load.
test('guard classifier imports, built-in lookup, fetch, Date, performance.now and Math.random', async (t) => {
  const denied: string[] = []
  function forbid(operation: string): never {
    denied.push(operation)
    throw new Error('Unexpected call to ' + operation)
  }

  const target = '/app/utils/kb_legacy_inventory.'
  let observedImport = false
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes(target)) forbid(specifier)
      if (specifier.includes(target)) observedImport = true
      return next(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  t.mock.method(globalThis, 'fetch', () => forbid('fetch'))
  t.mock.method(process, 'getBuiltinModule', () => forbid('getBuiltinModule'))
  t.mock.method(Math, 'random', () => forbid('random'))
  t.mock.method(Date, 'now', () => forbid('Date.now'))
  t.mock.method(globalThis, 'Date', function () {
    return forbid('Date')
  })
  t.mock.method(performance, 'now', () => forbid('performance.now'))
  const { classifyLegacyInventory } = await import('../../app/utils/kb_legacy_inventory.js')
  assert.equal(observedImport, true)
  assert.equal(classifyLegacyInventory(inventory()).records[0].disposition, 'reuse_candidate')
  assert.equal(classifyLegacyInventory(mixed()).readyToProceed, false)
  assert.deepEqual(denied, [])
})
