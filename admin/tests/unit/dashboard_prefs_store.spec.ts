import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addPin,
  DEFAULT_DASHBOARD_PREFS,
  missingPins,
  removeMissingPins,
} from '../../inertia/lib/dashboard_prefs.js'
import {
  createDashboardPrefsStore,
  type PrefsReadResult,
} from '../../inertia/lib/dashboard_prefs_store.js'

const SAVED = {
  layout: 'launcher',
  pinned: ['service:kiwix', 'page:/maps'],
  widgets: { internet: true, downloads: false, storage: false, clock: true },
  sidebar: { enabled: true, side: 'left' },
  clock24h: true,
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
async function settle() {
  for (let i = 0; i < 20; i++) await tick()
}

/** A fake box: one stored value, with reads and writes that can be held or failed. */
function fakeBox(initial: unknown) {
  const box = {
    value: initial as unknown,
    readFails: false,
    writeFails: false,
    writes: [] as string[],
    inFlightWrites: 0,
    maxInFlightWrites: 0,
    heldReads: [] as (() => void)[],
    holdReads: false,
    io: {
      read: async (): Promise<PrefsReadResult> => {
        if (box.holdReads) await new Promise<void>((resolve) => box.heldReads.push(resolve))
        await tick()
        return box.readFails ? { ok: false } : { ok: true, value: box.value }
      },
      write: async (serialized: string) => {
        box.inFlightWrites++
        box.maxInFlightWrites = Math.max(box.maxInFlightWrites, box.inFlightWrites)
        await tick()
        await tick()
        box.inFlightWrites--
        if (box.writeFails) return false
        box.writes.push(serialized)
        box.value = serialized
        return true
      },
    },
  }
  return box
}

const pin = (id: string) => (p: typeof DEFAULT_DASHBOARD_PREFS) => ({
  ...p,
  pinned: addPin(p.pinned, id).pinned,
})

test('an edit made before the saved preferences load is refused and overwrites nothing', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  box.holdReads = true
  const store = createDashboardPrefsStore(box.io)
  const loading = store.load()

  assert.equal(store.getState().status, 'loading')
  assert.equal(store.update(pin('page:/docs')), false)
  await settle()
  assert.deepEqual(box.writes, [], 'nothing may be written while the saved value is unknown')

  box.holdReads = false
  box.heldReads.splice(0).forEach((release) => release())
  await loading
  assert.equal(store.getState().status, 'ready')
  assert.deepEqual(store.getState().prefs, SAVED)

  // The first accepted edit keeps the saved layout, pins and switched-off widgets.
  assert.equal(store.update(pin('page:/docs')), true)
  await settle()
  assert.equal(box.writes.length, 1)
  assert.deepEqual(JSON.parse(box.writes[0]), {
    ...SAVED,
    pinned: ['service:kiwix', 'page:/maps', 'page:/docs'],
  })
})

test('a failed read is unavailable, not "nothing saved": edits stay off until a retry works', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  box.readFails = true
  const store = createDashboardPrefsStore(box.io)
  await store.load()

  assert.equal(store.getState().status, 'unavailable')
  assert.deepEqual(store.getState().prefs, DEFAULT_DASHBOARD_PREFS)
  assert.equal(
    store.update((p) => ({ ...p, layout: 'grid' })),
    false
  )
  await settle()
  assert.deepEqual(box.writes, [])

  box.readFails = false
  await store.load()
  assert.equal(store.getState().status, 'ready')
  assert.deepEqual(store.getState().prefs, SAVED)
})

test('a setting that does not exist yet is a successful read and starts from the defaults', async () => {
  const box = fakeBox(null)
  const store = createDashboardPrefsStore(box.io)
  await store.load()

  assert.equal(store.getState().status, 'ready')
  assert.deepEqual(store.getState().prefs, DEFAULT_DASHBOARD_PREFS)
  assert.equal(
    store.update((p) => ({ ...p, layout: 'grouped' })),
    true
  )
  await settle()
  assert.deepEqual(JSON.parse(box.writes[0]), { ...DEFAULT_DASHBOARD_PREFS, layout: 'grouped' })
})

test('rapid edits show at once, save one at a time and all land', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  const store = createDashboardPrefsStore(box.io)
  await store.load()

  store.update(pin('page:/docs'))
  store.update((p) => ({ ...p, layout: 'grouped' }))
  store.update((p) => ({ ...p, widgets: { ...p.widgets, clock: false } }))
  assert.equal(store.getState().prefs.layout, 'grouped', 'changes apply on screen immediately')
  assert.equal(store.getState().saving, true)

  await tick()
  store.update((p) => ({ ...p, clock24h: false }))
  await settle()

  assert.equal(box.maxInFlightWrites, 1, 'saves must never overlap')
  assert.equal(store.getState().saving, false)
  const final = JSON.parse(box.value as string)
  assert.deepEqual(final, {
    ...SAVED,
    layout: 'grouped',
    pinned: [...SAVED.pinned, 'page:/docs'],
    widgets: { ...SAVED.widgets, clock: false },
    clock24h: false,
  })
  assert.deepEqual(store.getState().prefs, final)
})

test('missing-pin cleanup keeps a new pin saved by another browser after the prompt', async () => {
  const box = fakeBox(JSON.stringify({ ...SAVED, pinned: [...SAVED.pinned, 'service:gone'] }))
  const store = createDashboardPrefsStore(box.io)
  await store.load()
  const missing = missingPins(store.getState().prefs.pinned, new Set(SAVED.pinned))

  // Another browser saved a new link before this browser confirmed the removal.
  const pinned = ['service:nomad_link_new', ...SAVED.pinned]
  box.value = JSON.stringify({ ...SAVED, pinned: [...pinned, 'service:gone'] })
  store.update(removeMissingPins(missing))
  await settle()

  assert.deepEqual(JSON.parse(box.value as string), { ...SAVED, pinned })
})

test('a change saved from another browser is kept, not overwritten by a stale copy', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  const here = createDashboardPrefsStore(box.io)
  const there = createDashboardPrefsStore(box.io)
  await Promise.all([here.load(), there.load()])

  there.update((p) => ({ ...p, layout: 'grid', sidebar: { ...p.sidebar, side: 'right' } }))
  await settle()
  here.update(pin('page:/docs'))
  await settle()

  assert.deepEqual(JSON.parse(box.value as string), {
    ...SAVED,
    layout: 'grid',
    sidebar: { enabled: true, side: 'right' },
    pinned: [...SAVED.pinned, 'page:/docs'],
  })
  assert.equal(here.getState().prefs.layout, 'grid', 'this browser now shows the other change too')
})

test('a rejected save is reported and the screen goes back to what is stored', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  const store = createDashboardPrefsStore(box.io)
  await store.load()

  box.writeFails = true
  store.update((p) => ({ ...p, layout: 'grid' }))
  assert.equal(store.getState().prefs.layout, 'grid')
  await settle()

  assert.equal(store.getState().saveFailed, true)
  assert.equal(store.getState().saving, false)
  assert.deepEqual(store.getState().prefs, SAVED)
  assert.equal(box.value, JSON.stringify(SAVED))

  box.writeFails = false
  store.update((p) => ({ ...p, layout: 'grid' }))
  assert.equal(store.getState().saveFailed, false, 'a new edit clears the old failure notice')
  await settle()
  assert.equal(JSON.parse(box.value as string).layout, 'grid')
})

test('if the stored value cannot be re-read at save time, nothing is written', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  const store = createDashboardPrefsStore(box.io)
  await store.load()

  box.readFails = true
  store.update((p) => ({ ...p, layout: 'grid' }))
  await settle()

  assert.deepEqual(box.writes, [])
  assert.equal(store.getState().saveFailed, true)
  assert.deepEqual(store.getState().prefs, SAVED)
})

test('transport exceptions are failures, edits that change nothing are not saved', async () => {
  const box = fakeBox(JSON.stringify(SAVED))
  const store = createDashboardPrefsStore({
    read: box.io.read,
    write: async () => {
      throw new Error('network down')
    },
  })
  await store.load()

  assert.equal(
    store.update((p) => p),
    true
  )
  await settle()
  assert.equal(store.getState().saving, false)
  assert.equal(store.getState().saveFailed, false)

  store.update((p) => ({ ...p, layout: 'grid' }))
  await settle()
  assert.equal(store.getState().saveFailed, true)
  assert.deepEqual(store.getState().prefs, SAVED)

  store.dismissSaveFailed()
  assert.equal(store.getState().saveFailed, false)
})

test('subscribers hear about every visible change and can leave', async () => {
  const box = fakeBox(null)
  const store = createDashboardPrefsStore(box.io)
  let calls = 0
  const leave = store.subscribe(() => calls++)
  await store.load()
  const afterLoad = calls
  assert.ok(afterLoad >= 1)
  leave()
  store.update((p) => ({ ...p, layout: 'grouped' }))
  await settle()
  assert.equal(calls, afterLoad)
})
