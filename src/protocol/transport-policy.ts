import {
  GAME_BYTES, LIGHTING, MATRIX, MAX_MACRO_BYTES, MODEL_TAG,
  PAGE_SIZE, RGB_TABLE, TRANSPORTS, type Transport,
} from './constants.ts'
import {validateLayerRecovery} from './keymap-codec.ts'
import {decodeLightingBlock} from './lighting-codec.ts'
import {decodeMacroBuffer} from './macro-codec.ts'
import {integer, requireBlock, requireBytes} from './validation.ts'

// Command allowlist and frame formats. No handle, session or I/O.
export type Target = {
  transport: Transport
  vid: number
  pid: number
  usagePage: number
  usage: number
  reportType: 'input-output' | 'feature'
  reportId: number
  reportLength: number
}

export type Operation = {
  target: Target
  command: number
  direction: 'read' | 'write'
  selector: number
  length: number // data length, including final partial page, excluding headers
  modelTag?: readonly number[] | Uint8Array
}
type Policy = {
  allowWrites?: boolean
  // Required for a fragment of a multi-page wireless macro write.
  macroImage?: Uint8Array
}

const radioReads = new Map([
  [0x05, 'identity'], [0x41, 'matrix'], [0x42, 'game'], [0x43, 'macro'],
  [0x44, 'lighting'], [0x49, 'palette'], [0x4a, 'power'],
] as const)
// Radio 0A is also unsolicited status. No proven ACK discriminator.
const radioWrites = new Map([
  [0x01, 'matrix'], [0x02, 'game'], [0x03, 'macro'], [0x04, 'lighting'],
  [0x09, 'palette'],
] as const)
const wiredReads = new Map([
  [0x82, 'identity'], [0x83, 'matrix'], [0x84, 'lighting'], [0x85, 'macro'],
  [0x86, 'game'], [0x87, 'power'], [0x8a, 'palette'],
] as const)
const wiredWrites = new Map([
  [0x03, 'matrix'], [0x04, 'lighting'], [0x05, 'macro'], [0x06, 'game'],
  [0x0a, 'palette'],
] as const)
const rules: Record<Transport, Record<Operation['direction'], ReadonlyMap<number, string>>> = {
  wireless: {read: new Map<number, string>(radioReads).set(7, 'online'), write: radioWrites},
  bluetooth: {read: radioReads, write: radioWrites},
  wired: {read: wiredReads, write: wiredWrites},
}

function hasTag(bytes?: readonly number[] | Uint8Array) {
  return (Array.isArray(bytes) || bytes instanceof Uint8Array) &&
    MODEL_TAG.every((b, i) => bytes[i] === b)
}

export function validateCommand(op: Operation, policy: Policy = {}) {
  const {target, command, direction, selector, length, modelTag} = op
  const {transport} = target
  if (typeof transport !== 'string' || !Object.hasOwn(TRANSPORTS, transport)) throw Error('Unknown transport')
  const expected = TRANSPORTS[transport]
  for (const field of ['vid', 'pid', 'usagePage', 'usage', 'reportType', 'reportId', 'reportLength'] as const) {
    if (target[field] !== expected[field]) throw Error(`Unexpected ${field} for ${transport}`)
  }
  if (direction !== 'read' && !(direction === 'write' && Object.hasOwn(policy, 'allowWrites') && policy.allowWrites === true)) {
    throw Error('Command direction not allowed')
  }
  const kind = rules[transport][direction].get(command)
  if (!kind) throw Error('Command not allowed on this transport')
  if (kind !== 'identity' && kind !== 'online' && (!hasTag(modelTag) || modelTag?.length !== MODEL_TAG.length)) {
    throw Error('MK75 model tag required')
  }
  const wired = transport === 'wired'
  const page = !wired && kind === 'macro' && direction === 'write'
  if (kind === 'matrix') integer(selector, 0, 3, 'Layer')
  else if (page) integer(selector, 0, 7, 'Page')
  else {
    const required = wired && kind === 'identity' ? 1 : wired && kind === 'power' ? 2 : 0
    if (selector !== required) throw Error('Unexpected selector')
  }

  const fixed: Record<string, number> = {
    online: 1, identity: 6, power: 2, lighting: LIGHTING.size, matrix: MATRIX.size,
    palette: RGB_TABLE.size, game: GAME_BYTES,
  }
  if (kind === 'macro') {
    // Single wireless 43 reply has a seven-bit count. Only writes use outer page selectors.
    integer(length, 1, wired ? MAX_MACRO_BYTES : page ? PAGE_SIZE : 127 * expected.chunkSize, 'Macro length')
  } else if (length !== fixed[kind] && !(kind === 'identity' && !wired && length === 10)) {
    throw Error('Unexpected command length')
  }
  return kind
}

function validateData(kind: string, op: Operation, data: Uint8Array, policy?: Policy) {
  requireBytes(data, op.length)
  switch (kind) {
    case 'identity': if (!hasTag(data)) throw Error('Unexpected model tag. This device is paired with a different model.'); break
    case 'online': if (data[0] > 1) throw Error('Unknown keyboard status.'); break
    case 'lighting': {
      const decoded = decodeLightingBlock(data)
      if (op.direction === 'write' && decoded.unsupportedMode) throw Error('Unsupported active mode')
      break
    }
    case 'matrix':
      if (op.direction === 'write') validateLayerRecovery(data, op.selector)
      else requireBlock(data, MATRIX)
      break
    case 'palette': requireBlock(data, RGB_TABLE); break
    case 'macro': {
      if (op.direction === 'read') break // A read can be a partial image.
      const radio = op.target.transport !== 'wired'
      const image = radio ? policy?.macroImage ?? data : data
      if (!decodeMacroBuffer(image).length) throw Error('Empty macro image')
      if (radio) {
        const start = op.selector * PAGE_SIZE
        const page = image.subarray(start, start + PAGE_SIZE)
        if (page.length !== data.length || !page.every((b, i) => b === data[i])) throw Error('Incorrect macro page')
      }
      break
    }
  }
}

// Size, trailer and value checks for an assembled read reply.
export function validateReply(op: Operation, data: Uint8Array) {
  validateData(validateCommand(op), op, data)
  return data
}

export function sum8(bytes: Uint8Array) {
  return bytes.reduce((sum, b) => sum + b, 0) & 255
}

function radioFrame(op: Operation, total: number, index: number, data: Uint8Array) {
  const frame = new Uint8Array(20)
  frame.set([0x13, op.command, total, index, (op.selector << 4) | data.length])
  frame.set(data, 5)
  frame[19] = sum8(frame.subarray(0, 19))
  return frame
}

function validateRadio(op: Operation, policy?: Policy) {
  const kind = validateCommand(op, policy)
  if (op.target.transport === 'wired') throw Error('Expected radio transport')
  return kind
}

export function buildWirelessQuery(op: Operation) {
  validateRadio(op)
  return radioFrame(op, 1, 0, new Uint8Array())
}

// Data frames for an explicitly enabled write block (or a simulated reply in tests).
export function buildWirelessChunks(op: Operation, data: Uint8Array, policy?: Policy) {
  validateData(validateRadio(op, policy), op, data, policy)
  const size = TRANSPORTS.wireless.chunkSize
  const count = Math.ceil(data.length / size)
  return Array.from({length: count}, (_, i) =>
    radioFrame(op, count, i, data.subarray(i * size, (i + 1) * size)))
}

function validateWired(op: Operation, policy?: Policy) {
  const kind = validateCommand(op, policy)
  if (op.target.transport !== 'wired') throw Error('Expected wired transport')
  return kind
}

// Omit data only for zero-filled read requests.
export function buildWiredPages(op: Operation, data?: Uint8Array, policy?: Policy) {
  const kind = validateWired(op, policy)
  if (data !== undefined) validateData(kind, op, data, policy)
  else if (op.direction !== 'read') throw Error('Missing write data')
  const count = Math.ceil(op.length / PAGE_SIZE)
  return Array.from({length: count}, (_, i) => {
    const frame = new Uint8Array(520)
    const start = i * PAGE_SIZE
    const len = Math.min(PAGE_SIZE, op.length - start)
    frame.set([6, op.command, op.selector, 0, count, i, len & 255, len >> 8])
    if (data) frame.set(data.subarray(start, start + len), 8)
    return frame
  })
}

// Use the expected operation and byte count, never a length taken on trust from a frame.
function assemble(op: Operation, frames: readonly Uint8Array[], kind: string, policy?: Policy) {
  const wired = op.target.transport === 'wired'
  const size = TRANSPORTS[op.target.transport].chunkSize
  const count = Math.ceil(op.length / size)
  if (frames.length !== count) throw Error('Incomplete or extra frames')
  const seen = new Set<number>()
  const out = new Uint8Array(op.length)
  for (const frame of frames) {
    requireBytes(frame, op.target.reportLength)
    const index = frame[wired ? 5 : 3]
    if (frame[0] !== op.target.reportId || frame[1] !== op.command || frame[wired ? 4 : 2] !== count ||
        index >= count || seen.has(index)) throw Error('Unexpected or duplicate frame header')
    seen.add(index)
    const length = Math.min(size, op.length - size * index)
    if (wired) {
      if (frame[2] !== op.selector || frame[3] !== 0 || (frame[6] | (frame[7] << 8)) !== length) {
        throw Error('Invalid feature page')
      }
    } else {
      if (sum8(frame.subarray(0, 19)) !== frame[19]) throw Error('Invalid checksum')
      if (frame[4] !== ((op.selector << 4) | length)) throw Error('Invalid chunk selector or size')
    }
    const start = wired ? 8 : 5
    // The keyboard leaves old bytes after the data in its replies. Frames sent to it stay zero-filled.
    if (op.direction === 'write' && frame.subarray(start + length, start + size).some(b => b !== 0)) throw Error('Nonzero frame padding')
    out.set(frame.subarray(start, start + length), size * index)
  }
  validateData(kind, op, out, policy)
  return out
}

export function reassembleWirelessChunks(op: Operation, frames: readonly Uint8Array[], policy?: Policy) {
  return assemble(op, frames, validateRadio(op, policy), policy)
}

export function reassembleWiredPages(op: Operation, frames: readonly Uint8Array[], policy?: Policy) {
  return assemble(op, frames, validateWired(op, policy), policy)
}
