import type {Reading} from './receiver.ts'
import {equalBytes, hexByte} from './shared.ts'

export const adjustments = {
  dimmer: ['Brightness −1', 'Fn + ↓', 'Fn + ↑'],
  brighter: ['Brightness +1', 'Fn + ↑', 'Fn + ↓'],
  slower: ['Speed −1', 'Fn + ←', 'Fn + →'],
  faster: ['Speed +1', 'Fn + →', 'Fn + ←'],
  color: ['Next color', 'Fn + Tab', 'Fn + Tab'],
  effect: ['Next effect', 'Fn + \\', 'Fn + \\'],
} as const
export type Adjustment = keyof typeof adjustments
type Phase = 'baseline' | 'change' | 'restore' | 'done'

export const byte = (n: number) => '0x' + hexByte(n)

export class Comparison {
  private baseline?: Reading
  private change?: Uint8Array
  private restore?: Uint8Array
  private adjustment: Adjustment = 'dimmer'
  private unchanged = false

  get phase(): Phase {
    if (!this.baseline) return 'baseline'
    if (!this.change) return 'change'
    if (!this.restore || !equalBytes(this.baseline.lighting, this.restore)) return 'restore'
    return 'done'
  }

  get setting() { return this.adjustment }
  get noChange() { return this.unchanged }
  get checkedRestore() { return !!this.restore }

  capture(reading: Reading, adjustment: Adjustment) {
    if (reading.lighting.length !== 128) throw Error('Expected 128 lighting bytes.')
    if (this.phase === 'done') throw Error('Start a new comparison first.')
    if (!this.baseline) {
      this.adjustment = adjustment
      this.baseline = {...reading, tag: reading.tag.slice(), lighting: reading.lighting.slice()}
      return
    }
    if (adjustment !== this.adjustment || reading.identityLength !== this.baseline.identityLength ||
      !equalBytes(reading.tag, this.baseline.tag)) {
      throw Error('The device or test changed. Start a new comparison.')
    }
    if (!this.change) {
      this.unchanged = equalBytes(this.baseline.lighting, reading.lighting)
      if (!this.unchanged) this.change = reading.lighting.slice()
      return
    }
    this.restore = reading.lighting.slice()
  }

  // The union includes bytes that drifted only during the return to baseline.
  get rows() {
    const rows = []
    if (this.baseline && this.change) {
      for (const [offset, before] of this.baseline.lighting.entries()) {
        const after = this.change[offset]
        const restored = this.restore?.[offset]
        if (before !== after || (restored !== undefined && restored !== before)) {
          rows.push({offset, before, after, restored})
        }
      }
    }
    return rows
  }

  get summary() {
    const count = this.rows.filter(r => r.before !== r.after).length
    if (!count) return this.unchanged ? 'No byte changed.' : ''
    const changes = count + (count === 1 ? ' byte changed.' : ' bytes changed.')
    if (!this.restore) return changes + ' Return check pending.'
    const remaining = this.rows.filter(r => r.restored !== r.before).length
    return changes + (remaining
      ? ' ' + remaining + (remaining === 1 ? ' byte still differs.' : ' bytes still differ.')
      : ' All 128 bytes returned to baseline.')
  }

  report(preset = '') {
    const [label, shortcut] = adjustments[this.adjustment]
    return [
      'MK75 · 2.4 GHz · ' + label + ' (' + shortcut + ')' + (preset ? ' · Preset ' + preset : ''),
      this.summary,
      'Offset (zero-based) | Baseline | Changed | Return',
      ...this.rows.map(r => [byte(r.offset), byte(r.before), byte(r.after),
        r.restored === undefined ? 'pending' : byte(r.restored)].join(' | '))
    ].join('\n')
  }
}
