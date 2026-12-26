import {
  GAME_BYTES, LIGHTING, MATRIX, MODEL_TAG, RGB_TABLE, TRANSPORTS,
  buildWirelessQuery, sum8, validateReply, type Operation, type Transport,
} from '../protocol/index.ts'
import {UnstableReadingError, closeDevice, delay, equalBytes, errorText, hasReport, hexByte} from '../shared.ts'
import {after} from '../timer.ts'
import {macroFields, parsePower, readOptional, targetFor, type SnapshotResult} from './blocks.ts'

type RadioTransport = Exclude<Transport, 'wired'>
type RadioQueryOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  // Skip late replies to an earlier query instead of failing on them.
  lenient?: boolean
}
export type RadioOnlineOptions = RadioQueryOptions & {
  wakeRetries?: number
  wakeDelayMs?: number
  wakeSettleMs?: number
  onWait?: () => void
}
type RadioSessionOptions = RadioOnlineOptions & {
  identityDelayMs?: number
  onProgress?: (stage: string) => void
}
type RadioSnapshotOptions = RadioSessionOptions & {
  lightingDelayMs?: number
  lightingRepeatDelayMs?: number
  extendedDelayMs?: number
}
type RadioIdentity = {tag: Uint8Array; length: number; woke: boolean}

const {reportId, payloadLength, reportLength, chunkSize, readTimeoutMs} = TRANSPORTS.wireless
const MAX_CHUNKS = 127
export const RADIO_MAX_MACRO_BYTES = MAX_CHUNKS * chunkSize // 1778

// Sent by the keyboard at any time. Byte 5 is the type: 02 = online state, 05 = battery (percent, flags).
const NOTIFICATION = 0x0a
const MACRO = 0x43
const LARGE_READS = [0x41, 0x42, MACRO, 0x49]
// The firmware omits the tail and trailer of these blocks. Everything it omits is zero except the trailer.
const SHORT_REPLIES: Partial<Record<number, {bytes: number; layout: typeof MATRIX | typeof RGB_TABLE}>> = {
  0x41: {bytes: 504, layout: MATRIX},
  0x49: {bytes: 490, layout: RGB_TABLE},
}

export function radioTransport(device: HIDDevice): RadioTransport {
  const {wireless, bluetooth} = TRANSPORTS
  const transport = ([wireless, bluetooth] as const).find(t =>
    device.vendorId === t.vid && device.productId === t.pid)?.transport
  const interfaces = device.collections.filter(c =>
    c.usagePage === wireless.usagePage && c.usage === wireless.usage &&
    hasReport(c.inputReports, reportId, payloadLength) && hasReport(c.outputReports, reportId, payloadLength))
  if (!transport || interfaces.length !== 1) {
    throw Error('Expected the MK75 radio vendor interface with 19-byte report 0x13.')
  }
  return transport
}

export function matchesRadioDevice(device: HIDDevice) {
  try {
    return !!radioTransport(device)
  } catch {
    return false
  }
}

function parseRadioFrame(view: DataView) {
  if (view.byteLength !== payloadLength) throw Error(`Invalid radio report length: ${view.byteLength}.`)
  const frame = new Uint8Array(reportLength)
  frame[0] = reportId
  frame.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), 1)
  if (sum8(frame.subarray(0, payloadLength)) !== frame[payloadLength]) throw Error('Invalid checksum.')
  return frame
}

// Collects one chunked reply. Unknown shapes are drained to the end, then rejected with their details.
function createCollector(op: Operation) {
  const command = '0x' + hexByte(op.command)
  const expected = Math.ceil(op.length / chunkSize)
  const parts = new Map<number, Uint8Array>()
  let total = 0
  let wanted = 0

  function finish() {
    const bytes = new Uint8Array(wanted * chunkSize)
    for (const [i, part] of parts) bytes.set(part, i * chunkSize)
    const lastSize = parts.get(wanted - 1)!.length
    const data = bytes.subarray(0, (wanted - 1) * chunkSize + lastSize)
    if (op.command === MACRO || data.length === op.length || (op.command === 0x05 && data.length === 10)) {
      return validateReply({...op, length: data.length}, data)
    }
    const short = SHORT_REPLIES[op.command]
    if (data.length === short?.bytes) {
      const block = new Uint8Array(op.length)
      block.set(data)
      block.set(short.layout.trailer, short.layout.offset)
      return validateReply(op, block)
    }
    const tail = Array.from(data.subarray(-8), hexByte).join(' ')
    throw Error(`Unexpected reply format (cmd=${command}, total=${total}/${expected}, bytes=${data.length}, ` +
      `lastSize=${lastSize}, sel=${op.selector}, tail=${tail}).`)
  }

  return {
    accept(frame: Uint8Array) {
      const [, cmd, count, index, header] = frame
      const size = header & 15
      if (cmd !== op.command) throw Error(`Unexpected command in reply (got=0x${hexByte(cmd)}, expected=${command}).`)
      if (!count || index >= count || (total && count !== total)) {
        throw Error(`Unexpected reply format (cmd=${command}, total=${count}/${total || expected}, idx=${index}).`)
      }
      if (header >> 4 !== op.selector || !size || size > chunkSize || (index < count - 1 && size !== chunkSize)) {
        throw Error(`Invalid chunk selector or size (cmd=${command}, sel=${header >> 4}/${op.selector}, ` +
          `size=${size}, idx=${index}/${count}).`)
      }
      // Bytes after `size` are left over from an earlier transfer, so they are ignored.
      total = count
      wanted = Math.min(count, MAX_CHUNKS)
      if (index >= wanted) return // Past the seven-bit chunk limit
      const chunk = frame.slice(5, 5 + size)
      const previous = parts.get(index)
      if (previous && !equalBytes(previous, chunk)) throw Error('Conflicting reply fragments.')
      parts.set(index, chunk)
      return parts.size === wanted ? finish() : undefined
    },
    progress() {
      const missing = Array.from({length: wanted || expected}, (_, i) => i).filter(i => !parts.has(i))
      return `${parts.size}/${wanted || expected}` + (missing.length <= 12 ? ` missing=[${missing}]` : '')
    },
  }
}

export async function readRadioBlock(
  device: HIDDevice,
  command: number,
  selector: number,
  length: number,
  modelTag?: Uint8Array | readonly number[],
  {signal, timeoutMs = readTimeoutMs, lenient = false}: RadioQueryOptions = {},
): Promise<Uint8Array> {
  const transport = radioTransport(device)
  const op: Operation = {target: targetFor(transport), command, direction: 'read', selector, length, modelTag}
  const request = buildWirelessQuery(op).subarray(1) as BufferSource // Rejects anything but an allowlisted read
  signal?.throwIfAborted()

  const collector = createCollector(op)
  const reply = Promise.withResolvers<Uint8Array>()
  const cancelled = Promise.withResolvers<never>()
  const send = () => device.sendReport(reportId, request)
  let bursts = 1

  function onReport(event: HIDInputReportEvent) {
    if (event.device !== device || event.reportId !== reportId) return
    try {
      const frame = parseRadioFrame(event.data)
      if (frame[1] === NOTIFICATION) return
      if (lenient && (frame[1] !== command || frame[4] >> 4 !== selector)) return
      const block = collector.accept(frame)
      if (block) reply.resolve(block)
    } catch (error) {
      reply.reject(error)
    }
  }
  const onAbort = () => cancelled.reject(signal?.reason)
  const timers = [after(timeoutMs, () => cancelled.reject(Error(
    `No complete reply (cmd=0x${hexByte(command)}, received=${collector.progress()}` +
    `${bursts > 1 ? `, bursts=${bursts}` : ''}). Wake the keyboard and try again.`)))]

  // Multi-chunk replies overflow the keyboard's small BLE transmit queue in a phase-dependent pattern.
  // Stretching each re-send gap by 1-2 ms walks through every phase of Windows' 7.5-15 ms connection
  // interval until each chunk has landed once. Duplicates are compared byte for byte.
  // The 2.4 GHz link drops single chunks now and then. A whole reply takes up to about a second there.
  if (timeoutMs >= 3000) {
    const bluetooth = transport === 'bluetooth'
    const large = LARGE_READS.includes(command)
    const gap = !bluetooth ? 1500 : large ? 360 : 210
    for (let k = 0, at = gap; at < timeoutMs - 250 && k < 30; at += gap + ++k * (large ? 2 : 1)) {
      timers.push(after(at, () => {
        bursts++
        send().catch(() => {}) // The timeout reports a link that stays silent.
      }))
    }
  }
  signal?.addEventListener('abort', onAbort, {once: true})
  device.addEventListener('inputreport', onReport)
  try {
    const work = Promise.all([reply.promise, send()])
    work.catch(() => {})
    return (await Promise.race([work, cancelled.promise]))[0]
  } finally {
    timers.forEach(cancel => cancel())
    signal?.removeEventListener('abort', onAbort)
    device.removeEventListener('inputreport', onReport)
  }
}

export async function readRadioLighting(
  device: HIDDevice,
  modelTag: Uint8Array | readonly number[],
  {repeatDelayMs = 150, ...options}: RadioQueryOptions & {repeatDelayMs?: number} = {},
) {
  const read = () => readRadioBlock(device, 0x44, 0, LIGHTING.size, modelTag, options)
  const first = await read()
  await delay(repeatDelayMs, options.signal)
  if (!equalBytes(first, await read())) throw new UnstableReadingError()
  return first
}

export const readRadioPower = async (device: HIDDevice, tag: Uint8Array, options: RadioQueryOptions = {}) =>
  parsePower(await readRadioBlock(device, 0x4a, 0, 2, tag, options))

// Only an explicit offline status qualifies for another query.
async function waitForRadioOnline(device: HIDDevice, options: RadioOnlineOptions) {
  const {signal, wakeRetries = 8, wakeDelayMs = 2000, wakeSettleMs = 200, onWait} = options
  const online = async () => (await readRadioBlock(device, 0x07, 0, 1, undefined, options))[0] === 1
  if (await online()) return false
  onWait?.()
  for (let attempt = 0; attempt < wakeRetries; attempt++) {
    await delay(wakeDelayMs, signal)
    if (await online()) {
      await delay(wakeSettleMs, signal)
      return true
    }
  }
  throw Error('Keyboard still offline. Wake it in 2.4 GHz mode and retry.')
}

// Opens the device, wakes the keyboard and proves it is an MK75 before anything else runs.
export async function withRadioSession<T>(
  device: HIDDevice,
  options: RadioSessionOptions,
  run: (identity: RadioIdentity) => Promise<T>,
): Promise<T> {
  const transport = radioTransport(device)
  const {signal, onProgress, identityDelayMs = transport === 'bluetooth' ? 120 : 20} = options
  signal?.throwIfAborted()
  try {
    await device.open()
    signal?.throwIfAborted()
    onProgress?.('opened')
    // Direct BLE has no dongle to answer the online query.
    const woke = transport === 'wireless' && await waitForRadioOnline(device, options)
    onProgress?.('online')
    await delay(identityDelayMs, signal)
    const identity = await readRadioBlock(device, 0x05, 0, MODEL_TAG.length, undefined, options)
    onProgress?.('identity')
    return await run({tag: identity.slice(0, MODEL_TAG.length), length: identity.length, woke})
  } finally {
    await closeDevice(device)
  }
}

export async function readFullRadioSnapshot(
  device: HIDDevice,
  options: RadioSnapshotOptions = {},
): Promise<SnapshotResult> {
  const transport = radioTransport(device)
  const bluetooth = transport === 'bluetooth'
  const {
    signal, onProgress, lightingRepeatDelayMs,
    lightingDelayMs = bluetooth ? 80 : 50,
    extendedDelayMs = bluetooth ? 100 : 50,
  } = options
  const query: RadioQueryOptions = {...options, lenient: true}
  const largeQuery = {...query, timeoutMs: options.timeoutMs ?? (bluetooth ? 12_000 : readTimeoutMs)}

  return withRadioSession(device, {...options, lenient: true}, async ({tag, woke}) => {
    const warnings: string[] = []
    const step = async <R>(name: string, command: number, selector: number, length: number, use: (b: Uint8Array) => R) => {
      await delay(extendedDelayMs, signal)
      const value = await readOptional(device, name, warnings,
        async () => use(await readRadioBlock(device, command, selector, length, tag, largeQuery)),
        signal, extendedDelayMs && Math.max(200, extendedDelayMs * 4))
      onProgress?.(name)
      return value
    }
    const same = (bytes: Uint8Array) => bytes

    await delay(lightingDelayMs, signal)
    const lighting = await readRadioLighting(device, tag, {...query, repeatDelayMs: lightingRepeatDelayMs})
    onProgress?.('lighting')
    const power = await readRadioPower(device, tag, query)
    onProgress?.('power')
    const snapshot = {
      transport,
      modelTag: tag,
      capturedAt: Date.now(),
      lighting,
      power,
      baseMatrix: await step('baseMatrix', 0x41, 0, MATRIX.size, same),
      fn1Matrix: await step('fn1Matrix', 0x41, 1, MATRIX.size, same),
      palette: await step('palette', 0x49, 0, RGB_TABLE.size, same),
      gameLeds: await step('gameLeds', 0x42, 0, GAME_BYTES, same),
      ...await step('macroBuffer', MACRO, 0, RADIO_MAX_MACRO_BYTES, macroFields),
    }
    signal?.throwIfAborted()
    onProgress?.('complete')
    return {snapshot, warnings, woke}
  })
}

type ChunkAck = {ok: true} | {ok: false; status: 'nak' | 'timeout' | 'aborted'; message: string}

// Sends one write chunk and waits for the OEM acknowledgement: same command and index, high bit of byte 2 clear.
export async function sendRadioChunk(
  device: HIDDevice,
  frame: Uint8Array,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ChunkAck> {
  const [, command, , index] = frame
  if (signal?.aborted) return {ok: false, status: 'aborted', message: `Cancelled at chunk ${index}`}
  const {promise, resolve} = Promise.withResolvers<ChunkAck>()
  const fail = (status: 'nak' | 'timeout' | 'aborted', message: string) => resolve({ok: false, status, message})
  const onAbort = () => fail('aborted', `Cancelled at chunk ${index}`)
  const onReport = (event: HIDInputReportEvent) => {
    if (event.device !== device || event.reportId !== reportId) return
    let reply
    try {
      reply = parseRadioFrame(event.data)
    } catch {
      return
    }
    if (reply[1] === NOTIFICATION) return
    if (reply[2] & 0x80) fail('nak', `Radio rejected chunk ${index} (0x${hexByte(reply[2])})`)
    else if (reply[1] === command && reply[3] === index) resolve({ok: true})
  }
  const timer = setTimeout(() => fail('timeout', `No radio reply for chunk ${index} within ${timeoutMs} ms`), timeoutMs)
  signal?.addEventListener('abort', onAbort, {once: true})
  device.addEventListener('inputreport', onReport)
  device.sendReport(reportId, frame.subarray(1) as BufferSource).catch(error => fail('nak', errorText(error)))
  try {
    return await promise
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    device.removeEventListener('inputreport', onReport)
  }
}
