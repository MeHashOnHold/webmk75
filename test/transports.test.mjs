import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MODEL_TAG} from '../src/protocol/index.ts'
import {deviceTransport, isSupportedDevice, readFullHardwareSnapshot, readPower} from '../src/hardware/index.ts'
import {pickBlocks} from '../src/hardware/blocks.ts'
import {readRadioBlock, sendRadioChunk} from '../src/hardware/radio-transport.ts'
import {normalizeFeatureReport, readWiredBlock} from '../src/hardware/wired-transport.ts'
import {createVirtualKeyboard, macroImage, radioFrame} from './virtual-keyboard.mjs'

const TRANSPORTS = ['wireless', 'bluetooth', 'wired']
const sync = (keyboard, options) => readFullHardwareSnapshot(keyboard.device, {delayMs: 0, ...options})
const flip = (frame, at, bit = 1) => frame.with(at, frame[at] ^ bit)
const resum = (frame) => radioFrame(frame[1], frame[2], frame[3], frame[4] >> 4, frame.subarray(5, 5 + (frame[4] & 15)))

for (const transport of TRANSPORTS) {
  test(`${transport}: a sync returns every block, sends no writes and closes the device`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    const image = macroImage(3)
    keyboard.memory.macros[0].set(image)
    const {snapshot, warnings, woke} = await sync(keyboard)
    assert.deepEqual(warnings, [])
    assert.equal(woke, false)
    assert.equal(snapshot.transport, transport)
    assert.deepEqual([...snapshot.modelTag], [...MODEL_TAG])
    assert.deepEqual(pickBlocks(snapshot), {...keyboard.blocks(), macroBuffer: image})
    assert.deepEqual(snapshot.power, {percent: 74, flags: 0x10, charging: true})
    assert.equal(keyboard.reads.includes('online'), transport === 'wireless', 'only the dongle answers 0x07')
    const [first, second] = keyboard.reads.filter((name) => name !== 'online')
    assert.deepEqual([first, second], ['identity', 'lighting'])
    assert.deepEqual(keyboard.writes, [])
    assert.equal(keyboard.device.opened, false)
    assert.equal(keyboard.listeners.size, 0)
  })

  test(`${transport}: another model gets no query past identity`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    keyboard.memory.identity[0][5] = 0xc7
    await assert.rejects(sync(keyboard), /model/i)
    assert.deepEqual(keyboard.reads.filter((name) => name !== 'online'), ['identity'])
    assert.equal(keyboard.device.opened, false)
  })

  test(`${transport}: lighting that changes between reads is refused`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    keyboard.onReply = (frames, {name}) => {
      if (name === 'lighting') keyboard.memory.lighting[0][0x3a] ^= 1
    }
    await assert.rejects(sync(keyboard), (error) => error.constructor.name === 'UnstableReadingError')
    assert.equal(keyboard.device.opened, false)
  })

  test(`${transport}: an unreadable block is a warning, an unplugged keyboard is an error`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    keyboard.onReply = (frames, {name}) => name === 'palette' ? [flip(frames[0], 1)] : undefined
    const read = sync(keyboard, transport === 'wired' ? {} : {timeoutMs: 150})
    const {snapshot, warnings} = await read
    assert.equal(snapshot.palette, undefined)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /^palette: /)
    assert.ok(snapshot.gameLeds)

    keyboard.onReply = (frames, {name}) => {
      if (name === 'gameLeds') keyboard.device.opened = false
      return name === 'gameLeds' && transport !== 'wired' ? [] : undefined
    }
    await assert.rejects(sync(keyboard, {timeoutMs: 150}))
  })

  test(`${transport}: blank macro memory is told apart from unreadable macros`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    for (const fill of [0, 0xff]) {
      keyboard.memory.macros[0].fill(fill)
      const {snapshot, warnings} = await sync(keyboard)
      assert.equal(snapshot.macrosBlank, true)
      assert.equal(snapshot.macroBuffer, undefined)
      assert.deepEqual(warnings, [])
    }
    keyboard.memory.macros[0].fill(0).set([3, 0, 1, 0])
    const damaged = await sync(keyboard)
    assert.equal(damaged.snapshot.macrosBlank, undefined)
    assert.match(damaged.warnings[0], /macro directory/)
  })

  test(`${transport}: cancelling before or during a sync closes the device`, async () => {
    const keyboard = createVirtualKeyboard(transport)
    await assert.rejects(sync(keyboard, {signal: AbortSignal.abort()}), {name: 'AbortError'})
    assert.deepEqual(keyboard.log, [])
    const controller = new AbortController()
    keyboard.onReply = (frames, {name}) => {
      if (name === 'palette') controller.abort()
    }
    await assert.rejects(sync(keyboard, {signal: controller.signal}), {name: 'AbortError'})
    assert.equal(keyboard.device.opened, false)
    assert.equal(keyboard.listeners.size, 0)
  })
}

test('only the exact MK75 vendor interfaces are accepted', () => {
  for (const transport of TRANSPORTS) {
    const {device} = createVirtualKeyboard(transport)
    assert.equal(deviceTransport(device), transport)
    const [collection] = device.collections
    const field = transport === 'wired' ? 'featureReports' : 'inputReports'
    const [report] = collection[field]
    const short = {...report, items: [{reportSize: 8, reportCount: report.items[0].reportCount - 1}]}
    for (const change of [
      {vendorId: 1}, {productId: 1}, {collections: []}, {collections: [collection, collection]},
      {collections: [{...collection, usagePage: 1}]}, {collections: [{...collection, usage: 9}]},
      {collections: [{...collection, [field]: []}]}, {collections: [{...collection, [field]: [{...report, reportId: 1}]}]},
      {collections: [{...collection, [field]: [short]}]},
    ]) {
      assert.equal(isSupportedDevice({...device, ...change}), false, `${transport} ${Object.keys(change)}`)
      assert.throws(() => deviceTransport({...device, ...change}))
    }
  }
})

test('2.4 GHz waits for a sleeping keyboard and gives up on silence or an unknown status', async () => {
  const keyboard = createVirtualKeyboard('wireless')
  keyboard.memory.online[0][0] = 0
  let waited = 0
  keyboard.onReply = (frames, {name, count}) => {
    if (name === 'online' && count === 2) keyboard.memory.online[0][0] = 1
  }
  const {woke} = await sync(keyboard, {onWait: () => waited++})
  assert.equal(woke, true)
  assert.equal(waited, 1)

  keyboard.onReply = undefined
  keyboard.memory.online[0][0] = 0
  await assert.rejects(sync(keyboard, {wakeRetries: 2}), /still offline/)
  keyboard.memory.online[0][0] = 2
  await assert.rejects(sync(keyboard), /Unknown keyboard status/)
})

test('radio replies with a bad checksum, size, header or conflict are rejected, leftover bytes are not', async () => {
  const lighting = (keyboard, options) =>
    readRadioBlock(keyboard.device, 0x44, 0, 128, MODEL_TAG, {timeoutMs: 200, ...options})
  const cases = [
    [(f) => f.with(0, flip(f[0], 6)), /checksum/],
    [(f) => f.with(0, f[0].subarray(0, 19)), /length/],
    [(f) => f.with(0, resum(flip(f[0], 1))), /Unexpected command/],
    [(f) => f.with(1, resum(flip(f[1], 2))), /reply format/],
    [(f) => f.with(1, resum(flip(f[1], 4, 0x10))), /selector or size/],
    [(f) => [f[0], resum(flip(f[0], 7)), ...f.slice(1)], /Conflicting/],
    [(f) => f.slice(1), /received=9\/10 missing=\[0\]/],
    [(f) => f.slice(0, 9).map((frame) => radioFrame(0x44, 9, frame[3], 0, frame.subarray(5, 19))), /reply format .*bytes=126/],
  ]
  for (const [change, error] of cases) {
    const keyboard = createVirtualKeyboard('wireless')
    await keyboard.device.open()
    keyboard.onReply = change
    await assert.rejects(lighting(keyboard), error)
    assert.equal(keyboard.listeners.size, 0)
  }
  const padded = createVirtualKeyboard('wireless')
  await padded.device.open()
  padded.onReply = (frames) => {
    assert.ok(frames[9].subarray(7, 19).every((b) => b === 0x78)) // As seen over 2.4 GHz after a write
    return frames
  }
  assert.deepEqual(await lighting(padded), padded.memory.lighting[0])

  // During a sync, a late reply to an earlier query is skipped instead.
  const late = createVirtualKeyboard('wireless')
  await late.device.open()
  late.onReply = (frames) => [radioFrame(0x4a, 1, 0, 0, [50, 0]), ...frames.toReversed()]
  assert.deepEqual(await lighting(late, {lenient: true}), late.memory.lighting[0])
})

test('unsolicited battery messages are never mixed into a reply', async () => {
  const keyboard = createVirtualKeyboard('bluetooth')
  await keyboard.device.open()
  keyboard.onReply = (frames) => frames.flatMap((frame) => [radioFrame(0x0a, 1, 0, 0, [5, 100, 1, 0]), frame]) // As seen on hardware
  assert.deepEqual(await readRadioBlock(keyboard.device, 0x44, 0, 128, MODEL_TAG), keyboard.memory.lighting[0])
})

test('a battery reading identifies the keyboard, reads one block and closes', async () => {
  for (const transport of ['wired', 'wireless', 'bluetooth']) {
    const keyboard = createVirtualKeyboard(transport)
    keyboard.memory.power[0] = Uint8Array.of(41, 1)
    assert.deepEqual(await readPower(keyboard.device), {percent: 41, flags: 1, charging: false})
    assert.deepEqual(keyboard.reads.filter((name) => name !== 'online'), ['identity', 'power'])
    assert.equal(keyboard.device.opened, false)
  }
  const asleep = createVirtualKeyboard('wireless')
  asleep.memory.online[0] = Uint8Array.of(0)
  await assert.rejects(readPower(asleep.device), /offline/)
  assert.deepEqual(asleep.reads, ['online'], 'a sleeping keyboard is asked once')
  assert.equal(asleep.device.opened, false)
})

test('Bluetooth re-sends the query and merges partial bursts into one checked block', async () => {
  const keyboard = createVirtualKeyboard('bluetooth')
  await keyboard.device.open()
  keyboard.onReply = (frames, {count}) => frames.filter((_, i) => i % 3 === count % 3)
  assert.deepEqual(await readRadioBlock(keyboard.device, 0x44, 0, 128, MODEL_TAG), keyboard.memory.lighting[0])
  assert.equal(keyboard.reads.length, 3)
  assert.equal(keyboard.listeners.size, 0)
})

test('2.4 GHz asks again for a lost chunk instead of waiting for the timeout', async () => {
  const keyboard = createVirtualKeyboard('wireless')
  await keyboard.device.open()
  keyboard.onReply = (frames, {count}) => count === 1 ? frames.slice(0, -1) : frames // As seen on hardware: 26 of 27
  const started = Date.now()
  assert.deepEqual(await readRadioBlock(keyboard.device, 0x42, 0, 378, MODEL_TAG), keyboard.memory.gameLeds[0])
  assert.ok(Date.now() - started < 2500)
  assert.equal(keyboard.reads.length, 2)
})

test('radio macros stop at 1778 bytes, USB-C reads all 4096', async () => {
  for (const [transport, pairs, fits] of [['wireless', 221, true], ['wireless', 222, false], ['wired', 500, true]]) {
    const keyboard = createVirtualKeyboard(transport)
    const image = macroImage(pairs, 'MM')
    keyboard.memory.macros[0].set(image)
    const {snapshot, warnings} = await sync(keyboard)
    if (fits) assert.deepEqual(snapshot.macroBuffer, image)
    else {
      assert.equal(snapshot.macroBuffer, undefined)
      assert.equal(snapshot.macrosBlank, undefined)
      assert.match(warnings[0], /USB-C/)
    }
  }
})

test('feature reports are accepted with or without the ID and in short form', async () => {
  const full = new Uint8Array(520)
  full.set([6, 0x84, 0, 0, 1, 0, 128, 0, 42])
  const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const bytes of [full, full.subarray(1), full.subarray(0, 136)]) {
    assert.deepEqual(normalizeFeatureReport(view(bytes), 128), full)
  }
  assert.throws(() => normalizeFeatureReport(view(full.subarray(0, 135)), 128), /length/)
  assert.throws(() => normalizeFeatureReport(view(full.with(0, 7)), 128), /report ID/)
  assert.throws(() => normalizeFeatureReport(view(new Uint8Array(521)), 128), /length/)

  const keyboard = createVirtualKeyboard('wired')
  await keyboard.device.open()
  for (const at of [1, 2, 3, 4, 5, 6]) {
    keyboard.onReply = ([frame]) => [flip(frame, at)]
    await assert.rejects(readWiredBlock(keyboard.device, 0x83, 0, 512, MODEL_TAG, {delayMs: 0}), undefined, `header byte ${at}`)
  }
})

test('a write chunk is only accepted with its own acknowledgement', async () => {
  const keyboard = createVirtualKeyboard('wireless')
  await keyboard.device.open()
  const frame = radioFrame(4, 10, 0, 0, Array(14).fill(0))
  assert.deepEqual(await sendRadioChunk(keyboard.device, frame, 100), {ok: true})
  keyboard.onWrite = () => 'nak'
  assert.equal((await sendRadioChunk(keyboard.device, frame, 100)).status, 'nak')
  keyboard.onWrite = () => {
    queueMicrotask(() => {
      keyboard.emit(radioFrame(4, 10, 1, 0, []))
      keyboard.emit(radioFrame(0x0a, 1, 0, 0, [30, 1]))
    })
    return 'drop'
  }
  assert.equal((await sendRadioChunk(keyboard.device, frame, 60)).status, 'timeout')
  assert.equal((await sendRadioChunk(keyboard.device, frame, 60, AbortSignal.abort())).status, 'aborted')
  assert.equal(keyboard.listeners.size, 0)
})
