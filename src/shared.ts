import {after} from './timer.ts'

export const hexByte = (n: number) => n.toString(16).toUpperCase().padStart(2, '0')
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function equalBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const stop = () => {
      cancel()
      reject(signal?.reason)
    }
    const cancel = after(ms, () => {
      signal?.removeEventListener('abort', stop)
      resolve()
    })
    signal?.addEventListener('abort', stop, {once: true})
  })
}

/** Stops waiting once the signal aborts. The work itself may never settle: Chromium drops a report cut off by an unplug. */
export async function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => {})
  signal.throwIfAborted()
  const {promise, reject} = Promise.withResolvers<never>()
  const stop = () => reject(signal.reason)
  signal.addEventListener('abort', stop, {once: true})
  try {
    return await Promise.race([work, promise])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(Error('The keyboard stopped answering.')), ms)
  try {
    return await orAborted(work, limit.signal)
  } finally {
    clearTimeout(timer)
  }
}

/** Never throws, so a failed close cannot hide what happened while the device was open. */
export const closeDevice = async (device: HIDDevice) => {
  if (device.opened) await within(device.close(), 2000).catch(() => {})
}

// Exactly one report with this ID, carrying this many payload bytes.
export function hasReport(reports: readonly HIDReportInfo[] = [], id: number, bytes: number) {
  const matching = reports.filter(r => r.reportId === id)
  return matching.length === 1 && matching[0].items?.reduce((bits, item) =>
    bits + (item.reportCount ?? 0) * (item.reportSize ?? 0), 0) === bytes * 8
}

export class UnstableReadingError extends Error {
  constructor() {
    super('Lighting changed between reads. Try again without changing settings.')
    this.name = 'UnstableReadingError'
  }
}

// Rejects class instances and any object carrying a prototype-polluting key, including one from JSON.parse.
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype &&
    !['__proto__', 'constructor', 'prototype'].some(key => Object.hasOwn(value, key))
}

export function downloadJson(name: string, text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], {type: 'application/json'}))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1500)
}
