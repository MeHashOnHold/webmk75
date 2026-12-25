import {GAME_BYTES, LED_OPTIONS, LIGHTING, MATRIX, RGB_TABLE} from '../protocol/index.ts'
import {type BlockKey} from '../hardware/blocks.ts'
import {FN_LABELS, KEY_NAMES, MACRO_PREFIX} from '../key-actions.ts'
import {OFF, SLEEP_LABELS, bytes, effects, type Profile} from './mk75-data.ts'

export type Change = {block: BlockKey; label: string; from: string; to: string; layer?: 'Base' | 'FN1'}
export type DiffSection = {title: string; changes: Change[]}
export type BlockSizes = Partial<Record<BlockKey, number>>

const SIDE_MODES = ['Off', 'Wave', 'Cycle', 'Solid', 'Pulse']
const onOff = (value: boolean) => (value ? 'On' : 'Off')

/** What differs between two profiles, as text. Skips settings the draft's effect does not use. */
export function diffProfiles(baseline: Profile, draft: Profile): DiffSection[] {
  const sections: DiffSection[] = []
  function section(title: string, collect: (add: (block: BlockKey, label: string, from: string, to: string, layer?: Change['layer']) => void) => void) {
    const changes: Change[] = []
    collect((block, label, from, to, layer) => {
      if (from !== to) changes.push({block, label, from, to, layer})
    })
    if (changes.length) sections.push({title, changes})
  }
  const keysOf = (a: object, b: object) => new Set([...Object.keys(a), ...Object.keys(b)])

  section('Lighting', add => {
    const [a, b] = [baseline.light, draft.light]
    const {hasSpeed, hasColorful} = LED_OPTIONS[b.mode]
    add('lighting', 'Effect', effects[a.mode], effects[b.mode])
    if (b.mode !== OFF) add('lighting', 'Brightness', `${a.bright} / 4`, `${b.bright} / 4`)
    if (hasSpeed) add('lighting', 'Speed', `${a.speed} / 4`, `${b.speed} / 4`)
    if (hasColorful) add('lighting', 'Colorful', onOff(a.colorful), onOff(b.colorful))
    if (hasColorful && !b.colorful) add('palette', 'Effect color', a.color.toUpperCase(), b.color.toUpperCase())
    add('lighting', 'Side light', SIDE_MODES[baseline.side], SIDE_MODES[draft.side])
  })
  section('Keymap', add => {
    for (const layer of [0, 1]) {
      const [a, b] = [baseline.maps[layer], draft.maps[layer]]
      for (const key of keysOf(a, b)) {
        const name = KEY_NAMES.get(key) ?? key
        const factory = layer ? FN_LABELS[key] ?? 'None' : name
        add(layer ? 'fn1Matrix' : 'baseMatrix', name, a[key] ?? factory, b[key] ?? factory, layer ? 'FN1' : 'Base')
      }
    }
  })
  section('Per-key RGB', add => {
    const color = (value?: string) => value?.toUpperCase() ?? 'Off'
    for (const key of keysOf(baseline.paint, draft.paint)) {
      add('gameLeds', KEY_NAMES.get(key) ?? key, color(baseline.paint[key]), color(draft.paint[key]))
    }
  })
  section('Macros', add => {
    const [a, b] = [baseline, draft].map(({macros}) => new Map(macros.map(macro => [macro.name, JSON.stringify([macro.loop, macro.cycles, macro.steps])])))
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(name) !== b.get(name)) add('macroBuffer', name, a.has(name) ? 'Saved' : 'None', b.has(name) ? 'Edited' : 'Deleted')
    }
  })
  section('Performance', add => {
    add('lighting', 'Debounce', `${baseline.debounce + 1} Stage`, `${draft.debounce + 1} Stage`)
    add('lighting', 'Wireless sleep', SLEEP_LABELS[baseline.sleep], SLEEP_LABELS[draft.sleep])
  })
  return sections
}

/** Repeats on `onto` every edit that turned `base` into `draft`, and leaves everything else as it is. */
export function mergeEdits(base: Profile, draft: Profile, onto: Profile): Profile {
  const table = (value: object) => new Map<string, unknown>(Object.entries(value))
  function take(from: Map<string, unknown>, to: Map<string, unknown>, into: Map<string, unknown>) {
    for (const key of new Set([...from.keys(), ...to.keys()])) {
      if (JSON.stringify(from.get(key)) === JSON.stringify(to.get(key))) continue
      if (to.has(key)) into.set(key, to.get(key))
      else into.delete(key)
    }
    return into
  }
  const merge = <T extends object>(a: T, b: T, c: T) => Object.fromEntries(take(table(a), table(b), table(c))) as T
  const settings = ({side, debounce, sleep}: Profile) => ({side, debounce, sleep})
  const named = ({macros}: Profile) => new Map<string, unknown>(macros.map(macro => [macro.name, macro]))

  const maps = onto.maps.map((map, layer) => merge(base.maps[layer], draft.maps[layer], map))
  const macros = take(named(base), named(draft), named(onto))
  // A key can only play a macro that exists.
  for (const map of maps) {
    for (const [key, label] of Object.entries(map)) {
      if (!label.startsWith(MACRO_PREFIX)) continue
      const name = label.slice(MACRO_PREFIX.length)
      if (macros.has(name)) continue
      const macro = named(draft).get(name)
      if (macro) macros.set(name, macro)
      else delete map[key]
    }
  }
  return structuredClone({
    ...onto, ...merge(settings(base), settings(draft), settings(onto)),
    light: merge(base.light, draft.light, onto.light), paint: merge(base.paint, draft.paint, onto.paint),
    maps, macros: [...macros.values()] as Profile['macros'],
  })
}

export const countChanges = (sections: DiffSection[]) => sections.reduce((sum, {changes}) => sum + changes.length, 0)

/** The blocks these changes would touch. Used without a keyboard, when there is nothing to encode against. */
export function estimateSizes(sections: DiffSection[], draft: Profile): BlockSizes {
  const full: Record<BlockKey, number> = {
    lighting: LIGHTING.size, palette: RGB_TABLE.size, baseMatrix: MATRIX.size, fn1Matrix: MATRIX.size,
    gameLeds: GAME_BYTES, macroBuffer: bytes(draft.macros),
  }
  return Object.fromEntries(sections.flatMap(({changes}) => changes.map(({block}) => [block, full[block]])))
}
