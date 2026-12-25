import test from 'node:test'
import assert from 'node:assert/strict'
import * as p from '../src/protocol/index.ts'

const {wireless, bluetooth, wired} = p.TRANSPORTS
const allow = {allowWrites: true}
const op = (target, command, length, selector = 0, direction = 'read') =>
  ({target, command, direction, selector, length, modelTag: p.MODEL_TAG})
const write = (target, command, length, selector) => op(target, command, length, selector, 'write')

function matrix(keys = p.BASE_KEYS) {
  const bytes = new Uint8Array(512)
  for (const {slot, bytes: action} of keys) bytes.set(action, 4 * slot)
  bytes.set([0, 0, 0x5a, 0xa5], 508)
  return bytes
}

function lighting() {
  const bytes = Uint8Array.from({length: 128}, (_, i) => (i * 71 + 103) % 256)
  bytes[3] = 1
  bytes.set([0, 11, 32], 9)
  bytes[24] = 4
  bytes.set([4, 0x27], 0x3c)
  bytes.set([0x5a, 0xa5], 126)
  return bytes
}

test('LedOpt indexes and mask are distinct from protocol IDs', () => {
  assert.equal(p.LED_MASK, 0x22020)
  assert.deepEqual(p.LED_OPTIONS.filter(m => m.masked).map(m => m.option), [6, 14, 18])
  assert.deepEqual(p.LED_OPTIONS.map(m => m.col0), [...Array.from({length: 18}, (_, i) => i + 1), 21, 0])
  assert.equal(p.LED_OPTIONS[11].col1, 17)
  assert.equal(p.LED_OPTIONS[0].hasSpeed, false)
  assert.deepEqual(p.LED_OPTIONS.filter(m => !m.hasSpeed).map(m => m.option), [1, 19, 20])
  assert.deepEqual(p.LED_OPTIONS.filter(m => !m.hasColor).map(m => m.option), [3, 15, 16, 17, 19, 20])
})

test('Every mode decodes, and only the edits it supports are encoded', () => {
  for (const [i, {col0, masked, hasSpeed, hasColor}] of p.LED_OPTIONS.entries()) {
    const base = lighting()
    assert.equal(p.decodeLightingBlock(base.with(10, col0)).activeMode, col0)
    const setActive = () => p.encodeLightingBlock(base, {activeMode: col0})
    const edit = change => () => p.encodeLightingBlock(base, {modes: {[i]: change}})
    if (masked || col0 === 21) assert.throws(setActive, /Unsupported active mode/)
    else assert.deepEqual(setActive(), base.with(10, col0))
    if (masked || i >= 18) {
      assert.throws(edit({lightHW: 1}))
      continue
    }
    const at = 0x3a + i * 2
    assert.deepEqual(edit({lightHW: 3})(), base.with(at, 3))
    if (hasSpeed) assert.deepEqual(edit({speedHW: 2})(), base.with(at + 1, 0x20 | base[at + 1] & 15))
    else assert.throws(edit({speedHW: 2}), /no speed/)
    if (hasColor) assert.deepEqual(edit({colorful: true})(), base.with(at + 1, base[at + 1] & 0xf0 | 7))
    else assert.throws(edit({colorful: true}))
  }
  for (const bad of [22, 255, -1, 1.5, NaN]) assert.throws(() => p.encodeLightingBlock(lighting(), {activeMode: bad}))
})

test('FillCfg_Default decodes all 19 pairs, edits a copy, and clamps hardware steps', () => {
  const source = lighting()
  const original = source.slice()
  const decoded = p.decodeLightingBlock(source)
  assert.deepEqual([decoded.debounce, decoded.activeMode, decoded.startGp, decoded.sleep], [1, 11, 32, 4])
  assert.equal(decoded.modes.length, 19)
  assert.deepEqual(decoded.modes[1], {lightHW: 4, speedHW: 2, colorful: true, colorNibble: 7})
  assert.equal(decoded.modes[18].speedHW, source[0x5f] >> 4)
  assert.deepEqual(p.encodeLightingBlock(source, {}), source)
  const out = p.encodeLightingBlock(source, {debounce: 9, activeMode: 12, startGp: 32, tapMs: 300, sleep: -1,
    modes: {1: {lightHW: -10, speedHW: 99, colorful: true}, 3: {colorful: false}}})
  const expected = original.slice()
  expected[3] = 4
  expected[10] = 12
  expected[0x16] = 255
  expected[0x18] = 0
  expected.set([0, 0x47], 0x3c)
  expected[0x41] &= 0xf0
  assert.deepEqual(out, expected)
  assert.deepEqual(source, original)
})

test('RMW preserves every unrelated byte and the other nibble on arbitrary baselines', () => {
  for (let seed = 0; seed < 256; seed++) {
    const bytes = lighting()
    bytes[0x3d] = seed
    bytes.fill(seed, 0x74, 0x7e)
    const out = p.encodeLightingBlock(bytes, {modes: {1: {speedHW: 3}}})
    bytes[0x3d] = 0x30 | (seed & 15)
    assert.deepEqual(out, bytes)
  }
})

test('Lighting rejects unresolved offsets, masked effects, mode 21 and malformed values', () => {
  for (const patch of [{offset: 0x75}, {activeMode: 21}, {activeMode: 6}, {modes: {18: {lightHW: 4}}},
    {modes: {1: {colorful: 1}}}, {modes: {0: {speedHW: 2}}}, {sleep: NaN}, {debounce: '3'}, {startGp: 33},
    {offFlag: 256}, {offFlag: -1}, {gameBrightness: NaN}]) {
    assert.throws(() => p.encodeLightingBlock(lighting(), patch))
  }
  assert.throws(() => p.encodeLightingBlock(undefined, {}))
  assert.throws(() => p.decodeLightingBlock(lighting().with(3, 5)))
})

test('Live MK75 Off flag (0x38) and Game brightness (0x75) decode and encode via RMW', () => {
  const base = lighting()
  base[0x09] = 0
  base[0x0a] = 0
  base[0x38] = 0x80
  base[0x75] = 0x04

  const decOff = p.decodeLightingBlock(base)
  assert.equal(decOff.isHardwareOff, true)
  assert.equal(decOff.offFlag, 0x80)
  assert.equal(decOff.gameBrightness, 4)

  const woke = p.encodeLightingBlock(base, {activeMode: 1, offFlag: 0x00})
  assert.equal(woke[0x0a], 1)
  assert.equal(woke[0x38], 0x00)
  assert.equal(woke[0x75], 0x04)

  const game = p.encodeLightingBlock(woke, {gameBrightness: 3})
  assert.equal(game[0x75], 3)
  assert.equal(game[0x38], 0x00)
  assert.equal(p.encodeLightingBlock(woke, {gameBrightness: 9})[0x75], 4)
  assert.equal(p.encodeLightingBlock(woke, {gameBrightness: -2})[0x75], 0)
})

const colors = Array.from({length: 126}, (_, i) => [i, i + 1, 255 - i])
const palette = Array.from({length: 20}, (_, i) =>
  Array.from({length: 7}, (_, j) => [i, j, 255 - i * 7 - j]))

test('RGB palette uses 420 bytes followed by padding and the adjudicated 0x1FA trailer', () => {
  const bytes = p.encodeRgbTable(palette)
  assert.equal(bytes.length, 512)
  assert.deepEqual([...bytes.slice(0, 420)], palette.flat(2))
  assert.ok(bytes.slice(420, 506).every(v => !v))
  assert.deepEqual([...bytes.slice(506)], [0x5a, 0xa5, 0, 0, 0, 0])
  assert.deepEqual(p.decodeRgbTable(bytes), palette)
  bytes[441] = 0xab
  assert.deepEqual(p.encodeRgbTable(p.decodeRgbTable(bytes), bytes), bytes)
  const bad = [...palette]
  bad[21] = palette[0]
  assert.throws(() => p.encodeRgbTable(bad))
  assert.throws(() => p.encodeRgbTable(palette.with(1, [])))
})

test('RMW and decoding reject wrong sizes and each corrupted trailer byte', () => {
  for (const [block, start, decode, edit] of [
    [lighting(), 126, p.decodeLightingBlock, b => p.encodeLightingBlock(b, {})],
    [matrix(), 508, p.decodeKeyMatrix, b => p.encodeKeyMatrix(b, [])],
    [p.encodeRgbTable(palette), 506, p.decodeRgbTable, b => p.encodeRgbTable(palette, b)],
  ]) {
    for (const check of [decode, edit]) {
      assert.throws(() => check(block.slice(1)))
      assert.throws(() => check(new Uint8Array(block.length + 1)))
      for (let i = start; i < block.length; i++) assert.throws(() => check(block.with(i, block[i] ^ 1)), /trailer/)
    }
  }
})

test('378-byte game data is planar', () => {
  const game = p.encodeGameLeds(colors)
  assert.deepEqual([...game], [0, 1, 2].flatMap(c => colors.map(rgb => rgb[c])))
  assert.deepEqual(p.decodeGameLeds(game), colors)
  assert.throws(() => p.decodeGameLeds(game.slice(1)))
  assert.throws(() => p.encodeGameLeds(colors.slice(1)))
  assert.throws(() => p.encodeGameLeds(colors.with(1, [0, 0, 256])))
})

test('Every HID usage has one browser code, including right modifiers and keypad', () => {
  const codes = Object.entries(p.HID_TO_CODE)
  assert.equal(codes.length, new Set(Object.values(p.HID_TO_CODE)).size)
  for (const [hid, code] of codes) assert.equal(p.CODE_TO_HID[code], Number(hid))
  const {KeyA, Escape, NumpadEnter, ControlRight, F13, IntlHash} = p.CODE_TO_HID
  assert.deepEqual([KeyA, Escape, NumpadEnter, ControlRight, F13, IntlHash], [4, 0x29, 0x58, 0xe4, 0x68, 0x32])
})

test('All 82 base and 39 FN1 defaults round-trip, including observed wired 83 slots', () => {
  for (const [entries, count] of [[p.BASE_KEYS, 82], [p.FN1_DEFAULTS, 39]]) {
    assert.equal(entries.length, count)
    assert.equal(new Set(entries.map(k => k.slot)).size, count)
    const actions = p.decodeKeyMatrix(matrix(entries))
    for (const {slot, bytes} of entries) assert.deepEqual([...p.encodeKeyAction(actions[slot])], bytes)
  }
  for (const [entries, vectors] of [
    [p.BASE_KEYS, [[0, [0, 0, 0, 0x29]], [59, [13, 0, 0, 0]], [90, [7, 0, 0, 0x14]]]],
    [p.FN1_DEFAULTS, [[0, [7, 0, 0, 4]], [83, [8, 4, 2, 0]], [89, [8, 3, 2, 0]]]],
  ]) {
    for (const [slot, expected] of vectors) assert.deepEqual(entries.find(k => k.slot === slot).bytes, expected)
  }
})

const macroTrigger = {type: 'macro', loopMode: 1, repeatCount: 12, macroIdx0: 2}
test('Actions match wire order, modifier masks, fire intervals and verified loop modes', () => {
  assert.deepEqual(p.LOOP_MODE, {count: 1, untilAnyKey: 2, untilRelease: 4})
  for (const [action, wire] of [
    [p.hidAction(), [0, 0, 0, 0]],
    [p.hidAction(0xe5), [0, 32, 0, 0]],
    [p.hidAction(4, 9, 3), [0, 3, 9, 4]],
    [{type: 'consumer', usage: 0x0183}, [2, 0, 1, 0x83]],
    [{type: 'fn', layer: 2}, [13, 1, 0, 0]],
    [{type: 'mouse', buttonOrAxis: 2, repeatCount: 7, intervalMs: 5}, [1, 2, 7, 5]],
    [{type: 'mouse', buttonOrAxis: 8, repeatCount: 0, intervalMs: 0}, [1, 8, 0, 0]],
    [macroTrigger, [3, 1, 12, 2]],
    [{...macroTrigger, loopMode: 2, repeatCount: 1}, [3, 2, 1, 2]],
    [{...macroTrigger, loopMode: 4, repeatCount: 1}, [3, 4, 1, 2]],
  ]) {
    assert.deepEqual([...p.encodeKeyAction(action)], wire)
    assert.deepEqual(p.decodeKeyAction(Uint8Array.from(wire)), action)
  }
})

test('Unknown actions stay opaque and invalid values cannot wrap', () => {
  for (const bytes of [[3, 3, 1, 1], [2, 1, 1, 1], [7, 1, 0, 4], [255, 0, 0, 0]]) {
    const decoded = p.decodeKeyAction(Uint8Array.from(bytes))
    assert.equal(decoded.type, 'unknown')
    assert.throws(() => p.encodeKeyAction(decoded))
  }
  for (const action of [{...macroTrigger, loopMode: 3}, {...macroTrigger, macroIdx0: 100},
    {...macroTrigger, loopMode: 2}, {type: 'consumer', usage: 65536}, {type: 'fn', layer: 0},
    {type: 'mouse', buttonOrAxis: 1, repeatCount: 5, intervalMs: 4}, {...p.hidAction(), modMask: -1}]) {
    assert.throws(() => p.encodeKeyAction(action))
  }
})

test('Matrix edits preserve gaps, opaque actions, padding, trailer and baseline across four layers', () => {
  for (const layer of [0, 1, 2, 3]) {
    const source = matrix(layer === 0 ? p.BASE_KEYS : layer === 1 ? p.FN1_DEFAULTS : [])
    source.fill(0xcc, 24, 28)
    source.fill(0xff, 4 * 32, 4 * 33)
    source.fill(0xcd, 384, 508)
    const original = source.slice()
    const edit = {slot: 9, action: p.hidAction(5)}
    const result = p.encodeKeyMatrix(source, [edit], {layer})
    assert.deepEqual(source, original)
    original.set([0, 0, 0, 5], 36)
    assert.deepEqual(result, original)
    for (const slot of [6, 32, 90, 96, 126, 127, -1]) {
      assert.throws(() => p.encodeKeyMatrix(source, [{...edit, slot}], {layer}))
    }
    assert.throws(() => p.encodeKeyMatrix(source, [edit, edit], {layer}))
  }
  assert.throws(() => p.encodeKeyMatrix(matrix(), [], {layer: 4}))
})

test('T07 protects all recovery chords and rejects an ambiguous source even on unrelated edits', () => {
  const base = matrix()
  const fn1 = matrix(p.FN1_DEFAULTS)
  p.validateLayerRecovery(base, 0)
  p.validateLayerRecovery(fn1, 1)
  for (const [layer, source, slots] of [[0, base, [59]], [1, fn1, [0, 1, 7, 13, 19]]]) {
    for (const slot of slots) {
      for (const action of [p.hidAction(), p.hidAction(4)]) {
        assert.throws(() => p.encodeKeyMatrix(source, [{slot, action}], {layer}), /essential|protected/)
      }
      const broken = source.with(slot * 4, 0)
      assert.throws(() => p.encodeKeyMatrix(broken, [{slot: 9, action: p.hidAction()}], {layer}))
      assert.throws(() => p.validateLayerRecovery(broken, layer))
    }
  }
  for (const slot of [8, 14, 20, 11]) {
    assert.throws(() => p.encodeKeyMatrix(fn1, [{slot, action: p.hidAction()}], {layer: 1}))
  }
  assert.throws(() => p.encodeKeyMatrix(base, [{slot: 9, action: {type: 'system', opcode: 4}}]))
})

test('Matrix macro references require a resolved index', () => {
  const edits = [{slot: 9, action: macroTrigger}]
  assert.throws(() => p.encodeKeyMatrix(matrix(), edits))
  assert.throws(() => p.encodeKeyMatrix(matrix(), edits, {macroCount: 2}))
  const bytes = p.encodeKeyMatrix(matrix(), edits, {macroCount: 3})
  assert.deepEqual(p.decodeKeyMatrix(bytes)[9], macroTrigger)
})

function macro(name = 'A', pairs = 1, delayMs = 25, hid = 4) {
  const events = Array.from({length: pairs}, () =>
    [{type: 'down', hid, delayMs}, {type: 'up', hid, delayMs: 0}]).flat()
  return {name, events}
}

test('Macro directory and packed delay match the independently derived VK 41 example', () => {
  const image = p.encodeMacroBuffer([macro()])
  assert.deepEqual([...image], [4, 0, 11, 0, 2, 65, 0, 0, 0, 25, 4, 0x80, 0, 0, 4])
  assert.deepEqual(p.decodeMacroBuffer(image), [macro()])
  const macros = [macro('🧪键', 1, 0x1234, 0xe1), macro('B')]
  const two = p.encodeMacroBuffer(macros)
  assert.deepEqual([...two.slice(0, 8)], [8, 0, 15, 0, 23, 0, 11, 0])
  assert.deepEqual([...two.slice(15, 23)], [0x10, 0x12, 0x34, 0xe1, 0x90, 0, 0, 0xe1])
  const offset = new Uint8Array(two.length + 3)
  offset.set(two, 3)
  assert.deepEqual(p.decodeMacroBuffer(offset.subarray(3)), macros)
})

test('Macro count, UTF-16, event and duration ceilings are inclusive', () => {
  const hundred = Array.from({length: 100}, (_, i) => macro(String(i)))
  assert.deepEqual(p.decodeMacroBuffer(p.encodeMacroBuffer(hundred)), hundred)
  assert.throws(() => p.encodeMacroBuffer([...hundred, macro()]), /100/)
  assert.throws(() => p.encodeMacroBuffer([]))
  assert.deepEqual(p.decodeMacroBuffer(new Uint8Array(512)), [])
  assert.throws(() => p.splitMacroPages(new Uint8Array(512)))
  for (const name of ['', '🧪'.repeat(16), '\ud800', 'A\x00B']) assert.throws(() => p.encodeMacroBuffer([macro(name)]))
  const max = macro('🧪'.repeat(15), 500, 120)
  assert.deepEqual(p.decodeMacroBuffer(p.encodeMacroBuffer([max])), [max])
  assert.throws(() => p.encodeMacroBuffer([macro('X', 501)]), /1000/)
  for (const delay of [-1, NaN, 1.5, 60_001, 0x100000]) assert.throws(() => p.encodeMacroBuffer([macro('X', 1, delay)]))
})

test('Macro preflight includes directory, final name and release at 4096 and 4097 bytes', () => {
  const exact = [macro('A', 500), macro('BC', 10)]
  const image = p.encodeMacroBuffer(exact)
  assert.equal(image.length, 4096)
  const pages = p.splitMacroPages(image)
  assert.deepEqual(pages.map(page => page.length), Array(8).fill(512))
  assert.deepEqual(Uint8Array.from(pages.flatMap(page => [...page])), image)
  assert.deepEqual(p.decodeMacroBuffer(image), exact)
  // 3 directory entries, 3 length bytes, 10 name bytes, 509 down/up pairs.
  assert.throws(() => p.encodeMacroBuffer([macro('A', 500), macro('BC', 8), macro('DE')]), /4096/)
  assert.throws(() => p.decodeMacroBuffer(new Uint8Array(4097)), /4096/)
})

test('Macro validation rejects malformed key sequences and unsupported event classes', () => {
  const [down, up] = macro().events
  for (const events of [[], [down], [up], [down, down, up], [down, up, up], [{...down, hid: 0xff}, up],
    [{...down, type: 'delay'}, up]]) assert.throws(() => p.encodeMacroBuffer([{name: 'X', events}]))
  const image = p.encodeMacroBuffer([macro()])
  for (const [i, v] of [[7, 0x20], [7, 0x10], [7, 0x80], [7, 1], [11, 0], [14, 5]]) {
    assert.throws(() => p.decodeMacroBuffer(image.with(i, v)))
  }
})

test('Malformed directories, overlaps, bad name lengths, truncated or extra event bytes fail', () => {
  const image = p.encodeMacroBuffer([macro(), macro('B')])
  for (const [i, v] of [[0, 7], [1, 2], [2, 10], [4, 18], [4, 20], [6, 12], [8, 1], [8, 12]]) {
    assert.throws(() => p.decodeMacroBuffer(image.with(i, v)))
  }
  for (let end = 0; end < image.length; end++) assert.throws(() => p.decodeMacroBuffer(image.slice(0, end)))
  assert.throws(() => p.decodeMacroBuffer(Uint8Array.from([...image, 0])))
})

test('Transport descriptors bind collection, type, ID, full report length and radio timeouts', () => {
  assert.deepEqual([wireless.vid, wireless.pid, bluetooth.pid, wireless.usagePage, wireless.usage,
    wireless.reportId, wireless.reportLength, wireless.writeTimeoutMs, wireless.readTimeoutMs],
  [0x3554, 0xfa09, 0xfa07, 0xff02, 2, 0x13, 20, 7000, 5000])
  assert.deepEqual([wired.vid, wired.pid, wired.usagePage, wired.usage, wired.reportId, wired.reportLength],
    [0x258a, 0x010c, 0xff00, 1, 6, 520])
  for (const target of [wireless, bluetooth, wired]) {
    const read = op(target, target === wired ? 0x84 : 0x44, 128)
    assert.equal(p.validateCommand(read), 'lighting')
    for (const key of ['transport', 'vid', 'pid', 'usagePage', 'usage', 'reportType', 'reportId', 'reportLength']) {
      assert.throws(() => p.validateCommand({...read, target: {...target, [key]: 'invalid'}}))
    }
    for (const modelTag of [undefined, [], [3, 0, 0, 0, 0, 0], [...p.MODEL_TAG, 0]]) {
      assert.throws(() => p.validateCommand({...read, modelTag}), /tag/)
    }
    assert.throws(() => p.validateCommand({...read, selector: 1}))
    assert.throws(() => p.validateCommand({...read, length: 127}))
  }
})

test('Command collisions are resolved by transport and direction, including ambiguous radio 0A', () => {
  for (const target of [wireless, bluetooth]) {
    assert.equal(p.validateCommand(op(target, 5, 6)), 'identity')
    assert.throws(() => p.validateCommand(write(target, 0x0a, 1), allow))
    assert.throws(() => p.validateCommand(op(target, 0x88, 378), allow))
    assert.throws(() => p.validateCommand(op(target, 0x4a, 1)))
    assert.equal(p.validateCommand(op(target, 0x4a, 2)), 'power')
  }
  assert.throws(() => p.validateCommand(op(wired, 0x88, 378)))
  assert.throws(() => p.validateCommand(write(wired, 0x88, 378), allow))
  for (const [command, length, feature] of [[5, 15, 'macro'], [6, 378, 'game'], [10, 512, 'palette']]) {
    assert.equal(p.validateCommand(write(wired, command, length), allow), feature)
    assert.throws(() => p.validateCommand(op(wired, command, length)))
  }
})

test('All 256 opcode values fail closed outside the exact per-transport allowlist', () => {
  const radio = [5, 0x41, 0x42, 0x43, 0x44, 0x49, 0x4a]
  const radioWrites = [1, 2, 3, 4, 9]
  for (const [target, reads, writes] of [
    [wireless, [7, ...radio], radioWrites], [bluetooth, radio, radioWrites],
    [wired, [0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x8a], [3, 4, 5, 6, 10]],
  ]) {
    for (let command = 0; command < 256; command++) {
      if (!reads.includes(command)) assert.throws(() => p.validateCommand(op(target, command, 1), allow), /not allowed/)
      if (!writes.includes(command)) assert.throws(() => p.validateCommand(write(target, command, 1), allow), /not allowed/)
      assert.throws(() => p.validateCommand(write(target, command, 1)), /direction/)
    }
    for (let selector = 0; selector <= 255; selector++) {
      assert.throws(() => p.validateCommand(write(target, target === wired ? 0x11 : 6, 1, selector), allow), /not allowed/)
    }
    for (const allowWrites of [false, 'true', 1, null]) {
      assert.throws(() => p.validateCommand(write(target, 4, 128), {allowWrites}))
    }
    assert.throws(() => p.validateCommand(write(target, 4, 128), Object.create(allow)), /direction/)
  }
})

test('Radio queries distinguish Bluetooth, model tag replies and matrix selectors', () => {
  assert.equal(p.buildWirelessQuery(op(wireless, 7, 1))[19], 0x1b)
  assert.throws(() => p.buildWirelessQuery(op(bluetooth, 7, 1)))
  assert.throws(() => p.buildWirelessQuery(op(wired, 0x84, 128)))
  const request = p.buildWirelessQuery(op(wireless, 0x41, 512, 1))
  assert.deepEqual([...request], [0x13, 0x41, 1, 0, 0x10, ...Array(14).fill(0), 0x65])
  for (const target of [wireless, bluetooth]) {
    const read = {...op(target, 5, 10), modelTag: undefined}
    const identity = Uint8Array.of(3, 0, 0, 0, 0, 0xc6, 0, 0, 16, 0)
    const frames = p.buildWirelessChunks(read, identity)
    assert.deepEqual(p.reassembleWirelessChunks(read, frames), identity)
    assert.throws(() => p.buildWirelessChunks(read, identity.with(5, 0)))
    assert.throws(() => p.buildWirelessQuery(op(target, 0x41, 512, 4)))
  }
})

test('Radio chunks include the ID in sum8, pack layer and length, and reassemble by index', () => {
  for (const target of [wireless, bluetooth]) {
    const operation = write(target, 1, 512, 1)
    const data = matrix(p.FN1_DEFAULTS)
    assert.throws(() => p.buildWirelessChunks(operation, data))
    const frames = p.buildWirelessChunks(operation, data, allow)
    assert.equal(frames.length, 37)
    assert.deepEqual([...frames[0].slice(0, 5)], [0x13, 1, 37, 0, 0x1e])
    assert.deepEqual([...frames[36].slice(0, 5)], [0x13, 1, 37, 36, 0x18])
    for (const frame of frames) assert.equal(frame[19], [...frame.slice(0, 19)].reduce((a, b) => a + b) % 256)
    assert.deepEqual(p.reassembleWirelessChunks(operation, frames.reverse(), allow), data)
    assert.throws(() => p.reassembleWirelessChunks(operation, frames))
  }
})

test('Radio rejects gaps, duplicate indexes, corruption, invalid count bits, selectors and padding', () => {
  const read = op(bluetooth, 0x44, 128)
  const frames = p.buildWirelessChunks(read, lighting())
  assert.equal(frames.length, 10)
  assert.equal(frames[9][4], 2)
  assert.deepEqual(p.reassembleWirelessChunks(read, frames), lighting())
  const parse = parts => p.reassembleWirelessChunks(read, parts)
  assert.throws(() => parse(frames.slice(1)))
  assert.throws(() => parse(frames.with(0, frames[1])))
  for (let i = 0; i < 20; i++) assert.throws(() => parse(frames.with(0, frames[0].with(i, frames[0][i] ^ 1))))
  for (const [i, v] of [[0, 6], [1, 10], [2, 0x8a], [3, 10], [4, 0x12], [4, 15]]) {
    const bad = frames[9].with(i, v)
    bad[19] = p.sum8(bad.subarray(0, 19))
    assert.throws(() => parse(frames.with(9, bad)))
  }
  // Leftover bytes after the data are the keyboard's own. In a frame to be sent they are an error.
  const stale = frames[9].with(8, 1)
  stale[19] = p.sum8(stale.subarray(0, 19))
  assert.deepEqual(parse(frames.with(9, stale)), lighting())
  assert.throws(() => p.reassembleWirelessChunks({...write(bluetooth, 4, 128), modelTag: p.MODEL_TAG}, frames.map((f, i) => {
    const sent = (i === 9 ? stale : f).with(1, 4)
    sent[19] = p.sum8(sent.subarray(0, 19))
    return sent
  }), allow), /padding/)
})

test('Wired read pages have exact zero-filled headers and command-specific selectors', () => {
  const query = op(wired, 0x84, 128)
  const [request] = p.buildWiredPages(query)
  assert.equal(request.length, 520)
  assert.deepEqual([...request.slice(0, 8)], [6, 0x84, 0, 0, 1, 0, 128, 0])
  assert.ok(request.slice(8).every(b => !b))
  assert.throws(() => p.reassembleWiredPages(query, [request]), /trailer/)
  assert.deepEqual(p.reassembleWiredPages(query, p.buildWiredPages(query, lighting())), lighting())
  assert.throws(() => p.buildWiredPages(op(wired, 0x82, 6)))
  assert.throws(() => p.buildWiredPages(op(wired, 0x87, 2)))
  assert.throws(() => p.buildWiredPages(op(wireless, 0x44, 128)))
  for (const [command, selector, payload] of [[0x82, 1, p.MODEL_TAG], [0x87, 2, [100, 16]]]) {
    const data = Uint8Array.from(payload)
    const read = op(wired, command, data.length, selector)
    assert.deepEqual(p.reassembleWiredPages(read, p.buildWiredPages(read, data)), data)
  }
})

test('A 513-byte macro uses independent wireless blocks and two full-size wired reports', () => {
  const data = p.encodeMacroBuffer([macro('AB', 63)])
  const pages = p.splitMacroPages(data)
  assert.deepEqual(pages.map(page => page.length), [512, 1])
  const policy = {...allow, macroImage: data}
  const chunks = pages.map((page, i) => p.buildWirelessChunks(write(wireless, 3, page.length, i), page, policy))
  assert.throws(() => p.buildWirelessChunks(write(wireless, 3, 1, 1), pages[1], allow))
  assert.throws(() => p.buildWirelessChunks(write(wireless, 3, 1, 1), pages[1].with(0, 0), policy), /page/)
  assert.deepEqual(chunks.map((block, i) =>
    p.reassembleWirelessChunks(write(wireless, 3, pages[i].length, i), block, policy)), pages)
  assert.deepEqual(chunks.map(block => block.length), [37, 1])
  assert.deepEqual([...chunks[1][0].slice(0, 5)], [0x13, 3, 1, 0, 0x11])
  assert.throws(() => p.validateCommand(write(wireless, 3, 1, 8), allow))
  assert.throws(() => p.validateCommand(op(wireless, 0x43, 1779)))
  assert.throws(() => p.validateCommand(op(wireless, 0x43, 512, 1)))
  const operation = write(wired, 5, data.length)
  assert.throws(() => p.buildWiredPages(operation, data))
  assert.throws(() => p.buildWiredPages(operation, undefined, allow))
  const reports = p.buildWiredPages(operation, data, allow)
  assert.deepEqual([...reports[0].slice(0, 8)], [6, 5, 0, 0, 2, 0, 0, 2])
  assert.deepEqual([...reports[1].slice(0, 8)], [6, 5, 0, 0, 2, 1, 1, 0])
  assert.equal(reports[0][519], data[511])
  const parse = frames => p.reassembleWiredPages(operation, frames, allow)
  assert.deepEqual(parse(reports.toReversed()), data)
  assert.throws(() => parse(reports.slice(0, 1)))
  assert.throws(() => parse([reports[0], reports[0]]))
  assert.throws(() => parse([reports[0], reports[1].slice(1)]))
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 519]) {
    assert.throws(() => parse([reports[0], reports[1].with(i, reports[1][i] ^ 1)]))
  }
})

test('Raw offline write frames still enforce essential chords, mode exclusion and macro limits', () => {
  const broken = matrix().with(59 * 4, 0)
  const badMode = lighting().with(10, 21)
  for (const [target, build] of [[wireless, p.buildWirelessChunks], [bluetooth, p.buildWirelessChunks],
    [wired, p.buildWiredPages]]) {
    const key = write(target, target === wired ? 3 : 1, 512)
    assert.throws(() => build(key, broken, allow), /essential/)
    assert.throws(() => build(key, matrix(), Object.create(allow)), /direction/)
    assert.throws(() => build(write(target, 4, 128), badMode, allow), /mode/)
    const image = write(target, target === wired ? 5 : 3, 512)
    assert.throws(() => build(image, new Uint8Array(512), allow), /Empty/)
    assert.throws(() => build(image, new Uint8Array(512).fill(255), allow))
  }
})

test('Offline block shapes round-trip on each transport with independent read and write commands', () => {
  for (const target of [wireless, bluetooth, wired]) {
    const cable = target === wired
    const build = cable ? p.buildWiredPages : p.buildWirelessChunks
    const parse = cable ? p.reassembleWiredPages : p.reassembleWirelessChunks
    for (const [radioRead, radioWrite, wiredRead, wiredWrite, bytes] of [
      [0x41, 1, 0x83, 3, matrix()], [0x42, 2, 0x86, 6, p.encodeGameLeds(colors)],
      [0x43, 3, 0x85, 5, p.encodeMacroBuffer([macro()])], [0x44, 4, 0x84, 4, lighting()],
      [0x49, 9, 0x8a, 10, p.encodeRgbTable(palette)],
    ]) {
      const read = op(target, cable ? wiredRead : radioRead, bytes.length)
      const set = write(target, cable ? wiredWrite : radioWrite, bytes.length)
      assert.deepEqual(parse(read, build(read, bytes)), bytes)
      assert.deepEqual(parse(set, build(set, bytes, allow), allow), bytes)
      assert.throws(() => build(set, bytes))
    }
  }
})

test('A target must match every field of its transport, and only identity works without the model tag', () => {
  for (const target of [wireless, bluetooth, wired]) {
    const read = op(target, target === wired ? 0x84 : 0x44, 128)
    for (const change of [{vid: 1}, {pid: 1}, {usagePage: 1}, {usage: 9}, {reportId: 1}, {reportLength: 1},
      {reportType: target === wired ? 'input-output' : 'feature'}, {transport: 'usb'}, {transport: 19}]) {
      assert.throws(() => p.validateCommand({...read, target: {...target, ...change}}), /Unexpected|Unknown transport/)
    }
    for (const modelTag of [undefined, null, [], 'MK75!!', [...p.MODEL_TAG, 0], p.MODEL_TAG.slice(0, 5),
      ...p.MODEL_TAG.map((b, i) => p.MODEL_TAG.with(i, b ^ 1))]) {
      assert.throws(() => p.validateCommand({...read, modelTag}), /tag/)
      assert.throws(() => p.validateCommand({...write(target, 4, 128), modelTag}, allow), /tag/)
    }
    const identity = {...op(target, target === wired ? 0x82 : 5, 6, target === wired ? 1 : 0), modelTag: undefined}
    assert.equal(p.validateCommand(identity), 'identity')
  }
})
