import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bytes, profile} from '../src/ui/mk75-data.ts'
import {
  FALLBACK_STORAGE_KEY,
  MAX_RESTORE_POINTS,
  PROFILE_STORE_DB,
  PROFILE_STORE_VERSION,
  PROFILES_OBJECT_STORE,
  RESTORE_POINTS_OBJECT_STORE,
  createHistory,
  createProfileStore,
  isValidProfile,
  isValidRestorePoint,
} from '../src/ui/storage.ts'
import {createMemoryStorage, createMockIndexedDB} from './helpers.mjs'

const game = ['Escape', 'W', 'A', 'S', 'D', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight']

function makeProfile(i = 0) {
  return profile(i, game)
}

test('isValidProfile accepts valid profiles and rejects malformed or polluted inputs', () => {
  for (const i of [0, 1, 2]) {
    assert.equal(isValidProfile(makeProfile(i)), true)
  }

  // Non-objects & non-plain objects
  for (const bad of [null, undefined, 42, 'str', true, [], Object.create(null), new Date()]) {
    assert.equal(isValidProfile(bad), false)
  }

  // Lighting constraints
  for (const patch of [
    {mode: -1},
    {mode: 20},
    {mode: 1.5},
    {bright: -1},
    {bright: 5},
    {speed: -1},
    {speed: 5},
    {color: '#fff'},
    {color: 'red'},
    {color: '#12345g'},
    {color: '#1234567'},
    {colorful: 'yes'},
  ]) {
    const p = makeProfile()
    Object.assign(p.light, patch)
    assert.equal(isValidProfile(p), false, `expected light patch ${JSON.stringify(patch)} to fail`)
  }

  // Top-level numeric & boolean bounds
  for (const patch of [
    {side: -1},
    {side: 5},
    {side: 1.2},
    {debounce: -1},
    {debounce: 5},
    {debounce: 2.5},
    {sleep: -1},
    {sleep: 11},
    {sleep: Number.NaN},
  ]) {
    const p = makeProfile()
    Object.assign(p, patch)
    assert.equal(isValidProfile(p), false, `expected top-level patch ${JSON.stringify(patch)} to fail`)
  }

  assert.equal(isValidProfile({...makeProfile(), win: true}), true, 'files from v0.5 still import')

  // Paint map validation
  const badPaintColor = makeProfile()
  badPaintColor.paint.W = '#12345'
  assert.equal(isValidProfile(badPaintColor), false)

  const badPaintKey = makeProfile()
  badPaintKey.paint.NotAKey = '#ff0000'
  assert.equal(isValidProfile(badPaintKey), false)

  // Keymaps validation
  const oneLayer = makeProfile()
  oneLayer.maps = [{}]
  assert.equal(isValidProfile(oneLayer), false)

  const fnRemap = makeProfile()
  fnRemap.maps[0].FN = 'Escape'
  assert.equal(isValidProfile(fnRemap), false)

  const fn1LockRemap = makeProfile()
  fn1LockRemap.maps[1].Escape = 'A'
  assert.equal(isValidProfile(fn1LockRemap), false)

  const baseLockRemap = makeProfile()
  baseLockRemap.maps[0].Escape = 'A'
  assert.equal(isValidProfile(baseLockRemap), true)

  const longMap = makeProfile()
  longMap.maps[0].W = 'x'.repeat(61)
  assert.equal(isValidProfile(longMap), false)

  // Prototype-polluting keys on top-level, light, paint, maps, and macro objects
  for (const forbidden of ['__proto__', 'constructor', 'prototype']) {
    const pollutedPaint = makeProfile()
    Object.defineProperty(pollutedPaint.paint, forbidden, {value: '#ffffff', enumerable: true})
    assert.equal(isValidProfile(pollutedPaint), false, `paint.${forbidden}`)

    const pollutedMap = makeProfile()
    Object.defineProperty(pollutedMap.maps[0], forbidden, {value: 'A', enumerable: true})
    assert.equal(isValidProfile(pollutedMap), false, `maps[0].${forbidden}`)

    const pollutedTop = makeProfile()
    Object.defineProperty(pollutedTop, forbidden, {value: {}, enumerable: false})
    assert.equal(isValidProfile(pollutedTop), false, `top.${forbidden}`)

    const pollutedLight = makeProfile()
    Object.defineProperty(pollutedLight.light, forbidden, {value: {}, enumerable: true})
    assert.equal(isValidProfile(pollutedLight), false, `light.${forbidden}`)

    const pollutedMacro = makeProfile()
    Object.defineProperty(pollutedMacro.macros[0], forbidden, {value: {}, enumerable: true})
    assert.equal(isValidProfile(pollutedMacro), false, `macro.${forbidden}`)
  }

  // JSON.parse own "__proto__" key
  const parsedPolluted = JSON.parse(
    JSON.stringify(makeProfile()).replace('"paint":{', '"paint":{"__proto__":"#ffffff",'),
  )
  assert.equal(isValidProfile(parsedPolluted), false)

  // Macro validation
  const emptyMacros = makeProfile()
  emptyMacros.macros = []
  assert.equal(isValidProfile(emptyMacros), false)

  const tooManyMacros = makeProfile()
  tooManyMacros.macros = Array.from({length: 101}, (_, i) => ({
    name: `M${i}`,
    loop: 1,
    cycles: 1,
    steps: [],
  }))
  assert.equal(isValidProfile(tooManyMacros), false)

  const badLoop = makeProfile()
  badLoop.macros[0].loop = 3
  assert.equal(isValidProfile(badLoop), false)

  const badCycles = makeProfile()
  badCycles.macros[0].cycles = 256
  assert.equal(isValidProfile(badCycles), false)

  const zeroCycles = makeProfile()
  zeroCycles.macros[0].cycles = 0
  assert.equal(isValidProfile(zeroCycles), false)

  const blankName = makeProfile()
  blankName.macros[0].name = '   '
  assert.equal(isValidProfile(blankName), false)

  const dupNames = makeProfile()
  dupNames.macros[1].name = dupNames.macros[0].name
  assert.equal(isValidProfile(dupNames), false)

  const badDelay = makeProfile()
  badDelay.macros[0].steps = [[1, 0]]
  assert.equal(isValidProfile(badDelay), false)

  const maxDelayOverflow = makeProfile()
  maxDelayOverflow.macros[0].steps = [[1, 1048576]]
  assert.equal(isValidProfile(maxDelayOverflow), false)

  const badKeyStep = makeProfile()
  badKeyStep.macros[0].steps = [[0, 'NoSuchKey']]
  assert.equal(isValidProfile(badKeyStep), false)

  // Macro byte budget boundary: 4096 allowed, > 4096 rejected
  const exactBudget = makeProfile()
  // Two macros named with 1 and 2 letters take 7 + 9 bytes, which leaves 4080 for 1020 key events.
  exactBudget.macros = [
    {name: 'A', loop: 1, cycles: 1, steps: Array.from({length: 510}, () => [0, 'A'])},
    {name: 'BB', loop: 1, cycles: 1, steps: Array.from({length: 510}, () => [2, 'A'])},
  ]
  assert.equal(bytes(exactBudget.macros), 4096)
  assert.equal(isValidProfile(exactBudget), true)

  const overflowBudget = makeProfile()
  overflowBudget.macros = structuredClone(exactBudget.macros)
  overflowBudget.macros[0].steps.push([0, 'A'])
  assert.equal(bytes(overflowBudget.macros), 4100)
  assert.equal(isValidProfile(overflowBudget), false)

  // Restore point validation
  assert.equal(isValidRestorePoint({label: '10:00 · Always On', data: makeProfile()}), true)
  assert.equal(isValidRestorePoint({label: '', data: makeProfile()}), false)
  assert.equal(isValidRestorePoint({label: 'ok', data: {bad: true}}), false)
})

test('createHistory enforces depth limit, branching and clone isolation', () => {
  const h = createHistory(3)
  assert.equal(h.canUndo(), false)
  assert.equal(h.canRedo(), false)
  assert.equal(h.undo({v: 0}), undefined)
  assert.equal(h.redo({v: 0}), undefined)

  // Clone isolation on push
  const s1 = {v: 1, nested: {tags: ['a']}}
  h.push(s1)
  s1.nested.tags.push('mutated')
  assert.equal(h.canUndo(), true)
  const undone = h.undo({v: 2, nested: {tags: ['b']}})
  assert.deepEqual(undone, {v: 1, nested: {tags: ['a']}})
  assert.equal(h.canRedo(), true)

  // Clone isolation on redo
  undone.nested.tags.push('caller-mutation')
  const redone = h.redo(undone)
  assert.deepEqual(redone, {v: 2, nested: {tags: ['b']}})
  const undoneAgain = h.undo({v: 99, nested: {tags: []}})
  assert.deepEqual(undoneAgain, {v: 1, nested: {tags: ['a', 'caller-mutation']}})

  // Depth capping
  const capped = createHistory(3)
  capped.push({v: 1})
  capped.push({v: 2})
  capped.push({v: 3})
  capped.push({v: 4})
  assert.deepEqual(capped.undo({v: 5}), {v: 4})
  assert.deepEqual(capped.undo({v: 4}), {v: 3})
  assert.deepEqual(capped.undo({v: 3}), {v: 2})
  assert.equal(capped.undo({v: 2}), undefined)
  assert.equal(capped.canUndo(), false)
  assert.equal(capped.canRedo(), true)

  // Branching clears redo stack
  capped.push({v: 20})
  assert.equal(capped.canRedo(), false)
  assert.deepEqual(capped.undo({v: 21}), {v: 20})

  // Zero-depth edge case
  const zero = createHistory(0)
  zero.push({v: 1})
  assert.equal(zero.canUndo(), false)
})

test('createProfileStore memory fallback round-trips, caps restore points, and clones', async () => {
  const store = createProfileStore({indexedDB: null, localStorage: null})
  assert.equal(store.backend, 'memory')
  assert.deepEqual(await store.loadState(), {profiles: [], activeIndex: 0, restorePoints: []})

  const p0 = makeProfile(0)
  const p1 = makeProfile(1)
  await store.saveProfiles([p0, p1], 1)
  p0.light.bright = 0 // mutate caller object after save

  const points = Array.from({length: 25}, (_, i) => ({
    label: `Snap ${i}`,
    data: makeProfile(i % 3),
  }))
  await store.saveRestorePoints(0, points)

  const state = await store.loadState()
  assert.equal(state.profiles.length, 2)
  assert.equal(state.profiles[0].light.bright, 4) // not affected by caller mutation
  assert.equal(state.activeIndex, 1)
  assert.equal(state.restorePoints[0].length, MAX_RESTORE_POINTS)
  assert.equal(state.restorePoints[0][0].label, 'Snap 0')
  assert.equal(state.restorePoints[0][19].label, 'Snap 19')

  await store.clearAll()
  assert.deepEqual(await store.loadState(), {profiles: [], activeIndex: 0, restorePoints: []})
})

test('createProfileStore localStorage fallback discards corrupt data and handles errors', async () => {
  const local = createMemoryStorage()
  const store = createProfileStore({indexedDB: null, localStorage: local})
  assert.equal(store.backend, 'localstorage')

  await store.saveProfiles([makeProfile(0), makeProfile(1)], 1)
  await store.saveRestorePoints(0, [{label: 'Good', data: makeProfile(2)}])

  // Fresh instance reads persisted state
  const store2 = createProfileStore({indexedDB: null, localStorage: local})
  const loaded = await store2.loadState()
  assert.equal(loaded.profiles.length, 2)
  assert.equal(loaded.activeIndex, 1)
  assert.equal(loaded.restorePoints[0].length, 1)

  // Inject one valid + one corrupt profile + one polluted profile + corrupt restore point
  const polluted = JSON.parse(
    JSON.stringify(makeProfile(0)).replace('"paint":{', '"paint":{"__proto__":"#ff0000",'),
  )
  local.setItem(
    FALLBACK_STORAGE_KEY,
    JSON.stringify({
      profiles: [['meta', {activeIndex: 3}], [0, makeProfile(0)], [1, {broken: true}], [2, polluted], [3, makeProfile(2)], 'junk'],
      restorePoints: [[0, [
        {label: 'Valid', data: makeProfile(1)},
        {label: 'Corrupt', data: {light: null}},
        {label: '', data: makeProfile(0)},
      ]]],
    }),
  )
  const sanitized = await store2.loadState()
  assert.deepEqual(Object.keys(sanitized.profiles), ['0', '3'], 'good profiles keep their slot')
  assert.equal(sanitized.activeIndex, 3)
  assert.equal(sanitized.restorePoints[0].length, 1)
  assert.equal(sanitized.restorePoints[0][0].label, 'Valid')

  // Unparseable JSON never throws
  local.setItem(FALLBACK_STORAGE_KEY, '{not-json')
  assert.deepEqual(await store2.loadState(), {profiles: [], activeIndex: 0, restorePoints: []})

  // Quota error degrades cleanly to memory backend
  const failingLocal = createMemoryStorage({throwOnSet: true})
  const resilient = createProfileStore({indexedDB: null, localStorage: failingLocal})
  assert.equal(resilient.backend, 'localstorage')
  await resilient.saveProfiles([makeProfile(0)], 0)
  assert.equal(resilient.backend, 'memory')
  assert.equal((await resilient.loadState()).profiles.length, 1)
})

test('createProfileStore uses IndexedDB v1 schema, filters corrupt entries, and degrades on open failure', async () => {
  const idb = createMockIndexedDB()
  const store = createProfileStore({indexedDB: idb, localStorage: createMemoryStorage()})
  assert.equal(store.backend, 'indexeddb')

  await store.saveProfiles([makeProfile(0), makeProfile(1)], 1)
  assert.equal(idb.openedName, PROFILE_STORE_DB)
  assert.equal(idb.openedVersion, PROFILE_STORE_VERSION)
  assert.equal(idb.stores.has(PROFILES_OBJECT_STORE), true)
  assert.equal(idb.stores.has(RESTORE_POINTS_OBJECT_STORE), true)

  const points = Array.from({length: 23}, (_, i) => ({label: `IDB ${i}`, data: makeProfile(0)}))
  await store.saveRestorePoints(1, points)
  assert.equal(idb.stores.get(RESTORE_POINTS_OBJECT_STORE).get(1).length, MAX_RESTORE_POINTS)

  // Corrupt profile 0 and one restore point directly inside IDB
  idb.stores.get(PROFILES_OBJECT_STORE).set(0, {corrupted: true})
  idb.stores.get(RESTORE_POINTS_OBJECT_STORE).set(1, [
    {label: 'Keep', data: makeProfile(2)},
    {label: 'Drop', data: {side: 99}},
  ])

  const loaded = await store.loadState()
  assert.equal(loaded.profiles[0], undefined)
  assert.equal(loaded.profiles[1].light.mode, 18)
  assert.equal(loaded.activeIndex, 1)
  assert.equal(loaded.restorePoints[1].length, 1)
  assert.equal(loaded.restorePoints[1][0].label, 'Keep')

  await store.clearAll()
  assert.deepEqual(await store.loadState(), {profiles: [], activeIndex: 0, restorePoints: []})

  // Open failure degrades seamlessly to localStorage
  const fallbackLocal = createMemoryStorage()
  const degraded = createProfileStore({
    indexedDB: createMockIndexedDB({failOpen: true}),
    localStorage: fallbackLocal,
  })
  await degraded.saveProfiles([makeProfile(0)], 0)
  assert.equal(degraded.backend, 'localstorage')
  assert.equal((await degraded.loadState()).profiles.length, 1)
})
