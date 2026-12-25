import {type Transport} from './protocol/index.ts'
import {
  BLOCK_LABELS, PROVEN_LIGHTING_OFFSETS, TRANSPORT_LABELS, MAX_BACKUP_JSON_BYTES,
  analyzePresetSweep, createBackupVault, deviceTransport, encodeProfileToHardwareBlocks, executeWriteTransaction,
  formatSweepReport, hydrateProfileFromSnapshot, isSupportedDevice, macroFields, parseHardwareBackup, pickBlocks,
  readFullHardwareSnapshot, readPower, refreshBlocks, restoreBackupImage, runReversibleTrial, serializeHardwareBackup, withWriteAdapter,
  type BackupImage, type BlockKey, type HardwareBackupRecord, type HardwareBlocks, type RawHardwareSnapshot, type SnapshotResult,
  type WriteAdapter, type WriteEvent,
} from './hardware/index.ts'
import {type MapperEntry} from './continuous-mapper.ts'
import {bluetoothFilter, filter, wiredFilter} from './receiver.ts'
import {withDeviceLock} from './session.ts'
import {downloadJson, equalBytes, errorText, hexByte} from './shared.ts'
import {applyHardwareLighting, applyHardwareProfile, getCurrentProfile} from './ui/app.ts'
import {setBanner, type BannerAction} from './ui/banner.ts'
import {$, all, closeModal, flash, selectOne} from './ui/dom.ts'
import {bindDevice, setDeviceState} from './ui/review.ts'
import {workbenchCards, type WorkbenchActions} from './ui/workbench-cards.ts'

type WorkbenchHost = {
  log(message: string): void
  status(title: string, message: string, state: 'busy' | 'success' | 'error' | 'idle'): void
  stopReads(): void // Ends an inspector read in this tab, so its handle closes
  startSweep(): void
  onChange(): void
}
type Job = {
  readonly title: string
  readonly device: HIDDevice
  readonly abort: AbortController
  text: string
  percent?: number
  quiet: boolean // Runs by itself after an edit, so it stays out of the way unless it needs the user
  writing: boolean
  gone: boolean // The device was unplugged
}

/** The backup to go back to while a write is unfinished. It outlives a reload or a closed tab. */
const UNFINISHED_KEY = 'webmk75-unfinished-write:v1'
const unfinished = {
  get(transport: Transport): string | null {
    try { return localStorage.getItem(`${UNFINISHED_KEY}:${transport}`) } catch { return null }
  },
  set({transport, digest}: HardwareBackupRecord) {
    try { localStorage.setItem(`${UNFINISHED_KEY}:${transport}`, digest) } catch { /* Storage is blocked */ }
  },
  clear(transport: Transport) {
    try { localStorage.removeItem(`${UNFINISHED_KEY}:${transport}`) } catch { /* Storage is blocked */ }
  },
}

/** The choice to apply edits by themselves. It only works while writing is allowed. */
const AUTO_KEY = 'webmk75-auto-apply:v1'
const AUTO_DELAY_MS = 1500 // Counted from the last edit, to spare the keyboard's memory
const autoSetting = {
  get(): boolean {
    try { return localStorage.getItem(AUTO_KEY) === 'on' } catch { return false }
  },
  set(on: boolean) {
    try { localStorage.setItem(AUTO_KEY, on ? 'on' : 'off') } catch { /* Storage is blocked */ }
  },
}

const SYNC_PERCENT: Record<string, number> = {
  opened: 8, online: 14, identity: 22, lighting: 34, power: 40, baseMatrix: 54, fn1Matrix: 68, palette: 80, gameLeds: 90, macroBuffer: 97,
}
const POWER_POLL_MS = 30_000
const ACTIVE_MS = 60_000 // Polling may keep the keyboard awake, so on battery it stops when the user leaves the page alone
const isTransient = (error: unknown) => /No complete reply|changed between reads|checksum/i.test(errorText(error))
const blockKeys = (blocks: HardwareBlocks) => Object.keys(blocks) as BlockKey[]
const labels = (blocks: readonly BlockKey[]) => blocks.map(block => BLOCK_LABELS[block]).join(', ')

/** Owns the synced keyboard and every operation on it: sync, Apply, trial and restore. One runs at a time. */
export function createWorkbench(host: WorkbenchHost) {
  const vault = createBackupVault()
  let device: HIDDevice | undefined
  let snapshot: RawHardwareSnapshot | undefined
  let warnings: string[] = []
  let backup: HardwareBackupRecord | undefined // What a failed Apply goes back to
  let backups: HardwareBackupRecord[] = []
  let report = analyzePresetSweep([])
  let unlocked = false // Writing is allowed for one connection at a time
  let torn = false // A write was cut off, so a restore must stay possible
  let status = ''
  let job: Job | undefined
  let rendered = ''
  let powerRead: AbortController | undefined
  let powerAt = 0
  let activeAt = 0
  let auto = autoSetting.get()
  let autoPaused = false // An automatic Apply failed or was cancelled. Never repeat it without the user.
  let autoTimer = 0
  let autoFirst = '' // Digest of the settings from before the first automatic Apply
  let autoLast: HardwareBackupRecord | undefined

  function publishDevice() {
    setDeviceState({
      snapshot, backupDigest: backup?.digest, unlocked, busy: !!job, applying: job?.quiet,
      canCancel: !!job && !job.abort.signal.aborted, progressText: job?.text, progressPercent: job?.percent,
    })
  }
  function render() {
    const patch = snapshot && encodeProfileToHardwareBlocks(getCurrentProfile(), snapshot)
    const pending = blockKeys(patch?.changedBlocks ?? {}).map(block => BLOCK_LABELS[block])
    // Rebuilding under the pointer would swallow a click, so only do it for a visible difference.
    const key = JSON.stringify([snapshot?.capturedAt, snapshot?.power, warnings, report, unlocked, !!job, status, pending, backup?.id, backups.map(b => b.id)])
    if (key === rendered) return
    rendered = key
    $('hwWorkbench').replaceChildren(...workbenchCards(
      {snapshot, warnings, report, unlocked, busy: !!job, status, pending, backups, backupId: backup?.id}, actions))
  }
  function publish() {
    publishDevice()
    render()
    host.onChange()
  }
  function forget() {
    device = snapshot = undefined
    warnings = []
    unlocked &&= torn
    autoPaused = false
    autoFirst = ''
    autoLast = undefined
  }
  const refreshBackups = async () => {
    backups = await vault.listBackups()
    render()
  }

  function step(current: Job, text: string, percent?: number, urgent = !current.quiet) {
    Object.assign(current, {text, percent})
    if (urgent) setBanner({
      tone: 'busy', title: current.title, detail: text, progress: percent ?? 'indeterminate',
      actions: current.abort.signal.aborted ? [] : [{label: 'Cancel', onClick: () => current.abort.abort()}],
    })
    host.status(current.title, text, 'busy')
    publishDevice()
  }
  function fail(tone: 'warn' | 'danger', title: string, detail: string, actions: BannerAction[] = []) {
    status = `${title}. ${detail}`
    setBanner({tone, title, detail, actions})
    host.status(title, detail, 'error')
    host.log(status)
  }

  // `work` reports its own results. Anything it throws happened before the first write.
  async function run(title: string, target: HIDDevice, retry: () => void, work: (current: Job) => Promise<void>, quiet = false) {
    if (job) return
    const current: Job = job = {title, device: target, abort: new AbortController(), text: '', quiet, writing: false, gone: false}
    status = ''
    powerRead?.abort()
    host.stopReads()
    step(current, 'Opening the keyboard…', 3)
    publish()
    try {
      await withDeviceLock(navigator.locks, () => work(current), 3000)
    } catch (error) {
      autoPaused ||= quiet
      if (current.abort.signal.aborted && !current.gone) {
        setBanner()
        host.status('Cancelled', 'The keyboard was not changed.', 'idle')
        host.log(`${title}: cancelled`)
      } else fail('warn', `${title} stopped`, `${errorText(error)} The keyboard was not changed.`, [{label: 'Retry', primary: true, onClick: retry}])
    } finally {
      job = undefined
      if (current.gone) forget()
      publish()
    }
  }

  async function pick() {
    try {
      const choices = await navigator.hid.requestDevice({filters: [filter, bluetoothFilter, wiredFilter]})
      if (!choices.length) return
      const usable = choices.filter(isSupportedDevice)
      if (usable.length === 1) return usable[0]
      throw Error(usable.length ? 'Select one MK75 device.' : 'This device has no MK75 settings interface. Reconnect it and try again.')
    } catch (error) {
      fail('warn', 'Could not open the MK75', errorText(error))
    }
  }

  const awake = (current: Job) => () => step(current, 'The keyboard is asleep. Tap Shift on the MK75 to wake it.', undefined, true)

  async function sync(known?: HIDDevice) {
    if (job) return
    const target = known ?? await pick()
    if (!target) return
    const transport = deviceTransport(target)
    await run(`Syncing over ${TRANSPORT_LABELS[transport]}`, target, () => void sync(target), async current => {
      const read = () => readFullHardwareSnapshot(target, {
        signal: current.abort.signal,
        onWait: awake(current),
        onProgress: name => step(current, `Reading ${BLOCK_LABELS[name as BlockKey] ?? 'keyboard'}…`, SYNC_PERCENT[name]),
      })
      let result: SnapshotResult
      try {
        result = await read()
      } catch (error) {
        if (current.abort.signal.aborted || !isTransient(error)) throw error
        host.log(`${errorText(error)} Trying again.`)
        result = await read()
      }
      const hydrated = hydrateProfileFromSnapshot(result.snapshot, getCurrentProfile())
      backup = await vault.saveBackup(imageOf(result.snapshot), `Sync over ${TRANSPORT_LABELS[transport]}`)
      if (device !== target) unlocked = false
      torn = autoPaused = false
      device = target
      snapshot = result.snapshot
      powerAt = Date.now()
      warnings = [...result.warnings, ...hydrated.warnings]
      const aside = applyHardwareProfile(hydrated.profile, transport)
      await refreshBackups()
      const bringBack: BannerAction[] = aside ? [{label: 'Bring them back', onClick() {
        setBanner()
        aside.bringBack()
      }}] : []
      const cut = await cutOff(result.snapshot)
      if (cut) {
        fail('warn', 'The last save was cut off', 'Your MK75 may hold only part of it. Restore the settings from before that save, or keep what is there now.', [
          {label: 'Allow writing and restore', primary: true, onClick() {
            unlocked = true
            void restore(cut)
          }},
          {label: 'Keep as it is', onClick() {
            unfinished.clear(transport)
            setBanner()
          }}, ...bringBack])
        return
      }
      const summary = `All settings read and backed up as ${backup.digest}. Nothing was written.`
      host.log(summary)
      if (result.warnings.length) {
        fail('warn', 'Some settings could not be read', `${result.warnings.join(' ')} The rest is loaded.`,
          [{label: 'Sync again', primary: true, onClick: () => void sync(target)}, ...bringBack])
        return
      }
      setBanner(aside && {
        tone: 'ok', title: `${aside.count} edit${aside.count === 1 ? '' : 's'} set aside`,
        detail: 'The page now shows what your MK75 holds. Nothing was written.', actions: bringBack,
      })
      host.status('MK75 synced', summary, 'success')
      flash(`Synced over ${TRANSPORT_LABELS[transport]}`)
    })
  }

  // The backup an unfinished write should go back to, if the keyboard no longer matches it.
  async function cutOff(now: RawHardwareSnapshot) {
    const digest = unfinished.get(now.transport)
    const record = backups.find(item => item.digest === digest && item.transport === now.transport)
    const differs = record && blockKeys(record.blocks).some(block => {
      const bytes = now[block]
      return bytes && !equalBytes(bytes, record.blocks[block]!)
    })
    if (differs) return record
    unfinished.clear(now.transport)
  }

  // Runs between other operations and never delays them. A failed read keeps the last level.
  async function refreshPower() {
    const target = device
    if (job || powerRead || !target || !snapshot || !navigator.locks || document.visibilityState === 'hidden') return
    if (!snapshot.power?.charging && Date.now() - activeAt > ACTIVE_MS) return
    const {signal} = powerRead = new AbortController()
    try {
      const power = await withDeviceLock(navigator.locks, () => readPower(target, signal))
      if (device !== target || !snapshot) return
      const old = snapshot.power
      if (old?.percent !== power.percent || old.charging !== power.charging) {
        host.log(`Battery ${power.percent}%${power.charging ? ', charging' : ''}`)
      }
      snapshot = {...snapshot, power}
      powerAt = Date.now()
      render()
      host.onChange()
    } catch {
      // Asleep, or another tab or the inspector is using the keyboard.
    } finally {
      powerRead = undefined
    }
  }
  function markActive() {
    const returned = Date.now() - activeAt > ACTIVE_MS
    activeAt = Date.now()
    if (returned) void refreshPower()
  }

  const imageOf = (source: RawHardwareSnapshot): BackupImage => ({
    transport: source.transport, modelTag: source.modelTag, blocks: pickBlocks(source), macrosBlank: source.macrosBlank,
  })

  /**
   * Re-reads every block the draft changes, encodes the draft against those bytes and backs them up.
   * Changing one block can bring in another, so it repeats until all of them are fresh.
   */
  async function prepare(adapter: WriteAdapter, current: Job, limit?: BlockKey) {
    const draft = structuredClone(getCurrentProfile())
    const read = new Set<BlockKey>()
    let base = snapshot!
    let missing: BlockKey[] = ['lighting']
    let blocks: HardwareBlocks = {}
    while (missing.length) {
      step(current, 'Checking the current settings…', 8)
      base = {...base, ...await refreshBlocks(adapter, imageOf(base), missing, current.abort.signal)}
      missing.forEach(block => read.add(block))
      const patch = encodeProfileToHardwareBlocks(draft, base)
      const problem = Object.values(patch.errors)[0]
      if (problem) throw Error(problem)
      const {changedBlocks} = patch
      blocks = !limit ? changedBlocks : changedBlocks[limit] ? {[limit]: changedBlocks[limit]} : {}
      missing = blockKeys(blocks).filter(block => !read.has(block))
    }
    snapshot = base
    const planned = blockKeys(blocks)
    if (planned.length) {
      backup = await vault.saveBackup(imageOf(base), 'Before writing')
      if (current.quiet) await thinBackups(backup)
      await refreshBackups()
      current.abort.signal.throwIfAborted()
    }
    return {draft, base, image: imageOf(base), blocks, planned}
  }

  // Automatic Applies would push older backups out. Keep the one from before the first and the latest.
  async function thinBackups(latest: HardwareBackupRecord) {
    autoFirst ||= latest.digest
    if (autoLast && autoLast.digest !== autoFirst && autoLast.digest !== latest.digest) await vault.deleteBackup(autoLast.id)
    autoLast = latest
  }

  const policy = (current: Job, planned: readonly BlockKey[], before: HardwareBackupRecord) => ({
    allowWrites: unlocked,
    lightingOffsets: PROVEN_LIGHTING_OFFSETS,
    signal: current.abort.signal,
    onState({state, message, block}: WriteEvent) {
      current.writing = !['complete', 'rolled-back', 'failed'].includes(state)
      if (state === 'writing' || state === 'rolling-back') unfinished.set(before)
      else if (state === 'complete' || state === 'rolled-back') unfinished.clear(before.transport)
      const at = block ? planned.indexOf(block) + (state === 'verifying' ? 0.8 : 0.3) : 0
      step(current, `${message}. Keep the keyboard awake and this window in view.`,
        state === 'rolling-back' ? undefined : 12 + 85 * at / Math.max(1, planned.length), !current.quiet || state === 'rolling-back')
    },
  })

  function ready() {
    if (job) return false
    if (!snapshot || !device || !backup) flash('Sync your MK75 first')
    else if (!unlocked) flash('Allow writing first')
    else if (report.verdict === 'blocked-unknown-drift') flash('The last sweep saw unknown lighting bytes change. Clear it to continue.')
    else return true
    return false
  }

  async function apply(quiet = false) {
    window.clearTimeout(autoTimer)
    if (!ready()) return
    const {transport} = snapshot!
    const name = TRANSPORT_LABELS[transport]
    await run(`Applying over ${name}`, device!, () => void apply(), async current => {
      const {signal} = current.abort
      const {result, plan} = await withWriteAdapter(device!, transport, {signal, onWait: awake(current)}, async adapter => {
        const plan = await prepare(adapter, current)
        return {plan, result: plan.planned.length
          ? await executeWriteTransaction(adapter, plan.blocks, plan.image, policy(current, plan.planned, backup!)) : undefined}
      })
      if (!result) {
        setBanner()
        if (!quiet) flash('The keyboard already has these settings')
        return
      }
      const {digest} = backup!
      if (result.ok) {
        const {base, blocks} = plan
        snapshot = {...base, ...blocks, capturedAt: Date.now(), macrosBlank: blocks.macroBuffer ? false : base.macrosBlank}
        applyHardwareProfile(hydrateProfileFromSnapshot(snapshot, plan.draft).profile, transport, plan.draft)
        status = `Applied ${labels(plan.planned)} over ${name}. Read back and verified. Backup ${digest} holds the previous settings.`
        host.log(status)
        host.status('Changes applied', status, 'success')
        closeModal($('dryRunDialog'))
        autoPaused = false
        if (quiet) {
          setBanner()
          flash('Applied to the keyboard')
        } else setBanner({tone: 'ok', title: 'Applied and verified', detail: `${labels(plan.planned)} written over ${name}. Backup ${digest} holds the previous settings.`})
      } else if (result.restoredVerified) {
        autoPaused = true
        fail('warn', result.aborted ? 'Apply cancelled' : 'Apply failed',
          `${result.aborted ? '' : `${result.error} `}The previous settings were restored and verified. Your draft is still here.${auto ? ' Automatic Apply is paused until you click Apply.' : ''}`,
          [{label: 'Retry', primary: true, onClick: () => void apply()}])
      } else {
        needRestore(result.recoveryInstructions, backup!)
      }
    }, quiet)
  }

  // Every edit restarts the wait. Edits made during a write get their own Apply after it.
  function scheduleAuto(canApply: boolean) {
    window.clearTimeout(autoTimer)
    if (auto && canApply && !torn && !autoPaused) autoTimer = window.setTimeout(() => void apply(true), AUTO_DELAY_MS)
  }
  function setAuto(on: boolean) {
    auto = on
    autoPaused = false
    selectOne('autoApply', on ? 0 : 1)
    $('autoApplyInfo').textContent = on
      ? 'Starts about 2 seconds after your last edit, once you allow writing in the Apply window. Every change is still backed up and checked. Over Bluetooth it takes about 15 seconds.'
      : 'Nothing reaches the keyboard until you click Apply.'
    publishDevice()
  }

  function needRestore(steps: readonly string[], record: HardwareBackupRecord) {
    torn = true
    fail('danger', 'The keyboard needs a restore', steps.join(' '),
      [{label: 'Restore Backup', primary: true, onClick: () => void restore(record, true)}])
  }

  async function trial() {
    if (!ready()) return
    const {transport} = snapshot!
    await run('Testing a lighting write', device!, () => void trial(), async current => {
      const {signal} = current.abort
      const result = await withWriteAdapter(device!, transport, {signal, onWait: awake(current)}, async adapter => {
        const {image, blocks, planned} = await prepare(adapter, current, 'lighting')
        if (!planned.length) throw Error('Change a lighting setting first.')
        return runReversibleTrial(adapter, 'lighting', blocks.lighting!, image, policy(current, planned, backup!))
      })
      const offsets = result.plannedDiffOffsets.map(offset => '0x' + hexByte(offset)).join(', ')
      if (result.ok) {
        status = `Trial passed over ${TRANSPORT_LABELS[transport]}. Wrote ${offsets}, read it back and restored the old lighting.`
        host.log(status)
        host.status('Trial passed', status, 'success')
        setBanner({tone: 'ok', title: 'Trial passed', detail: `Wrote ${offsets}, read it back and restored the old lighting.`})
      } else if (result.restoredVerified) {
        fail('warn', 'Trial failed', `${result.error} The previous lighting was restored and verified.`)
      } else needRestore(result.recoveryInstructions, backup!)
    })
  }

  // Older backups kept the unused rest of macro memory after the image.
  function imageOfRecord({transport, modelTag, blocks}: HardwareBackupRecord): BackupImage {
    const {macroBuffer, ...rest} = blocks
    try {
      return {transport, modelTag, blocks: macroBuffer ? {...rest, ...macroFields(macroBuffer)} : rest}
    } catch (error) {
      host.log(`Backup macros left out. ${errorText(error)}`)
      return {transport, modelTag, blocks: rest}
    }
  }

  async function restore(record: HardwareBackupRecord, choose = false) {
    if (job) return
    if (!unlocked) {
      flash('Allow writing first')
      return
    }
    const target = !choose && device ? device : await pick()
    if (!target) return
    const name = TRANSPORT_LABELS[record.transport]
    await run(`Restoring ${record.digest} over ${name}`, target, () => void restore(record, true), async current => {
      const image = imageOfRecord(record)
      const planned = blockKeys(image.blocks)
      const {signal} = current.abort
      const {result, tag} = await withWriteAdapter(target, record.transport, {signal, onWait: awake(current)},
        async adapter => ({tag: adapter.modelTag, result: await restoreBackupImage(adapter, image, policy(current, planned, record))}))
      if (!result.ok) {
        needRestore(result.recoveryInstructions, record)
        return
      }
      const known = snapshot?.transport === record.transport ? snapshot : undefined
      torn = false
      device = target
      backup = record
      snapshot = {
        ...known, ...image.blocks, transport: record.transport, modelTag: tag, capturedAt: Date.now(),
        lighting: record.blocks.lighting, macrosBlank: image.blocks.macroBuffer ? false : known?.macrosBlank,
      }
      applyHardwareProfile(hydrateProfileFromSnapshot(snapshot, getCurrentProfile()).profile, record.transport)
      status = `Backup ${record.digest} restored over ${name} and verified. Undo brings your draft back.`
      host.log(status)
      host.status('Backup restored', status, 'success')
      closeModal($('dryRunDialog'))
      setBanner({tone: 'ok', title: 'Backup restored', detail: `${labels(planned)} written and verified. Undo brings your draft back.`})
    })
  }

  function setUnlocked(next: boolean) {
    if (job) return
    unlocked = next
    publish()
  }

  const actions: WorkbenchActions = {
    sync: () => void sync(),
    sweep: host.startSweep,
    copyReport: () => void navigator.clipboard.writeText(formatSweepReport(report)).then(
      () => flash('Sweep report copied'), () => flash('The browser blocked the clipboard')),
    unlock: setUnlocked,
    trial: () => void trial(),
    restore: record => void restore(record),
    save: record => downloadJson(`MK75-backup-${record.transport}-${record.digest}.json`, serializeHardwareBackup(record)),
    remove: record => void vault.deleteBackup(record.id).then(refreshBackups),
    importFile: file => void (async () => {
      try {
        if (file.size > MAX_BACKUP_JSON_BYTES) throw Error('The file is too large to be a backup.')
        await vault.importBackup(parseHardwareBackup(await file.text()))
        await refreshBackups()
        flash('Backup imported')
      } catch (error) {
        flash(`Not imported. ${errorText(error)}`)
      }
    })(),
  }

  bindDevice({
    onToggleUnlock: setUnlocked,
    onApply: () => void apply(),
    onRestore: () => { if (backup) void restore(backup) },
    onCancel: () => job?.abort.abort(),
    onReview: scheduleAuto,
  })
  all('#autoApply button').forEach((button, i) => (button.onclick = () => {
    autoSetting.set(!i)
    setAuto(!i)
  }))
  setAuto(auto)
  navigator.hid?.addEventListener('disconnect', event => {
    if (job?.device === event.device) {
      job.gone = true
      // The write adapter sees the disconnect too, and the write reports what is left to restore.
      if (!job.writing) job.abort.abort(Error('The keyboard disconnected.'))
      return
    }
    if (event.device !== device) return
    host.log('MK75 disconnected')
    flash('MK75 disconnected')
    forget()
    publish()
  })
  for (const type of ['focus', 'pointermove', 'keydown']) window.addEventListener(type, markActive, {passive: true})
  window.setInterval(() => void refreshPower(), POWER_POLL_MS)
  window.addEventListener('pagehide', () => {
    powerRead?.abort()
    if (!job?.writing) job?.abort.abort()
  })
  window.addEventListener('beforeunload', event => { if (job?.writing) event.preventDefault() })
  refreshBackups().catch(() => {})

  return {
    get busy() { return job?.title },
    get transport(): Transport | undefined { return snapshot?.transport },
    get power() { return snapshot?.power && {...snapshot.power, at: powerAt} },
    sync: () => sync(),
    render,
    disconnect() {
      if (job) return
      forget()
      setBanner()
      publish()
      flash('Disconnected')
    },
    setSweep(entries: readonly MapperEntry[]) {
      report = analyzePresetSweep(entries)
      render()
    },
    /** Lighting read by the inspector. Skipped when the block holds a mode the editor does not know. */
    showLighting(block: Uint8Array, transport: Transport) {
      try {
        applyHardwareLighting(block, transport, snapshot?.palette)
        if (snapshot) snapshot = {...snapshot, lighting: block.slice()}
        publishDevice()
      } catch (error) {
        host.log(`Lighting not shown. ${errorText(error)}`)
      }
    },
  }
}
