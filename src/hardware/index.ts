import {PAGE_SIZE, TRANSPORTS, type Transport} from '../protocol/index.ts'
import {delay, errorText, orAborted, within} from '../shared.ts'
import {TRANSPORT_LABELS, type Power, type SnapshotResult} from './blocks.ts'
import {
  RADIO_MAX_MACRO_BYTES, matchesRadioDevice, radioTransport, readFullRadioSnapshot, readRadioBlock, readRadioPower, sendRadioChunk,
  withRadioSession, type RadioOnlineOptions,
} from './radio-transport.ts'
import {WIRED_TIMEOUT_MS, isWiredDevice, readFullWiredSnapshot, readWiredBlock, readWiredPower, withWiredSession} from './wired-transport.ts'
import {type WriteAck, type WriteAdapter} from './write-engine.ts'

export * from './backup-vault.ts'
export * from './blocks.ts'
export * from './preset-analyzer.ts'
export * from './profile-mapper.ts'
export * from './write-engine.ts'

type SnapshotOptions = {
  signal?: AbortSignal
  delayMs?: number // Overrides every pause. Tests pass 0.
  onProgress?: (step: string) => void
  onWait?: () => void
}

export function deviceTransport(device: HIDDevice): Transport {
  if (isWiredDevice(device)) return 'wired'
  if (matchesRadioDevice(device)) return radioTransport(device)
  throw Error('This is not a supported MK75 USB-C, 2.4 GHz or Bluetooth interface.')
}

export const isSupportedDevice = (device: HIDDevice) => isWiredDevice(device) || matchesRadioDevice(device)

/** Reads every block over any transport. Sends no writes. */
export async function readFullHardwareSnapshot(device: HIDDevice, options: SnapshotOptions = {}): Promise<SnapshotResult> {
  const {delayMs, ...rest} = options
  if (deviceTransport(device) === 'wired') return readFullWiredSnapshot(device, options)
  return readFullRadioSnapshot(device, delayMs === undefined ? rest : {
    ...rest, wakeDelayMs: delayMs, wakeSettleMs: delayMs, identityDelayMs: delayMs,
    lightingDelayMs: delayMs, lightingRepeatDelayMs: delayMs, extendedDelayMs: delayMs,
  })
}

/** One battery reading in its own short session. Throws while the keyboard sleeps. */
export function readPower(device: HIDDevice, signal?: AbortSignal, timeoutMs = 3000): Promise<Power> {
  if (deviceTransport(device) === 'wired') {
    return withWiredSession(device, {signal}, tag => readWiredPower(device, tag, {signal}))
  }
  const options = {signal, timeoutMs, lenient: true, wakeRetries: 0}
  return withRadioSession(device, options, ({tag}) => readRadioPower(device, tag, options))
}

const isGone = (device: HIDDevice, error: unknown) =>
  !device.opened || /disconnect|not open|device closed|must be opened/i.test(errorText(error))

/**
 * Low-level write access to a device that is already open and identified. Use `withWriteAdapter`.
 * `lost` aborts when the device disconnects. Every call then fails at once instead of waiting for an answer.
 */
export function createWebHidWriteAdapter(
  device: HIDDevice, transport: Transport, modelTag: Uint8Array, lost = new AbortController().signal,
): WriteAdapter {
  const {reportId} = TRANSPORTS[transport]
  const bluetooth = transport === 'bluetooth'

  async function send(frames: Uint8Array[], timeoutMs: number, gapMs: number, signal?: AbortSignal): Promise<WriteAck> {
    if (transport === 'wired') {
      for (const [i, frame] of frames.entries()) {
        signal?.throwIfAborted()
        await within(device.sendFeatureReport(reportId, frame.subarray(1) as BufferSource), WIRED_TIMEOUT_MS)
        await delay(Math.max(i + 1 < frames.length ? 20 : 50, gapMs), signal)
      }
      return {ok: true, status: 'ack'}
    }
    for (const frame of frames) {
      for (let attempt = 1; ; attempt++) {
        await delay(bluetooth ? Math.max(30, gapMs) : gapMs, signal)
        const last = attempt === 3
        const ack = await sendRadioChunk(device, frame, last ? timeoutMs : Math.min(timeoutMs, bluetooth ? 1800 : 1200), signal)
        if (ack.ok) break
        if (!device.opened) return {ok: false, status: 'disconnected', message: ack.message}
        if (last || ack.status === 'aborted') return ack
      }
    }
    await delay(bluetooth ? 90 : 60, signal)
    return {ok: true, status: 'ack'}
  }

  return {
    transport,
    modelTag: modelTag.slice(),
    async sendWriteFrames(_op, frames, {timeoutMs, interFrameDelayMs, signal}) {
      try {
        return await orAborted(send(frames, timeoutMs, interFrameDelayMs, AbortSignal.any(signal ? [signal, lost] : [lost])), lost)
      } catch (error) {
        const status = lost.aborted ? 'disconnected' : signal?.aborted ? 'aborted' : isGone(device, error) ? 'disconnected' : 'nak'
        return {ok: false, status, message: errorText(error)}
      }
    },
    async readBlock({command, selector, length}, stop) {
      const signal = AbortSignal.any(stop ? [stop, lost] : [lost])
      try {
        if (transport === 'wired') return await orAborted(readWiredBlock(device, command, selector, length, modelTag, {signal}), lost)
        const macros = command === 0x43 // The reply runs to the end of macro memory, past the image.
        const bytes = await readRadioBlock(device, command, selector, macros ? RADIO_MAX_MACRO_BYTES : length, modelTag,
          {signal, lenient: true, timeoutMs: bluetooth && length >= PAGE_SIZE / 2 ? 12_000 : undefined})
        return macros ? bytes.subarray(0, length) : bytes
      } catch (error) {
        if (lost.aborted || (!stop?.aborted && isGone(device, error))) throw Error(`Device disconnected: ${errorText(error)}`)
        throw error
      }
    },
  }
}

/**
 * Opens the device, checks that it is on the expected transport and still identifies
 * as an MK75, then runs with one open handle until done.
 */
export async function withWriteAdapter<T>(
  device: HIDDevice,
  transport: Transport,
  options: Pick<RadioOnlineOptions, 'signal' | 'onWait'>,
  run: (adapter: WriteAdapter) => Promise<T>,
): Promise<T> {
  const actual = deviceTransport(device)
  if (actual !== transport) {
    throw Error(`Select the MK75 over ${TRANSPORT_LABELS[transport]}. This device is connected over ${TRANSPORT_LABELS[actual]}.`)
  }
  const lost = new AbortController()
  const onGone = (event: HIDConnectionEvent) => {
    if (event.device === device) lost.abort(Error('The keyboard disconnected.'))
  }
  const use = (tag: Uint8Array) => run(createWebHidWriteAdapter(device, transport, tag, lost.signal))
  navigator.hid?.addEventListener('disconnect', onGone)
  try {
    return await (transport === 'wired'
      ? withWiredSession(device, options, use)
      : withRadioSession(device, {...options, lenient: true}, ({tag}) => use(tag)))
  } finally {
    navigator.hid?.removeEventListener('disconnect', onGone)
  }
}
