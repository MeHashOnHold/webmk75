import {adjustments, byte, type Adjustment, type Comparison} from './comparison.ts'

export function isBrightness(setting: Adjustment) {
  return setting === 'dimmer' || setting === 'brighter'
}

export function cleanLabel(text: string) {
  return text.replace(/[|\s]+/g, ' ').trim().slice(0, 48)
}

export interface Trial {
  label: string
  setting: 'dimmer' | 'brighter'
  outcome: 'Returned' | 'Mismatch' | 'Unchanged'
  rows: Comparison['rows']
}

// Store differences only. One capture can yield an unsuccessful return
// followed by a successful retry. Keep both observations visible.
export function observation(comparison: Comparison, label: string): Trial | undefined {
  const setting = comparison.setting
  const name = cleanLabel(label)
  if (!name || !isBrightness(setting)) return
  if (!comparison.noChange && !comparison.checkedRestore) return
  const outcome = comparison.noChange ? 'Unchanged' :
    comparison.phase === 'done' ? 'Returned' : 'Mismatch'
  return {label: name, setting, outcome, rows: comparison.rows}
}

export function describe(trial: Trial) {
  const differences = trial.rows.map(({offset, before, after, restored}) =>
    byte(offset) + '  ' + byte(before) + ' → ' + byte(after) + ' → ' +
    (restored === undefined ? '—' : byte(restored)))
  return [trial.label, adjustments[trial.setting][0], trial.outcome, differences.join(', ') || 'No byte changed']
}

export function summarize(trials: Trial[]) {
  const byPreset = new Map<string, {directions: Set<Trial['setting']>, offset: number}>()
  const offsets = new Set<number>()
  let inconsistent = false
  let excluded = 0
  for (const {label, setting, outcome, rows} of trials) {
    const row = rows[0]
    const step = setting === 'dimmer' ? -1 : 1
    if (outcome !== 'Returned' || rows.length !== 1 || row.after - row.before !== step) {
      excluded++
      continue
    }
    const key = label.toLowerCase()
    const preset = byPreset.get(key)
    if (preset) {
      if (preset.offset !== row.offset) inconsistent = true
      preset.directions.add(setting)
    } else {
      byPreset.set(key, {directions: new Set([setting]), offset: row.offset})
    }
    offsets.add(row.offset)
  }
  const paired = [...byPreset.values()].filter(preset => preset.directions.size === 2).length
  const summary = [paired + ' preset' + (paired === 1 ? '' : 's') + ' tested in both directions.']
  if (offsets.size > 0) summary.push('Single-step offsets observed at ' + [...offsets].map(byte).join(', ') + '.')
  if (inconsistent) summary.push('Different offsets appeared under the same preset label. Check the individual trials.')
  else if (offsets.size > 1) summary.push('Offsets differed between preset labels.')
  if (excluded) summary.push(excluded + ' inconclusive result' + (excluded === 1 ? '' : 's') + ' excluded from these counts.')
  return summary.join(' ')
}

export function trialReport(trials: Trial[]) {
  return [
    'MK75 · 2.4 GHz · Brightness observations (user labels)',
    summarize(trials),
    'Preset | Test | Return check | Offset (zero-based)  Baseline → Changed → Return',
    ...trials.map(t => describe(t).join(' | '))
  ].join('\n')
}
