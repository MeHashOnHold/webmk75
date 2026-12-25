import {KEY_NAMES, KEY_SLOTS, hidFromName} from '../key-actions.ts'
import {isPlainObject} from '../shared.ts'
import {createTableStore, type Backend, type StoreOptions} from '../table-store.ts'
import {bytes, lockKeys, type Macro, type Profile} from './mk75-data.ts'

export type RestorePoint = {label: string; data: Profile}
type StoredState = {
  profiles: (Profile | undefined)[] // By profile slot. A damaged profile leaves its slot empty.
  activeIndex: number
  restorePoints: RestorePoint[][]
}
type ProfileStore = {
  readonly backend: Backend
  loadState(): Promise<StoredState>
  saveProfiles(profiles: readonly Profile[], activeIndex: number): Promise<void>
  saveRestorePoints(profileIndex: number, points: readonly RestorePoint[]): Promise<void>
  clearAll(): Promise<void>
}

export const PROFILE_STORE_DB = 'webmk75-store'
export const PROFILE_STORE_VERSION = 1
export const PROFILES_OBJECT_STORE = 'profiles'
export const RESTORE_POINTS_OBJECT_STORE = 'restorePoints'
export const FALLBACK_STORAGE_KEY = 'webmk75-store:v1'
export const MAX_RESTORE_POINTS = 20
export const MAX_MACRO_STEPS = 2000 // 1000 key events, each followed by a delay
const META_KEY = 'meta'

const isInt = (value: unknown, max: number, min = 0) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max
const isColor = (value: unknown) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const isKeyMap = (value: unknown, check: (entry: unknown, key: string) => boolean) =>
  isPlainObject(value) && Object.entries(value).every(([key, entry]) => KEY_SLOTS.has(key) && check(entry, key))
const isStepKey = (value: unknown) => typeof value === 'string' && (hidFromName(value) !== undefined || value === KEY_NAMES.get('FN'))

function isMacro(macro: unknown) {
  if (!isPlainObject(macro)) return false
  const {name, loop, cycles, steps} = macro
  return typeof name === 'string' && !!name.trim() && name.length <= 30 &&
    [1, 2, 4].includes(loop as number) && isInt(cycles, 255, 1) &&
    Array.isArray(steps) && steps.length <= MAX_MACRO_STEPS && steps.every(step =>
      Array.isArray(step) && step.length === 2 && isInt(step[0], 2) &&
      (step[0] === 1 ? isInt(step[1], 0xfffff, 1) : isStepKey(step[1])))
}

/** Checks a profile from a file or from storage. */
export function isValidProfile(data: unknown): data is Profile {
  if (!isPlainObject(data) || !isPlainObject(data.light)) return false
  const {light, maps, macros} = data
  return isInt(light.mode, 19) && isInt(light.bright, 4) && isInt(light.speed, 4) && isColor(light.color) &&
    typeof light.colorful === 'boolean' && isInt(data.side, 4) && isInt(data.debounce, 4) && isInt(data.sleep, 10) &&
    isKeyMap(data.paint, isColor) &&
    Array.isArray(maps) && maps.length === 2 && maps.every((map, layer) => isKeyMap(map, (label, key) =>
      typeof label === 'string' && label.length <= 60 && key !== 'FN' && !(layer && lockKeys.includes(key)))) &&
    Array.isArray(macros) && isInt(macros.length, 100, 1) && macros.every(isMacro) &&
    new Set(macros.map(macro => macro.name)).size === macros.length && bytes(macros as Macro[]) <= 4096
}

export function isValidRestorePoint(data: unknown): data is RestorePoint {
  return isPlainObject(data) && typeof data.label === 'string' && !!data.label && data.label.length <= 120 &&
    isValidProfile(data.data)
}

const cleanPoints = (raw: unknown) => Array.isArray(raw) ? raw.filter(isValidRestorePoint).slice(0, MAX_RESTORE_POINTS) : []

export function createProfileStore(options: StoreOptions = {}): ProfileStore {
  const store = createTableStore(PROFILE_STORE_DB, PROFILE_STORE_VERSION,
    [PROFILES_OBJECT_STORE, RESTORE_POINTS_OBJECT_STORE], FALLBACK_STORAGE_KEY, options)
  return {
    get backend() {
      return store.backend
    },
    async loadState() {
      const state: StoredState = {profiles: [], activeIndex: 0, restorePoints: []}
      for (const [key, value] of await store.rows(PROFILES_OBJECT_STORE)) {
        if (key === META_KEY && isPlainObject(value) && isInt(value.activeIndex, 99)) state.activeIndex = Number(value.activeIndex)
        else if (isInt(key, 99) && isValidProfile(value)) state.profiles[Number(key)] = value
      }
      for (const [key, value] of await store.rows(RESTORE_POINTS_OBJECT_STORE)) {
        if (isInt(key, 99)) state.restorePoints[Number(key)] = cleanPoints(value)
      }
      return state
    },
    // An invalid profile is skipped, which keeps the last good copy of that slot.
    saveProfiles: (profiles, activeIndex) => store.update(PROFILES_OBJECT_STORE, [
      [META_KEY, {activeIndex}],
      ...profiles.flatMap((profile, i): [number, Profile][] => isValidProfile(profile) ? [[i, profile]] : []),
    ]),
    saveRestorePoints: (index, points) => store.update(RESTORE_POINTS_OBJECT_STORE, [[index, cleanPoints(points)]]),
    clearAll: () => store.clear(),
  }
}

type History<T> = {
  push(snapshot: T): void
  undo(current: T): T | undefined
  redo(current: T): T | undefined
  canUndo(): boolean
  canRedo(): boolean
}

/** Bounded undo and redo. Snapshots are cloned so later edits cannot reach them. */
export function createHistory<T>(limit = 40): History<T> {
  const past: T[] = []
  const future: T[] = []
  const add = (stack: T[], value: T) => {
    stack.push(structuredClone(value))
    if (stack.length > limit) stack.shift()
  }
  const move = (from: T[], to: T[], current: T) => {
    if (!from.length) return
    add(to, current)
    return from.pop()
  }
  return {
    push(snapshot) {
      future.length = 0
      add(past, snapshot)
    },
    undo: current => move(past, future, current),
    redo: current => move(future, past, current),
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
  }
}
