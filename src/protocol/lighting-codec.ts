import {GAME_BYTES, LED_COUNT, LED_OPTIONS, LIGHTING, RGB_BYTES, RGB_TABLE} from './constants.ts'
import {integer, requireBlock, requireBytes, requireFields} from './validation.ts'

type ModePatch = {lightHW?: number, speedHW?: number, colorful?: boolean}
export type LightingPatch = {
  debounce?: number
  activeMode?: number // col0, not the UI index
  selfDefine?: true // per-key colors, using the bytes Fn+\ sets: 09=1, 0A=12
  startGp?: number
  sideMode?: number // byte 0x12 (live MK75: 0=Off, 1=Wave, 2=Cycle, 3=Solid, 4=Pulse)
  tapMs?: number
  sleep?: number // units of 30 s, zero disables
  offFlag?: number // byte 0x38 (live firmware: 0x80 in Off mode 0x0A=0x00, 0x00 in active modes)
  gameBrightness?: number // byte 0x75 (live firmware Game/Self-define 0x09=1, 0x0A=0x12 brightness 0..4)
  modes?: Readonly<Record<number, ModePatch>> // zero-based LedOpt index
}

const sideModeOffset = 0x12
const offFlagOffset = 0x38
const pairs = 0x3a
const gameBrightnessOffset = 0x75
const randomVal = 7

export function decodeLightingBlock(block: Uint8Array) {
  requireBlock(block, LIGHTING)
  const modes = Array.from({length: 19}, (_, i) => {
    const offset = pairs + i * 2
    const packed = block[offset + 1]
    return {lightHW: block[offset], speedHW: packed >> 4, colorful: (packed & 15) === randomVal,
      colorNibble: packed & 15}
  })
  const isGameMode = block[9] === 1
  const activeMode = block[10]
  return {
    debounce: integer(block[3], 0, 4, 'Debounce'), isGameMode,
    // The vendor driver stores Self-define as mode 21. Without the flag, mode 21 has no known meaning.
    unsupportedMode: activeMode === 21 && !isGameMode,
    activeMode, startGp: block[11], sideMode: block[sideModeOffset], tapMs: block[0x16], sleep: block[0x18],
    offFlag: block[offFlagOffset], gameBrightness: block[gameBrightnessOffset],
    isHardwareOff: !isGameMode && activeMode === 0, modes,
  }
}

function clamp(n: number, max: number) {
  if (!Number.isSafeInteger(n)) throw Error('Expected an integer lighting value')
  return Math.max(0, Math.min(n, max))
}

// FillCfg_Default + live-verified MK75 Off (0x38) and Game brightness (0x75) bytes.
export function encodeLightingBlock(baseline: Uint8Array, patch: LightingPatch) {
  decodeLightingBlock(baseline)
  requireFields(patch, ['debounce', 'activeMode', 'selfDefine', 'startGp', 'sideMode', 'tapMs', 'sleep', 'offFlag', 'gameBrightness', 'modes'])
  const out = new Uint8Array(baseline)
  if (patch.debounce !== undefined) out[3] = clamp(patch.debounce, 4)
  if (patch.sideMode !== undefined) out[sideModeOffset] = integer(patch.sideMode, 0, 4, 'Side light mode')
  if (patch.tapMs !== undefined) out[0x16] = clamp(patch.tapMs, 255)
  if (patch.sleep !== undefined) out[0x18] = clamp(patch.sleep, 40)
  if (patch.startGp !== undefined) out[11] = integer(patch.startGp, 0x20, 0x20, 'MK75 StartGp')
  if (patch.offFlag !== undefined) out[offFlagOffset] = integer(patch.offFlag, 0, 255, 'Off flag')
  if (patch.gameBrightness !== undefined) out[gameBrightnessOffset] = clamp(patch.gameBrightness, 4)
  if (patch.activeMode !== undefined) {
    const mode = LED_OPTIONS.find(m => m.col0 === patch.activeMode)
    if (!mode || mode.masked || mode.col0 === 21) throw Error('Unsupported active mode')
    out[9] = 0
    out[10] = mode.col0
  }
  if (patch.selfDefine) out.set([1, 0x12], 9)
  if (patch.modes !== undefined) {
    requireFields(patch.modes, LED_OPTIONS.slice(0, 18).map((_, i) => String(i)))
    for (const [index, edit] of Object.entries(patch.modes)) {
      requireFields(edit, ['lightHW', 'speedHW', 'colorful'])
      const mode = LED_OPTIONS[Number(index)]
      if (mode.masked) throw Error('Masked mode')
      const offset = pairs + 2 * Number(index)
      if (edit.lightHW !== undefined) out[offset] = clamp(edit.lightHW, 4)
      if (edit.speedHW !== undefined) {
        if (!mode.hasSpeed) throw Error('Mode has no speed')
        out[offset + 1] = (clamp(edit.speedHW, 4) << 4) | (out[offset + 1] & 15)
      }
      if (edit.colorful !== undefined) {
        if (!mode.hasColorful || typeof edit.colorful !== 'boolean') throw Error('Invalid colorful toggle')
        out[offset + 1] = (out[offset + 1] & 0xf0) | (edit.colorful ? randomVal & 15 : 0)
      }
    }
  }
  requireBlock(out, LIGHTING)
  return out
}

export type Rgb = readonly [number, number, number]
type PaletteSlot = readonly Rgb[]

function checkColor(rgb: Rgb) {
  if (!Array.isArray(rgb) || rgb.length !== 3) throw Error('Expected RGB triple')
  for (const channel of rgb) integer(channel, 0, 255, 'RGB channel')
}

function readColor(bytes: Uint8Array, offset: number, stride = 1): Rgb {
  return [bytes[offset], bytes[offset + stride], bytes[offset + 2 * stride]]
}

export function decodeRgbTable(block: Uint8Array) {
  requireBlock(block, RGB_TABLE)
  return Array.from({length: 20}, (_, col0) =>
    Array.from({length: 7}, (_, i) => readColor(block, 21 * col0 + 3 * i)))
}

// Dense slots indexed by col0. An optional baseline retains opaque padding during edits.
export function encodeRgbTable(slots: readonly PaletteSlot[], baseline?: Uint8Array) {
  if (!Array.isArray(slots) || slots.length !== 20) throw Error('Expected RGB slots 0..19')
  if (baseline !== undefined) requireBlock(baseline, RGB_TABLE)
  const out = baseline === undefined ? new Uint8Array(RGB_TABLE.size) : new Uint8Array(baseline)
  const payload = out.subarray(0, RGB_BYTES)
  let offset = 0
  for (const slot of slots) {
    if (!Array.isArray(slot) || slot.length !== 7) throw Error('Expected seven colors per slot')
    for (const rgb of slot) {
      checkColor(rgb)
      payload.set(rgb, offset)
      offset += 3
    }
  }
  out.set(RGB_TABLE.trailer, RGB_TABLE.offset)
  return out
}

export function decodeGameLeds(block: Uint8Array) {
  requireBytes(block, GAME_BYTES)
  return Array.from({length: LED_COUNT}, (_, i) => readColor(block, i, LED_COUNT))
}

// Planar: 126 red bytes, then green, then blue.
export function encodeGameLeds(leds: readonly Rgb[]) {
  if (!Array.isArray(leds) || leds.length !== LED_COUNT) throw Error('Expected 126 LEDs')
  const out = new Uint8Array(GAME_BYTES)
  for (const [i, rgb] of leds.entries()) {
    checkColor(rgb)
    for (let c = 0; c < 3; c++) out[i + LED_COUNT * c] = rgb[c]
  }
  return out
}
