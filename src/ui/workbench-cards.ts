import {type HardwareBackupRecord} from '../hardware/backup-vault.ts'
import {BLOCK_KEYS, BLOCK_LABELS, TRANSPORT_LABELS, type RawHardwareSnapshot} from '../hardware/blocks.ts'
import {MIN_VERIFIED_PRESETS, type SweepReport} from '../hardware/preset-analyzer.ts'
import {button, el} from './el.ts'

type WorkbenchView = {
  snapshot?: RawHardwareSnapshot
  warnings: readonly string[]
  report: SweepReport
  unlocked: boolean
  busy: boolean
  status: string
  pending: readonly string[] // Labels of the blocks the draft would change
  backups: readonly HardwareBackupRecord[]
  backupId?: string // The backup that Apply would roll back to
}
export type WorkbenchActions = {
  sync(): void
  sweep(): void
  copyReport(): void
  unlock(unlocked: boolean): void
  trial(): void
  restore(record: HardwareBackupRecord): void
  save(record: HardwareBackupRecord): void
  remove(record: HardwareBackupRecord): void
  importFile(file: File): void
}

const VERDICTS: Record<SweepReport['verdict'], string> = {
  'ready-for-controlled-trial': 'Layout confirmed',
  'needs-more-presets': 'More presets needed',
  'blocked-unknown-drift': 'Unknown bytes changed. Writes are blocked',
}

function card(title: string, badge = '') {
  const node = el('section', 'dryrun-card')
  node.ariaLabel = title
  const head = el('div', 'row spread')
  head.append(el('h3', '', title))
  if (badge) head.append(el('span', 'dryrun-tag mono', badge))
  node.append(head)
  return node
}
function row(label: string, value: string) {
  const node = el('div', 'dryrun-row')
  node.append(el('span', 'sub', label), el('span', 'mono', value))
  return node
}
function chips(labels: readonly string[]) {
  const node = el('div', 'dryrun-chips')
  node.append(...labels.map(label => el('span', 'dryrun-tag mono', label)))
  return node
}
function buttonRow(...buttons: HTMLElement[]) {
  const node = el('div', 'row wrap')
  node.append(...buttons)
  return node
}
function action(text: string, disabled: boolean, run: () => void, cls = '') {
  const node = button(text, run, cls)
  node.disabled = disabled
  return node
}
const note = (text: string) => el('p', 'sub', text)

function syncCard({snapshot, warnings, busy}: WorkbenchView, actions: WorkbenchActions) {
  const node = card('Hardware sync', snapshot ? TRANSPORT_LABELS[snapshot.transport] : 'Not connected')
  if (snapshot) {
    const {power} = snapshot
    node.append(chips(BLOCK_KEYS.filter(key => snapshot[key] || (key === 'macroBuffer' && snapshot.macrosBlank)).map(key => BLOCK_LABELS[key])))
    if (power) node.append(row('Battery', `${power.percent}%${power.charging ? ', charging' : ''}`))
    node.append(row('Read at', new Date(snapshot.capturedAt).toLocaleTimeString()))
  } else node.append(note('Reads every settings block over 2.4 GHz, USB-C or Bluetooth. Sends no writes.'))
  node.append(...warnings.map(note), buttonRow(action('Sync from MK75', busy, actions.sync)))
  return node
}

function sweepCard({report, busy}: WorkbenchView, actions: WorkbenchActions) {
  const node = card('Lighting sweep', report.observations ? VERDICTS[report.verdict] : 'Optional')
  if (report.observations) {
    const progress = el('progress')
    progress.max = MIN_VERIFIED_PRESETS
    progress.value = Math.min(report.verifiedPresets, MIN_VERIFIED_PRESETS)
    progress.ariaLabel = 'Presets verified'
    node.append(row('Presets verified', `${report.verifiedPresets} / ${MIN_VERIFIED_PRESETS}`), progress, ...report.blockers.map(note))
  } else node.append(note('The lighting layout is already proven on hardware. Run a sweep to check it on your own keyboard.'))
  node.append(buttonRow(action('Run sweep', busy, actions.sweep), action('Copy sweep report', !report.observations, actions.copyReport)))
  return node
}

function writeCard({snapshot, report, unlocked, busy, status, pending, backupId}: WorkbenchView, actions: WorkbenchActions) {
  const node = card('Verified writes', unlocked ? 'Writing allowed' : 'Read-only')
  const label = el('label', 'row')
  const checkbox = el('input')
  checkbox.type = 'checkbox'
  checkbox.checked = unlocked
  checkbox.disabled = busy
  checkbox.onchange = () => actions.unlock(checkbox.checked)
  label.append(checkbox, el('span', 'sub', 'Allow writing to the keyboard until it disconnects'))
  node.append(label, row('Pending', pending.join(', ') || 'None'),
    note('The trial writes your lighting draft, reads it back, then restores the old lighting.'))
  if (status) {
    const line = note(status)
    line.role = 'status'
    node.append(line)
  }
  const ready = unlocked && !busy && !!snapshot && !!backupId && report.verdict !== 'blocked-unknown-drift'
  node.append(buttonRow(action('Run reversible trial', !ready, actions.trial)))
  return node
}

function backupCard({backups, backupId, unlocked, busy}: WorkbenchView, actions: WorkbenchActions) {
  const node = card('Backups', String(backups.length))
  node.append(note('Every sync and every Apply saves one in this browser. The first backup of each connection is kept.'))
  const list = el('div', 'dryrun-list')
  for (const record of backups) {
    const line = el('div', 'dryrun-row wrap')
    const about = el('span')
    about.append(el('strong', '', record.label), el('br'),
      el('span', 'sub mono', `${new Date(record.capturedAt).toLocaleString()} · ${TRANSPORT_LABELS[record.transport]} · ${record.digest}`))
    const buttons = buttonRow(
      action('Restore', !unlocked || busy, () => actions.restore(record)),
      action('Export', false, () => actions.save(record)),
      action('Delete', busy || record.id === backupId, () => actions.remove(record)),
    )
    for (const item of buttons.children) item.ariaLabel = `${item.textContent} ${record.label} ${record.digest}`
    line.append(about, buttons)
    list.append(line)
  }
  const file = el('input')
  file.type = 'file'
  file.accept = '.json'
  file.hidden = true
  file.onchange = () => {
    if (file.files?.[0]) actions.importFile(file.files[0])
    file.value = ''
  }
  node.append(list, file, buttonRow(action('Import backup', busy, () => file.click())))
  return node
}

export const workbenchCards = (view: WorkbenchView, actions: WorkbenchActions) =>
  [syncCard, sweepCard, writeCard, backupCard].map(build => build(view, actions))
