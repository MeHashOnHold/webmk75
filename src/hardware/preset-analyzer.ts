import type {MapperEntry} from '../continuous-mapper.ts'
import {LED_OPTIONS, LIGHTING} from '../protocol/constants.ts'
import {hexByte} from '../shared.ts'

type OffsetRegion =
  | 'debounce' | 'mode-selector' | 'start-gp' | 'sleep' | 'active-mirror' | 'fillcfg-default-pair'
  | 'low-daly-or-cache' | 'trailer' | 'unknown'
type LayoutModel = 'fillcfg-default' | 'low-daly-active-cache' | 'hybrid' | 'undetermined'
type SweepVerdict = 'ready-for-controlled-trial' | 'needs-more-presets' | 'blocked-unknown-drift'

type PresetResult = {
  readonly name: string
  readonly layout: LayoutModel
  readonly brightness: number[]
  readonly speed: number[]
  readonly effect: number[]
  readonly returned: boolean
  readonly drift: boolean
  readonly verified: boolean
}
export type SweepReport = {
  readonly verdict: SweepVerdict
  readonly layoutModel: LayoutModel
  readonly presets: readonly PresetResult[]
  readonly verifiedPresets: number
  readonly observations: number
  readonly ignored: number
  readonly safeOffsets: number[]
  readonly modeOffsets: number[]
  readonly brightnessOffsets: number[]
  readonly speedOffsets: number[]
  readonly trailerOffsets: number[]
  readonly unknownOffsets: number[]
  readonly blockers: string[]
}

export const MIN_VERIFIED_PRESETS = 3

// Every byte seen changing in the live 21-preset brightness and 11-preset full sweeps (2026-12-23/24), plus
// debounce, StartGp and sleep, whose place comes from the vendor driver. Lighting writes may change nothing else.
export const PROVEN_LIGHTING_OFFSETS: ReadonlySet<number> = new Set([
  0x03, 0x09, 0x0a, 0x0b, 0x12, 0x18, 0x38,
  ...Array.from({length: 10}, (_, i) => 0x3a + i), // Modes 0-4
  ...Array.from({length: 14}, (_, i) => 0x46 + i), // Modes 6-12
  ...Array.from({length: 6}, (_, i) => 0x56 + i), // Modes 14-16
  0x75,
])

const FIXED: Record<number, readonly [OffsetRegion, string]> = {
  0x03: ['debounce', 'Debounce stage'],
  0x09: ['mode-selector', 'Self-define flag'],
  0x0a: ['mode-selector', 'Active mode'],
  0x0b: ['start-gp', 'StartGp / direction'],
  0x12: ['mode-selector', 'Side light mode'],
  0x18: ['sleep', 'Sleep timeout'],
  0x22: ['active-mirror', 'Active mode mirror, brightness'],
  0x23: ['active-mirror', 'Active mode mirror, speed and color'],
  0x38: ['mode-selector', 'Off flag'],
  0x75: ['low-daly-or-cache', 'Self-define brightness'],
  0x7e: ['trailer', 'Trailer 5A'],
  0x7f: ['trailer', 'Trailer A5'],
}

export function classifyLightingOffset(offset: number): {region: OffsetRegion; label: string} {
  if (!Number.isInteger(offset) || offset < 0 || offset >= LIGHTING.size) throw RangeError(`Not a lighting offset: ${offset}`)
  if (FIXED[offset]) return {region: FIXED[offset][0], label: FIXED[offset][1]}
  if (offset >= 0x3a && offset <= 0x5f) {
    const mode = (offset - 0x3a) >> 1
    return {region: 'fillcfg-default-pair', label: `${LED_OPTIONS[mode].name}, ${offset & 1 ? 'speed and color' : 'brightness'}`}
  }
  if (offset >= 0x74 && offset <= 0x7d) return {region: 'low-daly-or-cache', label: 'Self-define settings bank'}
  return {region: 'unknown', label: 'Unknown'}
}

const byte = (n: number) => '0x' + hexByte(n)
const list = (offsets: readonly number[]) => offsets.map(byte).join(', ') || 'none'
const sorted = (offsets: Iterable<number>) => [...new Set(offsets)].sort((a, b) => a - b)
const cleanName = (name: string) => name.replace(/[\p{Cc}|`*_]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 64)

function layoutOf(offsets: Iterable<number>): LayoutModel {
  const regions = new Set(Array.from(offsets, offset => classifyLightingOffset(offset).region))
  const pairs = regions.has('fillcfg-default-pair')
  const cache = regions.has('low-daly-or-cache') || regions.has('active-mirror')
  return pairs && cache ? 'hybrid' : pairs ? 'fillcfg-default' : cache ? 'low-daly-active-cache' : 'undetermined'
}

/** Checks a mapper log for bytes that moved where none should, and counts presets whose settings changed and came back. */
export function analyzePresetSweep(entries: readonly MapperEntry[]): SweepReport {
  const safe = new Set<number>()
  const groups = new Map<string, {name: string; entries: MapperEntry[]}>()
  let observations = 0
  for (const entry of entries) {
    if (entry.status === 'skipped' || entry.status === 'abandoned' || entry.category === 'watch') continue
    observations++
    const name = cleanName(entry.presetLabel) || `Preset ${entry.presetIndex}`
    const key = name.toLowerCase()
    if (!groups.has(key)) groups.set(key, {name, entries: []})
    groups.get(key)!.entries.push(entry)
  }

  const all = {brightness: [] as number[], speed: [] as number[], color: [] as number[], preset: [] as number[]}
  const drift: number[] = []
  const presets = Array.from(groups.values(), ({name, entries}): PresetResult => {
    const seen = {brightness: [] as number[], speed: [] as number[], color: [] as number[], preset: [] as number[]}
    const proven = new Set<string>()
    let returned = true
    let hasDrift = false
    for (const {category, status, diffs} of entries) {
      if (category === 'watch') continue
      const offsets = diffs.map(diff => diff.offset)
      const bad = offsets.filter(offset => ['trailer', 'unknown'].includes(classifyLightingOffset(offset).region))
      const changed = diffs.filter(diff => diff.before !== diff.after).map(diff => diff.offset)
      seen[category].push(...changed)
      drift.push(...bad)
      if (bad.length) hasDrift = true
      if ((category === 'brightness' || category === 'speed') &&
        (status !== 'returned' || diffs.some(diff => diff.restored !== diff.before))) {
        returned = false
        continue
      }
      if (bad.length || !changed.length) continue
      proven.add(category)
      for (const offset of changed) {
        if (category !== 'preset' || classifyLightingOffset(offset).region === 'mode-selector') safe.add(offset)
      }
    }
    for (const category of ['brightness', 'speed', 'color', 'preset'] as const) all[category].push(...seen[category])
    return {
      name, returned, drift: hasDrift,
      layout: layoutOf([...seen.brightness, ...seen.speed]),
      brightness: sorted(seen.brightness), speed: sorted(seen.speed), effect: sorted(seen.preset),
      verified: returned && !hasDrift && ['brightness', 'speed', 'preset'].every(category => proven.has(category)),
    }
  })

  const isTrailer = (offset: number) => classifyLightingOffset(offset).region === 'trailer'
  const trailerOffsets = sorted(drift.filter(isTrailer))
  const unknownOffsets = sorted(drift.filter(offset => !isTrailer(offset)))
  const verifiedPresets = presets.filter(preset => preset.verified).length
  const layoutModel = layoutOf([...all.brightness, ...all.speed])
  const enough = verifiedPresets >= MIN_VERIFIED_PRESETS
  const blockers = [
    trailerOffsets.length && `The fixed trailer changed at ${list(trailerOffsets)}.`,
    unknownOffsets.length && `Unknown bytes changed at ${list(unknownOffsets)}.`,
    !enough && presets.some(preset => !preset.returned) && 'A brightness or speed step did not return to baseline.',
    !enough && `${verifiedPresets} of ${MIN_VERIFIED_PRESETS} presets verified. Each needs brightness, speed and an effect switch.`,
    layoutModel === 'undetermined' && 'No brightness or speed byte has been seen yet.',
  ].filter(blocker => typeof blocker === 'string')
  return {
    verdict: drift.length ? 'blocked-unknown-drift' : enough && layoutModel !== 'undetermined' ? 'ready-for-controlled-trial' : 'needs-more-presets',
    layoutModel, presets, verifiedPresets, observations, ignored: entries.length - observations,
    safeOffsets: sorted(safe),
    modeOffsets: sorted(all.preset.filter(offset => classifyLightingOffset(offset).region === 'mode-selector')),
    brightnessOffsets: sorted(all.brightness), speedOffsets: sorted(all.speed),
    trailerOffsets, unknownOffsets, blockers,
  }
}

export function formatSweepReport(report: SweepReport): string {
  const table = (columns: string[], rows: string[][]) =>
    [columns, columns.map(() => '---'), ...rows].map(cells => `| ${cells.join(' | ')} |`)
  return [
    '### MK75 lighting sweep',
    '',
    `- Verdict: \`${report.verdict}\``,
    `- Layout: \`${report.layoutModel}\``,
    `- Presets verified: ${report.verifiedPresets} of ${report.presets.length} seen, ${MIN_VERIFIED_PRESETS} needed`,
    `- Observations: ${report.observations}, ${report.ignored} skipped`,
    `- Mode bytes: ${list(report.modeOffsets)}`,
    `- Trailer changes: ${list(report.trailerOffsets)}`,
    `- Unknown changes: ${list(report.unknownOffsets)}`,
    ...report.blockers.map(blocker => `- Blocker: ${blocker}`),
    ...(report.presets.length ? ['', ...table(['Preset', 'Layout', 'Brightness', 'Speed', 'Effect', 'Status'],
      report.presets.map(preset => [preset.name, preset.layout, list(preset.brightness), list(preset.speed), list(preset.effect),
        preset.drift ? 'blocked' : preset.verified ? 'verified' : preset.returned ? 'incomplete' : 'not restored']))] : []),
    ...(report.safeOffsets.length ? ['', ...table(['Verified offset', 'Meaning'],
      report.safeOffsets.map(offset => [byte(offset), classifyLightingOffset(offset).label]))] : []),
  ].join('\n')
}
