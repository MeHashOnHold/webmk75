import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  GAME_BYTES,
  LIGHTING,
  MATRIX,
  MAX_MACRO_BYTES,
  MODEL_TAG,
  RGB_TABLE,
} from '../src/protocol/constants.ts'
import {
  BACKUPS_OBJECT_STORE,
  BACKUP_FORMAT,
  BACKUP_FALLBACK_STORAGE_KEY,
  BACKUP_VAULT_DB,
  BACKUP_VAULT_VERSION,
  MAX_BACKUP_JSON_BYTES,
  MAX_HW_BACKUPS,
  computeBackupDigest,
  createBackupVault,
  parseHardwareBackup,
  readBackupRecord,
  serializeHardwareBackup,
} from '../src/hardware/backup-vault.ts'
import {createMemoryStorage, createMockIndexedDB} from './helpers.mjs'

const isValidBackupRecord = (record) => {
  try {
    return !!readBackupRecord(record)
  } catch {
    return false
  }
}
const find = async (vault, id) => (await vault.listBackups()).find((record) => record.id === id)

function makeLighting(seed = 1) {
  const buf = new Uint8Array(LIGHTING.size)
  buf[3] = 2
  buf[10] = seed & 0x1f
  buf[0x75] = 0x03
  buf.set(LIGHTING.trailer, LIGHTING.offset)
  return buf
}

function makePalette(seed = 1) {
  const buf = new Uint8Array(RGB_TABLE.size)
  buf[0] = seed & 0xff
  buf[1] = 0x80
  buf[2] = 0xff - (seed & 0xff)
  buf.set(RGB_TABLE.trailer, RGB_TABLE.offset)
  return buf
}

function makeMatrix(seed = 1) {
  const buf = new Uint8Array(MATRIX.size)
  buf[0] = seed & 0xff
  buf[1] = 0x29
  buf.set(MATRIX.trailer, MATRIX.offset)
  return buf
}

function makeGameLeds(seed = 1) {
  const buf = new Uint8Array(GAME_BYTES)
  buf[0] = seed & 0xff
  buf[GAME_BYTES - 1] = 0xaa
  return buf
}

function makeMacroBuffer(length = 16, seed = 1) {
  const buf = new Uint8Array(length)
  buf[0] = seed & 0xff
  buf[length - 1] = 0x55
  return buf
}

function makeSnapshot({transport = 'wireless', full = false, seed = 1, ...rest} = {}) {
  const blocks = full
    ? {
        lighting: makeLighting(seed),
        palette: makePalette(seed),
        baseMatrix: makeMatrix(seed),
        fn1Matrix: makeMatrix(seed + 10),
        gameLeds: makeGameLeds(seed),
        macroBuffer: makeMacroBuffer(32, seed),
      }
    : {lighting: makeLighting(seed)}
  return {
    transport,
    modelTag: new Uint8Array(MODEL_TAG),
    blocks,
    ...rest,
  }
}

function makeRecord(overrides = {}) {
  const snap = makeSnapshot({full: true, seed: 7})
  const base = {
    id: 'bkp-test-0001',
    ...BACKUP_FORMAT,
    label: 'Pre-write snapshot',
    capturedAt: '2026-12-23T13:00:00.000Z',
    transport: snap.transport,
    modelTag: [...MODEL_TAG],
    blocks: snap.blocks,
    digest: computeBackupDigest(snap.blocks),
  }
  return {...base, ...overrides}
}

test('computeBackupDigest is deterministic and sensitive to every byte', () => {
  const blocksA = makeSnapshot({full: true, seed: 3}).blocks
  const blocksB = makeSnapshot({full: true, seed: 3}).blocks
  const digestA = computeBackupDigest(blocksA)
  const digestB = computeBackupDigest(blocksB)
  assert.match(digestA, /^[0-9A-F]{8}$/)
  assert.equal(digestA, digestB)

  // Single-bit flip in any block changes the digest
  for (const key of ['lighting', 'palette', 'baseMatrix', 'fn1Matrix', 'gameLeds', 'macroBuffer']) {
    const tampered = {
      ...blocksA,
      [key]: new Uint8Array(blocksA[key]),
    }
    tampered[key][5] ^= 0x01
    assert.notEqual(computeBackupDigest(tampered), digestA, `flip in ${key} must change digest`)
  }

  // Adding or removing an optional block changes the digest
  const lightingOnly = {lighting: blocksA.lighting}
  assert.notEqual(computeBackupDigest(lightingOnly), digestA)
})

test('readBackupRecord enforces schema, trailers (0x7E, 0x1FA vs 0x1FE, 0x1FC), digest, and prototype safety', () => {
  const valid = makeRecord()
  assert.equal(isValidBackupRecord(valid), true)

  // Non-plain objects
  for (const bad of [null, undefined, 'x', 1, [], Object.create(null), new Date()]) {
    assert.equal(isValidBackupRecord(bad), false)
  }

  // Prototype-pollution keys on root and blocks
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const rootPolluted = makeRecord()
    Object.defineProperty(rootPolluted, key, {value: {}, enumerable: true})
    assert.equal(isValidBackupRecord(rootPolluted), false, `root.${key}`)

    const blockPolluted = makeRecord()
    Object.defineProperty(blockPolluted.blocks, key, {value: new Uint8Array(1), enumerable: true})
    assert.equal(isValidBackupRecord(blockPolluted), false, `blocks.${key}`)
  }

  // Unexpected extra field
  assert.equal(isValidBackupRecord({...makeRecord(), extra: 1}), false)

  // Invalid transport, version, format, modelTag
  assert.equal(isValidBackupRecord(makeRecord({transport: 'serial'})), false)
  assert.equal(isValidBackupRecord(makeRecord({version: 2})), false)
  assert.equal(isValidBackupRecord(makeRecord({format: 'wrong'})), false)
  assert.equal(isValidBackupRecord(makeRecord({modelTag: [3, 0, 0, 0, 0, 0xc7]})), false)
  assert.equal(isValidBackupRecord(makeRecord({modelTag: [3, 0, 0]})), false)

  // Control chars in label / id
  assert.equal(isValidBackupRecord(makeRecord({label: 'bad\nlabel'})), false)
  assert.equal(isValidBackupRecord(makeRecord({id: 'bad\x00id'})), false)

  // Wrong block sizes
  for (const [name, badBuf] of [
    ['lighting', new Uint8Array(127)],
    ['palette', new Uint8Array(511)],
    ['baseMatrix', new Uint8Array(510)],
    ['fn1Matrix', new Uint8Array(513)],
    ['gameLeds', new Uint8Array(GAME_BYTES - 1)],
    ['macroBuffer', new Uint8Array(0)],
    ['macroBuffer', new Uint8Array(MAX_MACRO_BYTES + 1)],
  ]) {
    const rec = makeRecord()
    rec.blocks = {...rec.blocks, [name]: badBuf}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), false, `bad size for ${name}`)
  }

  // Bad lighting trailer (0x7E..0x7F)
  {
    const rec = makeRecord()
    const bad = new Uint8Array(rec.blocks.lighting)
    bad[0x7f] = 0xa4
    rec.blocks = {...rec.blocks, lighting: bad}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), false)
  }

  // Wrong RGB palette trailer: 5A A5 at 0x1FE..0x1FF instead of 0x1FA..0x1FB MUST fail
  {
    const rec = makeRecord()
    const bad = new Uint8Array(RGB_TABLE.size)
    bad[0x1fe] = 0x5a
    bad[0x1ff] = 0xa5
    rec.blocks = {...rec.blocks, palette: bad}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), false, 'palette 0x1FE..0x1FF trailer must be rejected')
  }

  // Non-zero trailing byte at 0x1FF in palette (even with 5A A5 at 0x1FA..0x1FB) MUST fail
  {
    const rec = makeRecord()
    const bad = new Uint8Array(rec.blocks.palette)
    bad[0x1ff] = 0x01
    rec.blocks = {...rec.blocks, palette: bad}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), false, 'palette trailing zero padding must be enforced')
  }

  // Bad matrix trailer (0x1FC..0x1FF must be 00 00 5A A5)
  for (const name of ['baseMatrix', 'fn1Matrix']) {
    const rec = makeRecord()
    const bad = new Uint8Array(rec.blocks[name])
    bad[0x1fc] = 0x01
    rec.blocks = {...rec.blocks, [name]: bad}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), false, `${name} bad 0x1FC byte`)
  }

  // Tampered payload with stale digest MUST fail
  {
    const rec = makeRecord()
    const tampered = new Uint8Array(rec.blocks.lighting)
    tampered[0x10] ^= 0xff
    rec.blocks = {...rec.blocks, lighting: tampered}
    assert.equal(isValidBackupRecord(rec), false)
  }

  // Valid macro buffer boundary (exact MAX_MACRO_BYTES)
  {
    const rec = makeRecord()
    rec.blocks = {...rec.blocks, macroBuffer: makeMacroBuffer(MAX_MACRO_BYTES, 9)}
    rec.digest = computeBackupDigest(rec.blocks)
    assert.equal(isValidBackupRecord(rec), true)
  }
})

test('serializeHardwareBackup / parseHardwareBackup round-trip and reject invalid payloads', () => {
  const rec = makeRecord()
  const json = serializeHardwareBackup(rec)
  const raw = JSON.parse(json)

  assert.equal(raw.version, 1)
  assert.equal(raw.format, 'webmk75-hw-backup')
  assert.equal(raw.digest, rec.digest)
  assert.equal(raw.modelTag, '0300000000C6')
  assert.match(raw.blocks.lighting, /^[0-9A-F]+$/)
  assert.equal(raw.blocks.lighting.length, LIGHTING.size * 2)
  assert.equal(raw.blocks.palette.length, RGB_TABLE.size * 2)

  const parsed = parseHardwareBackup(json)
  assert.deepEqual(parsed, rec)

  // Oversize payload (> 256 KB)
  const huge = ' '.repeat(MAX_BACKUP_JSON_BYTES + 1)
  assert.throws(() => parseHardwareBackup(huge), /maximum size/)

  // Invalid JSON
  assert.throws(() => parseHardwareBackup('{bad'), /valid JSON/)

  // Malformed hex
  const badHex = json.replace(raw.blocks.lighting, 'ZZ' + raw.blocks.lighting.slice(2))
  assert.throws(() => parseHardwareBackup(badHex), /Invalid hex/)
  const oddHex = json.replace(raw.blocks.lighting, raw.blocks.lighting.slice(1))
  assert.throws(() => parseHardwareBackup(oddHex), /Invalid hex/)

  // Tampered digest
  const altDigest = raw.digest[0] === '0' ? `1${raw.digest.slice(1)}` : `0${raw.digest.slice(1)}`
  assert.throws(
    () => parseHardwareBackup(json.replace(`"digest":"${raw.digest}"`, `"digest":"${altDigest}"`)),
    /digest mismatch/,
  )

  // Prototype-pollution via JSON.parse own "__proto__" key
  const polluted = json.replace('"blocks":{', '"blocks":{"__proto__":"00",')
  assert.throws(() => parseHardwareBackup(polluted), /safe plain object/)

  // Bad palette trailer in JSON (5A A5 shifted to 0x1FE..0x1FF)
  const badPalBytes = new Uint8Array(RGB_TABLE.size)
  badPalBytes[0x1fe] = 0x5a
  badPalBytes[0x1ff] = 0xa5
  const badPalHex = [...badPalBytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join('')
  const badPalJson = json.replace(raw.blocks.palette, badPalHex)
  assert.throws(() => parseHardwareBackup(badPalJson), /0x1FA\.\.0x1FF/)

  // Serializing a tampered record throws
  const broken = makeRecord()
  broken.blocks = {...broken.blocks, lighting: new Uint8Array(broken.blocks.lighting)}
  broken.blocks.lighting[0x20] ^= 1
  assert.throws(() => serializeHardwareBackup(broken))
})

test('createBackupVault memory backend enforces cap of 15, clone isolation, filtering, and deletion', async () => {
  const vault = createBackupVault({indexedDB: null, localStorage: null})
  assert.equal(vault.backend, 'memory')
  assert.deepEqual(await vault.listBackups(), [])

  // Save with caller mutation check
  const snap = makeSnapshot({transport: 'wired', full: true, seed: 5})
  const saved = await vault.saveBackup(snap, 'Initial wired')
  snap.blocks.lighting[0x10] ^= 0xff // mutate input after save
  saved.blocks.lighting[0x11] ^= 0xff // mutate returned copy after save

  const fetched = await find(vault, saved.id)
  assert.ok(fetched)
  assert.equal(fetched.blocks.lighting[0x10], 0)
  assert.equal(fetched.blocks.lighting[0x11], 0)
  assert.equal(isValidBackupRecord(fetched), true)

  // Mutating fetched copy does not corrupt vault
  fetched.blocks.lighting[0x12] ^= 0xff
  const refetched = await find(vault, saved.id)
  assert.equal(refetched.blocks.lighting[0x12], 0)

  // Save 18 more backups across transports with deterministic timestamps -> cap at 15
  await vault.clearAll()
  const baseMs = Date.parse('2026-12-23T12:00:00.000Z')
  for (let i = 0; i < 18; i++) {
    const transport = i % 3 === 0 ? 'wireless' : i % 3 === 1 ? 'wired' : 'bluetooth'
    await vault.saveBackup(
      makeSnapshot({
        transport,
        seed: i,
        capturedAt: new Date(baseMs + i * 1000).toISOString(),
        id: `bkp-seq-${String(i).padStart(2, '0')}`,
      }),
      `Snap ${i}`,
    )
  }
  assert.equal(MAX_HW_BACKUPS, 15)
  const listed = await vault.listBackups()
  assert.equal(listed.length, 15)
  assert.equal(listed[0].id, 'bkp-seq-17')
  assert.deepEqual(listed.slice(-4).map((record) => record.id), ['bkp-seq-06', 'bkp-seq-02', 'bkp-seq-01', 'bkp-seq-00'],
    'the first backup of each transport is never dropped')
  assert.equal(await find(vault, 'bkp-seq-05'), undefined)

  // Saving unchanged settings again replaces the earlier copy
  const [latest] = listed
  await vault.saveBackup({...latest, id: 'again', capturedAt: '2026-12-24T12:00:00.000Z'})
  assert.equal((await vault.listBackups()).length, 15)
  assert.equal(await find(vault, 'bkp-seq-17'), undefined)

  // Import checks the record again
  await assert.rejects(async () => vault.importBackup({...latest, digest: '00000000'}), /digest mismatch/)
  await vault.importBackup(latest)
  assert.equal((await find(vault, 'bkp-seq-17')).digest, latest.digest)

  // Deletion
  await vault.deleteBackup('bkp-seq-17')
  await vault.deleteBackup('bkp-seq-17')
  assert.equal((await vault.listBackups()).length, 14)

  await vault.clearAll()
  assert.deepEqual(await vault.listBackups(), [])
})

test('createBackupVault localStorage backend persists across instances, drops corrupt entries, and degrades on quota', async () => {
  const local = createMemoryStorage()
  const v1 = createBackupVault({indexedDB: null, localStorage: local})
  assert.equal(v1.backend, 'localstorage')

  const saved = await v1.saveBackup(makeSnapshot({transport: 'bluetooth', full: true, seed: 4}), 'BT')
  assert.ok(local.data.has(BACKUP_FALLBACK_STORAGE_KEY))

  // Fresh instance reads the persisted backup
  const v2 = createBackupVault({indexedDB: null, localStorage: local})
  const loaded = await v2.listBackups()
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].id, saved.id)
  assert.equal(loaded[0].digest, saved.digest)

  // Inject corrupt + tampered entries alongside the valid one
  const tamperedJson = serializeHardwareBackup(saved).replace(`"digest":"${saved.digest}"`, '"digest":"DEADBEEF"')
  local.setItem(
    BACKUP_FALLBACK_STORAGE_KEY,
    JSON.stringify({[BACKUPS_OBJECT_STORE]: [[saved.id, serializeHardwareBackup(saved)], ['x', tamperedJson], ['y', '{broken'], 123]}),
  )
  const sanitized = await v2.listBackups()
  assert.equal(sanitized.length, 1)
  assert.equal(sanitized[0].id, saved.id)

  // Quota error degrades seamlessly to memory without losing the new save
  const failingLocal = createMemoryStorage({throwOnSet: true})
  const v3 = createBackupVault({indexedDB: null, localStorage: failingLocal})
  assert.equal(v3.backend, 'localstorage')
  const memSaved = await v3.saveBackup(makeSnapshot({transport: 'wireless', seed: 2}), 'Fallback')
  assert.equal(v3.backend, 'memory')
  assert.equal((await find(v3, memSaved.id))?.id, memSaved.id)
})

test('createBackupVault IndexedDB backend enforces v1 schema, filters corrupt records, evicts >15, and falls back on open failure', async () => {
  const idb = createMockIndexedDB()
  const local = createMemoryStorage()
  const vault = createBackupVault({indexedDB: idb, localStorage: local})
  assert.equal(vault.backend, 'indexeddb')

  const baseMs = Date.parse('2026-12-23T14:00:00.000Z')
  for (let i = 0; i < 17; i++) {
    await vault.saveBackup(
      makeSnapshot({
        transport: 'wired',
        full: i === 16,
        seed: i,
        capturedAt: new Date(baseMs + i * 500).toISOString(),
        id: `idb-${String(i).padStart(2, '0')}`,
      }),
      `IDB ${i}`,
    )
  }

  assert.equal(idb.openedName, BACKUP_VAULT_DB)
  assert.equal(idb.openedVersion, BACKUP_VAULT_VERSION)
  assert.equal(idb.stores.has(BACKUPS_OBJECT_STORE), true)
  assert.equal(idb.stores.get(BACKUPS_OBJECT_STORE).size, MAX_HW_BACKUPS)

  // Tamper directly inside IDB store
  const storeMap = idb.stores.get(BACKUPS_OBJECT_STORE)
  const victim = storeMap.get('idb-16')
  victim.blocks.lighting[0x15] ^= 0xff
  storeMap.set('idb-16', victim)
  storeMap.set('corrupt-obj', {garbage: true})

  const listed = await vault.listBackups()
  assert.equal(listed.length, 14) // 15 - tampered idb-16
  assert.equal(listed[0].id, 'idb-15')
  assert.equal(await find(vault, 'idb-16'), undefined)
  await vault.deleteBackup('idb-15')
  assert.equal(await find(vault, 'idb-15'), undefined)

  await vault.clearAll()
  assert.deepEqual(await vault.listBackups(), [])

  // Open failure degrades cleanly to localStorage
  const fallbackLocal = createMemoryStorage()
  const degraded = createBackupVault({
    indexedDB: createMockIndexedDB({failOpen: true}),
    localStorage: fallbackLocal,
  })
  const rec = await degraded.saveBackup(makeSnapshot({transport: 'wireless', seed: 9}), 'Degraded')
  assert.equal(degraded.backend, 'localstorage')
  assert.equal((await find(degraded, rec.id))?.id, rec.id)
})
