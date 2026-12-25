import {isPlainObject} from './shared.ts'

export type Backend = 'indexeddb' | 'localstorage' | 'memory'
export type Row = [key: IDBValidKey, value: unknown]
export type StoreOptions = {indexedDB?: IDBFactory | null; localStorage?: Storage | null} // null turns a backend off
type TableStore = {
  readonly backend: Backend
  rows(table: string): Promise<Row[]>
  update(table: string, puts: readonly Row[], deletes?: readonly IDBValidKey[]): Promise<void>
  clear(): Promise<void>
}

// Reading these globals throws in some privacy modes.
function probe<T>(read: () => T): T | null {
  try {
    return read() ?? null
  } catch {
    return null
  }
}

const settled = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

const committed = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = tx.onabort = () => reject(tx.error)
})

/**
 * Keyed tables in IndexedDB. A browser that refuses it falls back to one localStorage
 * entry, then to memory, for the rest of the session. `codec` turns values into JSON for localStorage.
 */
export function createTableStore(
  name: string,
  version: number,
  tables: readonly string[],
  fallbackKey: string,
  options: StoreOptions = {},
  codec: {pack: (value: unknown) => unknown; unpack: (value: unknown) => unknown} = {pack: v => v, unpack: v => v},
): TableStore {
  let idb = options.indexedDB === undefined ? probe(() => globalThis.indexedDB) : options.indexedDB
  let local = options.localStorage === undefined ? probe(() => globalThis.localStorage) : options.localStorage
  let memory = new Map<string, Row[]>()
  let opened: Promise<IDBDatabase> | undefined

  function open(factory: IDBFactory) {
    return opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, version)
      request.onupgradeneeded = () => {
        for (const table of tables) {
          if (!request.result.objectStoreNames.contains(table)) request.result.createObjectStore(table)
        }
      }
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close()
          opened = undefined
        }
        resolve(request.result)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(Error('Storage is blocked by another tab'))
    })
  }

  async function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => Promise<T>, fallback: () => T): Promise<T> {
    if (idb) {
      try {
        const tx = (await open(idb)).transaction([...tables], mode)
        const done = committed(tx)
        const [result] = await Promise.all([work(tx), done])
        return result
      } catch {
        idb = null
      }
    }
    return fallback()
  }

  function load() {
    if (!local) return memory
    const data = new Map<string, Row[]>()
    try {
      const parsed: unknown = JSON.parse(local.getItem(fallbackKey) ?? '{}')
      if (!isPlainObject(parsed)) return data
      for (const table of tables) {
        const rows = parsed[table]
        if (!Array.isArray(rows)) continue
        data.set(table, rows.flatMap((row): Row[] => {
          try {
            return [[row[0], codec.unpack(row[1])]]
          } catch {
            return []
          }
        }))
      }
    } catch {
      // Damaged JSON reads as empty.
    }
    return data
  }

  function save(data: Map<string, Row[]>) {
    if (local) {
      try {
        const packed = [...data].map(([table, rows]) => [table, rows.map(([key, value]) => [key, codec.pack(value)])])
        local.setItem(fallbackKey, JSON.stringify(Object.fromEntries(packed)))
        return
      } catch {
        local = null
      }
    }
    memory = structuredClone(data)
  }

  return {
    get backend() {
      return idb ? 'indexeddb' : local ? 'localstorage' : 'memory'
    },
    rows: table => run('readonly', async tx => {
      const store = tx.objectStore(table)
      const [keys, values] = await Promise.all([settled(store.getAllKeys()), settled(store.getAll())])
      return keys.map((key, i): Row => [key, values[i]])
    }, () => structuredClone(load().get(table) ?? [])),
    update: (table, puts, deletes = []) => run('readwrite', async tx => {
      const store = tx.objectStore(table)
      for (const key of deletes) store.delete(key)
      for (const [key, value] of puts) store.put(value, key)
    }, () => {
      const data = load()
      const replaced = new Set([...deletes, ...puts.map(([key]) => key)])
      data.set(table, [...(data.get(table) ?? []).filter(([key]) => !replaced.has(key)), ...puts])
      save(data)
    }),
    clear: () => run('readwrite', async tx => {
      for (const table of tables) tx.objectStore(table).clear()
    }, () => save(new Map())),
  }
}
