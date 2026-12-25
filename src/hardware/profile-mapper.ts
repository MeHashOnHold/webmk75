import {
  LED_OPTIONS, MAX_MACROS,
  decodeGameLeds, decodeKeyAction, decodeKeyMatrix, decodeLightingBlock, decodeMacroBuffer, decodeRgbTable,
  encodeGameLeds, encodeKeyAction, encodeKeyMatrix, encodeLightingBlock, encodeMacroBuffer, encodeRgbTable,
  isProtectedSlot,
  type KeyAction, type LightingPatch, type Macro as ProtocolMacro, type MacroEvent, type MatrixEdit, type Rgb,
} from '../protocol/index.ts'
import {
  KEY_SLOTS, MACRO_PREFIX, SLOT_KEYS, defaultBytes, formatAction, hidFromName, hidName, parseAction,
} from '../key-actions.ts'
import {equalBytes, errorText, hexByte} from '../shared.ts'
import {OFF, SELF_DEFINE, SLEEP_STEPS, effects, type Macro, type Profile} from '../ui/mk75-data.ts'
import {type BlockKey, type HardwareBlocks, type RawHardwareSnapshot} from './blocks.ts'

type Lighting = ReturnType<typeof decodeLightingBlock>
type MatrixKey = 'baseMatrix' | 'fn1Matrix'
const MATRIX_KEYS: readonly MatrixKey[] = ['baseMatrix', 'fn1Matrix']

const SLEEP_OFF = SLEEP_STEPS.length - 1
// A time the editor does not list shows as the closest shorter one.
const sleepIndex = (raw: number) => raw === 0 ? SLEEP_OFF : SLEEP_STEPS.findLastIndex(step => step > 0 && step <= raw)

const toHex = (rgb: Rgb) => '#' + rgb.map(hexByte).join('').toLowerCase()
const toRgb = (hex: string): Rgb => {
  const value = Number.parseInt(hex.slice(1), 16)
  return [value >> 16, value >> 8 & 255, value & 255]
}

function modeOf(lighting: Lighting) {
  const mode = lighting.isGameMode ? SELF_DEFINE : LED_OPTIONS.findIndex(option => option.col0 === lighting.activeMode)
  if (mode < 0) {
    throw Error(`Unsupported lighting mode 0x${hexByte(lighting.activeMode)}. Pick another effect on the keyboard and sync again.`)
  }
  return mode
}

// What the editor shows for an effect. Self-define keeps its brightness in a byte of its own.
function modeState(lighting: Lighting, mode: number) {
  const {lightHW, speedHW, colorful} = lighting.modes[mode]
  const bright = mode === SELF_DEFINE && lighting.gameBrightness <= 4 ? lighting.gameBrightness : lightHW
  return {bright: Math.min(bright, 4), speed: Math.min(speedHW, 4), colorful}
}

// Observed on hardware: the low nibble picks swatch 0..6 of the effect's palette row, or 7 for multicolor.
const swatchOf = (lighting: Lighting, mode: number) => {
  const nibble = lighting.modes[mode].colorNibble
  return nibble < 7 ? nibble : 0
}

/** Applies a lighting block to a copy of the profile. Settings the active effect does not have stay as they were. */
export function applyLightingBlock(block: Uint8Array, profile: Profile, palette?: Uint8Array): Profile {
  const lighting = decodeLightingBlock(block)
  const mode = modeOf(lighting)
  const next = structuredClone(profile)
  const {light} = next
  next.debounce = lighting.debounce
  next.sleep = sleepIndex(lighting.sleep)
  if (lighting.sideMode <= 4) next.side = lighting.sideMode
  light.mode = mode
  if (mode === OFF) return next
  const {hasSpeed, hasColorful, col0} = LED_OPTIONS[mode]
  const state = modeState(lighting, mode)
  light.bright = state.bright
  if (hasSpeed) light.speed = state.speed
  if (hasColorful) {
    light.colorful = state.colorful
    if (palette) light.color = toHex(decodeRgbTable(palette)[col0][swatchOf(lighting, mode)])
  }
  return next
}

// Names as the editor needs them: present and unique. Used for both sides of a comparison, so a
// repaired name never counts as an edit.
function readMacros(buffer: Uint8Array | undefined): ProtocolMacro[] {
  if (!buffer) return []
  const seen = new Set<string>()
  return decodeMacroBuffer(buffer).map((macro, i) => {
    const base = macro.name.trim() || `Macro ${i + 1}`
    let name = base
    for (let n = 2; seen.has(name); n++) name = `${base.slice(0, 26)} ${n}`
    seen.add(name)
    return {...macro, name}
  })
}

function keyLabels(block: Uint8Array, layer: number, macroNames: string[], warn: (message: string) => void = () => {}) {
  const labels: Record<string, string> = {}
  for (const [slot, action] of decodeKeyMatrix(block).entries()) {
    const bytes = block.subarray(slot * 4, slot * 4 + 4)
    if (defaultBytes(layer, slot).every((b, i) => bytes[i] === b)) continue
    const key = SLOT_KEYS.get(slot)
    const label = formatAction(action, macroNames)
    if (key && label) labels[key] = label
    else {
      warn(`${layer ? 'FN1' : 'Base'} ${key ? `key ${key}` : `slot ${slot}`} holds an unknown action ` +
        `[${Array.from(bytes, hexByte).join(' ')}]. It is kept as it is.`)
    }
  }
  return labels
}

/** Builds an editor profile from a snapshot. Blocks that were not read keep the values in `fallback`. */
export function hydrateProfileFromSnapshot(snapshot: RawHardwareSnapshot, fallback: Profile) {
  const warnings: string[] = []
  const warn = (message: string) => void warnings.push(message)
  const profile = applyLightingBlock(snapshot.lighting, fallback, snapshot.palette)

  // How a macro repeats is stored with the key that plays it, not with the macro.
  const loops = new Map<number, Pick<Macro, 'loop' | 'cycles'>>()
  for (const key of MATRIX_KEYS) {
    const block = snapshot[key]
    if (!block) continue
    for (const action of decodeKeyMatrix(block)) {
      if (action.type === 'macro' && !loops.has(action.macroIdx0)) {
        loops.set(action.macroIdx0, {loop: action.loopMode, cycles: action.repeatCount})
      }
    }
  }
  // The keyboard cannot store it for a macro no key plays, so that comes from the fallback.
  const kept = new Map(fallback.macros.map(({name, loop, cycles}) => [name, {loop, cycles}]))
  const macros = readMacros(snapshot.macroBuffer)
  if (macros.length) {
    profile.macros = macros.map(({name, events}, i) => ({
      name, ...(loops.get(i) ?? kept.get(name) ?? {loop: 1, cycles: 1}),
      steps: events.flatMap(({type, hid, delayMs}): Macro['steps'] =>
        [[type === 'down' ? 0 : 2, hidName(hid)!], ...(delayMs ? [[1, delayMs] as [1, number]] : [])]),
    }))
  }

  const names = macros.map(macro => macro.name)
  for (const [layer, key] of MATRIX_KEYS.entries()) {
    const block = snapshot[key]
    if (block) profile.maps[layer] = keyLabels(block, layer, names, warn)
  }

  if (snapshot.gameLeds) {
    profile.paint = {}
    for (const [slot, rgb] of decodeGameLeds(snapshot.gameLeds).entries()) {
      if (!rgb.some(Boolean)) continue
      const key = SLOT_KEYS.get(slot)
      if (key) profile.paint[key] = toHex(rgb)
      else warn(`LED slot ${slot} is lit but has no key. It is kept as it is.`)
    }
  }
  return {profile, warnings}
}

function encodeLighting(draft: Profile, baseline: Uint8Array) {
  const now = decodeLightingBlock(baseline)
  const {light} = draft
  const from = modeOf(now)
  const to = light.mode
  const option = LED_OPTIONS[to]
  // Compare in editor terms, so a stored value the editor had to clamp is not rewritten.
  const patch: LightingPatch = {}
  if (draft.debounce !== now.debounce) patch.debounce = draft.debounce
  if (draft.sleep !== sleepIndex(now.sleep)) patch.sleep = SLEEP_STEPS[draft.sleep]
  if (now.sideMode <= 4) patch.sideMode = draft.side
  if (to !== from) {
    if (option.masked) throw Error(`The MK75 firmware does not have ${effects[to]}. Choose another effect.`)
    if (to === SELF_DEFINE) patch.selfDefine = true
    else patch.activeMode = option.col0
    // Observed on hardware: 0x38 is 0x80 while off and 0 otherwise. Any other value is left alone.
    if (to === OFF && now.offFlag === 0) patch.offFlag = 0x80
    if (from === OFF && now.offFlag === 0x80) patch.offFlag = 0
  }
  if (to !== OFF && !option.masked) {
    const state = modeState(now, to)
    if (to === SELF_DEFINE) {
      if (light.bright !== state.bright && now.gameBrightness <= 4) patch.gameBrightness = light.bright
    } else {
      patch.modes = {[to]: {
        ...(light.bright !== state.bright && {lightHW: light.bright}),
        ...(option.hasSpeed && light.speed !== state.speed && {speedHW: light.speed}),
        ...(option.hasColorful && light.colorful !== state.colorful && {colorful: light.colorful}),
      }}
    }
  }
  return encodeLightingBlock(baseline, patch)
}

function encodePalette(draft: Profile, baseline: Uint8Array, lighting: Uint8Array) {
  const {mode, color, colorful} = draft.light
  const {hasColorful, masked, col0} = LED_OPTIONS[mode]
  if (!hasColorful || masked || colorful) return baseline // This color is not in use
  const rows = decodeRgbTable(baseline).map(row => [...row])
  rows[col0][swatchOf(decodeLightingBlock(lighting), mode)] = toRgb(color)
  return encodeRgbTable(rows, baseline)
}

function encodePaint(draft: Profile, baseline: Uint8Array) {
  const leds = decodeGameLeds(baseline)
  for (const [key, slot] of KEY_SLOTS) leds[slot] = toRgb(draft.paint[key] ?? '#000000')
  return encodeGameLeds(leds)
}

function encodeMatrix(draft: Profile, layer: 0 | 1, baseline: Uint8Array, macroNames: string[], macrosKnown: boolean) {
  const before = keyLabels(baseline, layer, macroNames)
  const after = draft.maps[layer]
  const edits: MatrixEdit[] = []
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const label = after[key]
    const isMacro = label?.startsWith(MACRO_PREFIX)
    // An unchanged macro name can still mean a new position or repeat setting.
    if (label === before[key] && !isMacro) continue
    const slot = KEY_SLOTS.get(key)
    if (slot === undefined) throw Error(`Unknown key "${key}"`)
    if (isProtectedSlot(layer, slot)) throw Error(`${key} is protected on the ${layer ? 'FN1' : 'Base'} layer. Restore it in Keymap.`)
    let bytes: Uint8Array = Uint8Array.from(defaultBytes(layer, slot))
    if (isMacro) {
      if (!macrosKnown) throw Error('Macros on the keyboard could not be read, so none can be assigned. Sync again.')
      const index = draft.macros.findIndex(macro => macro.name === label.slice(MACRO_PREFIX.length))
      if (index < 0) throw Error(`${key} plays "${label}", which does not exist`)
      const {loop, cycles} = draft.macros[index]
      bytes = encodeKeyAction({type: 'macro', loopMode: loop, repeatCount: loop === 1 ? cycles : 1, macroIdx0: index})
    } else if (label !== undefined) bytes = encodeKeyAction(parseAction(label))
    if (!equalBytes(bytes, baseline.subarray(slot * 4, slot * 4 + 4))) {
      edits.push({slot, action: decodeKeyAction(bytes) as KeyAction})
    }
  }
  return encodeKeyMatrix(baseline, edits, {layer, macroCount: draft.macros.length})
}

function toProtocolMacro({name, steps}: Macro): ProtocolMacro {
  const events: MacroEvent[] = []
  for (const [kind, value] of steps) {
    if (kind === 1) {
      const last = events.at(-1)
      if (!last) throw Error('Start with a key, not a delay')
      last.delayMs += value
      continue
    }
    const hid = hidFromName(value)
    if (hid === undefined) throw Error(`${value} cannot be used in a macro`)
    events.push({type: kind ? 'up' : 'down', hid, delayMs: 0})
  }
  if (!events.length) throw Error('Add at least one key')
  return {name, events}
}

/** Why the keyboard could not store this macro, if there is a reason. */
export function macroProblem(macro: Macro): string | undefined {
  try {
    encodeMacroBuffer([toProtocolMacro(macro)])
  } catch (error) {
    return errorText(error)
  }
}

function encodeMacros(draft: Profile, snapshot: RawHardwareSnapshot) {
  const {macros, maps} = draft
  if (macros.length > MAX_MACROS) throw Error(`${macros.length} macros exceed the limit of ${MAX_MACROS}`)
  const {macroBuffer, macrosBlank} = snapshot
  const isUsed = maps.some(map => Object.values(map).some(label => label.startsWith(MACRO_PREFIX)))
  if (!macroBuffer && !(macrosBlank && isUsed)) return
  for (const macro of macros) {
    const problem = macroProblem(macro)
    if (problem) throw Error(`Macro "${macro.name}": ${problem}`)
  }
  const image = encodeMacroBuffer(macros.map(toProtocolMacro))
  if (!macroBuffer) return image
  const before = readMacros(macroBuffer)
  if (before.length && equalBytes(image, encodeMacroBuffer(before))) return macroBuffer
  if (!snapshot.baseMatrix || !snapshot.fn1Matrix) {
    throw Error('Both keymaps must be synced before macros can change, because keys refer to macros by position')
  }
  return image
}

type EncodedHardwarePatch = {
  readonly changedBlocks: HardwareBlocks
  readonly errors: Partial<Record<BlockKey, string>>
}

/** The blocks that must be written to turn the snapshot into the draft. Bytes the editor does not manage are kept. */
export function encodeProfileToHardwareBlocks(draft: Profile, snapshot: RawHardwareSnapshot): EncodedHardwarePatch {
  const changedBlocks: HardwareBlocks = {}
  const errors: Partial<Record<BlockKey, string>> = {}
  const attempt = (key: BlockKey, encode: (baseline: Uint8Array) => Uint8Array | undefined) => {
    const baseline = snapshot[key]
    if (!baseline && key !== 'macroBuffer') return
    try {
      const next = encode(baseline!)
      if (next && !(baseline && equalBytes(next, baseline))) changedBlocks[key] = next
    } catch (error) {
      errors[key] = errorText(error)
    }
  }
  let macroNames: string[] = []
  attempt('macroBuffer', () => {
    macroNames = readMacros(snapshot.macroBuffer).map(macro => macro.name)
    return encodeMacros(draft, snapshot)
  })
  attempt('lighting', block => encodeLighting(draft, block))
  attempt('palette', block => encodePalette(draft, block, snapshot.lighting))
  const macrosKnown = !!snapshot.macroBuffer || !!snapshot.macrosBlank
  attempt('baseMatrix', block => encodeMatrix(draft, 0, block, macroNames, macrosKnown))
  attempt('fn1Matrix', block => encodeMatrix(draft, 1, block, macroNames, macrosKnown))
  attempt('gameLeds', block => encodePaint(draft, block))
  return {changedBlocks, errors}
}
