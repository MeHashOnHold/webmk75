// Report lengths include the ID.
const radio = {
  vid: 0x3554, usagePage: 0xff02, usage: 2, reportType: 'input-output',
  reportId: 0x13, reportLength: 20, payloadLength: 19, chunkSize: 14,
  checksum: 'sum8', ic2481: 1, writeTimeoutMs: 7000, readTimeoutMs: 5000,
} as const

export const TRANSPORTS = Object.freeze({
  wireless: Object.freeze({...radio, transport: 'wireless', pid: 0xfa09, onlineCheck: true} as const),
  bluetooth: Object.freeze({...radio, transport: 'bluetooth', pid: 0xfa07, onlineCheck: false} as const),
  wired: Object.freeze({
    transport: 'wired', vid: 0x258a, pid: 0x010c, usagePage: 0xff00, usage: 1, fw: 24,
    reportType: 'feature', reportId: 6, reportLength: 520, payloadLength: 519,
    headerLength: 8, chunkSize: 512, checksum: null, onlineCheck: false,
  } as const),
})
export type Transport = keyof typeof TRANSPORTS
export const MODEL_TAG = Object.freeze([3, 0, 0, 0, 0, 0xc6])
export const PAGE_SIZE = 512
export const MAX_MACRO_BYTES = 4096
export const MAX_MACROS = 100
export const LED_COUNT = 126
export const GAME_BYTES = LED_COUNT * 3
export const RGB_BYTES = 20 * 7 * 3
export const LIGHTING = Object.freeze({size: 128, offset: 0x7e, trailer: Object.freeze([0x5a, 0xa5])})
export const MATRIX = Object.freeze({size: 512, offset: 0x1fc, trailer: Object.freeze([0, 0, 0x5a, 0xa5])})
export const RGB_TABLE = Object.freeze({size: 512, offset: 0x1fa, trailer: Object.freeze([0x5a, 0xa5, 0, 0, 0, 0])})

// The vendor driver hides 0x22120. The keyboard's own Fn+\ cycle includes index 8 (0x0A=9), so only
// 5, 13 and 17 are missing from the firmware.
export const LED_MASK = 0x22020
// In KB.ini order. Direction is absent and the two color capabilities match on all MK75 rows.
const effects = [
  ['Fixed_on', 1, 1, false, true, true],
  ['Respire', 2, 3, true, true, true],
  ['Rainbow', 3, 2, true, true, false],
  ['Flash_away', 4, 19, true, true, true],
  ['Raindrops', 5, 15, true, true, true],
  ['Rainbow_wheel', 6, 13, true, true, true],
  ['Ripples_shining', 7, 20, true, true, true],
  ['Stars_twinkle', 8, 16, true, true, true],
  ['Shadow_disappear', 9, 18, true, true, true],
  ['Retro_snake', 10, 5, true, true, true],
  ['Neon_stream', 11, 7, true, true, true],
  ['Reaction', 12, 17, true, true, true],
  ['Sine_wave', 13, 12, true, true, true],
  ['Retinue scanning', 14, 8, true, true, true],
  ['Rotating windmill', 15, 28, true, true, false],
  ['Colorful waterfall', 16, 30, true, true, false],
  ['Blossoming', 17, 14, true, true, false],
  ['Rotating storm', 18, 29, true, true, true],
  ['Self-define', 21, 0, false, false, false],
  ['OFF', 0, 0, false, false, false],
] as const
export const LED_OPTIONS = Object.freeze(effects.map(([name, col0, col1, hasSpeed, hasBrightness, hasColor], i) =>
  Object.freeze({option: i + 1, name, col0, col1, hasSpeed, hasBrightness, directionType: 0,
    hasColor, hasColorful: hasColor, masked: Boolean(LED_MASK & (1 << i))})))

// Every key usage the firmware accepts, named by browser code. Contiguous from 0x04.
// Browsers report 0x32 as Backslash, so it has a name of its own here.
const contiguous = [
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(c => 'Key' + c).concat(
  [...'1234567890'].map(n => 'Digit' + n),
  ('Enter Escape Backspace Tab Space Minus Equal BracketLeft BracketRight Backslash IntlHash Semicolon Quote ' +
    'Backquote Comma Period Slash CapsLock F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 PrintScreen ScrollLock Pause ' +
    'Insert Home PageUp Delete End PageDown ArrowRight ArrowLeft ArrowDown ArrowUp NumLock NumpadDivide ' +
    'NumpadMultiply NumpadSubtract NumpadAdd NumpadEnter Numpad1 Numpad2 Numpad3 Numpad4 Numpad5 Numpad6 ' +
    'Numpad7 Numpad8 Numpad9 Numpad0 NumpadDecimal IntlBackslash ContextMenu').split(' '))
export const HID_TO_CODE: Readonly<Partial<Record<number, string>>> = Object.freeze({
  ...Object.fromEntries(contiguous.map((code, i) => [i + 4, code])),
  0x68: 'F13', 0x85: 'NumpadComma', 0x87: 'IntlRo', 0x88: 'KanaMode', 0x89: 'IntlYen', 0x8a: 'Convert',
  0x8b: 'NonConvert', 0x90: 'Lang1', 0x91: 'Lang2',
  0xe0: 'ControlLeft', 0xe1: 'ShiftLeft', 0xe2: 'AltLeft', 0xe3: 'MetaLeft',
  0xe4: 'ControlRight', 0xe5: 'ShiftRight', 0xe6: 'AltRight', 0xe7: 'MetaRight',
})
export const CODE_TO_HID: Readonly<Partial<Record<string, number>>> =
  Object.freeze(Object.fromEntries(Object.entries(HID_TO_CODE).map(([hid, code]) => [code, Number(hid)])))

// KB.ini defaults, not a substitute for an actual baseline. K numbers are not slots.
function key(key: string, label: string, slot: number, bytes: [number, number, number, number]) {
  return Object.freeze({key, label, slot, bytes: Object.freeze(bytes)})
}
export const BASE_KEYS = Object.freeze([
  key('K1', "Esc", 0, [0x00, 0x00, 0x00, 0x29]),
  key('K2', "F1", 12, [0x00, 0x00, 0x00, 0x3a]),
  key('K3', "F2", 18, [0x00, 0x00, 0x00, 0x3b]),
  key('K4', "F3", 24, [0x00, 0x00, 0x00, 0x3c]),
  key('K5', "F4", 30, [0x00, 0x00, 0x00, 0x3d]),
  key('K6', "F5", 36, [0x00, 0x00, 0x00, 0x3e]),
  key('K7', "F6", 42, [0x00, 0x00, 0x00, 0x3f]),
  key('K8', "F7", 48, [0x00, 0x00, 0x00, 0x40]),
  key('K9', "F8", 54, [0x00, 0x00, 0x00, 0x41]),
  key('K10', "F9", 60, [0x00, 0x00, 0x00, 0x42]),
  key('K11', "F10", 66, [0x00, 0x00, 0x00, 0x43]),
  key('K12', "F11", 72, [0x00, 0x00, 0x00, 0x44]),
  key('K13', "F12", 78, [0x00, 0x00, 0x00, 0x45]),
  key('K14', "PgDn", 94, [0x00, 0x00, 0x00, 0x4e]),
  key('K15', "`", 1, [0x00, 0x00, 0x00, 0x35]),
  key('K16', "1", 7, [0x00, 0x00, 0x00, 0x1e]),
  key('K17', "2", 13, [0x00, 0x00, 0x00, 0x1f]),
  key('K18', "3", 19, [0x00, 0x00, 0x00, 0x20]),
  key('K19', "4", 25, [0x00, 0x00, 0x00, 0x21]),
  key('K20', "5", 31, [0x00, 0x00, 0x00, 0x22]),
  key('K21', "6", 37, [0x00, 0x00, 0x00, 0x23]),
  key('K22', "7", 43, [0x00, 0x00, 0x00, 0x24]),
  key('K23', "8", 49, [0x00, 0x00, 0x00, 0x25]),
  key('K24', "9", 55, [0x00, 0x00, 0x00, 0x26]),
  key('K25', "0", 61, [0x00, 0x00, 0x00, 0x27]),
  key('K26', "-", 67, [0x00, 0x00, 0x00, 0x2d]),
  key('K27', "=", 73, [0x00, 0x00, 0x00, 0x2e]),
  key('K28', "Backspace", 79, [0x00, 0x00, 0x00, 0x2a]),
  key('K29', "Delete", 91, [0x00, 0x00, 0x00, 0x4c]),
  key('K30', "Tab", 2, [0x00, 0x00, 0x00, 0x2b]),
  key('K31', "Q", 8, [0x00, 0x00, 0x00, 0x14]),
  key('K32', "W", 14, [0x00, 0x00, 0x00, 0x1a]),
  key('K33', "E", 20, [0x00, 0x00, 0x00, 0x08]),
  key('K34', "R", 26, [0x00, 0x00, 0x00, 0x15]),
  key('K35', "T", 32, [0x00, 0x00, 0x00, 0x17]),
  key('K36', "Y", 38, [0x00, 0x00, 0x00, 0x1c]),
  key('K37', "U", 44, [0x00, 0x00, 0x00, 0x18]),
  key('K38', "I", 50, [0x00, 0x00, 0x00, 0x0c]),
  key('K39', "O", 56, [0x00, 0x00, 0x00, 0x12]),
  key('K40', "P", 62, [0x00, 0x00, 0x00, 0x13]),
  key('K41', "[", 68, [0x00, 0x00, 0x00, 0x2f]),
  key('K42', "]", 74, [0x00, 0x00, 0x00, 0x30]),
  key('K43', "\\", 80, [0x00, 0x00, 0x00, 0x31]),
  key('K44', "End", 92, [0x00, 0x00, 0x00, 0x4d]),
  key('K45', "CapsLock", 3, [0x00, 0x00, 0x00, 0x39]),
  key('K46', "A", 9, [0x00, 0x00, 0x00, 0x04]),
  key('K47', "S", 15, [0x00, 0x00, 0x00, 0x16]),
  key('K48', "D", 21, [0x00, 0x00, 0x00, 0x07]),
  key('K49', "F", 27, [0x00, 0x00, 0x00, 0x09]),
  key('K50', "G", 33, [0x00, 0x00, 0x00, 0x0a]),
  key('K51', "H", 39, [0x00, 0x00, 0x00, 0x0b]),
  key('K52', "J", 45, [0x00, 0x00, 0x00, 0x0d]),
  key('K53', "K", 51, [0x00, 0x00, 0x00, 0x0e]),
  key('K54', "L", 57, [0x00, 0x00, 0x00, 0x0f]),
  key('K55', ";", 63, [0x00, 0x00, 0x00, 0x33]),
  key('K56', "'", 69, [0x00, 0x00, 0x00, 0x34]),
  key('K57', "Enter", 81, [0x00, 0x00, 0x00, 0x28]),
  key('K58', "LShift", 4, [0x00, 0x02, 0x00, 0x00]),
  key('K59', "Z", 10, [0x00, 0x00, 0x00, 0x1d]),
  key('K60', "X", 16, [0x00, 0x00, 0x00, 0x1b]),
  key('K61', "C", 22, [0x00, 0x00, 0x00, 0x06]),
  key('K62', "V", 28, [0x00, 0x00, 0x00, 0x19]),
  key('K63', "B", 34, [0x00, 0x00, 0x00, 0x05]),
  key('K64', "N", 40, [0x00, 0x00, 0x00, 0x11]),
  key('K65', "M", 46, [0x00, 0x00, 0x00, 0x10]),
  key('K66', ",", 52, [0x00, 0x00, 0x00, 0x36]),
  key('K67', ".", 58, [0x00, 0x00, 0x00, 0x37]),
  key('K68', "/", 64, [0x00, 0x00, 0x00, 0x38]),
  key('K69', "RShift", 82, [0x00, 0x20, 0x00, 0x00]),
  key('K70', "Up", 88, [0x00, 0x00, 0x00, 0x52]),
  key('K71', "LCtrl", 5, [0x00, 0x01, 0x00, 0x00]),
  key('K72', "LWin", 11, [0x00, 0x08, 0x00, 0x00]),
  key('K73', "LAlt", 17, [0x00, 0x04, 0x00, 0x00]),
  key('K74', "Space", 35, [0x00, 0x00, 0x00, 0x2c]),
  key('K75', "FN", 59, [0x0d, 0x00, 0x00, 0x00]),
  key('K76', "RAlt", 53, [0x00, 0x40, 0x00, 0x00]),
  key('K77', "Left", 83, [0x00, 0x00, 0x00, 0x50]),
  key('K78', "Down", 89, [0x00, 0x00, 0x00, 0x51]),
  key('K79', "Right", 95, [0x00, 0x00, 0x00, 0x4f]),
  key('K80', "PgUp", 93, [0x00, 0x00, 0x00, 0x4b]),
  key('K81', "RCtrl", 65, [0x00, 0x10, 0x00, 0x00]),
  key('K82', "Wheel", 90, [0x07, 0x00, 0x00, 0x14]),
])
export const FN1_DEFAULTS = Object.freeze([
  key('K1', "Esc", 0, [0x07, 0x00, 0x00, 0x04]),
  key('K2', "F1", 12, [0x02, 0x00, 0x02, 0x23]),
  key('K3', "F2", 18, [0x02, 0x00, 0x01, 0x8a]),
  key('K4', "F3", 24, [0x00, 0x04, 0x00, 0x2b]),
  key('K5', "F4", 30, [0x00, 0x08, 0x00, 0x08]),
  key('K6', "F5", 36, [0x08, 0x03, 0x02, 0x00]),
  key('K7', "F6", 42, [0x08, 0x03, 0x01, 0x00]),
  key('K8', "F7", 48, [0x02, 0x00, 0x00, 0xb6]),
  key('K9', "F8", 54, [0x02, 0x00, 0x00, 0xcd]),
  key('K10', "F9", 60, [0x02, 0x00, 0x00, 0xb5]),
  key('K11', "F10", 66, [0x02, 0x00, 0x00, 0xe2]),
  key('K12', "F11", 72, [0x02, 0x00, 0x00, 0xea]),
  key('K13', "F12", 78, [0x02, 0x00, 0x00, 0xe9]),
  key('K15', "`", 1, [0x07, 0x00, 0x00, 0x08]),
  key('K16', "1", 7, [0x07, 0x00, 0x00, 0x05]),
  key('K17', "2", 13, [0x07, 0x00, 0x00, 0x06]),
  key('K18', "3", 19, [0x07, 0x00, 0x00, 0x07]),
  key('K28', "Backspace", 79, [0x07, 0x00, 0x00, 0x13]),
  key('K29', "Delete", 91, [0x00, 0x00, 0x00, 0x49]),
  key('K30', "Tab", 2, [0x08, 0x02, 0x00, 0x00]),
  key('K31', "Q", 8, [0x07, 0x00, 0x00, 0x16]),
  key('K32', "W", 14, [0x07, 0x00, 0x00, 0x0e]),
  key('K33', "E", 20, [0x07, 0x00, 0x00, 0x0f]),
  key('K37', "U", 44, [0x00, 0x00, 0x00, 0x46]),
  key('K38', "I", 50, [0x00, 0x00, 0x00, 0x47]),
  key('K39', "O", 56, [0x00, 0x00, 0x00, 0x48]),
  key('K43', "\\", 80, [0x08, 0x00, 0x00, 0x00]),
  key('K44', "End", 92, [0x00, 0x00, 0x00, 0x4a]),
  key('K50', "G", 33, [0x07, 0x00, 0x00, 0x0a]),
  key('K63', "B", 34, [0x07, 0x00, 0x00, 0x11]),
  key('K68', "/", 64, [0x08, 0x02, 0x00, 0x01]),
  key('K69', "RShift", 82, [0x08, 0x00, 0x00, 0x01]),
  key('K70', "Up", 88, [0x08, 0x03, 0x01, 0x00]),
  key('K72', "LWin", 11, [0x07, 0x00, 0x00, 0x01]),
  key('K76', "RAlt", 53, [0x08, 0x03, 0x00, 0x01]),
  key('K77', "Left", 83, [0x08, 0x04, 0x02, 0x00]),
  key('K78', "Down", 89, [0x08, 0x03, 0x02, 0x00]),
  key('K79', "Right", 95, [0x08, 0x04, 0x01, 0x00]),
  key('K81', "RCtrl", 65, [0x08, 0x04, 0x00, 0x01]),
])
