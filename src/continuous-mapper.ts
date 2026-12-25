import {byte} from './comparison.ts'
import {cleanLabel} from './brightness-trials.ts'
import type {Reading} from './receiver.ts'
import {equalBytes} from './shared.ts'

export type ChainMode = 'brightness-sweep' | 'full-sweep' | 'effect-cycle' | 'free-watch'
type StepKind =
  | 'baseline'
  | 'brightness-down'
  | 'brightness-up'
  | 'speed-down'
  | 'speed-up'
  | 'color-next'
  | 'return'
  | 'next-preset'
  | 'watch'

interface ByteDiff {
  offset: number
  before: number
  after: number
  restored?: number
}

export interface MapperEntry {
  id: number
  presetIndex: number
  presetLabel: string
  targetPresetIndex?: number
  category: 'brightness' | 'speed' | 'color' | 'preset' | 'watch'
  action: string
  shortcut: string
  status: 'changed' | 'returned' | 'accepted' | 'skipped' | 'cycle' | 'abandoned'
  diffs: ByteDiff[]
  note?: string
}

interface FeedResult {
  kind: 'baseline' | 'unchanged' | 'changed' | 'returned' | 'drift' | 'preset' | 'cycle'
  entry?: MapperEntry
  driftRows?: ByteDiff[]
  matchedPreset?: number
  matchedLabel?: string
}

interface StepPrompt {
  step: StepKind
  title: string
  shortcut: string
  hint: string
  canSkip: boolean
  canAccept: boolean
}

export const chainModes: Record<ChainMode, {label: string, summary: string}> = {
  'brightness-sweep': {
    label: 'Brightness across presets',
    summary: 'For each preset: dim (Fn + ↓), restore (Fn + ↑), then next preset (Fn + \\).',
  },
  'full-sweep': {
    label: 'Full preset sweep',
    summary: 'For each preset: brightness, speed, color, then next preset (Fn + \\).',
  },
  'effect-cycle': {
    label: 'Effect cycle only',
    summary: 'Press Fn + \\ repeatedly to map preset switch bytes and detect the loop.',
  },
  'free-watch': {
    label: 'Free watch (live diffs)',
    summary: 'Press any lighting shortcut in any order; every stable change is logged.',
  },
}

const stepMeta: Record<Exclude<StepKind, 'baseline' | 'return' | 'watch'>, {
  category: MapperEntry['category']
  action: string
  shortcut: string
  undoShortcut: string
  hint: string
}> = {
  'brightness-down': {
    category: 'brightness',
    action: 'Brightness −1',
    shortcut: 'Fn + ↓',
    undoShortcut: 'Fn + ↑',
    hint: 'Press Fn + ↓ once. Skip if already at minimum to test +1 instead.',
  },
  'brightness-up': {
    category: 'brightness',
    action: 'Brightness +1',
    shortcut: 'Fn + ↑',
    undoShortcut: 'Fn + ↓',
    hint: 'Press Fn + ↑ once. Skip if brightness cannot be changed on this preset.',
  },
  'speed-down': {
    category: 'speed',
    action: 'Speed −1',
    shortcut: 'Fn + ←',
    undoShortcut: 'Fn + →',
    hint: 'Press Fn + ← once. Skip if at minimum to test +1 instead.',
  },
  'speed-up': {
    category: 'speed',
    action: 'Speed +1',
    shortcut: 'Fn + →',
    undoShortcut: 'Fn + ←',
    hint: 'Press Fn + → once. Skip if this preset has no speed setting.',
  },
  'color-next': {
    category: 'color',
    action: 'Color next',
    shortcut: 'Fn + Tab',
    undoShortcut: 'Fn + Tab',
    hint: 'Press Fn + Tab once to capture a color change, or Skip if not supported.',
  },
  'next-preset': {
    category: 'preset',
    action: 'Next preset',
    shortcut: 'Fn + \\',
    undoShortcut: 'Fn + \\',
    hint: 'Press Fn + \\ once to advance to the next lighting effect.',
  },
}

function diffBlocks(before: Uint8Array, after: Uint8Array): ByteDiff[] {
  const rows: ByteDiff[] = []
  for (let offset = 0; offset < before.length; offset++) {
    if (before[offset] !== after[offset]) {
      rows.push({offset, before: before[offset], after: after[offset]})
    }
  }
  return rows
}

export function formatDiffs(diffs: ByteDiff[], maxItems = 12) {
  if (!diffs.length) return 'No byte changed'
  const shown = diffs.slice(0, maxItems).map(d =>
    byte(d.offset) + ' ' + byte(d.before) + '→' + byte(d.after) +
    (d.restored !== undefined ? '→' + byte(d.restored) : '')
  )
  if (diffs.length > maxItems) shown.push('+' + (diffs.length - maxItems) + ' more')
  return shown.join(', ')
}

export class ContinuousMapper {
  readonly mode: ChainMode
  private tag?: Uint8Array
  private identityLength?: number
  private initialBaseline?: Uint8Array
  private presetBaselines: {index: number, label: string, lighting: Uint8Array, exitLighting?: Uint8Array}[] = []
  private currentPresetIndex = 1
  private currentRef?: Uint8Array
  private lastSample?: Uint8Array
  private step: StepKind = 'baseline'
  private pendingEntry?: MapperEntry
  private pendingStep?: 'brightness-down' | 'brightness-up' | 'speed-down' | 'speed-up'
  private drift: ByteDiff[] = []
  private log: MapperEntry[] = []
  private nextId = 1
  private cyclePreset?: number
  private watchTag = ''

  constructor(mode: ChainMode, initialPresetLabel = '') {
    this.mode = mode
    const cleaned = cleanLabel(initialPresetLabel)
    if (cleaned && mode !== 'free-watch') {
      this.presetBaselines.push({index: 1, label: cleaned, lighting: new Uint8Array(0)})
    }
  }

  get entries(): readonly MapperEntry[] { return this.log }
  get currentStep(): StepKind { return this.step }
  get presetIndex(): number { return this.currentPresetIndex }
  get cycleDetected(): number | undefined { return this.cyclePreset }
  get driftRows(): readonly ByteDiff[] { return this.drift }
  get started(): boolean { return !!this.initialBaseline }

  get presetLabel(): string {
    const found = this.presetBaselines.find(p => p.index === this.currentPresetIndex)
    return found?.label || ('Preset ' + this.currentPresetIndex)
  }

  get matchesInitial(): boolean {
    return !!this.initialBaseline && !!this.lastSample && equalBytes(this.initialBaseline, this.lastSample)
  }

  get diffFromInitialCount(): number {
    if (!this.initialBaseline || !this.lastSample) return 0
    return diffBlocks(this.initialBaseline, this.lastSample).length
  }

  get presets(): readonly {index: number, label: string}[] {
    return this.presetBaselines
      .filter(p => p.lighting.length === 128)
      .map(({index, label}) => ({index, label}))
  }

  setWatchTag(text: string) {
    this.watchTag = cleanLabel(text)
  }

  renamePreset(index: number, name: string) {
    const cleaned = cleanLabel(name)
    const label = cleaned || ('Preset ' + index)
    const existing = this.presetBaselines.find(p => p.index === index)
    if (existing) existing.label = label
    else if (index === this.currentPresetIndex) {
      this.presetBaselines.push({index, label, lighting: new Uint8Array(0)})
    }
    for (const entry of this.log) {
      if (entry.presetIndex === index) entry.presetLabel = label
      if (entry.category === 'preset' && entry.targetPresetIndex === index) {
        entry.action = 'Next preset → ' + label
      }
    }
  }

  private firstStepForPreset(): StepKind {
    switch (this.mode) {
      case 'brightness-sweep':
      case 'full-sweep':
        return 'brightness-down'
      case 'effect-cycle':
        return 'next-preset'
      case 'free-watch':
        return 'watch'
    }
  }

  private nextAfterChange(completed: 'brightness-down' | 'brightness-up' | 'speed-down' | 'speed-up' | 'color-next'): StepKind {
    if (this.mode === 'brightness-sweep') return 'next-preset'
    if (this.mode === 'full-sweep') {
      if (completed === 'brightness-down' || completed === 'brightness-up') return 'speed-down'
      if (completed === 'speed-down' || completed === 'speed-up') return 'color-next'
      return 'next-preset'
    }
    return 'next-preset'
  }

  prompt(): StepPrompt {
    if (this.step === 'baseline') {
      return {
        step: 'baseline',
        title: 'Capturing baseline',
        shortcut: 'Hands off',
        hint: 'Leave the lighting untouched while WebMK75 captures the starting 128-byte baseline.',
        canSkip: false,
        canAccept: false,
      }
    }
    if (this.step === 'watch') {
      return {
        step: 'watch',
        title: 'Watching live changes',
        shortcut: 'Any Fn shortcut',
        hint: 'Press any lighting shortcut on the MK75. Every stable change is logged automatically.',
        canSkip: false,
        canAccept: false,
      }
    }
    if (this.step === 'return' && this.pendingStep) {
      const meta = stepMeta[this.pendingStep]
      const driftCount = this.drift.length
      return {
        step: 'return',
        title: 'Restore ' + meta.action.toLowerCase(),
        shortcut: meta.undoShortcut,
        hint: driftCount
          ? driftCount + (driftCount === 1 ? ' byte still differs' : ' bytes still differ') +
            ' from baseline. Adjust back, or click Accept to continue from the current state.'
          : 'Press ' + meta.undoShortcut + ' once to return to baseline. Advances automatically when all 128 bytes match.',
        canSkip: false,
        canAccept: true,
      }
    }
    const meta = stepMeta[this.step as Exclude<StepKind, 'baseline' | 'return' | 'watch'>]
    return {
      step: this.step,
      title: meta.action,
      shortcut: meta.shortcut,
      hint: meta.hint,
      canSkip: this.step !== 'next-preset',
      canAccept: false,
    }
  }

  private addEntry(entry: Omit<MapperEntry, 'id'>): MapperEntry {
    const full: MapperEntry = {id: this.nextId++, ...entry}
    this.log.push(full)
    return full
  }

  private setPresetBaseline(index: number, lighting: Uint8Array) {
    const copy = lighting.slice()
    const existing = this.presetBaselines.find(p => p.index === index)
    if (existing) {
      existing.lighting = copy
    } else {
      this.presetBaselines.push({index, label: 'Preset ' + index, lighting: copy})
    }
  }

  private findMatchingPreset(lighting: Uint8Array): {index: number, label: string, viaExit: boolean} | undefined {
    for (const preset of this.presetBaselines) {
      if (preset.lighting.length === 128 && equalBytes(preset.lighting, lighting)) {
        return {index: preset.index, label: preset.label, viaExit: false}
      }
      if (preset.exitLighting && equalBytes(preset.exitLighting, lighting)) {
        return {index: preset.index, label: preset.label, viaExit: true}
      }
    }
    return undefined
  }

  feed(reading: Reading): FeedResult {
    if (reading.lighting.length !== 128) throw Error('Expected 128 lighting bytes.')
    if (!this.tag) {
      this.tag = reading.tag.slice()
      this.identityLength = reading.identityLength
    } else if (reading.identityLength !== this.identityLength || !equalBytes(reading.tag, this.tag)) {
      throw Error('The paired keyboard identity changed mid-session. Start a new session.')
    }

    const block = reading.lighting.slice()
    const prevSample = this.lastSample
    this.lastSample = block

    if (this.step === 'baseline') {
      this.initialBaseline = block.slice()
      this.currentRef = block.slice()
      this.setPresetBaseline(1, block)
      this.step = this.firstStepForPreset()
      return {kind: 'baseline'}
    }

    const ref = this.currentRef!

    if (this.step === 'watch') {
      if (equalBytes(ref, block)) return {kind: 'unchanged'}
      const diffs = diffBlocks(ref, block)
      this.currentRef = block.slice()
      const backToStart = this.matchesInitial
      const entry = this.addEntry({
        presetIndex: this.currentPresetIndex,
        presetLabel: this.watchTag || this.presetLabel,
        category: 'watch',
        action: this.watchTag ? this.watchTag : 'Change',
        shortcut: 'Manual',
        status: backToStart ? 'returned' : 'changed',
        diffs,
        note: backToStart ? 'Matches initial baseline (all 128 B)' : undefined,
      })
      return {kind: backToStart ? 'returned' : 'changed', entry}
    }

    if (this.step === 'return' && this.pendingEntry && this.pendingStep) {
      if (equalBytes(ref, block)) {
        for (const d of this.pendingEntry.diffs) d.restored = block[d.offset]
        this.pendingEntry.status = 'returned'
        const done = this.pendingEntry
        const completedStep = this.pendingStep
        this.pendingEntry = undefined
        this.pendingStep = undefined
        this.drift = []
        this.step = this.nextAfterChange(completedStep)
        return {kind: 'returned', entry: done}
      }
      const changedState = new Uint8Array(ref)
      for (const d of this.pendingEntry.diffs) changedState[d.offset] = d.after
      if (equalBytes(changedState, block)) {
        this.drift = []
        return {kind: 'unchanged'}
      }
      if (prevSample && equalBytes(prevSample, block)) {
        return {kind: 'unchanged'}
      }
      this.drift = diffBlocks(ref, block)
      return {kind: 'drift', driftRows: this.drift}
    }

    if (equalBytes(ref, block)) return {kind: 'unchanged'}

    const diffs = diffBlocks(ref, block)

    if (this.step === 'next-preset') {
      const currentPreset = this.presetBaselines.find(p => p.index === this.currentPresetIndex)
      if (currentPreset && !equalBytes(currentPreset.lighting, ref)) {
        currentPreset.exitLighting = ref.slice()
      }
      const matched = this.findMatchingPreset(block)
      const previousLabel = this.presetLabel
      if (matched) {
        this.cyclePreset = matched.index
        const entry = this.addEntry({
          presetIndex: this.currentPresetIndex,
          presetLabel: previousLabel,
          category: 'preset',
          action: 'Next preset',
          shortcut: stepMeta['next-preset'].shortcut,
          status: 'cycle',
          diffs,
          note: 'Matched ' + matched.label + (matched.viaExit ? ' exit state' : ' baseline') + ' (all 128 B)',
        })
        this.currentPresetIndex = matched.index
        this.currentRef = block.slice()
        this.step = this.firstStepForPreset()
        return {kind: 'cycle', entry, matchedPreset: matched.index, matchedLabel: matched.label}
      }
      const nextIndex = this.currentPresetIndex + 1
      const entry = this.addEntry({
        presetIndex: this.currentPresetIndex,
        presetLabel: previousLabel,
        targetPresetIndex: nextIndex,
        category: 'preset',
        action: 'Next preset → Preset ' + nextIndex,
        shortcut: stepMeta['next-preset'].shortcut,
        status: 'changed',
        diffs,
      })
      this.currentPresetIndex = nextIndex
      this.currentRef = block.slice()
      this.setPresetBaseline(nextIndex, block)
      this.step = this.firstStepForPreset()
      return {kind: 'preset', entry}
    }

    if (this.step === 'color-next') {
      const meta = stepMeta['color-next']
      const entry = this.addEntry({
        presetIndex: this.currentPresetIndex,
        presetLabel: this.presetLabel,
        category: meta.category,
        action: meta.action,
        shortcut: meta.shortcut,
        status: 'changed',
        diffs,
      })
      // Advance reference to the new color so next-preset diffs only the preset switch.
      this.currentRef = block.slice()
      this.step = this.nextAfterChange('color-next')
      return {kind: 'changed', entry}
    }

    // Brightness or speed change step -> require return verification next
    const active = this.step as 'brightness-down' | 'brightness-up' | 'speed-down' | 'speed-up'
    const meta = stepMeta[active]
    const entry = this.addEntry({
      presetIndex: this.currentPresetIndex,
      presetLabel: this.presetLabel,
      category: meta.category,
      action: meta.action,
      shortcut: meta.shortcut,
      status: 'changed',
      diffs,
    })
    this.pendingEntry = entry
    this.pendingStep = active
    this.drift = []
    this.step = 'return'
    return {kind: 'changed', entry}
  }

  skip(): MapperEntry | undefined {
    if (this.step === 'baseline' || this.step === 'watch' || this.step === 'next-preset' || this.step === 'return') {
      return undefined
    }
    const skippedStep = this.step
    const meta = stepMeta[skippedStep]
    const entry = this.addEntry({
      presetIndex: this.currentPresetIndex,
      presetLabel: this.presetLabel,
      category: meta.category,
      action: meta.action,
      shortcut: meta.shortcut,
      status: 'skipped',
      diffs: [],
    })
    if (skippedStep === 'brightness-down') {
      this.step = 'brightness-up'
    } else if (skippedStep === 'speed-down') {
      this.step = 'speed-up'
    } else {
      this.step = this.nextAfterChange(skippedStep)
    }
    return entry
  }

  acceptReturn(): MapperEntry | undefined {
    if (this.step !== 'return' || !this.pendingEntry || !this.pendingStep) return undefined
    const current = this.lastSample ?? this.currentRef!
    const remaining = diffBlocks(this.currentRef!, current)
    for (const d of this.pendingEntry.diffs) d.restored = current[d.offset]
    this.pendingEntry.status = remaining.length ? 'accepted' : 'returned'
    if (remaining.length) {
      this.pendingEntry.note = remaining.length + (remaining.length === 1 ? ' byte differed' : ' bytes differed') +
        ' on accept (' + remaining.slice(0, 4).map(r => byte(r.offset)).join(', ') + ')'
    }
    const entry = this.pendingEntry
    const completedStep = this.pendingStep
    this.currentRef = current.slice()
    this.pendingEntry = undefined
    this.pendingStep = undefined
    this.drift = []
    this.step = this.nextAfterChange(completedStep)
    return entry
  }

  rebaseline() {
    if (!this.lastSample) return
    if (this.pendingEntry) {
      this.pendingEntry.status = 'abandoned'
      this.pendingEntry.note = 'Reset via Re-baseline before return'
    }
    this.currentRef = this.lastSample.slice()
    this.pendingEntry = undefined
    this.pendingStep = undefined
    this.drift = []
    this.setPresetBaseline(this.currentPresetIndex, this.lastSample)
    this.step = this.firstStepForPreset()
  }

  offsetOverview() {
    const byCategory = {
      brightness: new Map<number, Set<string>>(),
      speed: new Map<number, Set<string>>(),
      color: new Map<number, Set<string>>(),
      preset: new Map<number, Set<string>>(),
    }
    for (const entry of this.log) {
      if (entry.status === 'skipped' || entry.status === 'abandoned' || entry.category === 'watch') continue
      if ((entry.category === 'brightness' || entry.category === 'speed') &&
        entry.status !== 'returned' && entry.status !== 'accepted') continue
      const map = byCategory[entry.category]
      for (const diff of entry.diffs) {
        const set = map.get(diff.offset) ?? new Set<string>()
        set.add(entry.presetLabel)
        map.set(diff.offset, set)
      }
    }
    return byCategory
  }

  summarize(): string {
    const overview = this.offsetOverview()
    const parts: string[] = []
    const presetCount = this.presets.length
    parts.push(presetCount + (presetCount === 1 ? ' preset baseline' : ' preset baselines') + ' captured.')
    if (this.cyclePreset !== undefined) {
      const target = this.presetBaselines.find(p => p.index === this.cyclePreset)?.label ?? ('Preset ' + this.cyclePreset)
      parts.push('Cycle detected back to ' + target + '.')
    }
    const formatCat = (name: string, map: Map<number, Set<string>>) => {
      if (!map.size) return
      const list = [...map.keys()].sort((a, b) => a - b).map(byte).join(', ')
      parts.push(name + ' offsets: ' + list + (map.size > 1 ? ' (varied)' : ' (single offset)') + '.')
    }
    formatCat('Brightness', overview.brightness)
    formatCat('Speed', overview.speed)
    formatCat('Color', overview.color)
    formatCat('Preset switch', overview.preset)
    if (this.started) {
      parts.push(this.matchesInitial
        ? 'Current block matches initial baseline (128/128 B).'
        : this.diffFromInitialCount + ' byte' + (this.diffFromInitialCount === 1 ? '' : 's') +
          ' differ from initial baseline.')
    }
    return parts.join(' ')
  }

  report(): string {
    const lines = [
      'MK75 · 2.4 GHz · Continuous mapping (' + chainModes[this.mode].label + ')',
      this.summarize(),
      '# | Preset | Action | Status | Offsets (zero-based)',
      ...this.log.map(e => [
        String(e.id),
        e.presetLabel,
        e.action + ' (' + e.shortcut + ')',
        e.status + (e.note ? ' — ' + e.note : ''),
        formatDiffs(e.diffs, 16),
      ].join(' | ')),
    ]
    return lines.join('\n')
  }
}
