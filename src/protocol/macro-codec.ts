import {HID_TO_CODE, MAX_MACRO_BYTES, MAX_MACROS, PAGE_SIZE} from './constants.ts'
import {integer, requireFields} from './validation.ts'

// Delay belongs to the preceding key transition. There is no standalone delay opcode.
export type MacroEvent = {type: 'down' | 'up', hid: number, delayMs: number}
export type Macro = {name: string, events: readonly MacroEvent[]}

function bodySize(macro: Macro) {
  requireFields(macro, ['name', 'events'])
  const {name, events} = macro
  if (typeof name !== 'string' || !name.length || name.length > 30 ||
      /[\p{Cc}\p{Cs}]/u.test(name)) throw Error('Invalid macro name (1..30 UTF-16 units)')
  if (!Array.isArray(events)) throw Error('Expected macro events')
  integer(events.length, 1, 1000, 'Macro event count')
  const held = new Set<number>()
  let duration = 0
  for (const event of events) {
    requireFields(event, ['type', 'hid', 'delayMs'])
    const {type, hid, delayMs} = event
    integer(hid, 1, 255, 'Macro HID usage')
    if (HID_TO_CODE[hid] === undefined) throw Error('Unknown macro key')
    duration += integer(delayMs, 0, 0xfffff, 'Event delay')
    if (duration > 60_000) throw RangeError('Macro exceeds 60 seconds')
    if (type === 'down') {
      if (held.has(hid)) throw Error('A key is pressed again before it is released')
      held.add(hid)
    } else if (type === 'up') {
      if (!held.delete(hid)) throw Error('A key is released before it is pressed')
    } else throw Error('Unknown macro event')
  }
  if (held.size) throw Error('Release every pressed key before the end')
  return 1 + name.length * 2 + events.length * 4
}

function checkSize(n: number) {
  return integer(n, 1, MAX_MACRO_BYTES, 'Macro image bytes')
}

export function encodeMacroBuffer(macros: readonly Macro[]) {
  if (!Array.isArray(macros)) throw Error('Expected macros')
  integer(macros.length, 1, MAX_MACROS, 'Macro count')
  const directory = macros.length * 4
  let total = directory
  for (const macro of macros) total = checkSize(total + bodySize(macro))

  const bytes = new Uint8Array(total)
  const view = new DataView(bytes.buffer)
  let pos = directory
  for (const [index, {name, events}] of macros.entries()) {
    const start = pos
    view.setUint16(index * 4, start, true)
    bytes[pos++] = 2 * name.length
    for (let j = 0; j < name.length; j++, pos += 2) view.setUint16(pos, name.charCodeAt(j), true)
    for (const {hid, type, delayMs} of events) {
      const flags = (type === 'up' ? 0x80 : 0) | (hid >= 0xe0 ? 0x10 : 0)
      bytes[pos++] = flags | (delayMs >> 16)
      view.setUint16(pos, delayMs & 0xffff, false)
      pos += 2
      bytes[pos++] = hid
    }
    view.setUint16(index * 4 + 2, pos - start, true)
  }
  return bytes
}

export function decodeMacroBuffer(bytes: Uint8Array): Macro[] {
  if (!(bytes instanceof Uint8Array)) throw Error('Expected macro bytes')
  checkSize(bytes.length)
  // Empty wired readback was zero-filled. This is never an authorized erase image.
  if (bytes.length % PAGE_SIZE === 0 && bytes.every(b => b === 0)) return []
  if (bytes.length < 4) throw Error('Truncated macro directory')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let pos = view.getUint16(0, true)
  const count = integer(pos / 4, 1, MAX_MACROS, 'Macro count')
  if (pos > bytes.length) throw Error('Truncated macro directory')
  const macros: Macro[] = []
  for (let i = 0; i < count; i++) {
    const offset = view.getUint16(4 * i, true)
    const end = offset + view.getUint16(4 * i + 2, true)
    if (offset !== pos || end <= pos || end > bytes.length) throw Error('Invalid macro directory')
    const nameBytes = bytes[pos++]
    const nameEnd = pos + nameBytes
    if (nameBytes % 2 || nameBytes > 60 || nameEnd > end || (end - nameEnd) % 4) {
      throw Error('Invalid macro name length or event tail')
    }
    let name = ''
    for (; pos < nameEnd; pos += 2) name += String.fromCharCode(view.getUint16(pos, true))
    const events: MacroEvent[] = []
    for (; pos < end; pos += 4) {
      const flags = bytes[pos]
      const hid = bytes[pos + 3]
      if ((flags & 0x70) !== (hid >= 0xe0 ? 0x10 : 0)) throw Error('Unsupported macro key type')
      const delayMs = ((flags & 15) << 16) | view.getUint16(pos + 1, false)
      events.push({type: flags & 0x80 ? 'up' : 'down', hid, delayMs})
    }
    const macro = {name, events}
    bodySize(macro)
    macros.push(macro)
  }
  if (pos !== bytes.length) throw Error('Trailing macro bytes')
  return macros
}

export function splitMacroPages(bytes: Uint8Array) {
  if (!decodeMacroBuffer(bytes).length) throw Error('Empty macro image')
  return Array.from({length: Math.ceil(bytes.length / PAGE_SIZE)}, (_, i) =>
    new Uint8Array(bytes.subarray(i * PAGE_SIZE, (i + 1) * PAGE_SIZE)))
}

// Image length from the directory, which may exceed the bytes given. Zero means blank memory.
export function macroImageLength(bytes: Uint8Array) {
  if (bytes.every(b => b === 0) || bytes.every(b => b === 0xff)) return 0
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length < 4 ? 0 : view.getUint16(0, true)
  const directory = end
  if (directory % 4 || directory < 4 || directory > MAX_MACROS * 4 || directory > bytes.length) {
    throw Error('Invalid macro directory')
  }
  for (let i = 0; i < directory; i += 4) {
    const length = view.getUint16(i + 2, true)
    if (view.getUint16(i, true) !== end || !length) throw Error('Invalid macro directory')
    end += length
  }
  return checkSize(end)
}
