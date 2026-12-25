import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  BASE_KEYS,
  FN1_DEFAULTS,
  GAME_BYTES,
  LED_COUNT,
  LIGHTING,
  MATRIX,
  MODEL_TAG,
  RGB_TABLE,
  decodeGameLeds,
  decodeKeyAction,
  decodeKeyMatrix,
  decodeLightingBlock,
  decodeMacroBuffer,
  decodeRgbTable,
  encodeGameLeds,
  encodeKeyAction,
  encodeMacroBuffer,
  encodeRgbTable,
  hidAction,
} from '../src/protocol/index.ts'
import {profile as createFallbackProfile} from '../src/ui/mk75-data.ts'
import {
  encodeProfileToHardwareBlocks,
  hydrateProfileFromSnapshot,
  macroProblem,
} from '../src/hardware/profile-mapper.ts'
import {parseAction} from '../src/key-actions.ts'
import {countChanges, diffProfiles, estimateSizes} from '../src/ui/profile-diff.ts'

const defaultGame = ['Escape', 'W', 'A', 'S', 'D', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight']

function makeLightingBlock(overrides = {}) {
  // Deterministic opaque filler bytes across unknown offsets, including 0x74..0x7D.
  const block = Uint8Array.from({length: LIGHTING.size}, (_, i) => (i * 37 + 0x11) & 0xff)
  block[0x03] = 1 // debounce = 1 ("2 Stage")
  block[0x09] = 0 // isGameMode = false
  block[0x0a] = 11 // col0 = 11 -> Neon_stream (LedOpt index 10)
  block[0x0b] = 0x20 // StartGp
  block[0x16] = 0 // tapMs
  block[0x18] = 4 // raw sleep 4 -> UI index 3 ("2 min")
  for (let offset = 0x3a; offset <= 0x5e; offset += 2) {
    block[offset] = 4 // lightHW = 4
    block[offset + 1] = 0x27 // speedHW = 2, colorful = true (7)
  }
  // Keep distinctive sentinel bytes in 0x74..0x7D for RMW preservation checks.
  for (let offset = 0x74; offset <= 0x7d; offset++) {
    block[offset] = 0xa0 + (offset - 0x74)
  }
  block[0x7e] = 0x5a
  block[0x7f] = 0xa5
  for (const [k, v] of Object.entries(overrides)) {
    block[Number(k)] = v
  }
  return block
}

function makePaletteBlock(slotOverrides = {}) {
  const baseline = Uint8Array.from({length: RGB_TABLE.size}, (_, i) => (i * 19 + 0x55) & 0xff)
  baseline.set(RGB_TABLE.trailer, RGB_TABLE.offset)
  const slots = Array.from({length: 20}, (_, col0) =>
    Array.from({length: 7}, (_, i) => [
      (col0 * 11 + i * 7) & 0xff,
      (col0 * 5 + i * 13) & 0xff,
      (col0 * 3 + i * 17) & 0xff,
    ]),
  )
  for (const [col0, rgb] of Object.entries(slotOverrides)) {
    slots[Number(col0)][0] = rgb
  }
  return encodeRgbTable(slots, baseline)
}

function makeMatrixBlock(layer, edits = []) {
  const block = new Uint8Array(MATRIX.size)
  const defaults = layer === 0 ? BASE_KEYS : FN1_DEFAULTS
  for (const entry of defaults) {
    block.set(entry.bytes, entry.slot * 4)
  }
  for (const {slot, bytes} of edits) {
    block.set(bytes, slot * 4)
  }
  block.set(MATRIX.trailer, MATRIX.offset)
  return block
}

function makeGameLedsBlock(slotColors = {}) {
  const leds = Array.from({length: LED_COUNT}, () => [0, 0, 0])
  for (const [slot, rgb] of Object.entries(slotColors)) {
    leds[Number(slot)] = rgb
  }
  return encodeGameLeds(leds)
}

function makeSampleMacroBuffer() {
  return encodeMacroBuffer([
    {
      name: 'Dash',
      events: [
        {type: 'down', hid: 0xe1, delayMs: 80}, // Left Shift
        {type: 'down', hid: 0x2c, delayMs: 120}, // Space
        {type: 'up', hid: 0x2c, delayMs: 40},
        {type: 'up', hid: 0xe1, delayMs: 0},
      ],
    },
    {
      name: 'Ping',
      events: [
        {type: 'down', hid: 0x1a, delayMs: 50}, // W
        {type: 'up', hid: 0x1a, delayMs: 0},
      ],
    },
  ])
}

function makeFullSnapshot(overrides = {}) {
  return {
    transport: 'wireless',
    modelTag: Uint8Array.from(MODEL_TAG),
    capturedAt: 1766494800000,
    lighting: makeLightingBlock(),
    palette: makePaletteBlock({11: [0x11, 0xaa, 0xee]}),
    baseMatrix: makeMatrixBlock(0, [
      {slot: 14, bytes: encodeKeyAction(hidAction(0x52))}, // W -> ArrowUp
      {slot: 9, bytes: encodeKeyAction({type: 'macro', loopMode: 2, repeatCount: 1, macroIdx0: 0})}, // A -> Macro Dash (loop 2)
    ]),
    fn1Matrix: makeMatrixBlock(1, [
      {slot: 12, bytes: encodeKeyAction({type: 'consumer', usage: 0x00e2})}, // F1 -> Mute
      {slot: 15, bytes: encodeKeyAction({type: 'mouse', buttonOrAxis: 1, repeatCount: 1, intervalMs: 0})}, // S -> Left click
    ]),
    gameLeds: makeGameLedsBlock({
      0: [0xff, 0x33, 0x44], // Escape
      14: [0x19, 0xe2, 0xd2], // W
      70: [0xaa, 0xbb, 0xcc], // Unmapped gap slot -> warned & preserved
    }),
    macroBuffer: makeSampleMacroBuffer(),
    power: {percent: 74, flags: 0x10, charging: true},
    ...overrides,
  }
}

function cloneSnapshot(snap) {
  return {
    ...snap,
    modelTag: snap.modelTag.slice(),
    lighting: snap.lighting.slice(),
    palette: snap.palette?.slice(),
    baseMatrix: snap.baseMatrix?.slice(),
    fn1Matrix: snap.fn1Matrix?.slice(),
    gameLeds: snap.gameLeds?.slice(),
    macroBuffer: snap.macroBuffer?.slice(),
    power: snap.power ? {...snap.power} : undefined,
  }
}

function assertSnapshotUnchanged(actual, expected) {
  assert.equal(actual.transport, expected.transport)
  assert.deepEqual(actual.modelTag, expected.modelTag)
  assert.equal(actual.capturedAt, expected.capturedAt)
  assert.deepEqual(actual.lighting, expected.lighting)
  assert.deepEqual(actual.palette, expected.palette)
  assert.deepEqual(actual.baseMatrix, expected.baseMatrix)
  assert.deepEqual(actual.fn1Matrix, expected.fn1Matrix)
  assert.deepEqual(actual.gameLeds, expected.gameLeds)
  assert.deepEqual(actual.macroBuffer, expected.macroBuffer)
  assert.deepEqual(actual.power, expected.power)
}

test('hydrateProfileFromSnapshot decodes lighting, palette, Base/FN1 remaps, game LEDs, and macros', () => {
  const snapshot = makeFullSnapshot()
  const snapCopy = cloneSnapshot(snapshot)
  const fallback = createFallbackProfile(0, defaultGame)
  const fallbackCopy = structuredClone(fallback)

  const hydrated = hydrateProfileFromSnapshot(snapshot, fallback)

  // Immutability checks
  assertSnapshotUnchanged(snapshot, snapCopy)
  assert.deepEqual(fallback, fallbackCopy)

  // Lighting + debounce + sleep
  assert.equal(hydrated.profile.light.mode, 10)
  assert.equal(hydrated.profile.light.bright, 4)
  assert.equal(hydrated.profile.light.speed, 2)
  assert.equal(hydrated.profile.light.colorful, true)
  assert.equal(hydrated.profile.debounce, 1)
  assert.equal(hydrated.profile.sleep, 3)

  // Active palette color (col0=11, swatch 0)
  assert.equal(hydrated.profile.light.color, '#11aaee')

  // Only actual overrides populate profile.maps
  assert.deepEqual(hydrated.profile.maps[0], {
    W: 'Up',
    A: 'Macro · Dash',
  })
  assert.deepEqual(hydrated.profile.maps[1], {
    F1: 'Mute',
    S: 'Left click',
  })

  // Game LEDs mapped to UI keys; unmapped slot 70 produces warning
  assert.deepEqual(hydrated.profile.paint, {
    Escape: '#ff3344',
    W: '#19e2d2',
  })
  assert.ok(hydrated.warnings.some((w) => w.includes('slot 70')))

  // Macros decoded with loop hint from Base key A
  assert.equal(hydrated.profile.macros.length, 2)
  assert.deepEqual(hydrated.profile.macros[0], {
    name: 'Dash',
    loop: 2,
    cycles: 1,
    steps: [
      [0, 'Left Shift'],
      [1, 80],
      [0, 'Space'],
      [1, 120],
      [2, 'Space'],
      [1, 40],
      [2, 'Left Shift'],
    ],
  })
  assert.deepEqual(hydrated.profile.macros[1], {
    name: 'Ping',
    loop: 1,
    cycles: 1,
    steps: [
      [0, 'W'],
      [1, 50],
      [2, 'W'],
    ],
  })
})

test('hydrateProfileFromSnapshot preserves opaque/unknown matrix slots and handles missing optional sections', () => {
  const opaqueBytes = Uint8Array.from([0xfe, 0x01, 0x02, 0x03])
  const snapshot = makeFullSnapshot({
    palette: undefined,
    gameLeds: undefined,
    macroBuffer: undefined,
    power: undefined,
    baseMatrix: makeMatrixBlock(0, [
      {slot: 15, bytes: opaqueBytes}, // S -> unknown
      {slot: 90, bytes: Uint8Array.from([0x07, 0x00, 0x00, 0x15])}, // Wheel non-default
    ]),
    fn1Matrix: undefined,
  })
  const fallback = createFallbackProfile(0, defaultGame)
  const hydrated = hydrateProfileFromSnapshot(snapshot, fallback)

  assert.equal(hydrated.profile.light.color, fallback.light.color)
  assert.deepEqual(hydrated.profile.paint, fallback.paint)
  assert.deepEqual(hydrated.profile.macros, fallback.macros)
  assert.equal(hydrated.profile.maps[0].S, undefined)
  assert.ok(hydrated.warnings.some((w) => w.includes('Base key S') && w.includes('FE 01 02 03')))
  assert.ok(hydrated.warnings.some((w) => w.includes('slot 90')))
})

test('encodeProfileToHardwareBlocks returns zero changedBlocks when draft matches baseline', () => {
  const snapshot = makeFullSnapshot()
  const hydrated = hydrateProfileFromSnapshot(snapshot, createFallbackProfile(0, defaultGame))
  const patch = encodeProfileToHardwareBlocks(hydrated.profile, snapshot)

  assert.deepEqual(patch.changedBlocks, {})
  assert.deepEqual(patch.errors, {})
})

test('encodeProfileToHardwareBlocks performs byte-preserving RMW round-trips across all sections without mutating baseline', () => {
  const baseline = makeFullSnapshot()
  const baselineCopy = cloneSnapshot(baseline)
  const hydrated = hydrateProfileFromSnapshot(baseline, createFallbackProfile(0, defaultGame))
  const draft = structuredClone(hydrated.profile)

  // 1. Lighting: change mode, bright, speed, colorful, debounce, sleep
  draft.light.mode = 1 // Respire (col0 = 2)
  draft.light.bright = 3
  draft.light.speed = 4
  draft.light.colorful = false
  draft.debounce = 3
  draft.sleep = 10 // Off -> raw 0

  // 2. Palette: change active color for Respire (col0 = 2)
  draft.light.color = '#ff55b2'

  // 3. Base matrix: restore W to default, remap S to 'Space', keep A -> Macro · Dash
  delete draft.maps[0].W
  draft.maps[0].S = 'Space'

  // 4. FN1 matrix: restore F1 to default, remap D to 'Volume up'
  delete draft.maps[1].F1
  draft.maps[1].D = 'Volume up'

  // 5. Game LEDs: clear Escape, update W, paint Space
  delete draft.paint.Escape
  draft.paint.W = '#368cff'
  draft.paint.Space = '#3fe36e'

  // 6. Macros: edit Ping delay and add Jump
  draft.macros[1].steps = [
    [0, 'W'],
    [1, 90],
    [2, 'W'],
  ]
  draft.macros.push({
    name: 'Jump',
    loop: 1,
    cycles: 1,
    steps: [
      [0, 'Space'],
      [1, 25],
      [2, 'Space'],
    ],
  })

  const patch = encodeProfileToHardwareBlocks(draft, baseline)
  assertSnapshotUnchanged(baseline, baselineCopy)
  assert.deepEqual(patch.errors, {})
  assert.deepEqual(
    Object.keys(patch.changedBlocks).sort(),
    ['baseMatrix', 'fn1Matrix', 'gameLeds', 'lighting', 'macroBuffer', 'palette'],
  )

  // Verify lighting unknown bytes (0x74..0x7D) and trailer (5A A5) preserved
  const encLight = patch.changedBlocks.lighting
  assert.equal(encLight.length, LIGHTING.size)
  for (let offset = 0x74; offset <= 0x7d; offset++) {
    assert.equal(encLight[offset], baseline.lighting[offset])
  }
  assert.equal(encLight[0x7e], 0x5a)
  assert.equal(encLight[0x7f], 0xa5)
  const decLight = decodeLightingBlock(encLight)
  assert.equal(decLight.activeMode, 2)
  assert.equal(decLight.debounce, 3)
  assert.equal(decLight.sleep, 0)
  assert.equal(decLight.modes[1].lightHW, 3)
  assert.equal(decLight.modes[1].speedHW, 4)
  assert.equal(decLight.modes[1].colorful, false)

  // Verify palette opaque padding (0x1A4..0x1F9) and 5A A5 at 0x1FA..0x1FB preserved
  const encPal = patch.changedBlocks.palette
  assert.equal(encPal.length, RGB_TABLE.size)
  assert.equal(encPal[0x1fa], 0x5a)
  assert.equal(encPal[0x1fb], 0xa5)
  assert.deepEqual(encPal.subarray(0x1a4, 0x1fa), baseline.palette.subarray(0x1a4, 0x1fa))
  const decPal = decodeRgbTable(encPal)
  assert.deepEqual(decPal[2][0], [0xff, 0x55, 0xb2])
  assert.deepEqual(decPal[11][0], [0x11, 0xaa, 0xee]) // untouched slot preserved

  // Verify matrices round-trip and preserve Wheel (slot 90)
  const decBase = decodeKeyMatrix(patch.changedBlocks.baseMatrix)
  assert.deepEqual(decBase[14], hidAction(0x1a)) // W restored
  assert.deepEqual(decBase[15], hidAction(0x2c)) // S -> Space
  assert.deepEqual(decBase[90], decodeKeyAction(Uint8Array.from([0x07, 0x00, 0x00, 0x14])))
  const decFn1 = decodeKeyMatrix(patch.changedBlocks.fn1Matrix)
  assert.deepEqual(decFn1[12], {type: 'consumer', usage: 0x0223}) // F1 restored
  assert.deepEqual(decFn1[21], {type: 'consumer', usage: 0x00e9}) // D -> Volume up

  // Verify planar 378 B game LEDs preserve unmapped slot 70
  const encGame = patch.changedBlocks.gameLeds
  assert.equal(encGame.length, GAME_BYTES)
  const decGame = decodeGameLeds(encGame)
  assert.deepEqual(decGame[0], [0, 0, 0]) // Escape cleared
  assert.deepEqual(decGame[14], [0x36, 0x8c, 0xff]) // W updated
  assert.deepEqual(decGame[35], [0x3f, 0xe3, 0x6e]) // Space painted
  assert.deepEqual(decGame[70], [0xaa, 0xbb, 0xcc]) // unmapped slot 70 preserved!

  // Verify macros round-trip cleanly
  const decMacros = decodeMacroBuffer(patch.changedBlocks.macroBuffer)
  assert.equal(decMacros.length, 3)
  assert.equal(decMacros[1].name, 'Ping')
  assert.equal(decMacros[1].events[0].delayMs, 90)
  assert.equal(decMacros[2].name, 'Jump')

  // Re-hydrate from encoded blocks to prove bidirectional consistency
  const nextSnapshot = {
    ...baseline,
    ...patch.changedBlocks,
  }
  const rehydrated = hydrateProfileFromSnapshot(nextSnapshot, createFallbackProfile(0, defaultGame))
  assert.equal(rehydrated.profile.light.mode, 1)
  assert.equal(rehydrated.profile.light.color, '#ff55b2')
  assert.equal(rehydrated.profile.maps[0].W, undefined)
  assert.equal(rehydrated.profile.maps[0].S, 'Space')
  assert.equal(rehydrated.profile.maps[1].F1, undefined)
  assert.equal(rehydrated.profile.maps[1].D, 'Volume up')
  assert.deepEqual(rehydrated.profile.paint, {W: '#368cff', Space: '#3fe36e'})
  assert.equal(rehydrated.profile.macros.length, 3)
})

test('encodeProfileToHardwareBlocks enforces recovery-key protection, LedOpt19 palette skip, and macro budgets', () => {
  const baseline = makeFullSnapshot()
  const hydrated = hydrateProfileFromSnapshot(baseline, createFallbackProfile(0, defaultGame))

  // Attempt to overwrite Base FN key (slot 59) and FN1 Escape (slot 0)
  const badKeys = structuredClone(hydrated.profile)
  badKeys.maps[0].FN = 'Space'
  badKeys.maps[1].Escape = 'Space'
  const keyPatch = encodeProfileToHardwareBlocks(badKeys, baseline)
  assert.equal(keyPatch.changedBlocks.baseMatrix, undefined)
  assert.equal(keyPatch.changedBlocks.fn1Matrix, undefined)
  assert.ok(keyPatch.errors.baseMatrix)
  assert.ok(keyPatch.errors.fn1Matrix)

  // Attempt palette edit while on Self-define (LedOpt19, col0=21) -> skipped safely
  const gameDraft = structuredClone(hydrated.profile)
  gameDraft.light.mode = 18
  gameDraft.light.color = '#ffffff'
  const gamePatch = encodeProfileToHardwareBlocks(gameDraft, baseline)
  assert.equal(gamePatch.changedBlocks.palette, undefined)
  assert.deepEqual(gamePatch.errors, {})

  // Attempt exceeding 100-macro limit -> error reported, no block emitted
  const tooManyMacros = structuredClone(hydrated.profile)
  tooManyMacros.macros = Array.from({length: 101}, (_, i) => ({
    name: `M${i}`,
    loop: 1,
    cycles: 1,
    steps: [
      [0, 'A'],
      [2, 'A'],
    ],
  }))
  const manyPatch = encodeProfileToHardwareBlocks(tooManyMacros, baseline)
  assert.equal(manyPatch.changedBlocks.macroBuffer, undefined)
  assert.match(manyPatch.errors.macroBuffer, /100/)

  // Attempt exceeding 4096 B macro buffer -> error reported, no block emitted
  const hugeMacro = structuredClone(hydrated.profile)
  const steps = []
  for (let i = 0; i < 260; i++) {
    steps.push([0, 'A'], [2, 'A'])
  }
  hugeMacro.macros = ["Huge", "Huge 2"].map((name) => ({name, loop: 1, cycles: 1, steps}))
  const hugePatch = encodeProfileToHardwareBlocks(hugeMacro, baseline)
  assert.equal(hugePatch.changedBlocks.macroBuffer, undefined)
  assert.match(hugePatch.errors.macroBuffer, /4096/)
})

test('encodeProfileToHardwareBlocks handles live MK75 Off flag (0x38) and Game mode brightness (0x75)', () => {
  const fallback = createFallbackProfile(0, defaultGame)

  // 1. Live Off mode (0x0A=0x00, 0x38=0x80) -> switch to Fixed_on clears 0x38 to 0x00
  const offSnap = makeFullSnapshot({
    lighting: makeLightingBlock({0x09: 0, 0x0a: 0x00, 0x38: 0x80}),
  })
  const offHydrated = hydrateProfileFromSnapshot(offSnap, fallback)
  assert.equal(offHydrated.profile.light.mode, 19)
  const wakeDraft = structuredClone(offHydrated.profile)
  wakeDraft.light.mode = 0 // Fixed_on (col0=1)
  const wakePatch = encodeProfileToHardwareBlocks(wakeDraft, offSnap)
  assert.equal(wakePatch.errors.lighting, undefined)
  assert.equal(wakePatch.changedBlocks.lighting[0x0a], 1)
  assert.equal(wakePatch.changedBlocks.lighting[0x38], 0x00)

  // 2. Active mode with live 0x38=0x00 -> switch to Off sets 0x0A=0x00 and 0x38=0x80
  const activeSnap = makeFullSnapshot({
    lighting: makeLightingBlock({0x09: 0, 0x0a: 0x01, 0x38: 0x00}),
  })
  const activeHydrated = hydrateProfileFromSnapshot(activeSnap, fallback)
  const toOffDraft = structuredClone(activeHydrated.profile)
  toOffDraft.light.mode = 19 // Off
  const toOffPatch = encodeProfileToHardwareBlocks(toOffDraft, activeSnap)
  assert.equal(toOffPatch.errors.lighting, undefined)
  assert.equal(toOffPatch.changedBlocks.lighting[0x0a], 0x00)
  assert.equal(toOffPatch.changedBlocks.lighting[0x38], 0x80)

  // 3. Live Game mode (0x09=1, 0x0A=0x12, 0x75=4) -> adjust brightness writes byte 0x75
  const gameSnap = makeFullSnapshot({
    lighting: makeLightingBlock({0x09: 1, 0x0a: 0x12, 0x38: 0x00, 0x75: 0x04}),
  })
  const gameHydrated = hydrateProfileFromSnapshot(gameSnap, fallback)
  assert.equal(gameHydrated.profile.light.mode, 18)
  assert.equal(gameHydrated.profile.light.bright, 4)
  const gameBrightDraft = structuredClone(gameHydrated.profile)
  gameBrightDraft.light.bright = 2
  const gameBrightPatch = encodeProfileToHardwareBlocks(gameBrightDraft, gameSnap)
  assert.equal(gameBrightPatch.errors.lighting, undefined)
  assert.equal(gameBrightPatch.changedBlocks.lighting[0x75], 2)
  assert.equal(gameBrightPatch.changedBlocks.lighting[0x09], 1)
  assert.equal(gameBrightPatch.changedBlocks.lighting[0x0a], 0x12)

  // 4. Live Side-Light mode (byte 0x12: 0=Off, 1=Wave, 2=Cycle, 3=Solid, 4=Pulse) touches only 0x12
  const sideSnap = makeFullSnapshot({
    lighting: makeLightingBlock({0x12: 0x00}),
  })
  const sideHydrated = hydrateProfileFromSnapshot(sideSnap, fallback)
  assert.equal(sideHydrated.profile.side, 0)
  for (const mode of [1, 2, 3, 4, 0]) {
    const draft = structuredClone(sideHydrated.profile)
    draft.side = mode
    const sidePatch = encodeProfileToHardwareBlocks(draft, sideSnap)
    assert.equal(sidePatch.errors.lighting, undefined)
    if (mode === 0) {
      assert.equal(sidePatch.changedBlocks.lighting, undefined)
    } else {
      assert.equal(sidePatch.changedBlocks.lighting[0x12], mode)
      for (let i = 0; i < 128; i++) {
        if (i !== 0x12) {
          assert.equal(sidePatch.changedBlocks.lighting[i], sideSnap.lighting[i])
        }
      }
    }
  }
})

const hydrate = (snapshot) => hydrateProfileFromSnapshot(snapshot, createFallbackProfile(0, defaultGame)).profile
const withLighting = (overrides) => makeFullSnapshot({lighting: makeLightingBlock(overrides)})

test('every sleep and debounce setting survives a round trip', () => {
  // Units of 30 s: 30 s, 1, 1.5, 2, 3, 4, 5, 10, 15 and 20 min, then Off.
  for (const [index, raw] of [1, 2, 3, 4, 6, 8, 10, 20, 30, 40, 0].entries()) {
    const snapshot = withLighting({0x18: raw, 0x03: raw % 5})
    const profile = hydrate(snapshot)
    assert.deepEqual([profile.sleep, profile.debounce], [index, raw % 5])
    assert.deepEqual(encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks, {})
    const start = withLighting({0x18: 4, 0x03: 1})
    const {lighting = start.lighting} = encodeProfileToHardwareBlocks(profile, start).changedBlocks
    assert.deepEqual([lighting[0x18], lighting[0x03]], [raw, raw % 5])
  }
})

test('Shadow is supported, effects the firmware lacks are refused, unknown modes stop the sync', () => {
  const snapshot = makeFullSnapshot()
  const profile = hydrate(snapshot)
  profile.light.mode = 8
  assert.equal(encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks.lighting[0x0a], 9)
  assert.equal(hydrate(withLighting({0x0a: 9})).light.mode, 8)
  for (const mode of [5, 13, 17]) {
    profile.light.mode = mode
    const {errors, changedBlocks} = encodeProfileToHardwareBlocks(profile, snapshot)
    assert.match(errors.lighting, /does not have/)
    assert.equal(changedBlocks.lighting, undefined)
  }
  assert.throws(() => hydrate(withLighting({0x0a: 0x30})), /Unsupported lighting mode 0x30/)
})

test('the color shown and written is the swatch the effect has selected', () => {
  const snapshot = withLighting({0x0a: 2, 0x3d: 0x23}) // Respire, speed 2, swatch 3
  const profile = hydrate(snapshot)
  const at = (2 * 7 + 3) * 3
  const hex = '#' + Buffer.from(snapshot.palette.subarray(at, at + 3)).toString('hex')
  assert.deepEqual([profile.light.color, profile.light.colorful], [hex, false])
  profile.light.color = '#010203'
  const {changedBlocks} = encodeProfileToHardwareBlocks(profile, snapshot)
  assert.deepEqual(Object.keys(changedBlocks), ['palette'])
  const expected = snapshot.palette.slice()
  expected.set([1, 2, 3], at)
  assert.deepEqual(changedBlocks.palette, expected)
})

test('switching to Self-define sets its flag and keeps every other effect as it was', () => {
  const snapshot = withLighting({0x75: 3})
  const profile = hydrate(snapshot)
  Object.assign(profile.light, {mode: 18, bright: 1})
  const {lighting} = encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks
  const changed = [...lighting.keys()].filter((i) => lighting[i] !== snapshot.lighting[i])
  assert.deepEqual(changed.map((i) => [i, lighting[i]]), [[0x09, 1], [0x0a, 0x12], [0x75, 1]])
})

test('macros are only written to blank memory when a key plays one', () => {
  const snapshot = makeFullSnapshot({macroBuffer: undefined, macrosBlank: true,
    baseMatrix: makeMatrixBlock(0), fn1Matrix: makeMatrixBlock(1)})
  const profile = hydrate(snapshot)
  assert.equal(encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks.macroBuffer, undefined)
  profile.macros = [{name: 'Go', loop: 1, cycles: 3, steps: [[0, 'A'], [1, 20], [2, 'A']]}]
  profile.maps[0].J = 'Macro · Go'
  const {changedBlocks, errors} = encodeProfileToHardwareBlocks(profile, snapshot)
  assert.deepEqual(errors, {})
  assert.equal(decodeMacroBuffer(changedBlocks.macroBuffer)[0].name, 'Go')
  assert.deepEqual(decodeKeyMatrix(changedBlocks.baseMatrix)[45], {type: 'macro', loopMode: 1, repeatCount: 3, macroIdx0: 0})
  const unreadable = encodeProfileToHardwareBlocks(profile, {...snapshot, macrosBlank: undefined})
  assert.match(unreadable.errors.baseMatrix, /could not be read/)
})

test('unnamed and duplicate macros get unique names without counting as an edit', () => {
  const events = [{type: 'down', hid: 4, delayMs: 5}, {type: 'up', hid: 4, delayMs: 0}]
  const snapshot = makeFullSnapshot({
    macroBuffer: encodeMacroBuffer(['Hi', 'Hi', ' '].map((name) => ({name, events}))),
    baseMatrix: makeMatrixBlock(0), fn1Matrix: makeMatrixBlock(1),
  })
  const profile = hydrate(snapshot)
  assert.deepEqual(profile.macros.map((macro) => macro.name), ['Hi', 'Hi 2', 'Macro 3'])
  assert.deepEqual(encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks, {})
})

test('macroProblem explains what the keyboard cannot store', () => {
  const problem = (...steps) => macroProblem({name: 'M', loop: 1, cycles: 1, steps})
  assert.equal(problem([0, 'A'], [1, 10], [2, 'A']), undefined)
  assert.match(problem(), /at least one key/)
  assert.match(problem([1, 10], [0, 'A'], [2, 'A']), /not a delay/)
  assert.match(problem([0, 'A']), /Release every/)
  assert.match(problem([0, 'FN'], [2, 'FN']), /cannot be used/)
})

test('the review lists each change once, with the blocks it touches', () => {
  const before = createFallbackProfile(0, defaultGame)
  assert.deepEqual(diffProfiles(before, structuredClone(before)), [])
  const draft = structuredClone(before)
  Object.assign(draft.light, {mode: 1, colorful: false, color: '#ff0000'})
  draft.maps[0].J = 'Esc'
  draft.maps[1].U = 'A'
  draft.paint.Q = '#112233'
  draft.macros[0].cycles++
  draft.sleep = 10
  const sections = diffProfiles(before, draft)
  assert.deepEqual(sections.map((section) => section.title), ['Lighting', 'Keymap', 'Per-key RGB', 'Macros', 'Performance'])
  const rows = sections.flatMap((section) => section.changes)
  assert.equal(countChanges(sections), rows.length)
  assert.deepEqual(rows.find((row) => row.layer === 'Base'), {block: 'baseMatrix', label: 'J', from: 'J', to: 'Esc', layer: 'Base'})
  const sizes = estimateSizes(sections, draft)
  assert.deepEqual([sizes.lighting, sizes.baseMatrix, sizes.fn1Matrix, sizes.gameLeds], [128, 512, 512, 378])
})

test('a sleep time the editor does not list shows the closest shorter one and is kept', () => {
  const snapshot = withLighting({0x18: 5})
  const profile = hydrate(snapshot)
  assert.equal(profile.sleep, 3)
  assert.deepEqual(encodeProfileToHardwareBlocks(profile, snapshot).changedBlocks, {})
})

test('mouse side buttons use the standard HID numbers', () => {
  assert.deepEqual([...encodeKeyAction(parseAction('Back'))], [1, 4, 1, 0])
  assert.deepEqual([...encodeKeyAction(parseAction('Forward'))], [1, 5, 1, 0])
})
