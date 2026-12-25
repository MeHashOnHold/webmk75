import {
  BASE_KEYS, CODE_TO_HID, FN1_DEFAULTS, HID_TO_CODE, decodeKeyAction, encodeKeyAction, hidAction,
  type DecodedAction, type KeyAction,
} from './protocol/index.ts'

// One table for every key and action name in the app. Names double as the stored keymap format.
const special: Record<string, string> = {
  Escape: 'Esc', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', CapsLock: 'Caps Lock',
  PageUp: 'PgUp', PageDown: 'PgDn', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  ControlLeft: 'Left Ctrl', ShiftLeft: 'Left Shift', AltLeft: 'Left Alt', MetaLeft: 'Win',
  ControlRight: 'Right Ctrl', ShiftRight: 'Right Shift', AltRight: 'Right Alt', MetaRight: 'Right Win',
  PrintScreen: 'Print screen', ScrollLock: 'Scroll lock',
}
const idOf = (code: string) => code.replace(/^(Key|Digit)/, '')
const nameOf = (code: string) => special[code] ?? idOf(code).replace(/(?<=[a-z])(?=[A-Z\d])/g, ' ')

const HID_NAMES = new Map(Object.entries(HID_TO_CODE).map(([hid, code]) => [Number(hid), nameOf(code!)]))
const NAME_HIDS = new Map([...HID_NAMES].map(([hid, name]) => [name, hid]))
export const hidName = (hid: number) => HID_NAMES.get(hid)
export const hidFromName = (name: string) =>
  NAME_HIDS.get(name) ?? (Object.hasOwn(CODE_TO_HID, name) ? CODE_TO_HID[name] : undefined)

/** The 81 physical keys: key ID to matrix slot, display name and slot back to ID. */
export const KEY_SLOTS = new Map<string, number>()
export const KEY_NAMES = new Map<string, string>()
export const SLOT_KEYS = new Map<number, string>()
for (const {slot, bytes} of BASE_KEYS) {
  const [tag, modifiers, , hid] = bytes
  if (tag !== 0 && tag !== 0x0d) continue // The wheel
  const code = tag ? 'FN' : HID_TO_CODE[hid || 0xe0 + Math.log2(modifiers)]!
  const id = idOf(code)
  KEY_SLOTS.set(id, slot)
  KEY_NAMES.set(id, nameOf(code))
  SLOT_KEYS.set(slot, id)
}

// Keys a macro or keymap can send that are not on the board.
export const EXTRA_KEY_NAMES = [...HID_NAMES.values()].filter(name => ![...KEY_NAMES.values()].includes(name))

export const MODIFIERS = [0, 1, 2, 3].map(i => HID_NAMES.get(0xe0 + i)!)

const consumer = (usage: number): KeyAction => ({type: 'consumer', usage})
const mouse = (buttonOrAxis: number, repeatCount = 1): KeyAction => ({type: 'mouse', buttonOrAxis, repeatCount, intervalMs: 0})
const lighting = (parameter: number, direction: number, zone: number): KeyAction => ({type: 'lighting', parameter, direction, zone})
const system = (opcode: number): KeyAction => ({type: 'system', opcode})

export const ACTION_GROUPS = {
  shortcuts: {
    Disabled: hidAction(),
    'Alt + Tab': hidAction(0x2b, 0, 4),
    'File Explorer': hidAction(8, 0, 8),
  },
  media: {
    'Previous track': consumer(0xb6), 'Play / pause': consumer(0xcd), 'Next track': consumer(0xb5), Stop: consumer(0xb7),
    Mute: consumer(0xe2), 'Volume down': consumer(0xea), 'Volume up': consumer(0xe9), 'Media player': consumer(0x183),
    Email: consumer(0x18a), Calculator: consumer(0x192), 'My computer': consumer(0x194),
    'Browser home': consumer(0x223), 'Browser back': consumer(0x224), 'Browser forward': consumer(0x225),
    'Browser stop': consumer(0x226), 'Browser refresh': consumer(0x227), Search: consumer(0x221), Favorites: consumer(0x22a),
  },
  mouse: {
    'Left click': mouse(1), 'Right click': mouse(2), 'Middle click': mouse(3), 'Scroll up': mouse(8, 0),
    'Scroll down': mouse(9, 0), Back: mouse(4), Forward: mouse(5),
  },
  controls: {
    'Brightness +': lighting(3, 1, 0), 'Brightness −': lighting(3, 2, 0), 'Speed +': lighting(4, 1, 0),
    'Speed −': lighting(4, 2, 0), 'Backlight toggle': system(0x13), 'Cycle effect': lighting(0, 0, 0),
    'Cycle color': lighting(2, 0, 0), 'Side brightness': lighting(3, 0, 1), 'Side color': lighting(2, 0, 1),
    'Side effect': lighting(0, 0, 1), 'Side speed': lighting(4, 0, 1), 'Win lock': system(1),
    'Battery level': system(0x11), 'Game mode': system(0x0a), Android: system(0x16), Windows: system(0x0e),
    Mac: system(0x0f), '2.4 GHz': system(8), 'Bluetooth 1': system(5), 'Bluetooth 2': system(6), 'Bluetooth 3': system(7),
  },
  // Decoded and shown, never offered.
  reserved: {'Factory reset': system(4), Wheel: system(0x14), FN: {type: 'fn', layer: 1}, FN2: {type: 'fn', layer: 2}},
} satisfies Record<string, Record<string, KeyAction>>

const LABEL_ACTIONS = new Map<string, KeyAction>(Object.values(ACTION_GROUPS).flatMap(group => Object.entries(group)))
const actionKey = (action: KeyAction) => encodeKeyAction(action).join()
const ACTION_LABELS = new Map([...LABEL_ACTIONS].map(([label, action]) => [actionKey(action), label]))

export const MACRO_PREFIX = 'Macro · '

/** Display name, or undefined when the action is not one WebMK75 can edit. */
export function formatAction(action: DecodedAction, macroNames: readonly string[] = []): string | undefined {
  if (action.type === 'unknown') return
  if (action.type === 'macro') {
    const name = macroNames[action.macroIdx0]
    return name ? MACRO_PREFIX + name : `Macro #${action.macroIdx0 + 1}`
  }
  const known = ACTION_LABELS.get(actionKey(action))
  if (known || action.type !== 'hid') return known
  const parts = Array.from({length: 8}, (_, bit) => action.modMask >> bit & 1 ? hidName(0xe0 + bit) : '')
  return [...parts, hidName(action.hid1) ?? '', hidName(action.hid2) ?? ''].filter(Boolean).join(' + ')
}

/** Inverse of `formatAction` for everything except macros. Throws on a name it does not know. */
export function parseAction(label: string): KeyAction {
  const known = LABEL_ACTIONS.get(label)
  if (known) return known
  const parts = label.split(' + ').map(name => {
    const hid = hidFromName(name.trim())
    if (hid === undefined) throw Error(`Unsupported key action "${label}"`)
    return hid
  })
  const plain = parts.filter(hid => hid < 0xe0)
  if (plain.length > 2) throw Error(`"${label}" has more than two keys besides modifiers`)
  const mask = parts.filter(hid => hid >= 0xe0).reduce((bits, hid) => bits | 1 << (hid - 0xe0), 0)
  return hidAction(plain[0], plain[1], mask)
}

const defaults = [BASE_KEYS, FN1_DEFAULTS].map(keys => new Map(keys.map(key => [key.slot, key.bytes])))
/** Factory bytes for a slot. FN1 slots without a function are empty. */
export const defaultBytes = (layer: number, slot: number): readonly number[] => defaults[layer].get(slot) ?? [0, 0, 0, 0]

/** Factory FN1 functions by key ID. */
export const FN_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  FN1_DEFAULTS.map(({slot, bytes}) => [SLOT_KEYS.get(slot)!, formatAction(decodeKeyAction(Uint8Array.from(bytes)))!]))
