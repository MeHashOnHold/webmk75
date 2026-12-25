import {
  BASE_KEYS, FN1_DEFAULTS, GAME_BYTES, LIGHTING, MATRIX, MODEL_TAG, RGB_TABLE, TRANSPORTS, encodeMacroBuffer, sum8,
} from '../src/protocol/index.ts'

const block = ({size, offset, trailer}) => {
  const bytes = new Uint8Array(size)
  bytes.set(trailer, offset)
  return bytes
}

export function factoryLighting(changes = {}) {
  const bytes = block(LIGHTING)
  bytes[0x03] = 1
  bytes[0x0a] = 1
  bytes[0x0b] = 0x20
  bytes[0x18] = 4
  for (let i = 0x3a; i <= 0x5e; i += 2) bytes.set([4, 0x27], i)
  bytes.fill(4, 0x74, 0x7e)
  for (const [offset, value] of Object.entries(changes)) bytes[offset] = value
  return bytes
}

export function factoryMatrix(layer) {
  const bytes = block(MATRIX)
  for (const key of layer ? FN1_DEFAULTS : BASE_KEYS) bytes.set(key.bytes, key.slot * 4)
  return bytes
}

export function factoryPalette() {
  const bytes = block(RGB_TABLE)
  for (let i = 0; i < 420; i++) bytes[i] = (i * 37 + 5) & 255
  return bytes
}

export const tap = (hid, delayMs = 20) => [{type: 'down', hid, delayMs}, {type: 'up', hid, delayMs: 0}]
/** `pairs` key taps. The image is 5 + 2 * name.length + 8 * pairs bytes. */
export const macroImage = (pairs, name = 'M') =>
  encodeMacroBuffer([{name, events: Array.from({length: pairs}, () => tap(4)).flat()}])

const READS = {
  wired: {0x82: 'identity', 0x83: 'matrix', 0x84: 'lighting', 0x85: 'macros', 0x86: 'gameLeds', 0x87: 'power', 0x8a: 'palette'},
  radio: {0x05: 'identity', 0x07: 'online', 0x41: 'matrix', 0x42: 'gameLeds', 0x43: 'macros', 0x44: 'lighting', 0x49: 'palette', 0x4a: 'power'},
}
const WRITES = {
  wired: {0x03: 'matrix', 0x04: 'lighting', 0x05: 'macros', 0x06: 'gameLeds', 0x0a: 'palette'},
  radio: {0x01: 'matrix', 0x02: 'gameLeds', 0x03: 'macros', 0x04: 'lighting', 0x09: 'palette'},
}

/** `stale` fills the bytes after the data, as the firmware does with whatever its buffer held before. */
export function radioFrame(command, count, index, selector, data, stale = 0) {
  const frame = new Uint8Array(20).fill(stale)
  frame.set([0x13, command, count, index, selector << 4 | data.length, ...data])
  frame[19] = sum8(frame.subarray(0, 19))
  return frame
}

/**
 * A HIDDevice with memory that answers like the MK75 firmware, short radio replies included.
 * onReply(frames, {name, selector, count}) can change or drop reply frames of any read.
 * onWrite({name, selector, index}) can return 'nak', 'drop', 'ignore' (acknowledged, not stored), 'unplug',
 * or 'hang' (USB only: the report never settles, as Brave does when the cable is pulled mid-write).
 */
export function createVirtualKeyboard(transport = 'wired') {
  const spec = TRANSPORTS[transport]
  const wired = transport === 'wired'
  const kind = wired ? 'wired' : 'radio'
  const listeners = new Set()
  const counts = {}
  const log = []
  let answer
  const partial = new Map()

  const memory = {
    identity: [Uint8Array.from(MODEL_TAG)],
    online: [Uint8Array.of(1)],
    power: [Uint8Array.of(74, 0x10)],
    lighting: [factoryLighting()],
    palette: [factoryPalette()],
    matrix: [factoryMatrix(0), factoryMatrix(1)],
    gameLeds: [new Uint8Array(GAME_BYTES)],
    macros: [new Uint8Array(4096)],
  }
  const reports = [{reportId: spec.reportId, items: [{reportSize: 8, reportCount: spec.payloadLength}]}]
  const collection = {
    usagePage: spec.usagePage, usage: spec.usage, type: 1, children: [],
    inputReports: wired ? [] : reports, outputReports: wired ? [] : reports, featureReports: wired ? reports : [],
  }
  const requireOpen = () => {
    if (!device.opened) throw new Error('The device must be opened first.')
  }
  function store(name, selector, offset, data) {
    memory[name][name === 'matrix' ? selector : 0].set(data, offset)
  }
  function unplug() {
    device.opened = false
    throw new Error('The device was disconnected.')
  }
  function emit(frame) {
    const event = {device, reportId: frame[0], data: new DataView(Uint8Array.from(frame.subarray(1)).buffer)}
    for (const listener of [...listeners]) listener(event)
  }

  function sendRadio(frame) {
    const [, command, count, index, header] = frame
    const selector = header >> 4
    const read = READS.radio[command]
    if (read && !(header & 15)) {
      log.push({read, selector})
      counts[read] = (counts[read] ?? 0) + 1
      const size = {matrix: 504, palette: 490, macros: 1778}[read]
      const bytes = memory[read][read === 'matrix' ? selector : 0].slice(0, size)
      const total = Math.ceil(bytes.length / 14)
      const frames = Array.from({length: total}, (_, i) =>
        radioFrame(command, total, i, selector, bytes.subarray(i * 14, i * 14 + 14), 0x78))
      const replies = keyboard.onReply?.(frames, {name: read, selector, count: counts[read]}) ?? frames
      queueMicrotask(() => replies.forEach(emit))
      return
    }
    const name = WRITES.radio[command]
    if (!name) throw new Error(`Unknown radio command ${command}`)
    const fault = keyboard.onWrite?.({name, selector, index})
    log.push({write: name, selector, index})
    if (fault === 'unplug') unplug()
    if (fault === 'drop') return
    if (fault !== 'nak') {
      const key = `${name}/${selector}`
      const chunks = index ? partial.get(key) ?? [] : []
      chunks[index] = frame.slice(5, 5 + (header & 15))
      partial.set(key, chunks)
      if (index === count - 1 && fault !== 'ignore') {
        store(name, selector, name === 'macros' ? selector * 512 : 0, Uint8Array.from(chunks.flatMap((c) => [...c])))
      }
    }
    queueMicrotask(() => emit(radioFrame(command, count | (fault === 'nak' ? 0x80 : 0), index, selector, [])))
  }

  function sendWired(frame) {
    const [, command, selector, , , index, low, high] = frame
    const length = low | high << 8
    const read = READS.wired[command]
    if (read) {
      log.push({read, selector, index})
      counts[read] = (counts[read] ?? 0) + 1
      const bytes = memory[read][read === 'matrix' ? selector : 0].subarray(index * 512, index * 512 + length)
      const reply = Uint8Array.of(...frame.subarray(0, 8), ...bytes) // Short USB transfer, as on hardware
      answer = keyboard.onReply?.([reply], {name: read, selector, count: counts[read]})?.[0] ?? reply
      return
    }
    const name = WRITES.wired[command]
    if (!name) throw new Error(`Unknown wired command ${command}`)
    const fault = keyboard.onWrite?.({name, selector, index})
    log.push({write: name, selector, index})
    if (fault === 'unplug') unplug()
    if (fault === 'hang') return new Promise(() => {})
    if (fault === 'nak') throw new Error('Failed to write the feature report.')
    if (fault !== 'ignore') store(name, selector, index * 512, frame.subarray(8, 8 + length))
  }

  const device = {
    vendorId: spec.vid, productId: spec.pid, productName: 'MK75', opened: false, collections: [collection],
    async open() {
      device.opened = true
    },
    async close() {
      device.opened = false
    },
    addEventListener: (type, listener) => void listeners.add(listener),
    removeEventListener: (type, listener) => void listeners.delete(listener),
    async sendReport(id, data) {
      requireOpen()
      sendRadio(Uint8Array.of(id, ...new Uint8Array(data.buffer ?? data, data.byteOffset, data.byteLength)))
    },
    async sendFeatureReport(id, data) {
      requireOpen()
      await sendWired(Uint8Array.of(id, ...new Uint8Array(data.buffer ?? data, data.byteOffset, data.byteLength)))
    },
    async receiveFeatureReport() {
      requireOpen()
      return new DataView(Uint8Array.from(answer).buffer)
    },
  }
  const keyboard = {
    device, memory, log, listeners, emit, transport,
    onReply: undefined,
    onWrite: undefined,
    get reads() {
      return log.flatMap((entry) => entry.read ?? [])
    },
    get writes() {
      return log.flatMap((entry) => entry.write ?? [])
    },
    /** What a full sync should return. */
    blocks: () => structuredClone({
      lighting: memory.lighting[0], palette: memory.palette[0],
      baseMatrix: memory.matrix[0], fn1Matrix: memory.matrix[1], gameLeds: memory.gameLeds[0],
    }),
  }
  return keyboard
}
