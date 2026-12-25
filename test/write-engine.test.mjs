import {describe, test} from 'node:test'
import assert from 'node:assert/strict'
import {MODEL_TAG, encodeKeyMatrix, encodeRgbTable, decodeRgbTable, hidAction} from '../src/protocol/index.ts'
import {
  BLOCK_KEYS, createWebHidWriteAdapter, executeWriteTransaction, macroFields, refreshBlocks, restoreBackupImage,
  runReversibleTrial, withWriteAdapter, writeCost,
} from '../src/hardware/index.ts'
import {createVirtualKeyboard, factoryLighting, factoryMatrix, macroImage} from './virtual-keyboard.mjs'

const TRANSPORTS = ['wireless', 'bluetooth', 'wired']
const timing = {interChunkMs: 0, interLayerMs: 0, interMacroPageMs: 0, ackTimeoutMs: 1000}
const allow = {allowWrites: true, lightingOffsets: new Set([0x3a, 0x5a]), timing}

async function setup(transport, macros = macroImage(2)) {
  const keyboard = createVirtualKeyboard(transport)
  if (macros) keyboard.memory.macros[0].set(macros)
  await keyboard.device.open()
  const adapter = createWebHidWriteAdapter(keyboard.device, transport, Uint8Array.from(MODEL_TAG))
  const backup = {
    transport, modelTag: MODEL_TAG,
    blocks: {...keyboard.blocks(), ...(macros && {macroBuffer: macros})}, macrosBlank: !macros,
  }
  return {keyboard, adapter, backup, before: structuredClone(keyboard.memory)}
}

function changes(backup) {
  const {blocks} = backup
  const rows = decodeRgbTable(blocks.palette).map((row) => [...row])
  rows[1][0] = [1, 2, 3]
  return {
    macroBuffer: macroImage(130, 'New'), // Three pages
    gameLeds: blocks.gameLeds.with(14, 255),
    fn1Matrix: encodeKeyMatrix(blocks.fn1Matrix, [{slot: 9, action: hidAction(5)}], {layer: 1}),
    baseMatrix: encodeKeyMatrix(blocks.baseMatrix, [{slot: 9, action: hidAction(6)}], {layer: 0}),
    palette: encodeRgbTable(rows, blocks.palette),
    lighting: blocks.lighting.with(0x5a, 2),
  }
}
const order = (list) => list.filter((entry, i) => entry !== list[i - 1])

test('a refused transaction sends nothing', async () => {
  const {keyboard, adapter, backup} = await setup('wireless')
  const next = changes(backup)
  const {lighting} = backup.blocks
  const withBlock = (key, bytes) => ({...backup, blocks: {...backup.blocks, [key]: bytes}})
  const cases = [
    ['WRITE_DISABLED', next, backup, undefined],
    ['WRITE_DISABLED', next, backup, Object.create(allow)],
    ['WRITE_DISABLED', next, backup, {...allow, allowWrites: 'true'}],
    ['ABORTED', next, backup, {...allow, signal: AbortSignal.abort()}],
    ['EMPTY_PLAN', {}, backup, allow],
    ['INVALID_BLOCK', {firmware: new Uint8Array(4)}, backup, allow],
    ['INVALID_BLOCK', {lighting: lighting.with(126, 0)}, backup, allow],
    ['INVALID_BLOCK', {macroBuffer: new Uint8Array(512)}, backup, allow],
    ['UNVERIFIED_LIGHTING_OFFSET', {lighting: lighting.with(0x20, 9)}, backup, allow],
    ['UNVERIFIED_LIGHTING_OFFSET', {lighting: lighting.with(0x5a, 2)}, backup, {...allow, lightingOffsets: undefined}],
    ['UNSUPPORTED_LIGHTING_MODE', {lighting: lighting.with(0x0a, 21)}, backup, allow],
    ['RECOVERY_KEY_VIOLATION', {baseMatrix: factoryMatrix(0).with(59 * 4, 0)}, backup, allow],
    ...[0, 1, 7, 13, 19].map((slot) =>
      ['RECOVERY_KEY_VIOLATION', {fn1Matrix: factoryMatrix(1).with(slot * 4, 0)}, backup, allow]),
    ['MACRO_VERIFY_LIMIT', {macroBuffer: macroImage(300)}, backup, allow],
    ['BACKUP_REQUIRED', next, undefined, allow],
    ['BACKUP_INVALID', next, {...backup, blocks: {}}, allow],
    ['BACKUP_INVALID', next, {...backup, modelTag: [3, 0, 0, 0, 0, 1]}, allow],
    ['BACKUP_INVALID', next, withBlock('palette', backup.blocks.palette.with(0x1fa, 0)), allow],
    ['TRANSPORT_MISMATCH', next, {...backup, transport: 'wired'}, allow],
    ['BACKUP_MISSING_BLOCK', next, withBlock('palette', undefined), allow],
  ]
  for (const [code, blocks, image, policy] of cases) {
    await assert.rejects(executeWriteTransaction(adapter, blocks, image, policy), {code}, code)
  }
  await assert.rejects(executeWriteTransaction({...adapter, modelTag: new Uint8Array(6)}, next, backup, allow),
    {code: 'MODEL_TAG_REQUIRED'})
  await assert.rejects(restoreBackupImage(adapter, backup), {code: 'WRITE_DISABLED'})
  await assert.rejects(runReversibleTrial(adapter, 'lighting', lighting, backup), {code: 'WRITE_DISABLED'})
  assert.deepEqual(keyboard.log, [])
})

// The radio pauses are real, so the tests wait side by side.
describe('write transactions', {concurrency: true}, () => {
for (const transport of TRANSPORTS) {
  test(`${transport}: all six blocks are written in order, verified and stored`, async () => {
    const {keyboard, adapter, backup} = await setup(transport)
    const next = changes(backup)
    const states = []
    const report = await executeWriteTransaction(adapter, next, backup, {...allow, onState: (e) => states.push(e.state)})
    assert.equal(report.ok, true)
    assert.equal(report.state, 'complete')
    assert.deepEqual(report.writtenBlocks, [...BLOCK_KEYS])
    assert.deepEqual(order(keyboard.writes), ['lighting', 'palette', 'matrix', 'gameLeds', 'macros'])
    const {macroBuffer, ...blocks} = next
    assert.deepEqual(keyboard.blocks(), blocks)
    assert.deepEqual(keyboard.memory.macros[0].slice(0, macroBuffer.length), macroBuffer)
    assert.deepEqual(new Set(states), new Set(['planning', 'writing', 'verifying', 'complete']))
    const planned = BLOCK_KEYS.map((key) => writeCost(transport, key, next[key].length).reports)
    assert.deepEqual(report.blockResults.map((r) => r.framesSent), planned)
    assert.equal(keyboard.writes.length, planned.reduce((a, b) => a + b))
  })

  test(`${transport}: a reversible trial puts the original back`, async () => {
    const {keyboard, adapter, backup, before} = await setup(transport)
    const report = await runReversibleTrial(adapter, 'lighting', backup.blocks.lighting.with(0x5a, 2), backup, allow)
    assert.deepEqual([report.ok, report.writeVerified, report.restoredVerified], [true, true, true])
    assert.deepEqual(report.plannedDiffOffsets, [0x5a])
    assert.deepEqual(keyboard.memory, before)
  })

  test(`${transport}: a block that does not stick rolls everything back, newest first`, async () => {
    const {keyboard, adapter, backup, before} = await setup(transport)
    let ignored = 0
    keyboard.onWrite = ({name, index}) => name === 'gameLeds' && !ignored && (transport === 'wired' || index === 26)
      ? (ignored++, 'ignore') : undefined
    const report = await executeWriteTransaction(adapter, changes(backup), backup, allow)
    assert.equal(ignored, 1)
    assert.equal(report.ok, false)
    assert.equal(report.failedBlock, 'gameLeds')
    assert.match(report.error, /1 wrong byte/)
    assert.equal(report.state, 'rolled-back')
    assert.deepEqual([report.rolledBack, report.restoredVerified], [true, true])
    assert.deepEqual(report.restoredBlocks, ['gameLeds', 'fn1Matrix', 'baseMatrix', 'palette', 'lighting'])
    assert.deepEqual(keyboard.memory, before)
  })

  test(`${transport}: one bad read-back is read again, not rolled back`, async () => {
    const {keyboard, adapter, backup} = await setup(transport)
    const {palette} = changes(backup)
    const read = adapter.readBlock
    let spoiled = false
    adapter.readBlock = async (op, signal) => {
      const bytes = await read(op, signal)
      if (spoiled) return bytes
      spoiled = true
      return bytes.with(3, bytes[3] ^ 1)
    }
    const report = await executeWriteTransaction(adapter, {palette}, backup, allow)
    assert.equal(report.ok, true)
    assert.equal(spoiled, true)
    assert.deepEqual(keyboard.memory.palette[0], palette)
  })

  test(`${transport}: a rejected report is retried, then rolled back`, async () => {
    const {keyboard, adapter, backup, before} = await setup(transport)
    let faults = 1
    keyboard.onWrite = ({name}) => name === 'palette' && faults-- > 0 ? 'nak' : undefined
    const {palette, lighting} = changes(backup)
    assert.equal((await executeWriteTransaction(adapter, {palette}, backup, allow)).ok, true)

    keyboard.memory.palette[0].set(backup.blocks.palette)
    faults = transport === 'wired' ? 3 : 9 // Three tries per chunk and per block
    const report = await executeWriteTransaction(adapter, {lighting, palette}, backup, allow)
    assert.equal(report.failedBlock, 'palette')
    assert.equal(report.restoredVerified, true)
    assert.deepEqual(keyboard.memory, before)
  })

  test(`${transport}: cancelling mid-write still restores the keyboard`, async () => {
    const {keyboard, adapter, backup, before} = await setup(transport)
    const controller = new AbortController()
    keyboard.onWrite = ({name}) => {
      if (name === 'matrix') controller.abort()
    }
    const report = await executeWriteTransaction(adapter, changes(backup), backup, {...allow, signal: controller.signal})
    assert.deepEqual([report.ok, report.aborted, report.disconnected], [false, true, false])
    assert.equal(report.restoredVerified, true)
    assert.deepEqual(keyboard.memory, before)
  })

  test(`${transport}: after an unplug the backup can be restored`, async () => {
    const {keyboard, adapter, backup, before} = await setup(transport)
    keyboard.onWrite = ({name}) => name === 'matrix' ? 'unplug' : undefined
    const report = await executeWriteTransaction(adapter, changes(backup), backup, allow)
    assert.deepEqual([report.ok, report.disconnected, report.state], [false, true, 'failed'])
    assert.match(report.recoveryInstructions.join(' '), /Color palette, Lighting.*Restore Backup.*FN\+Esc/)
    assert.notDeepEqual(keyboard.memory, before)

    keyboard.onWrite = undefined
    await keyboard.device.open()
    const restored = await restoreBackupImage(adapter, backup, allow)
    assert.deepEqual([restored.ok, restored.restoredVerified], [true, true])
    assert.deepEqual(restored.recoveryInstructions, [])
    assert.deepEqual(keyboard.memory, before)
  })
}
})

test('an unplug during rollback names what is left to restore', async () => {
  const {keyboard, adapter, backup} = await setup('wired')
  let writes = 0
  keyboard.onWrite = ({name}) => {
    writes++
    if (name === 'palette') return writes > 2 ? 'unplug' : 'ignore'
  }
  const {lighting, palette} = changes(backup)
  const report = await executeWriteTransaction(adapter, {lighting, palette}, backup, allow)
  assert.deepEqual([report.state, report.rolledBack], ['failed', false])
  assert.ok(report.recoveryInstructions.length)
})

test('the first macros can be written over blank memory', async () => {
  const {keyboard, adapter, backup} = await setup('wired', null)
  const image = macroImage(2)
  assert.deepEqual(macroFields(keyboard.memory.macros[0]), {macrosBlank: true})
  await assert.rejects(executeWriteTransaction(adapter, {macroBuffer: image}, {...backup, macrosBlank: false}, allow),
    {code: 'BACKUP_MISSING_BLOCK'})
  const report = await executeWriteTransaction(adapter, {macroBuffer: image}, backup, allow)
  assert.equal(report.ok, true)
  assert.deepEqual(macroFields(keyboard.memory.macros[0]).macroBuffer, image)
})

test('a full 4096 byte macro image fits over USB-C', async () => {
  const {keyboard, adapter, backup} = await setup('wired')
  const {encodeMacroBuffer} = await import('../src/protocol/index.ts')
  const {tap} = await import('./virtual-keyboard.mjs')
  const taps = (n) => Array.from({length: n}, () => tap(4)).flat()
  const image = encodeMacroBuffer([{name: 'A', events: taps(500)}, {name: 'BC', events: taps(10)}])
  assert.equal(image.length, 4096)
  assert.equal((await executeWriteTransaction(adapter, {macroBuffer: image}, backup, allow)).ok, true)
  assert.deepEqual(keyboard.memory.macros[0], image)
})

test('the keymap layers are written with a pause between them', async () => {
  const {adapter, backup} = await setup('wired')
  const {baseMatrix, fn1Matrix} = changes(backup)
  const at = {}
  await executeWriteTransaction(adapter, {baseMatrix, fn1Matrix}, backup, {
    ...allow, timing: {...timing, interLayerMs: 120},
    onState: ({state, block}) => { at[`${state} ${block}`] ??= performance.now() },
  })
  assert.ok(at['writing fn1Matrix'] - at['verifying baseMatrix'] >= 110)
})

test('refreshBlocks picks up changes made on the keyboard and refuses unstable reads', async () => {
  const {keyboard, adapter, backup} = await setup('wired')
  keyboard.memory.lighting[0].set(factoryLighting({0x3a: 1}))
  const fresh = await refreshBlocks(adapter, backup, ['lighting', 'macroBuffer'])
  assert.equal(fresh.lighting[0x3a], 1)
  assert.deepEqual(fresh.macroBuffer, backup.blocks.macroBuffer)
  assert.deepEqual(Object.keys(fresh), ['lighting', 'macroBuffer'])

  keyboard.onReply = () => void (keyboard.memory.lighting[0][0x3a] ^= 2)
  await assert.rejects(refreshBlocks(adapter, backup, ['lighting']), {code: 'UNSTABLE_READ'})
  keyboard.onReply = undefined
  await assert.rejects(refreshBlocks(adapter, {...backup, blocks: {}}, ['palette']), {code: 'BACKUP_MISSING_BLOCK'})
  await assert.rejects(refreshBlocks(adapter, {...backup, blocks: {}, macrosBlank: true}, ['macroBuffer']), {code: 'UNSTABLE_READ'})
  assert.deepEqual(keyboard.writes, [])
})

test('withWriteAdapter identifies the keyboard first and always closes it', async () => {
  const keyboard = createVirtualKeyboard('wired')
  await assert.rejects(withWriteAdapter(keyboard.device, 'bluetooth', {}, async () => {}), /Select the MK75 over BT 5.0/)
  assert.deepEqual(keyboard.log, [])
  await assert.rejects(withWriteAdapter(keyboard.device, 'wired', {}, async () => {
    throw Error('stop')
  }), /stop/)
  assert.equal(keyboard.device.opened, false)
  keyboard.memory.identity[0][5] = 1
  let ran = false
  await assert.rejects(withWriteAdapter(keyboard.device, 'wired', {}, async () => { ran = true }))
  assert.equal(ran, false)
})
