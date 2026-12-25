import {TRANSPORTS, macroImageLength, type Target, type Transport} from '../protocol/index.ts'
import {delay, errorText} from '../shared.ts'

// Also the write order. Matrices precede macros, so a failed macro write is never referenced after rollback.
export const BLOCK_KEYS = ['lighting', 'palette', 'baseMatrix', 'fn1Matrix', 'gameLeds', 'macroBuffer'] as const
export type BlockKey = (typeof BLOCK_KEYS)[number]
export type HardwareBlocks = Partial<Record<BlockKey, Uint8Array>>

export const BLOCK_LABELS: Record<BlockKey, string> = {
  lighting: 'Lighting & settings',
  palette: 'Color palette',
  baseMatrix: 'Base keymap',
  fn1Matrix: 'FN1 keymap',
  gameLeds: 'Per-key RGB',
  macroBuffer: 'Macros',
}

export const TRANSPORT_LABELS: Record<Transport, string> = {
  wireless: '2.4 GHz',
  bluetooth: 'BT 5.0',
  wired: 'USB-C',
}

export type Power = {readonly percent: number; readonly flags: number; readonly charging: boolean}

export type RawHardwareSnapshot = Readonly<HardwareBlocks> & {
  readonly transport: Transport
  readonly modelTag: Uint8Array
  readonly capturedAt: number
  readonly lighting: Uint8Array
  // Macro memory was read and holds no image. Absent when it could not be read.
  readonly macrosBlank?: boolean
  readonly power?: Power
}

export type SnapshotResult = {snapshot: RawHardwareSnapshot; warnings: string[]; woke: boolean}

export function pickBlocks(source: Readonly<HardwareBlocks>): HardwareBlocks {
  const out: HardwareBlocks = {}
  for (const key of BLOCK_KEYS) {
    const bytes = source[key]
    if (bytes) out[key] = bytes.slice()
  }
  return out
}

export function targetFor(transport: Transport): Target {
  const {vid, pid, usagePage, usage, reportType, reportId, reportLength} = TRANSPORTS[transport]
  return {transport, vid, pid, usagePage, usage, reportType, reportId, reportLength}
}

// Observed on hardware: flags 0x10 while charging, 0x01 on battery.
export function parsePower(bytes: Uint8Array): Power {
  return {percent: bytes[0], flags: bytes[1], charging: (bytes[1] & 0x10) !== 0}
}

export function macroFields(bytes: Uint8Array): Pick<RawHardwareSnapshot, 'macroBuffer' | 'macrosBlank'> {
  const length = macroImageLength(bytes)
  if (length > bytes.length) {
    throw Error(`Macros use ${length} B but this connection can read only ${bytes.length} B. Sync over USB-C.`)
  }
  return length ? {macroBuffer: bytes.slice(0, length)} : {macrosBlank: true}
}

// One unreadable block must not hide the rest, but a cancelled or unplugged device ends the sync.
export async function readOptional<T>(
  device: HIDDevice,
  name: string,
  warnings: string[],
  read: () => Promise<T>,
  signal?: AbortSignal,
  settleMs = 0,
): Promise<T | undefined> {
  signal?.throwIfAborted()
  try {
    return await read()
  } catch (error) {
    signal?.throwIfAborted()
    if (!device.opened) throw error
    warnings.push(`${name}: ${errorText(error)}`)
    await delay(settleMs, signal)
  }
}
