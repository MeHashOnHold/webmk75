import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ContinuousMapper} from '../src/continuous-mapper.ts'
import {
  PROVEN_LIGHTING_OFFSETS, analyzePresetSweep, classifyLightingOffset, formatSweepReport,
} from '../src/hardware/preset-analyzer.ts'

/** One mapper entry. `moves` maps an offset to its values before, after and (when stepped back) restored. */
function entry(presetLabel, category, moves, status = category === 'preset' ? 'accepted' : 'returned') {
  const diffs = Object.entries(moves).map(([offset, [before, after, restored = before]]) =>
    ({offset: Number(offset), before, after, ...(status === 'returned' && {restored})}))
  return {presetIndex: 1, presetLabel, category, action: category, status, diffs}
}
const preset = (name, mode) => {
  const at = 0x3a + 2 * (mode - 1)
  return [
    entry(name, 'brightness', {[at]: [4, 3]}),
    entry(name, 'speed', {[at + 1]: [0x20, 0x10]}),
    entry(name, 'preset', {0x0a: [mode, mode + 1]}),
  ]
}
const three = () => [...preset('Respire', 2), ...preset('Rainbow', 3), ...preset('Raindrops', 5)]

test('every lighting offset has one region, and unknown bytes are never proven', () => {
  const regions = Object.groupBy(Array.from({length: 128}, (_, i) => i), (i) => classifyLightingOffset(i).region)
  assert.deepEqual(regions.trailer, [0x7e, 0x7f])
  assert.deepEqual(regions['mode-selector'], [0x09, 0x0a, 0x12, 0x38])
  assert.equal(regions['fillcfg-default-pair'].length, 38)
  assert.deepEqual([regions.debounce, regions.sleep, regions['start-gp']], [[3], [0x18], [0x0b]])
  for (const offset of PROVEN_LIGHTING_OFFSETS) assert.ok(!['trailer', 'unknown'].includes(classifyLightingOffset(offset).region))
  assert.equal(PROVEN_LIGHTING_OFFSETS.size, 38)
  // Modes 5, 13, 17 and Self-define have no pair the keyboard was seen to change.
  for (const offset of [0x44, 0x45, 0x54, 0x55, 0x5c, 0x5d, 0x5e, 0x5f, 0x7e, 0x7f, 0x74]) assert.ok(!PROVEN_LIGHTING_OFFSETS.has(offset))
  for (const bad of [-1, 128, 1.5]) assert.throws(() => classifyLightingOffset(bad), RangeError)
})

test('three presets that change and return confirm the layout', () => {
  const report = analyzePresetSweep(three())
  assert.equal(report.verdict, 'ready-for-controlled-trial')
  assert.equal(report.layoutModel, 'fillcfg-default')
  assert.equal(report.verifiedPresets, 3)
  assert.deepEqual(report.modeOffsets, [0x0a])
  assert.deepEqual(report.brightnessOffsets, [0x3c, 0x3e, 0x42])
  assert.deepEqual(report.speedOffsets, [0x3d, 0x3f, 0x43])
  assert.deepEqual(report.safeOffsets, [0x0a, 0x3c, 0x3d, 0x3e, 0x3f, 0x42, 0x43])
  assert.deepEqual(report.blockers, [])

  // One more preset that never came back does not undo that, but its bytes are not safe.
  const extra = analyzePresetSweep([...three(), entry('Retro_snake', 'brightness', {0x4c: [4, 3, 3]})])
  assert.equal(extra.verdict, 'ready-for-controlled-trial')
  assert.ok(!extra.safeOffsets.includes(0x4c))
})

test('too few presets, or one that did not return, need more', () => {
  assert.equal(analyzePresetSweep([]).verdict, 'needs-more-presets')
  const two = analyzePresetSweep([...preset('Respire', 2), ...preset('Rainbow', 3)])
  assert.equal(two.verdict, 'needs-more-presets')
  assert.equal(two.verifiedPresets, 2)
  const list = three()
  list[6] = entry('Raindrops', 'brightness', {0x42: [4, 3]}, 'accepted')
  const unreturned = analyzePresetSweep(list)
  assert.equal(unreturned.verdict, 'needs-more-presets')
  assert.ok(unreturned.blockers.length)
  const wave = analyzePresetSweep([entry('Wave', 'brightness', {0x75: [4, 3]})])
  assert.equal(wave.layoutModel, 'low-daly-active-cache')
  assert.deepEqual(wave.safeOffsets, [0x75])
})

test('any trailer or unknown byte that moves blocks writes, even on the way back', () => {
  for (const [offset, field] of [[0x7e, 'trailerOffsets'], [0x61, 'unknownOffsets']]) {
    for (const move of [[0x5a, 0x5b], [0x5a, 0x5a, 0x5b]]) {
      const report = analyzePresetSweep([...three(), entry('Respire', 'speed', {0x3d: [0x10, 0x20], [offset]: move})])
      assert.equal(report.verdict, 'blocked-unknown-drift')
      assert.deepEqual(report[field], [offset])
      assert.ok(report.blockers.some((text) => text.includes(`0x${offset.toString(16).toUpperCase()}`)))
      assert.ok(!report.safeOffsets.includes(offset))
    }
  }
})

test('the live pattern with Off and Self-define has no unknown bytes', () => {
  const report = analyzePresetSweep([
    entry('Off', 'preset', {0x0a: [0, 1], 0x38: [0x80, 0]}), ...three(),
    entry('Self-define', 'brightness', {0x75: [4, 3]}),
    entry('Self-define', 'preset', {0x09: [1, 0], 0x0a: [0x12, 0], 0x38: [0, 0x80]}),
  ])
  assert.equal(report.verdict, 'ready-for-controlled-trial')
  assert.equal(report.layoutModel, 'hybrid')
  assert.deepEqual(report.modeOffsets, [0x09, 0x0a, 0x38])
  assert.deepEqual([...report.unknownOffsets, ...report.trailerOffsets], [])
})

test('a mapper log can be analyzed and exported directly', () => {
  const mapper = new ContinuousMapper('full-sweep', 'Wave')
  const feed = (overrides) => {
    const lighting = new Uint8Array(128)
    lighting.set([0x5a, 0xa5], 126)
    for (const [offset, value] of Object.entries(overrides)) lighting[offset] = value
    mapper.feed({lighting, identityLength: 10, tag: Uint8Array.of(3, 0, 0, 0, 0, 0xc6)})
  }
  for (const [index, name, mode, bright, speed] of [[1, 'Wave', 13, 0x75, 0x76], [2, 'Respire', 2, 0x3c, 0x3d], [3, 'Rain|bow', 3, 0x3e, 0x3f]]) {
    feed({0x0a: mode, [bright]: 4, [speed]: 0x20})
    mapper.renamePreset(index, name)
    feed({0x0a: mode, [bright]: 3, [speed]: 0x20})
    feed({0x0a: mode, [bright]: 4, [speed]: 0x20})
    feed({0x0a: mode, [bright]: 4, [speed]: 0x10})
    feed({0x0a: mode, [bright]: 4, [speed]: 0x20})
    mapper.skip()
  }
  feed({0x0a: 13, 0x75: 4, 0x76: 0x20})
  const report = analyzePresetSweep(mapper.entries)
  assert.equal(report.verdict, 'ready-for-controlled-trial')
  assert.equal(report.verifiedPresets, 3)
  assert.equal(report.ignored, 3, 'skipped steps')
  const text = formatSweepReport(report)
  assert.match(text, /^### MK75 lighting sweep/)
  assert.match(text, /0x3C/)
  assert.ok(!text.includes('Rain|bow'), 'names cannot break the table')
})
