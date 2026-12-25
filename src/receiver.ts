import {TRANSPORTS} from './protocol/index.ts'
import {matchesRadioDevice, readRadioLighting, withRadioSession} from './hardware/radio-transport.ts'
import {delay} from './shared.ts'

const {wireless, bluetooth, wired} = TRANSPORTS
export const filter = {vendorId: wireless.vid, productId: wireless.pid, usagePage: wireless.usagePage, usage: wireless.usage}
export const bluetoothFilter = {...filter, productId: bluetooth.pid}
export const wiredFilter = {vendorId: wired.vid, productId: wired.pid, usagePage: wired.usagePage, usage: wired.usage}

export function selectReceiver(devices: HIDDevice[]) {
  if (!devices.length) throw Error('No receiver selected. Choose your MK75 in the device picker.')
  const matches = devices.filter(matchesRadioDevice)
  if (matches.length > 1) throw Error('Multiple matching receivers. Connect only one and try again.')
  if (!matches.length) throw Error('Expected vendor reports are missing. Check the USB receiver and browser permissions.')
  return matches[0]
}

export type Reading = {tag: Uint8Array; identityLength: number; lighting: Uint8Array}
export type Snapshot = Reading & {woke: boolean}

/** One strict read-only pass: status, identity, then lighting twice. */
export async function inspect(
  device: HIDDevice,
  signal: AbortSignal,
  progress: (step: number) => void,
  onWait?: () => void,
): Promise<Snapshot> {
  selectReceiver([device])
  const steps: Record<string, number> = {opened: 1, online: 2, identity: 3}
  const options = {signal, onWait, identityDelayMs: 20, onProgress: (stage: string) => progress(steps[stage])}
  const result = await withRadioSession(device, options, async ({tag, length, woke}) => {
    await delay(50, signal)
    return {tag, identityLength: length, lighting: await readRadioLighting(device, tag, {signal}), woke}
  })
  signal.throwIfAborted()
  progress(4)
  return result
}
