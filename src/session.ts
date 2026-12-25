import {TRANSPORT_LABELS} from './hardware/blocks.ts'
import {matchesRadioDevice, radioTransport} from './hardware/radio-transport.ts'
import {isWiredDevice} from './hardware/wired-transport.ts'
import {bluetoothFilter, filter, inspect, selectReceiver, wiredFilter, type Snapshot} from './receiver.ts'
import {UnstableReadingError, delay, equalBytes} from './shared.ts'

export type {Snapshot}
type StopKind = 'disconnected' | 'cancelled' | 'cleared' | 'watch-stopped'
export type ScanEvent =
  | {kind: 'wired' | 'selecting' | 'reconnected' | StopKind}
  | {kind: 'reading' | 'waiting', step: number, pass: number, total: number}
  | {kind: 'watching', state: 'polling' | 'settling' | 'waiting'}
  | {kind: 'sample', snapshot: Snapshot, elapsed: number, woke: boolean}
  | {kind: 'complete', snapshot: Snapshot, total: number, elapsed: number, woke: boolean}
  | {kind: 'error', message: string}

/**
 * Runs with exclusive use of the keyboard across tabs. Waits up to `waitMs` for the
 * current holder, which lets a read that was just cancelled in this tab close its handle.
 */
export async function withDeviceLock<T>(locks: LockManager | undefined, run: () => Promise<T>, waitMs = 0): Promise<T> {
  if (!locks) return run()
  const busy = () => Error('Another tab is using this keyboard. Wait for it to finish and retry.')
  let granted = false
  const options = waitMs ? {signal: AbortSignal.timeout(waitMs)} : {ifAvailable: true}
  try {
    return await locks.request('webmk75-receiver', options, lock => {
      if (!lock) throw busy()
      granted = true
      return run()
    })
  } catch (error) {
    throw waitMs && !granted ? busy() : error
  }
}

export class Session {
  private hid: HID
  private notify: (event: ScanEvent) => void
  private locks?: LockManager
  private allTransports: boolean
  private device?: HIDDevice
  private active?: AbortController
  private isWatching = false
  private awaitingPlug = false
  private closing = new WeakMap<HIDDevice, Promise<void>>()

  constructor(hid: HID, notify: (event: ScanEvent) => void, locks?: LockManager, allTransports = false) {
    this.hid = hid
    this.notify = notify
    this.locks = locks
    this.allTransports = allTransports
    hid.addEventListener('disconnect', ({device}) => {
      if (this.device !== device) return
      this.awaitingPlug = device.productId === filter.productId
      this.device = undefined
      this.stop('disconnected')
    })
    hid.addEventListener('connect', ({device}) => {
      if (!this.awaitingPlug || this.active || device.productId !== filter.productId || !matchesRadioDevice(device)) return
      this.awaitingPlug = false
      this.device = device
      // The user starts the next scan. Never send reports on a plug event.
      this.notify({kind: 'reconnected'})
    })
  }

  get transport() {
    return this.device && TRANSPORT_LABELS[isWiredDevice(this.device) ? 'wired' : radioTransport(this.device)]
  }
  get selected() { return !!this.device }
  get watching() { return this.isWatching }
  get busy() { return !!this.active }

  private stop(kind: StopKind) {
    this.isWatching = false
    this.active?.abort()
    this.active = undefined
    this.notify({kind})
  }

  cancel() {
    if (this.active) this.stop('cancelled')
  }

  stopWatch() {
    if (this.isWatching) this.stop('watch-stopped')
  }

  clear() {
    this.device = undefined
    this.awaitingPlug = false
    this.stop('cleared')
  }

  private async ensureDevice(signal: AbortSignal) {
    if (this.device) return this.device
    this.notify({kind: 'selecting'})
    const filters = this.allTransports ? [filter, bluetoothFilter, wiredFilter] : [filter]
    const choices = await this.hid.requestDevice({filters})
    signal.throwIfAborted()
    const wired = this.allTransports ? choices.filter(isWiredDevice) : []
    if (wired.length && (wired.length > 1 || choices.some(matchesRadioDevice))) throw Error('Select one MK75 device.')
    this.device = wired[0] ??
      selectReceiver(this.allTransports ? choices : choices.filter(d => d.productId === filter.productId))
    this.awaitingPlug = false
    return this.device
  }

  // Waits for this tab's previous handle to close, then takes the lock.
  private async withDevice<T>(device: HIDDevice, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const previous = this.closing.get(device)
    if (previous) {
      await previous
      signal.throwIfAborted()
    }
    const task = withDeviceLock(this.locks, run, 3000) // Outlasts a battery reading in this tab
    this.closing.set(device, task.then(() => {}, () => {}))
    return task
  }

  // One operation at a time. A stopped operation stays silent.
  private async operate(run: (signal: AbortSignal, emit: (event: ScanEvent) => void) => Promise<ScanEvent | void>) {
    if (this.active) return
    const operation = this.active = new AbortController()
    const {signal} = operation
    const emit = (event: ScanEvent) => { if (!signal.aborted) this.notify(event) }
    let result: ScanEvent | void
    try {
      result = await run(signal, emit)
    } catch (error) {
      if (signal.aborted) return
      const denied = error instanceof DOMException
      if (denied) this.device = undefined
      result = {
        kind: 'error',
        message: denied ? `Check device permission, close the LINGBAO driver and reconnect. ${error.name}`
          : error instanceof Error ? error.message : 'Unable to read this receiver.',
      }
    }
    if (signal.aborted) return
    this.isWatching = false
    this.active = undefined
    if (result) this.notify(result)
  }

  read(total: 1 | 3 = 1) {
    return this.operate(async (signal, emit) => {
      const device = await this.ensureDevice(signal)
      if (isWiredDevice(device)) return {kind: 'wired'}
      return this.withDevice(device, signal, async () => {
        const start = performance.now()
        let snapshot: Snapshot | undefined
        let woke = false
        for (let pass = 1; pass <= total; pass++) {
          if (snapshot) await delay(600, signal)
          const progress = (step: number) => emit({kind: 'reading', step, pass, total})
          progress(0)
          const next = await inspect(device, signal, progress, () => emit({kind: 'waiting', step: 1, pass, total}))
          woke ||= next.woke
          if (snapshot && (!equalBytes(snapshot.lighting, next.lighting) || snapshot.identityLength !== next.identityLength)) {
            throw Error('Readings changed between scans. Check the connection and retry.')
          }
          snapshot = next
        }
        return {kind: 'complete', snapshot: snapshot!, total, elapsed: Math.round(performance.now() - start), woke}
      })
    })
  }

  watch(intervalMs = 550) {
    return this.operate(async (signal, emit) => {
      this.isWatching = true
      const device = await this.ensureDevice(signal)
      if (isWiredDevice(device)) throw Error('Live watch needs the 2.4 GHz receiver or Bluetooth.')
      for (let unstable = 0; ;) {
        emit({kind: 'watching', state: 'polling'})
        const start = performance.now()
        try {
          const snapshot = await this.withDevice(device, signal, () =>
            inspect(device, signal, () => {}, () => emit({kind: 'watching', state: 'waiting'})))
          unstable = 0
          emit({kind: 'sample', snapshot, elapsed: Math.round(performance.now() - start), woke: snapshot.woke})
          await delay(intervalMs, signal)
        } catch (error) {
          if (signal.aborted || !(error instanceof UnstableReadingError) || ++unstable >= 10) throw error
          emit({kind: 'watching', state: 'settling'})
          await delay(Math.min(350, intervalMs), signal)
        }
      }
    })
  }
}
