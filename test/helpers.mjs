import {MODEL_TAG, buildWirelessQuery} from '../src/protocol/index.ts'
import {targetFor} from '../src/hardware/blocks.ts'

/** The 19 bytes WebHID sends for one of the read-only session queries. */
export function query(command, transport = 'wireless') {
  const length = {0x07: 1, 0x05: 6, 0x44: 128}[command]
  if (!length) throw Error('Not a session query')
  return buildWirelessQuery({
    target: targetFor(transport), command, direction: 'read', selector: 0, length,
    modelTag: command === 0x44 ? MODEL_TAG : undefined,
  }).subarray(1)
}

export function createMemoryStorage({throwOnSet = false} = {}) {
  const data = new Map()
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem(key, value) {
      if (throwOnSet) throw new Error('QuotaExceededError')
      data.set(key, String(value))
    },
    removeItem: (key) => data.delete(key),
  }
}

/** Enough of IndexedDB for keyed object stores. `stores` exposes the raw rows for tampering. */
export function createMockIndexedDB({failOpen = false} = {}) {
  const stores = new Map()
  const settle = (request, run) => queueMicrotask(() => {
    try {
      request.result = run()
      request.onsuccess?.()
    } catch (error) {
      request.error = error
      request.onerror?.()
    }
  })
  function transaction() {
    const tx = {error: null}
    let pending = 0
    const track = (run) => {
      const request = {}
      pending++
      settle(request, run)
      queueMicrotask(() => {
        tx.error ??= request.error ?? null
        if (--pending === 0) queueMicrotask(() => tx.error ? tx.onerror?.() : tx.oncomplete?.())
      })
      return request
    }
    tx.objectStore = (name) => {
      const map = stores.get(name)
      return {
        getAllKeys: () => track(() => [...map.keys()]),
        getAll: () => track(() => structuredClone([...map.values()])),
        put: (value, key) => track(() => void map.set(key, structuredClone(value))),
        delete: (key) => track(() => void map.delete(key)),
        clear: () => track(() => map.clear()),
      }
    }
    return tx
  }
  const factory = {
    stores,
    open(name, version) {
      Object.assign(factory, {openedName: name, openedVersion: version})
      const request = {}
      settle(request, () => {
        if (failOpen) throw new Error('IndexedDB denied')
        request.result = {
          close() {},
          objectStoreNames: {contains: (store) => stores.has(store)},
          createObjectStore: (store) => void stores.set(store, new Map()),
          transaction,
        }
        if (!stores.size) request.onupgradeneeded?.()
        return request.result
      })
      return request
    },
  }
  return factory
}
