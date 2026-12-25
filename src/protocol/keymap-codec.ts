import {BASE_KEYS, FN1_DEFAULTS, HID_TO_CODE, MATRIX, MAX_MACROS} from './constants.ts'
import {integer, requireBlock, requireBytes} from './validation.ts'

export const LOOP_MODE = Object.freeze({count: 1, untilAnyKey: 2, untilRelease: 4} as const)
type LoopMode = typeof LOOP_MODE[keyof typeof LOOP_MODE]
export type KeyAction =
  | {type: 'hid', modMask: number, hid1: number, hid2: number}
  | {type: 'mouse', buttonOrAxis: number, repeatCount: number, intervalMs: number}
  | {type: 'consumer', usage: number}
  | {type: 'macro', loopMode: LoopMode, repeatCount: number, macroIdx0: number}
  | {type: 'fn', layer: 1 | 2}
  | {type: 'system', opcode: number}
  | {type: 'lighting', parameter: number, direction: number, zone: number}

export type DecodedAction = KeyAction | {type: 'unknown', bytes: Uint8Array}

function ordinary(hid: number) {
  integer(hid, 0, 255, 'HID usage')
  if (hid !== 0 && (hid >= 0xe0 || HID_TO_CODE[hid] === undefined)) throw Error('Unknown or modifier HID usage')
  return hid
}

// Modifier usages occupy the mask, including when pressed alone.
export function hidAction(primary = 0, secondary = 0, modMask = 0): KeyAction {
  integer(modMask, 0, 255, 'Modifier mask')
  const keys = []
  for (const usage of [primary, secondary]) {
    integer(usage, 0, 255, 'HID usage')
    if (usage >= 0xe0 && usage <= 0xe7) modMask |= 1 << (usage - 0xe0)
    else if (usage) keys.push(ordinary(usage))
  }
  return {type: 'hid', modMask, hid1: keys[0] ?? 0, hid2: keys[1] ?? 0}
}

const systemOps = [1, 4, 5, 6, 7, 8, 0x0a, 0x0e, 0x0f, 0x11, 0x13, 0x14, 0x16]

export function encodeKeyAction(action: KeyAction): Uint8Array {
  switch (action.type) {
    case 'hid':
      if (!action.hid1 && action.hid2) throw Error('Secondary key requires a primary key')
      return Uint8Array.of(0, integer(action.modMask, 0, 255, 'Modifier mask'),
        ordinary(action.hid2), ordinary(action.hid1))
    case 'mouse': {
      const {buttonOrAxis, repeatCount, intervalMs} = action
      integer(buttonOrAxis, 1, 9, 'Mouse button or axis')
      integer(repeatCount, 0, 255, 'Mouse repeat count')
      integer(intervalMs, 0, 255, 'Mouse interval')
      const valid = buttonOrAxis <= 5 ? (repeatCount === 1 && intervalMs === 0) || intervalMs >= 5 :
        buttonOrAxis <= 7 ? repeatCount === 255 && intervalMs === 50 : repeatCount === 0 && intervalMs === 0
      if (!valid) throw Error('Invalid mouse action')
      return Uint8Array.of(1, buttonOrAxis, repeatCount, intervalMs)
    }
    case 'consumer':
      integer(action.usage, 1, 0xffff, 'Consumer usage')
      return Uint8Array.of(2, 0, action.usage >> 8, action.usage & 255)
    case 'macro':
      if (!Object.values(LOOP_MODE).includes(action.loopMode)) throw Error('Unknown macro loop mode')
      integer(action.repeatCount, 1, action.loopMode === 1 ? 255 : 1, 'Macro repeat count')
      return Uint8Array.of(3, action.loopMode, action.repeatCount,
        integer(action.macroIdx0, 0, MAX_MACROS - 1, 'Macro index'))
    case 'fn':
      return Uint8Array.of(0x0d, integer(action.layer, 1, 2, 'FN layer') - 1, 0, 0)
    case 'system':
      if (!systemOps.includes(action.opcode)) throw Error('Unknown system control')
      return Uint8Array.of(7, 0, 0, action.opcode)
    case 'lighting':
      if (![0, 2, 3, 4].includes(action.parameter)) throw Error('Unknown lighting parameter')
      return Uint8Array.of(8, action.parameter, integer(action.direction, 0, 2, 'Direction'),
        integer(action.zone, 0, 1, 'Zone'))
    default: throw Error('Unsupported key action')
  }
}

// Unknown or noncanonical slots remain inspectable but cannot be injected through edits.
export function decodeKeyAction(bytes: Uint8Array): DecodedAction {
  requireBytes(bytes, 4)
  const [tag, b, c, d] = bytes
  let action: KeyAction | undefined
  switch (tag) {
    case 0: action = {type: 'hid', modMask: b, hid1: d, hid2: c}; break
    case 1: action = {type: 'mouse', buttonOrAxis: b, repeatCount: c, intervalMs: d}; break
    case 2: action = {type: 'consumer', usage: (c << 8) | d}; break
    case 3: action = {type: 'macro', loopMode: b as LoopMode, repeatCount: c, macroIdx0: d}; break
    case 7: action = {type: 'system', opcode: d}; break
    case 8: action = {type: 'lighting', parameter: b, direction: c, zone: d}; break
    case 0x0d: action = {type: 'fn', layer: (b + 1) as 1 | 2}; break
  }
  if (action) {
    try {
      if (encodeKeyAction(action).every((v, i) => v === bytes[i])) return action
    } catch {
      // A known tag with unsupported arguments is also opaque.
    }
  }
  return {type: 'unknown', bytes: new Uint8Array(bytes)}
}

export function decodeKeyMatrix(block: Uint8Array) {
  requireBlock(block, MATRIX)
  // The last slot is a trailer, not an action.
  return Array.from({length: MATRIX.offset / 4}, (_, i) => decodeKeyAction(block.subarray(i * 4, i * 4 + 4)))
}

export type MatrixEdit = {slot: number, action: KeyAction}
type MatrixOptions = {layer?: 0 | 1 | 2 | 3, macroCount?: number}
const physical = new Set(BASE_KEYS.map(key => key.slot))
// FN1 keys the keyboard needs: OS switch (Q, W, E), Win lock, and the wheel on every layer.
const PROTECTED_FN1_SLOTS = [8, 14, 20, 11]
const recovery = [
  BASE_KEYS.filter(key => key.slot === 59),
  FN1_DEFAULTS.filter(key => [0, 1, 7, 13, 19].includes(key.slot)),
]

/** Slots no edit may touch: the wheel, FN, the recovery chords and the OS keys on FN1. */
export const isProtectedSlot = (layer: number, slot: number) =>
  !physical.has(slot) || slot === 90 || !!recovery[layer]?.some(key => key.slot === slot) ||
  (layer === 1 && PROTECTED_FN1_SLOTS.includes(slot))

export function validateLayerRecovery(block: Uint8Array, layer: number) {
  integer(layer, 0, 3, 'Matrix layer')
  requireBlock(block, MATRIX)
  for (const {slot, bytes} of recovery[layer] ?? []) {
    if (!bytes.every((v, i) => block[slot * 4 + i] === v)) throw Error('Missing essential FN or recovery chord')
  }
}

export function encodeKeyMatrix(baseline: Uint8Array, edits: readonly MatrixEdit[], options: MatrixOptions = {}) {
  const {layer = 0, macroCount = 0} = options
  integer(macroCount, 0, MAX_MACROS, 'Available macros')
  validateLayerRecovery(baseline, layer)
  const out = new Uint8Array(baseline)
  const seen = new Set<number>()
  for (const {slot, action} of edits) {
    if (isProtectedSlot(layer, slot)) throw Error(`Key slot ${slot} is protected or unused`)
    if (seen.has(slot)) throw Error('Duplicate matrix edit')
    seen.add(slot)
    const old = decodeKeyAction(out.subarray(4 * slot, 4 * slot + 4))
    if (old.type === 'unknown') throw Error(`Key slot ${slot} holds an action WebMK75 does not know. It was left alone`)
    if (action.type === 'macro' && action.macroIdx0 >= macroCount) throw Error('Unresolved macro reference')
    if (action.type === 'system' && action.opcode === 4 && !(layer === 1 && slot === 0)) {
      throw Error('Cannot assign a new factory reset chord')
    }
    out.set(encodeKeyAction(action), slot * 4)
  }
  validateLayerRecovery(out, layer)
  return out
}
