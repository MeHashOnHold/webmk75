import {
  GAME_BYTES, LIGHTING, MATRIX, MAX_MACRO_BYTES, MODEL_TAG, RGB_TABLE, TRANSPORTS, type Transport,
} from '../protocol/constants.ts'
import {hexByte, isPlainObject} from '../shared.ts'
import {createTableStore, type Backend, type Row, type StoreOptions} from '../table-store.ts'
import {BLOCK_KEYS, BLOCK_LABELS, pickBlocks, type BlockKey, type HardwareBlocks} from './blocks.ts'

export const BACKUP_VAULT_DB = 'webmk75-hw-backups'
export const BACKUP_VAULT_VERSION = 1
export const BACKUPS_OBJECT_STORE = 'backups'
export const BACKUP_FALLBACK_STORAGE_KEY = 'webmk75-hw-backups-v1'
export const MAX_HW_BACKUPS = 15
export const MAX_BACKUP_JSON_BYTES = 256 * 1024
export const BACKUP_FORMAT = {version: 1, format: 'webmk75-hw-backup'} as const

export type HardwareBackupRecord = typeof BACKUP_FORMAT & {
  readonly id: string
  readonly label: string
  readonly capturedAt: string
  readonly transport: Transport
  readonly modelTag: number[]
  readonly digest: string
  readonly blocks: HardwareBlocks & {lighting: Uint8Array}
}

type BackupInput = {
  readonly transport: Transport
  readonly modelTag: ArrayLike<number>
  readonly blocks: Readonly<HardwareBlocks>
  readonly capturedAt?: string
  readonly id?: string
}

type BackupVault = {
  readonly backend: Backend
  saveBackup(input: BackupInput, label?: string): Promise<HardwareBackupRecord>
  importBackup(record: HardwareBackupRecord): Promise<void>
  listBackups(): Promise<HardwareBackupRecord[]> // Newest first
  deleteBackup(id: string): Promise<void>
  clearAll(): Promise<void>
}

const layouts: Partial<Record<BlockKey, {size: number; offset: number; trailer: readonly number[]}>> = {
  lighting: LIGHTING, palette: RGB_TABLE, baseMatrix: MATRIX, fn1Matrix: MATRIX,
  gameLeds: {size: GAME_BYTES, offset: 0, trailer: []},
}
const RECORD_KEYS = ['id', 'version', 'format', 'label', 'capturedAt', 'transport', 'modelTag', 'digest', 'blocks']

const toHex = (bytes: ArrayLike<number>) => Array.from(bytes, hexByte).join('')
function toBytes(value: unknown, name: string): Uint8Array {
  if (value instanceof Uint8Array) return value.slice()
  if (typeof value !== 'string' || !/^(?:[0-9A-F]{2})+$/i.test(value)) throw Error(`Invalid hex data in ${name}`)
  return Uint8Array.from(value.match(/../g)!, pair => Number.parseInt(pair, 16))
}

function checkBlock(key: BlockKey, bytes: Uint8Array) {
  const name = BLOCK_LABELS[key]
  const layout = layouts[key]
  if (!layout) {
    if (!bytes.length || bytes.length > MAX_MACRO_BYTES) throw Error(`${name} must hold 1..${MAX_MACRO_BYTES} bytes`)
    return
  }
  if (bytes.length !== layout.size) throw Error(`${name} must hold ${layout.size} bytes, not ${bytes.length}`)
  if (!layout.trailer.every((b, i) => bytes[layout.offset + i] === b)) {
    throw Error(`${name} has an invalid trailer at 0x${hexByte(layout.offset)}..0x${hexByte(layout.size - 1)}`)
  }
}

/** IEEE CRC-32 over the blocks in fixed order, each framed by its name and length. Detects damage, not forgery. */
export function computeBackupDigest(blocks: Readonly<HardwareBlocks>): string {
  let crc = -1
  const add = (bytes: Iterable<number>) => {
    for (const byte of bytes) {
      crc ^= byte
      for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  for (const key of BLOCK_KEYS) {
    const bytes = blocks[key]
    if (!bytes) continue
    add(new TextEncoder().encode(key + '\0'))
    add([24, 16, 8, 0].map(shift => bytes.length >>> shift & 255))
    add(bytes)
  }
  return (~crc >>> 0).toString(16).toUpperCase().padStart(8, '0')
}

/** Copies and checks an untrusted record. Blocks may be bytes from storage or hex from a file. Throws the reason. */
export function readBackupRecord(raw: unknown): HardwareBackupRecord {
  if (!isPlainObject(raw) || !isPlainObject(raw.blocks)) throw Error('A backup must be a safe plain object')
  const unknown = Object.keys(raw).find(key => !RECORD_KEYS.includes(key)) ??
    Object.keys(raw.blocks).find(key => !(BLOCK_KEYS as readonly string[]).includes(key))
  if (unknown !== undefined) throw Error(`Unsupported backup field "${unknown}"`)
  if (raw.version !== BACKUP_FORMAT.version || raw.format !== BACKUP_FORMAT.format) throw Error('Unsupported backup format')
  const text = (key: string) => {
    const value = raw[key]
    if (typeof value !== 'string' || !value || value.length > 120 || /\p{Cc}/u.test(value)) throw Error(`Invalid backup ${key}`)
    return value
  }
  const capturedAt = text('capturedAt')
  if (!Number.isFinite(Date.parse(capturedAt))) throw Error('Invalid backup capturedAt')
  const transport = text('transport') as Transport
  if (!Object.hasOwn(TRANSPORTS, transport)) throw Error('Unsupported backup transport')
  const modelTag = Array.isArray(raw.modelTag) ? raw.modelTag : [...toBytes(raw.modelTag, 'model tag')]
  if (modelTag.length !== MODEL_TAG.length || !MODEL_TAG.every((b, i) => modelTag[i] === b)) {
    throw Error('This backup is not from an MK75')
  }
  const blocks: HardwareBlocks = {}
  for (const key of BLOCK_KEYS) {
    if (raw.blocks[key] === undefined) continue
    const bytes = blocks[key] = toBytes(raw.blocks[key], BLOCK_LABELS[key])
    checkBlock(key, bytes)
  }
  if (!blocks.lighting) throw Error('The backup has no lighting block')
  const digest = computeBackupDigest(blocks)
  if (raw.digest !== digest) throw Error(`Backup digest mismatch. The contents give ${digest}`)
  return {
    ...BACKUP_FORMAT, id: text('id'), label: text('label'), capturedAt, transport, modelTag: [...MODEL_TAG], digest,
    blocks: {...blocks, lighting: blocks.lighting},
  }
}

export function serializeHardwareBackup(record: HardwareBackupRecord): string {
  const {blocks, modelTag, ...rest} = readBackupRecord(record)
  return JSON.stringify({
    ...rest,
    modelTag: toHex(modelTag),
    blocks: Object.fromEntries(Object.entries(blocks).map(([key, bytes]) => [key, toHex(bytes)])),
  })
}

export function parseHardwareBackup(json: string): HardwareBackupRecord {
  if (json.length > MAX_BACKUP_JSON_BYTES) throw Error(`Backup exceeds the maximum size of ${MAX_BACKUP_JSON_BYTES} bytes`)
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw Error('Backup is not valid JSON')
  }
  return readBackupRecord(parsed)
}

function buildRecord({transport, modelTag, blocks, capturedAt, id}: BackupInput, label?: string) {
  const picked = pickBlocks(blocks)
  return readBackupRecord({
    ...BACKUP_FORMAT,
    id: id ?? `bkp-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`,
    label: label ?? `MK75 ${transport} backup`,
    capturedAt: capturedAt ?? new Date().toISOString(),
    transport, modelTag: Array.from(modelTag), blocks: picked, digest: computeBackupDigest(picked),
  })
}

const newestFirst = (a: HardwareBackupRecord, b: HardwareBackupRecord) =>
  Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || (a.id < b.id ? 1 : -1)

// The first backup of each transport is the closest thing to the original settings, so it is never dropped.
// Expects newest first, so the oldest of each transport is last and wins.
const originals = (records: HardwareBackupRecord[]) =>
  new Set(new Map(records.map(record => [record.transport, record.id])).values())

export function createBackupVault(options: StoreOptions = {}): BackupVault {
  const store = createTableStore(BACKUP_VAULT_DB, BACKUP_VAULT_VERSION, [BACKUPS_OBJECT_STORE], BACKUP_FALLBACK_STORAGE_KEY,
    options, {
      pack: record => serializeHardwareBackup(record as HardwareBackupRecord),
      unpack: text => parseHardwareBackup(String(text)),
    })

  function read(rows: Row[]) {
    const records: HardwareBackupRecord[] = []
    const damaged: IDBValidKey[] = []
    for (const [key, value] of rows) {
      try {
        records.push(readBackupRecord(value))
      } catch {
        damaged.push(key)
      }
    }
    return {records: records.sort(newestFirst), damaged}
  }

  async function add(record: HardwareBackupRecord) {
    const {records, damaged} = read(await store.rows(BACKUPS_OBJECT_STORE))
    const others = records.filter(other => other.id !== record.id)
    const first = originals(others)
    // Syncing unchanged settings again replaces the earlier copy instead of filling the history.
    const isCopy = (other: HardwareBackupRecord) =>
      !first.has(other.id) && other.transport === record.transport && other.digest === record.digest
    const kept = [record, ...others.filter(other => !isCopy(other))].sort(newestFirst)
    const keep = originals(kept)
    const surplus = kept.filter(other => !keep.has(other.id)).slice(MAX_HW_BACKUPS - keep.size)
    await store.update(BACKUPS_OBJECT_STORE, [[record.id, record]],
      [...damaged, ...others.filter(isCopy).map(other => other.id), ...surplus.map(other => other.id)])
  }

  return {
    get backend() {
      return store.backend
    },
    async saveBackup(input, label) {
      const record = buildRecord(input, label)
      await add(record)
      return record
    },
    importBackup: record => add(readBackupRecord(record)),
    listBackups: async () => read(await store.rows(BACKUPS_OBJECT_STORE)).records,
    deleteBackup: id => store.update(BACKUPS_OBJECT_STORE, [], [id]),
    clearAll: () => store.clear(),
  }
}
