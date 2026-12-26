import {MAX_MACRO_BYTES, TRANSPORTS, type Transport} from '../protocol/index.ts'
import {BLOCK_KEYS, BLOCK_LABELS, TRANSPORT_LABELS, type RawHardwareSnapshot} from '../hardware/blocks.ts'
import {encodeProfileToHardwareBlocks} from '../hardware/profile-mapper.ts'
import {writeCost} from '../hardware/write-engine.ts'
import {hexByte} from '../shared.ts'
import {showProgress} from './banner.ts'
import {$, all, btn, closeModal, el, on, openModal, setText} from './dom.ts'
import {bytes} from './mk75-data.ts'
import {countChanges, diffProfiles, estimateSizes, type BlockSizes, type Change, type DiffSection} from './profile-diff.ts'
import {getActiveProfileName, getBaseline, p} from './profiles.ts'

type DeviceState = {
  snapshot?: RawHardwareSnapshot // Present while a keyboard is connected and synced
  backupDigest?: string
  unlocked: boolean
  busy: boolean
  canCancel?: boolean
  applying?: boolean // An automatic Apply is running
  progressText?: string
  progressPercent?: number
}
type DeviceHandlers = {
  onToggleUnlock(unlocked: boolean): void
  onApply(): void
  onRestore(): void
  onCancel(): void
  onReview(canApply: boolean): void // After every edit and every change of the device state
}

const MAX_ROWS = 60
const TAB_SECTIONS: Record<string, string> = {
  lighting: 'Lighting', keys: 'Keymap', paint: 'Per-key RGB', macros: 'Macros', performance: 'Performance',
}
const plural = (count: number) => `${count} change${count === 1 ? '' : 's'}`
let showDetails = false
let device: DeviceState = {unlocked: false, busy: false}
let detected: Transport | undefined
let onReview: DeviceHandlers['onReview'] = () => {}

/** Everything the review, the Apply button and the lock indicators depend on, worked out in one place. */
function review() {
  const {snapshot, unlocked, busy, backupDigest} = device
  const baseline = getBaseline()
  const sections = diffProfiles(baseline.profile, p)
  const patch = snapshot && encodeProfileToHardwareBlocks(p, snapshot)
  const sizes: BlockSizes = patch
    ? Object.fromEntries(Object.entries(patch.changedBlocks).map(([block, data]) => [block, data.length]))
    : estimateSizes(sections, p)
  const armed = !!snapshot && !!backupDigest && unlocked
  const problems = Object.values(patch?.errors ?? {})
  return {
    baseline, sections, sizes, problems, armed,
    count: countChanges(sections),
    transport: snapshot?.transport ?? detected ?? 'wireless' as const,
    // Changes to a block the last sync could not read stay in the browser.
    unsynced: snapshot ? BLOCK_KEYS.filter(block => !snapshot[block] && !(block === 'macroBuffer' && snapshot.macrosBlank) &&
      sections.some(({changes}) => changes.some(change => change.block === block))) : [],
    canApply: armed && !busy && !problems.length && Object.keys(sizes).length > 0,
  }
}
type Review = ReturnType<typeof review>

function card(title: string, badge = '') {
  const node = el('section', 'dryrun-card')
  const head = el('div', 'row spread')
  head.append(el('h3', '', title))
  if (badge) head.append(el('span', 'sub mono', badge))
  node.append(head)
  return node
}
function chip(label: string, value: string) {
  const node = el('div', 'dryrun-chip')
  node.append(el('small', '', label), el('strong', 'mono', value))
  return node
}
function value(text: string) {
  if (!/^#[0-9A-F]{6}$/.test(text)) return el('span', '', text)
  const node = el('span', 'inline compact', text)
  const dot = el('i', 'dryrun-dot')
  dot.style.background = text
  node.prepend(dot)
  return node
}

function changeRow({label, layer, from, to}: Change) {
  const row = el('div', 'dryrun-row')
  const name = el('span', 'inline compact')
  if (layer) name.append(el('span', 'dryrun-tag mono', layer))
  name.append(el('span', 'sub', label))
  const values = el('span', 'dryrun-val mono')
  values.append(value(from), ' → ', value(to))
  row.append(name, values)
  return row
}
function sectionCard({title, changes}: DiffSection) {
  const node = card(title, `${changes.length} changed`)
  const list = el('div', 'dryrun-list')
  list.append(...changes.slice(0, MAX_ROWS).map(changeRow))
  if (changes.length > MAX_ROWS) list.append(el('p', 'sub', `+${changes.length - MAX_ROWS} more`))
  node.append(list)
  return node
}
function noteCard(title: string, notes: string[]) {
  const node = card(title)
  node.append(...notes.map(text => el('p', 'dryrun-over', text)))
  return node
}
function macroCard() {
  const size = bytes(p.macros)
  const node = card('Macro memory', `${size} / ${MAX_MACRO_BYTES} B`)
  const bar = el('progress')
  bar.max = MAX_MACRO_BYTES
  bar.value = size
  bar.ariaLabel = 'Macro memory use'
  node.append(bar)
  return node
}
function writeCard({sizes, transport}: Review) {
  const {reportId, reportLength} = TRANSPORTS[transport]
  const node = card(device.snapshot ? 'Blocks to write' : 'Blocks to write · estimate',
    `${TRANSPORT_LABELS[transport]} · 0x${hexByte(reportId)} · ${reportLength} B reports`)
  const rows = BLOCK_KEYS.flatMap(block => {
    const size = sizes[block]
    if (!size) return []
    const {command, selector, reports} = writeCost(transport, block, size)
    return [{cells: [BLOCK_LABELS[block], `0x${hexByte(command)}${selector ? ` · ${selector}` : ''}`, `${size} B`, `${reports}`], size, reports}]
  })
  if (!rows.length) {
    node.append(el('p', 'sub', 'The keyboard needs no writes for this draft.'))
    return node
  }
  const table = el('table', 'dryrun-table')
  const line = (cells: string[], tag: 'td' | 'th' = 'td') => {
    const row = el('tr')
    row.append(...cells.map((text, i) => el(tag, i && tag === 'td' ? 'mono' : '', text)))
    return row
  }
  const [head, body, foot] = [el('thead'), el('tbody'), el('tfoot')]
  head.append(line(['Block', 'Command', 'Size', 'Reports'], 'th'))
  body.append(...rows.map(({cells}) => line(cells)))
  const total = (key: 'size' | 'reports') => rows.reduce((sum, row) => sum + row[key], 0)
  foot.append(line(['Total', '', `${total('size')} B`, `${total('reports')}`]))
  table.append(head, body, foot)
  const wrap = el('div', 'dryrun-table-wrap')
  wrap.append(table)
  node.append(wrap)
  return node
}

function renderBody(state: Review) {
  const {baseline, sections, problems, unsynced, transport} = state
  const connected = device.snapshot || detected
  const meta = el('div', 'dryrun-meta')
  meta.append(
    chip('Profile', getActiveProfileName()),
    chip('Compared with', baseline.transport ? `MK75 over ${baseline.transport}` : 'Saved in this browser'),
    chip('Transport', connected ? TRANSPORT_LABELS[transport] : 'Not connected'),
  )
  const cards = sections.map(sectionCard)
  if (!cards.length) {
    const empty = card('No changes')
    empty.append(el('p', 'sub', 'Your draft matches. Edit lighting, keys, colors, macros or performance to see the changes here.'))
    cards.push(empty)
  }
  if (problems.length) cards.unshift(noteCard('Fix before applying', problems))
  if (unsynced.length) {
    cards.unshift(noteCard('Will not be written', [
      `${unsynced.map(block => BLOCK_LABELS[block]).join(', ')} could not be read at the last sync. Sync again to include it.`]))
  }
  const details = el('details', 'dryrun-details')
  details.open = showDetails
  details.ontoggle = () => { showDetails = details.open }
  details.append(el('summary', '', 'Technical details'), meta, macroCard(), writeCard(state))
  cards.push(details)
  $('dryRunBody').replaceChildren(...cards)
}

function renderControls({armed, canApply, count, transport, sizes, sections}: Review) {
  const {snapshot, unlocked, busy, applying, canCancel, backupDigest, progressText, progressPercent} = device
  const label = TRANSPORT_LABELS[transport]
  const pending = count || Object.keys(sizes).length
  setText($('dryRunLead'), snapshot ? `What will change on your MK75 over ${label}` : 'What you changed in this browser')
  $('dryRunGate').hidden = !snapshot
  $('dryRunGate').dataset.armed = String(unlocked)
  setText($('writeModeState'), unlocked ? 'Writing is allowed' : 'Writing is locked')
  on($('writeModeToggle'), unlocked)
  btn('writeModeToggle').disabled = busy
  $('dryRunProgress').hidden = !busy
  setText($('dryRunProgressText'), progressText ?? '')
  showProgress($('dryRunProgressBar'), progressPercent ?? 'indeterminate')
  $('dryRunCancel').hidden = !canCancel
  $('dryRunApply').hidden = !snapshot
  btn('dryRunApply').disabled = !canApply
  setText($('dryRunApply'), count ? `Apply ${plural(count)}` : 'Apply')
  $('dryRunRestore').hidden = !armed
  btn('dryRunRestore').disabled = busy
  $('dryRunClose').classList.toggle('primary', !snapshot)
  setText($('dryRunFootNote'), !snapshot ? 'Connect the MK75 to apply changes. Nothing is sent now.'
    : armed ? `Backup ${backupDigest} is ready.` : 'Allow writing to apply. Nothing is sent now.')

  btn('reviewBtn').disabled = !pending
  $('reviewBtn').classList.toggle('primary', !!pending)
  $('reviewBtn').title = pending ? `See and apply ${plural(count)}` : 'Nothing to apply'
  setText($('reviewLabel'), applying ? 'Applying…' : pending ? 'Apply' : 'No changes')
  $('reviewCount').hidden = !count
  setText($('reviewCount'), String(count))
  for (const tab of all('.tab')) {
    const changes = sections.find(({title}) => title === TAB_SECTIONS[tab.dataset.tab!])?.changes.length
    if (changes) tab.dataset.count = String(changes)
    else delete tab.dataset.count
  }
  setText($('footerSafetyText'), unlocked ? 'Writing allowed' : 'Read-only')
  $('footerSafetyBadge').dataset.armed = String(unlocked)
}

export function refreshReview() {
  const state = review()
  renderControls(state)
  if ($('dryRunDialog').open) renderBody(state)
  onReview(state.canApply)
}

/** Without a synced keyboard, the transport only shapes the estimate. */
export function setReviewTransport(transport?: Transport) {
  detected = transport
  refreshReview()
}

export function setDeviceState(state: DeviceState) {
  device = state
  refreshReview()
}

export function bindDevice({onToggleUnlock, onApply, onRestore, onCancel, ...rest}: DeviceHandlers) {
  onReview = rest.onReview
  $('writeModeToggle').onclick = () => onToggleUnlock(!device.unlocked)
  $('dryRunApply').onclick = onApply
  $('dryRunRestore').onclick = onRestore
  $('dryRunCancel').onclick = onCancel
}

function openReview() {
  closeModal($('preferences'))
  renderBody(review())
  openModal($('dryRunDialog'))
}
for (const id of ['reviewBtn', 'openDryRun']) $(id).onclick = openReview
$('dryRunClose').onclick = () => closeModal($('dryRunDialog'))
