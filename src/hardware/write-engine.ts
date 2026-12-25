import {
  MODEL_TAG, PAGE_SIZE, TRANSPORTS,
  buildWiredPages, buildWirelessChunks, decodeGameLeds, decodeLightingBlock, decodeMacroBuffer, decodeRgbTable,
  macroImageLength, splitMacroPages, validateCommand, validateLayerRecovery,
  type Operation, type Transport,
} from '../protocol/index.ts'
import {delay, equalBytes, errorText, hexByte} from '../shared.ts'
import {BLOCK_KEYS, BLOCK_LABELS, TRANSPORT_LABELS, targetFor, type BlockKey, type HardwareBlocks} from './blocks.ts'
import {RADIO_MAX_MACRO_BYTES} from './radio-transport.ts'

type WriteState =
  | 'idle' | 'planning' | 'writing' | 'verifying' | 'complete' | 'rolling-back' | 'rolled-back' | 'failed'

const DEFAULT_WRITE_TIMING = Object.freeze({
  interChunkMs: 15,
  interLayerMs: 50,
  interMacroPageMs: 100,
  ackTimeoutMs: TRANSPORTS.wireless.writeTimeoutMs,
  maxRetries: 2,
})
type WriteTiming = {readonly [K in keyof typeof DEFAULT_WRITE_TIMING]: number}

export type WriteEvent = {
  readonly state: WriteState
  readonly message: string
  readonly block?: BlockKey
}

type WritePolicy = {
  readonly allowWrites: boolean
  // Lighting offsets proven on hardware. A write that changes any other lighting byte is refused.
  readonly lightingOffsets?: ReadonlySet<number>
  readonly timing?: Partial<WriteTiming>
  readonly signal?: AbortSignal
  readonly onState?: (event: WriteEvent) => void
}
const DEFAULT_WRITE_POLICY: WritePolicy = Object.freeze({allowWrites: false})

export type WriteAck = {
  readonly ok: boolean
  readonly status?: 'ack' | 'nak' | 'timeout' | 'disconnected' | 'aborted'
  readonly message?: string
}

export interface WriteAdapter {
  readonly transport: Transport
  readonly modelTag: Uint8Array // Read from the device being written, never copied from a backup
  sendWriteFrames(op: Operation, frames: Uint8Array[],
    opts: {timeoutMs: number; interFrameDelayMs: number; signal?: AbortSignal}): Promise<WriteAck>
  readBlock(op: Operation, signal?: AbortSignal): Promise<Uint8Array>
}

export type BackupImage = {
  readonly transport: Transport
  readonly modelTag: ArrayLike<number>
  readonly blocks: Readonly<HardwareBlocks>
  // Macro memory was verified blank, so a first macro write has nothing to restore.
  readonly macrosBlank?: boolean
}

type BlockResult = {
  readonly block: BlockKey
  readonly ok: boolean // Written and read back byte for byte
  readonly attempts: number
  readonly framesSent: number
  readonly diffOffsets: readonly number[]
  readonly error?: string
}

type Outcome = {
  readonly ok: boolean
  readonly state: WriteState
  readonly transport: Transport
  readonly disconnected: boolean
  readonly aborted: boolean
  readonly error?: string
  readonly recoveryInstructions: readonly string[]
}
type RestoreReport = Outcome & {
  readonly restoredBlocks: readonly BlockKey[]
  readonly restoredVerified: boolean
  readonly results: readonly BlockResult[]
}
type TransactionReport = Outcome & {
  readonly plannedBlocks: readonly BlockKey[]
  readonly writtenBlocks: readonly BlockKey[]
  readonly failedBlock?: BlockKey
  readonly blockResults: readonly BlockResult[]
  readonly rolledBack: boolean
  readonly restoredBlocks: readonly BlockKey[]
  // Every block this transaction touched was read back and matches the backup.
  readonly restoredVerified: boolean
  readonly rollbackResults: readonly BlockResult[]
}
type TrialReport = TransactionReport & {
  readonly writeVerified: boolean
  readonly plannedDiffOffsets: readonly number[]
}

type WriteErrorCode =
  | 'WRITE_DISABLED' | 'MODEL_TAG_REQUIRED' | 'BACKUP_REQUIRED' | 'BACKUP_INVALID' | 'BACKUP_MISSING_BLOCK'
  | 'TRANSPORT_MISMATCH' | 'INVALID_BLOCK' | 'RECOVERY_KEY_VIOLATION' | 'UNSUPPORTED_LIGHTING_MODE'
  | 'UNVERIFIED_LIGHTING_OFFSET' | 'EMPTY_PLAN' | 'MACRO_VERIFY_LIMIT' | 'UNSTABLE_READ' | 'ABORTED'

class WriteEngineError extends Error {
  readonly code: WriteErrorCode
  constructor(code: WriteErrorCode, message: string) {
    super(message)
    this.name = 'WriteEngineError'
    this.code = code
  }
}
function refuse(code: WriteErrorCode, message: string): never {
  throw new WriteEngineError(code, message)
}

// [radio read, radio write, wired read, wired write, selector]
const COMMANDS: Record<BlockKey, readonly [number, number, number, number, number]> = {
  lighting: [0x44, 0x04, 0x84, 0x04, 0],
  palette: [0x49, 0x09, 0x8a, 0x0a, 0],
  baseMatrix: [0x41, 0x01, 0x83, 0x03, 0],
  fn1Matrix: [0x41, 0x01, 0x83, 0x03, 1],
  gameLeds: [0x42, 0x02, 0x86, 0x06, 0],
  macroBuffer: [0x43, 0x03, 0x85, 0x05, 0],
}

const commandFor = (transport: Transport, block: BlockKey, direction: 'read' | 'write') =>
  COMMANDS[block][(transport === 'wired' ? 2 : 0) + (direction === 'write' ? 1 : 0)]

/** Command, selector and HID reports needed to write one block. */
export function writeCost(transport: Transport, block: BlockKey, length: number) {
  const {chunkSize} = TRANSPORTS[transport]
  // Radio macro writes restart the chunk count on every page.
  const page = block === 'macroBuffer' && transport !== 'wired' ? PAGE_SIZE : length
  let reports = 0
  for (let at = 0; at < length; at += page) reports += Math.ceil(Math.min(page, length - at) / chunkSize)
  return {command: commandFor(transport, block, 'write'), selector: COMMANDS[block][4], reports}
}

function operation(adapter: WriteAdapter, block: BlockKey, direction: 'read' | 'write', length: number): Operation {
  return {
    target: targetFor(adapter.transport), command: commandFor(adapter.transport, block, direction), direction,
    selector: COMMANDS[block][4], length, modelTag: adapter.modelTag,
  }
}

const hasModelTag = (tag: ArrayLike<number> | null | undefined) =>
  tag?.length === MODEL_TAG.length && MODEL_TAG.every((b, i) => tag[i] === b)

function requireAdapter(adapter: WriteAdapter) {
  if (!(adapter.modelTag instanceof Uint8Array) || !hasModelTag(adapter.modelTag)) {
    refuse('MODEL_TAG_REQUIRED', 'The connected device has not identified itself as an MK75.')
  }
}

function requirePolicy(policy: WritePolicy) {
  if (!policy || !Object.hasOwn(policy, 'allowWrites') || policy.allowWrites !== true) {
    refuse('WRITE_DISABLED', 'Writing to the keyboard is not allowed yet. Allow it first.')
  }
  if (policy.signal?.aborted) refuse('ABORTED', 'Cancelled before any write.')
}

function diffOffsets(a: Uint8Array, b: Uint8Array): number[] {
  return Array.from({length: Math.max(a.length, b.length)}, (_, i) => i).filter(i => a[i] !== b[i])
}

function validateBlock(block: BlockKey, bytes: Uint8Array, transport: Transport, source: 'Backup' | 'New') {
  const label = `${source} ${BLOCK_LABELS[block]}`
  try {
    switch (block) {
      case 'lighting':
        if (decodeLightingBlock(bytes).unsupportedMode) {
          refuse('UNSUPPORTED_LIGHTING_MODE', `${label}: mode 21 without the Self-define flag is not a known effect.`)
        }
        break
      case 'palette': decodeRgbTable(bytes); break
      case 'baseMatrix': validateLayerRecovery(bytes, 0); break
      case 'fn1Matrix': validateLayerRecovery(bytes, 1); break
      case 'gameLeds': decodeGameLeds(bytes); break
      case 'macroBuffer':
        if (!decodeMacroBuffer(bytes).length) throw Error('an empty image would erase macro memory')
        if (transport !== 'wired' && bytes.length > RADIO_MAX_MACRO_BYTES) {
          refuse('MACRO_VERIFY_LIMIT', `${label}: ${bytes.length} B cannot be verified over radio ` +
            `(limit ${RADIO_MAX_MACRO_BYTES} B). Connect over USB-C.`)
        }
    }
  } catch (error) {
    if (error instanceof WriteEngineError) throw error
    const message = errorText(error)
    refuse(/recovery chord/.test(message) ? 'RECOVERY_KEY_VIOLATION' : source === 'Backup' ? 'BACKUP_INVALID' : 'INVALID_BLOCK',
      `${label}: ${message}`)
  }
}

function validateBackupImage(backup: BackupImage | undefined, transport: Transport) {
  if (!backup) refuse('BACKUP_REQUIRED', 'A verified backup is required before writing.')
  if (backup.transport !== transport) {
    refuse('TRANSPORT_MISMATCH', `This backup was taken over ${TRANSPORT_LABELS[backup.transport]}, but the device is on ${TRANSPORT_LABELS[transport]}.`)
  }
  const keys = Object.keys(backup.blocks ?? {})
  if (!hasModelTag(backup.modelTag) || !keys.length) refuse('BACKUP_INVALID', 'The backup is empty or not from an MK75.')
  for (const key of keys) {
    if (!Object.hasOwn(COMMANDS, key)) refuse('BACKUP_INVALID', `Unknown backup block "${key}".`)
    const bytes = backup.blocks[key as BlockKey]
    if (bytes !== undefined) validateBlock(key as BlockKey, bytes, transport, 'Backup')
  }
}

type BlockPlan = {
  readonly block: BlockKey
  readonly bytes: Uint8Array
  readonly transfers: readonly {op: Operation; frames: Uint8Array[]}[]
}

// Encodes and validates every frame before the first byte is sent.
function planBlock(adapter: WriteAdapter, block: BlockKey, source: Uint8Array, kind: 'Backup' | 'New'): BlockPlan {
  validateBlock(block, source, adapter.transport, kind)
  const bytes = source.slice()
  const op = operation(adapter, block, 'write', bytes.length)
  if (adapter.transport === 'wired') {
    return {block, bytes, transfers: [{op, frames: buildWiredPages(op, bytes, {allowWrites: true})}]}
  }
  const pages = block === 'macroBuffer' ? splitMacroPages(bytes) : [bytes]
  const policy = {allowWrites: true, macroImage: bytes}
  return {
    block,
    bytes,
    transfers: pages.map((page, i) => {
      const pageOp = {...op, selector: op.selector + (block === 'macroBuffer' ? i : 0), length: page.length}
      return {op: pageOp, frames: buildWirelessChunks(pageOp, page, policy)}
    }),
  }
}

type StepResult = BlockResult & {disconnected?: boolean; aborted?: boolean}

class Writer {
  state: WriteState = 'idle'
  private readonly adapter: WriteAdapter
  private readonly timing: WriteTiming
  private readonly onState?: (event: WriteEvent) => void

  constructor(adapter: WriteAdapter, policy: WritePolicy) {
    this.adapter = adapter
    this.timing = {...DEFAULT_WRITE_TIMING, ...policy.timing}
    this.onState = policy.onState
  }

  emit(state: WriteState, message: string, block?: BlockKey) {
    this.state = state
    this.onState?.({state, message, block})
  }

  // Runs the plans in order and stops at the first block that cannot be written and verified.
  async run(plans: readonly BlockPlan[], state: 'writing' | 'rolling-back', signal?: AbortSignal) {
    const results: StepResult[] = []
    for (const plan of plans) {
      const result = await this.writeBlock(plan, state, results.at(-1)?.block, signal)
      results.push(result)
      if (!result.ok && (state === 'writing' || result.disconnected || result.aborted)) break
    }
    return results
  }

  private async writeBlock(plan: BlockPlan, state: 'writing' | 'rolling-back', previous?: BlockKey, signal?: AbortSignal):
    Promise<StepResult> {
    const {adapter, timing} = this
    const {block, bytes, transfers} = plan
    let attempts = 0
    let framesSent = 0
    let differences: number[] = []
    const failed = (error: unknown): StepResult => {
      const message = errorText(error)
      // A keyboard that left cannot be rolled back, even if the owner cancelled first.
      const disconnected = /disconnect|unplugged/i.test(message)
      return {block, ok: false, attempts, framesSent, diffOffsets: differences, error: message, disconnected,
        aborted: !disconnected && !!signal?.aborted}
    }
    try {
      if (previous?.endsWith('Matrix') && block.endsWith('Matrix')) await delay(timing.interLayerMs, signal)
      for (const [page, {op, frames}] of transfers.entries()) {
        for (let attempt = 0; ; attempt++) {
          signal?.throwIfAborted()
          attempts++
          this.emit(state, `${state === 'writing' ? 'Writing' : 'Restoring'} ${BLOCK_LABELS[block]}` +
            (transfers.length > 1 ? ` page ${page + 1}/${transfers.length}` : ''), block)
          const ack = await adapter.sendWriteFrames(op, frames.map(f => f.slice()),
            {timeoutMs: timing.ackTimeoutMs, interFrameDelayMs: timing.interChunkMs, signal})
          if (ack.ok) break
          const message = ack.message ?? `Write failed for ${BLOCK_LABELS[block]}.`
          if (ack.status === 'disconnected') throw Error(`Device disconnected: ${message}`)
          if (ack.status !== 'nak' || attempt >= timing.maxRetries) throw Error(message)
        }
        framesSent += frames.length
        if (block === 'macroBuffer' && adapter.transport !== 'wired') await delay(timing.interMacroPageMs, signal)
      }
      // One failed or mismatched read may be a radio glitch, so only a repeat counts as a failed write.
      const readOp = operation(adapter, block, 'read', bytes.length)
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted()
        this.emit(state === 'writing' ? 'verifying' : state, `Checking ${BLOCK_LABELS[block]}`, block)
        try {
          differences = diffOffsets(bytes, await adapter.readBlock(readOp, signal))
          if (!differences.length) return {block, ok: true, attempts, framesSent, diffOffsets: []}
          throw Error(`${BLOCK_LABELS[block]} read back with ${differences.length} wrong byte(s).`)
        } catch (error) {
          if (attempt || failed(error).disconnected || signal?.aborted) throw error
        }
      }
    } catch (error) {
      return failed(error)
    }
  }
}

function recoverySteps(transport: Transport, blocks: readonly BlockKey[], disconnected: boolean) {
  const names = blocks.map(b => BLOCK_LABELS[b]).join(', ')
  return [
    disconnected
      ? `The ${TRANSPORT_LABELS[transport]} connection dropped before these were restored: ${names}.`
      : `These could not be verified after restoring over ${TRANSPORT_LABELS[transport]}: ${names}.`,
    'Reconnect the keyboard the same way and choose Restore Backup. Keep it awake and connected until it finishes.',
    'Last resort: hold FN+Esc for 3 seconds to factory reset the keyboard.',
  ]
}

function orderedKeys(blocks: Readonly<HardwareBlocks>) {
  for (const key of Object.keys(blocks)) {
    if (!Object.hasOwn(COMMANDS, key)) refuse('INVALID_BLOCK', `Unknown block "${key}".`)
  }
  const keys = BLOCK_KEYS.filter(key => blocks[key] !== undefined)
  if (!keys.length) refuse('EMPTY_PLAN', 'There is nothing to write.')
  return keys
}

/**
 * Writes the blocks in a fixed order and reads each one back. Any mismatch, error or
 * cancellation restores every touched block from the backup, newest first. A cancelled
 * signal never interrupts that rollback.
 */
export async function executeWriteTransaction(
  adapter: WriteAdapter,
  blocks: Readonly<HardwareBlocks>,
  backup: BackupImage,
  policy: WritePolicy = DEFAULT_WRITE_POLICY,
): Promise<TransactionReport> {
  requirePolicy(policy)
  requireAdapter(adapter)
  const {transport} = adapter
  const {signal} = policy
  const plannedBlocks = orderedKeys(blocks)
  validateBackupImage(backup, transport)

  const writer = new Writer(adapter, policy)
  writer.emit('planning', `Preparing ${plannedBlocks.length} block(s)`)
  const restorePlans = new Map<BlockKey, BlockPlan>()
  const plans = plannedBlocks.map(block => {
    const baseline = backup.blocks[block]
    if (baseline) restorePlans.set(block, planBlock(adapter, block, baseline, 'Backup'))
    else if (block !== 'macroBuffer' || !backup.macrosBlank) {
      refuse('BACKUP_MISSING_BLOCK', `The backup has no ${BLOCK_LABELS[block]}. Sync again first.`)
    }
    const plan = planBlock(adapter, block, blocks[block]!, 'New')
    if (block === 'lighting') {
      const unverified = diffOffsets(baseline!, plan.bytes).filter(offset => !policy.lightingOffsets?.has(offset))
      if (unverified.length) {
        refuse('UNVERIFIED_LIGHTING_OFFSET',
          `Lighting bytes not yet proven on hardware: ${unverified.map(o => '0x' + hexByte(o)).join(', ')}.`)
      }
    }
    return plan
  })

  const blockResults = await writer.run(plans, 'writing', signal)
  const writtenBlocks = blockResults.filter(r => r.ok).map(r => r.block)
  const report = (outcome: Partial<TransactionReport>): TransactionReport => ({
    ok: false, state: writer.state, transport, plannedBlocks, writtenBlocks, blockResults,
    rolledBack: false, restoredBlocks: [], restoredVerified: false, rollbackResults: [],
    disconnected: false, aborted: false, recoveryInstructions: [], ...outcome,
  })
  const failure = blockResults.at(-1)
  if (!failure || failure.ok) {
    writer.emit('complete', `${writtenBlocks.length} block(s) written and verified`)
    return report({ok: true, state: writer.state})
  }

  const failed = {failedBlock: failure.block, error: failure.error, aborted: !!failure.aborted}
  // A block that never sent a frame is unchanged. Blank macro memory is left unreferenced instead of erased.
  const touched = blockResults.filter(r => r.attempts > 0).map(r => r.block).reverse()
  if (failure.disconnected) {
    writer.emit('failed', failure.error!, failure.block)
    return report({...failed, state: writer.state, disconnected: true,
      recoveryInstructions: recoverySteps(transport, touched, true)})
  }

  writer.emit('rolling-back', `${failure.error} Restoring the previous settings`, failure.block)
  const rollbackPlans = touched.flatMap(block => restorePlans.get(block) ?? [])
  const rollbackResults = await writer.run(rollbackPlans, 'rolling-back')
  const restoredBlocks = rollbackResults.filter(r => r.ok).map(r => r.block)
  if (restoredBlocks.length === rollbackPlans.length) {
    writer.emit('rolled-back', `${restoredBlocks.length} block(s) restored and verified`)
    return report({...failed, state: writer.state, rolledBack: true, restoredVerified: true, restoredBlocks, rollbackResults})
  }
  const disconnected = rollbackResults.some(r => r.disconnected)
  const remaining = rollbackPlans.map(p => p.block).filter(b => !restoredBlocks.includes(b))
  writer.emit('failed', 'The previous settings could not be fully restored')
  return report({
    ...failed, state: writer.state, disconnected, restoredBlocks, rollbackResults,
    recoveryInstructions: recoverySteps(transport, remaining, disconnected),
  })
}

/** Writes backed-up blocks to the keyboard and reads each one back. */
export async function restoreBackupImage(
  adapter: WriteAdapter,
  backup: BackupImage,
  policy: WritePolicy = DEFAULT_WRITE_POLICY,
): Promise<RestoreReport> {
  requirePolicy(policy)
  requireAdapter(adapter)
  const {transport} = adapter
  validateBackupImage(backup, transport)
  const plans = orderedKeys(backup.blocks).map(block => planBlock(adapter, block, backup.blocks[block]!, 'Backup'))
  const writer = new Writer(adapter, policy)
  writer.emit('planning', `Preparing ${plans.length} block(s)`)
  const results = await writer.run(plans, 'rolling-back', policy.signal)
  const restoredBlocks = results.filter(r => r.ok).map(r => r.block)
  const ok = restoredBlocks.length === plans.length
  const disconnected = results.some(r => r.disconnected)
  const error = results.find(r => !r.ok)?.error
  writer.emit(ok ? 'rolled-back' : 'failed', ok ? `${plans.length} block(s) restored and verified` : error!)
  const remaining = plans.map(p => p.block).filter(b => !restoredBlocks.includes(b))
  return {
    ok, state: writer.state, transport, restoredBlocks, restoredVerified: ok, results, disconnected,
    aborted: results.some(r => r.aborted), error,
    recoveryInstructions: ok ? [] : recoverySteps(transport, remaining, disconnected),
  }
}

/** Writes one block, verifies it, then puts the backup back and verifies that too. */
export async function runReversibleTrial(
  adapter: WriteAdapter,
  block: BlockKey,
  candidate: Uint8Array,
  backup: BackupImage,
  policy: WritePolicy = DEFAULT_WRITE_POLICY,
): Promise<TrialReport> {
  const baseline = backup?.blocks?.[block]
  const written = await executeWriteTransaction(adapter, {[block]: candidate}, backup, policy)
  const plannedDiffOffsets = baseline ? diffOffsets(baseline, candidate) : []
  if (!written.ok || !baseline) return {...written, writeVerified: written.ok, plannedDiffOffsets}
  const restored = await restoreBackupImage(adapter, {...backup, blocks: {[block]: baseline}},
    {...policy, signal: undefined})
  return {
    ...written, writeVerified: true, plannedDiffOffsets,
    ok: restored.ok, state: restored.ok ? 'complete' : 'failed', error: restored.error,
    rolledBack: restored.ok, restoredVerified: restored.ok, restoredBlocks: restored.restoredBlocks,
    rollbackResults: restored.results, disconnected: restored.disconnected,
    recoveryInstructions: restored.recoveryInstructions,
  }
}

/**
 * Reads the listed blocks right before a write, so the backup holds what the keyboard
 * has now rather than what it had at the last sync. A block that changed since then
 * must read the same twice.
 */
export async function refreshBlocks(
  adapter: WriteAdapter,
  image: BackupImage,
  blocks: readonly BlockKey[],
  signal?: AbortSignal,
): Promise<HardwareBlocks> {
  requireAdapter(adapter)
  const fresh: HardwareBlocks = {}
  for (const block of blocks) {
    const known = image.blocks[block]
    const blank = !known && block === 'macroBuffer' && image.macrosBlank
    if (!known && !blank) refuse('BACKUP_MISSING_BLOCK', `${BLOCK_LABELS[block]} was not synced. Sync again first.`)
    const op = operation(adapter, block, 'read',
      known?.length ?? (adapter.transport === 'wired' ? PAGE_SIZE : RADIO_MAX_MACRO_BYTES))
    validateCommand(op)
    const first = await adapter.readBlock(op, signal)
    if (blank) {
      if (macroImageLength(first)) refuse('UNSTABLE_READ', 'Macros appeared on the keyboard since the last sync. Sync again.')
      continue
    }
    if (!equalBytes(first, known!) && !equalBytes(first, await adapter.readBlock(op, signal))) {
      refuse('UNSTABLE_READ', `${BLOCK_LABELS[block]} changed between reads. Keep the keyboard idle and retry.`)
    }
    validateBlock(block, first, adapter.transport, 'Backup')
    fresh[block] = first
  }
  return fresh
}
