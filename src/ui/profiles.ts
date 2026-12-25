import {applyLightingBlock} from '../hardware/profile-mapper.ts'
import {downloadJson} from '../shared.ts'
import {$, all, btn, closeModal, flash, openModal, options, selectOne} from './dom.ts'
import {game} from './keyboard-renderer.ts'
import {effects, profile, type Profile} from './mk75-data.ts'
import {countChanges, diffProfiles, mergeEdits} from './profile-diff.ts'
import {MAX_RESTORE_POINTS, createHistory, createProfileStore, isValidProfile, type RestorePoint} from './storage.ts'

const MAX_IMPORT_BYTES = 256 * 1024
const SLOTS = [0, 1, 2]
const profiles = SLOTS.map(i => profile(i, game))
const points: RestorePoint[][] = SLOTS.map(() => [])
const histories = SLOTS.map(() => createHistory<Profile>(40))
const saved = structuredClone(profiles)
const store = createProfileStore()

/** The draft being edited. */
export let p = structuredClone(profiles[0])
let last = structuredClone(p) // The draft as of the last recorded change
let group: string | undefined // The gesture the last recorded change belongs to
let pi = 0
let manual = false
let dirty = false
let touched = false
// What the keyboard holds. There is one keyboard, so all three profiles compare with it.
let hardware: {profile: Profile; transport: string} | undefined

let refresh = () => {}
let stop = () => {}
let onChange = () => {}

const equal = (a: Profile, b: Profile) => JSON.stringify(a) === JSON.stringify(b)

let queue = Promise.resolve()
function persist(task: () => Promise<void>) {
  queue = queue.then(task).catch(() => {})
}
function persistProfiles() {
  const copy = structuredClone(profiles)
  const index = pi
  persist(() => store.saveProfiles(copy, index))
}

function commit() {
  profiles[pi] = structuredClone(p)
  dirty = false
  btn('save').disabled = true
  persistProfiles()
}
function keep() {
  if (manual) {
    dirty = true
    btn('save').disabled = false
  } else commit()
  onChange()
}

/**
 * Records the edits made to `p` since the last call as one undo step.
 * Calls that name the same gesture share a step until `endGesture`.
 */
export function change(gesture?: string) {
  touched = true
  if (!equal(last, p)) {
    if (!gesture || gesture !== group) histories[pi].push(last)
    group = gesture
    last = structuredClone(p)
  }
  keep()
}
export function endGesture() {
  group = undefined
}

function replaceDraft(next: Profile) {
  stop()
  endGesture()
  p = structuredClone(next)
}
function step(next?: Profile) {
  if (!next) return false
  touched = true
  replaceDraft(next)
  last = structuredClone(p)
  keep()
  refresh()
  return true
}
export const undo = () => step(histories[pi].undo(p))
export const redo = () => step(histories[pi].redo(p))
export const canUndo = () => histories[pi].canUndo()
export const canRedo = () => histories[pi].canRedo()

export const getBaseline = (): {profile: Profile; transport?: string} => hardware ?? {profile: saved[pi]}
export const getActiveProfileName = () => $('profile').value

function showPoints() {
  const list = points[pi]
  options($('points'), list.length ? list.map(point => point.label) : ['No restore points'])
  btn('restore').disabled = $('points').disabled = !list.length
}
function addPoint(reason = effects[p.light.mode]) {
  const list = points[pi]
  if (list.length && equal(list[0].data, p)) return
  list.unshift({label: `${new Date().toLocaleTimeString()} · ${reason}`, data: structuredClone(p)})
  list.length = Math.min(list.length, MAX_RESTORE_POINTS)
  showPoints()
  const index = pi
  const copy = structuredClone(list)
  persist(() => store.saveRestorePoints(index, copy))
}

/** Edits that made way for what the keyboard holds. */
export type SetAside = {readonly count: number; bringBack(): void}

/**
 * Loads what the keyboard holds. A draft that differs is kept as a restore point and as an undo step.
 * After a write, `written` is the draft it came from. Edits made while it ran then stay in the draft.
 */
export function loadHardwareProfile(next: Profile, transport: string, written?: Profile): SetAside | undefined {
  const base = getBaseline().profile
  const draft = structuredClone(p)
  hardware = {profile: structuredClone(next), transport}
  if (written) {
    const edited = !equal(written, p)
    // The draft already matches, so leave the page as it is. The user may be in the middle of something.
    if (edited || !countChanges(diffProfiles(next, p))) {
      if (!edited && dirty) commit()
      onChange()
      return
    }
  }
  if (!written && !equal(next, p)) addPoint('Before sync')
  replaceDraft(next)
  change()
  if (dirty) commit()
  refresh()
  const count = written ? 0 : countChanges(diffProfiles(base, draft))
  if (!count) return
  return {count, bringBack() {
    const merged = mergeEdits(base, draft, p)
    if (!isValidProfile(merged)) {
      flash('These edits do not fit on this keyboard. They are in Settings under Restore points.')
      return
    }
    replaceDraft(merged)
    change()
    refresh()
  }}
}

/** Takes over live lighting only. Unapplied edits to keys, colors and macros stay pending. */
export function loadHardwareLighting(block: Uint8Array, transport: string, palette?: Uint8Array) {
  const baseline = applyLightingBlock(block, getBaseline().profile, palette)
  replaceDraft(applyLightingBlock(block, p, palette))
  hardware = {profile: baseline, transport}
  change()
  refresh()
}

/** Resolves once stored profiles have loaded. */
export let ready = Promise.resolve()

export function setupProfiles(hooks: {refresh: () => void; stop: () => void; onChange: () => void}) {
  ;({refresh, stop, onChange} = hooks)

  $('profile').onchange = () => {
    if (dirty) {
      $('profile').selectedIndex = pi
      flash('Save the current profile before switching')
      return
    }
    touched = true
    pi = $('profile').selectedIndex
    replaceDraft(profiles[pi])
    last = structuredClone(p)
    persistProfiles()
    refresh()
    onChange()
  }
  btn('save').onclick = () => {
    commit()
    flash('Profile saved')
  }

  function load(next: Profile, notice: string) {
    addPoint()
    replaceDraft(next)
    refresh()
    change()
    $('notice').textContent = `${notice} The previous state was saved as a restore point.`
  }
  $('snapshot').onclick = () => {
    addPoint()
    $('notice').textContent = 'Restore point saved.'
  }
  btn('restore').onclick = () => load(points[pi][$('points').selectedIndex].data, 'Restored.')
  $('export').onclick = () => downloadJson(`MK75-${getActiveProfileName()}.json`, JSON.stringify(p, null, 2))
  $('import').onclick = () => $('file').click()
  $('file').onchange = async () => {
    const file = $('file').files?.[0]
    if (!file) return
    try {
      const data: unknown = file.size <= MAX_IMPORT_BYTES && JSON.parse(await file.text())
      if (!isValidProfile(data)) throw Error()
      load(data, 'Imported.')
    } catch {
      $('notice').textContent = 'Not a valid WebMK75 profile. Choose an exported JSON file under 256 KB.'
    }
    $('file').value = ''
  }

  $('settings').onclick = () => {
    stop()
    $('notice').textContent = ''
    $('profileTitle').textContent = `${getActiveProfileName()} profile`
    showPoints()
    openModal($('preferences'))
  }
  $('contribution').onclick = () => openModal($('contribute'))
  for (const b of all('.close')) b.onclick = () => closeModal(b.closest('dialog')!)

  function policy() {
    selectOne('policy', +manual)
    btn('save').hidden = !manual
    btn('save').disabled = !dirty
    $('policyInfo').textContent = manual
      ? 'Use Save to keep your changes before switching profiles.'
      : 'Changes are saved in this browser immediately.'
  }
  all('#policy button').forEach((b, i) => (b.onclick = () => {
    manual = !!i
    if (!manual) commit()
    policy()
  }))
  policy()

  ready = store.loadState().then(state => {
    if (touched) return
    for (const i of SLOTS) {
      const stored = state.profiles[i]
      if (stored) {
        profiles[i] = stored
        saved[i] = structuredClone(stored)
      }
      points[i] = state.restorePoints[i] ?? []
    }
    pi = Math.min(state.activeIndex, SLOTS.length - 1)
    $('profile').selectedIndex = pi
    p = structuredClone(profiles[pi])
    last = structuredClone(p)
    showPoints()
    refresh()
    onChange()
  }).catch(() => {}) // Storage falls back on its own and must never stop the editor
}
