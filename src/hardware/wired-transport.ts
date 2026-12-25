import {
  GAME_BYTES, LIGHTING, MATRIX, MODEL_TAG, PAGE_SIZE, RGB_TABLE, TRANSPORTS,
  buildWiredPages, macroImageLength, reassembleWiredPages, type Operation,
} from '../protocol/index.ts'
import {UnstableReadingError, closeDevice, delay, equalBytes, hasReport, hexByte, within} from '../shared.ts'
import {macroFields, parsePower, readOptional, targetFor, type SnapshotResult} from './blocks.ts'

/** A USB report takes milliseconds. One that takes this long will not finish. */
export const WIRED_TIMEOUT_MS = 5000
const {vid, pid, usagePage, usage, reportId, reportLength, payloadLength, headerLength} = TRANSPORTS.wired

type WiredReadOptions = {signal?: AbortSignal; delayMs?: number}
type WiredSnapshotOptions = WiredReadOptions & {onProgress?: (step: string) => void}

// A matching descriptor permits only the identity query. The model tag authorizes the rest.
export function isWiredDevice(device: HIDDevice) {
  return device.vendorId === vid && device.productId === pid &&
    device.collections.filter(c => c.usagePage === usagePage && c.usage === usage &&
      hasReport(c.featureReports, reportId, payloadLength)).length === 1
}

/**
 * Chromium returns the full 520 bytes, 519 without the report ID, or a short USB
 * transfer that ends after the data. All three become one zero-filled 520-byte frame.
 */
export function normalizeFeatureReport(view: DataView, dataLength = PAGE_SIZE): Uint8Array {
  const raw = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
  const hasId = raw.length === reportLength || (raw.length !== payloadLength && raw[0] === reportId)
  const frame = new Uint8Array(reportLength)
  if (raw.length > reportLength || raw.length + (hasId ? 0 : 1) < headerLength + dataLength) {
    const head = Array.from(raw.subarray(0, 16), hexByte).join(' ')
    throw RangeError(`Unexpected feature report length: ${raw.length}, need ${headerLength + dataLength} (head=${head}).`)
  }
  if (hasId && raw[0] !== reportId) throw Error(`Unexpected feature report ID: 0x${hexByte(raw[0])}`)
  frame[0] = reportId
  frame.set(raw, hasId ? 0 : 1)
  return frame
}

export async function readWiredBlock(
  device: HIDDevice,
  command: number,
  selector: number,
  length: number,
  modelTag?: Uint8Array | readonly number[],
  {signal, delayMs = 20}: WiredReadOptions = {},
): Promise<Uint8Array> {
  if (!isWiredDevice(device)) throw Error('Expected the MK75 USB-C interface (258A:010C, 519-byte feature report 6).')
  const op: Operation = {target: targetFor('wired'), command, direction: 'read', selector, length, modelTag}
  const replies: Uint8Array[] = []
  for (const request of buildWiredPages(op)) { // Rejects anything but an allowlisted read
    signal?.throwIfAborted()
    await within(device.sendFeatureReport(reportId, request.subarray(1) as BufferSource), WIRED_TIMEOUT_MS)
    await delay(delayMs, signal)
    const view = await within(device.receiveFeatureReport(reportId), WIRED_TIMEOUT_MS)
    signal?.throwIfAborted()
    replies.push(normalizeFeatureReport(view, request[6] | (request[7] << 8)))
  }
  return reassembleWiredPages(op, replies)
}

async function readWiredLighting(
  device: HIDDevice,
  tag: Uint8Array | readonly number[],
  options: WiredReadOptions = {},
) {
  const read = () => readWiredBlock(device, 0x84, 0, LIGHTING.size, tag, options)
  const first = await read()
  await delay(options.delayMs ?? 150, options.signal)
  if (!equalBytes(first, await read())) throw new UnstableReadingError()
  return first
}

export const readWiredPower = async (device: HIDDevice, tag: Uint8Array, options: WiredReadOptions = {}) =>
  parsePower(await readWiredBlock(device, 0x87, 2, 2, tag, options))

// Page 0 holds the directory, which gives the length of the rest.
async function readWiredMacros(
  device: HIDDevice,
  tag: Uint8Array | readonly number[],
  options: WiredReadOptions = {},
) {
  const page = await readWiredBlock(device, 0x85, 0, PAGE_SIZE, tag, options)
  const length = macroImageLength(page)
  return length > PAGE_SIZE ? readWiredBlock(device, 0x85, 0, length, tag, options) : page
}

export async function withWiredSession<T>(
  device: HIDDevice,
  options: WiredSnapshotOptions,
  run: (tag: Uint8Array) => Promise<T>,
): Promise<T> {
  if (!isWiredDevice(device)) throw Error('Expected the MK75 USB-C interface (258A:010C, 519-byte feature report 6).')
  options.signal?.throwIfAborted()
  try {
    await device.open()
    options.onProgress?.('identity')
    return await run(await readWiredBlock(device, 0x82, 1, MODEL_TAG.length, undefined, options))
  } finally {
    await closeDevice(device)
  }
}

export async function readFullWiredSnapshot(
  device: HIDDevice,
  options: WiredSnapshotOptions = {},
): Promise<SnapshotResult> {
  return withWiredSession(device, options, async tag => {
    const warnings: string[] = []
    const optional = <T>(name: string, read: () => Promise<T>) => {
      options.onProgress?.(name)
      return readOptional(device, name, warnings, read, options.signal)
    }
    const block = (name: string, command: number, selector: number, length: number) =>
      optional(name, () => readWiredBlock(device, command, selector, length, tag, options))

    options.onProgress?.('lighting')
    const lighting = await readWiredLighting(device, tag, options)
    options.onProgress?.('power')
    const power = await readWiredPower(device, tag, options)
    const snapshot = {
      transport: 'wired' as const,
      modelTag: tag,
      capturedAt: Date.now(),
      lighting,
      power,
      baseMatrix: await block('baseMatrix', 0x83, 0, MATRIX.size),
      fn1Matrix: await block('fn1Matrix', 0x83, 1, MATRIX.size),
      palette: await block('palette', 0x8a, 0, RGB_TABLE.size),
      gameLeds: await block('gameLeds', 0x86, 0, GAME_BYTES),
      ...await optional('macroBuffer', async () => macroFields(await readWiredMacros(device, tag, options))),
    }
    options.signal?.throwIfAborted()
    return {snapshot, warnings, woke: false}
  })
}
