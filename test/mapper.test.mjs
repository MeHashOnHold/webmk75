import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {getEventListeners} from 'node:events'
import {JSDOM} from 'jsdom'
import {ContinuousMapper} from '../src/continuous-mapper.ts'
import {Session} from '../src/session.ts'
import {filter} from '../src/receiver.ts'
import {query} from './helpers.mjs'

const tag = Uint8Array.of(3, 0, 0, 0, 0, 198)
const sample = (overrides = {}) => {
  const lighting = new Uint8Array(128)
  lighting[126] = 0x5a
  lighting[127] = 0xa5
  for (const [offset, value] of Object.entries(overrides)) lighting[Number(offset)] = value
  return {lighting, identityLength: 10, tag: tag.slice()}
}

test('brightness-sweep maps multiple presets, handles skip fallback and detects cycle', () => {
  const mapper = new ContinuousMapper('brightness-sweep', 'Wave')
  assert.equal(mapper.feed(sample({33: 17, 117: 4})).kind, 'baseline')
  assert.equal(mapper.prompt().shortcut, 'Fn + ↓')
  assert.equal(mapper.feed(sample({33: 17, 117: 4})).kind, 'unchanged')

  // Preset 1 (Wave): dim at 0x75 (117) then return
  const down = mapper.feed(sample({33: 17, 117: 3}))
  assert.equal(down.kind, 'changed')
  assert.equal(mapper.prompt().shortcut, 'Fn + ↑')
  // Overshoot triggers drift once; subsequent idle polls stay unchanged; stepping back clears drift
  const drift = mapper.feed(sample({33: 17, 117: 2}))
  assert.equal(drift.kind, 'drift')
  assert.equal(mapper.driftRows.length, 1)
  assert.equal(mapper.feed(sample({33: 17, 117: 2})).kind, 'unchanged')
  assert.equal(mapper.feed(sample({33: 17, 117: 3})).kind, 'unchanged')
  assert.equal(mapper.driftRows.length, 0)
  const ret = mapper.feed(sample({33: 17, 117: 4}))
  assert.equal(ret.kind, 'returned')
  assert.equal(ret.entry.status, 'returned')
  assert.equal(mapper.prompt().shortcut, 'Fn + \\')

  // Switch to Preset 2 where brightness is at minimum (0), skip −1 to test +1
  const next = mapper.feed(sample({33: 5, 93: 0}))
  assert.equal(next.kind, 'preset')
  assert.equal(mapper.presetIndex, 2)
  mapper.renamePreset(2, 'Breathing')
  assert.match(next.entry.action, /Breathing/)
  const skipped = mapper.skip()
  assert.equal(skipped.status, 'skipped')
  assert.equal(mapper.prompt().shortcut, 'Fn + ↑')
  assert.equal(mapper.feed(sample({33: 5, 93: 1})).kind, 'changed')
  assert.equal(mapper.feed(sample({33: 5, 93: 0})).kind, 'returned')

  // Switch back to Preset 1 -> cycle detected and active preset/step resets to Wave
  const cycle = mapper.feed(sample({33: 17, 117: 4}))
  assert.equal(cycle.kind, 'cycle')
  assert.equal(cycle.matchedPreset, 1)
  assert.equal(cycle.matchedLabel, 'Wave')
  assert.equal(mapper.cycleDetected, 1)
  assert.equal(mapper.presetIndex, 1)
  assert.equal(mapper.presetLabel, 'Wave')
  assert.equal(mapper.currentStep, 'brightness-down')

  const report = mapper.report()
  assert.match(report, /Brightness across presets/)
  assert.match(report, /2 preset baselines captured/)
  assert.match(report, /Cycle detected back to Wave/)
  assert.match(report, /Brightness offsets: 0x5D, 0x75 \(varied\)/)
  assert.match(report, /Preset switch offsets: 0x21, 0x75/)
  assert.match(report, /Wave \| Brightness −1 \(Fn \+ ↓\) \| returned \| 0x75 0x04→0x03→0x04/)
  assert.match(report, /Breathing \| Brightness \+1 \(Fn \+ ↑\) \| returned \| 0x5D 0x00→0x01→0x00/)
})

test('full-sweep records brightness, speed, color and detects cycle via exit state', () => {
  const mapper = new ContinuousMapper('full-sweep', 'Wave')
  mapper.feed(sample({33: 17, 117: 4, 118: 0x20, 6: 0}))
  // Brightness −1 and return
  mapper.feed(sample({33: 17, 117: 3, 118: 0x20, 6: 0}))
  mapper.feed(sample({33: 17, 117: 4, 118: 0x20, 6: 0}))
  assert.equal(mapper.prompt().shortcut, 'Fn + ←')
  // Speed −1 and return
  mapper.feed(sample({33: 17, 117: 4, 118: 0x10, 6: 0}))
  mapper.feed(sample({33: 17, 117: 4, 118: 0x20, 6: 0}))
  assert.equal(mapper.prompt().shortcut, 'Fn + Tab')
  // Color changes offset 6 to 1 (does not require manual cycle-back)
  const color = mapper.feed(sample({33: 17, 117: 4, 118: 0x20, 6: 1}))
  assert.equal(color.kind, 'changed')
  assert.equal(color.entry.category, 'color')
  assert.equal(mapper.prompt().shortcut, 'Fn + \\')
  // Next preset (Static: skip brightness −1, +1, speed −1, +1, color)
  mapper.feed(sample({33: 1, 85: 4, 86: 0x20, 6: 1}))
  for (let i = 0; i < 5; i++) mapper.skip()
  assert.equal(mapper.prompt().shortcut, 'Fn + \\')
  // Returning to Wave keeps its changed color (6: 1) -> still detects cycle!
  const cycle = mapper.feed(sample({33: 17, 117: 4, 118: 0x20, 6: 1}))
  assert.equal(cycle.kind, 'cycle')
  assert.equal(cycle.matchedPreset, 1)
  assert.match(cycle.entry.note, /exit state/)
  assert.match(mapper.summarize(), /Speed offsets: 0x76/)
  assert.match(mapper.summarize(), /Color offsets: 0x06/)
})

test('effect-cycle, free-watch, acceptReturn, rebaseline and identity guards', () => {
  const cycle = new ContinuousMapper('effect-cycle')
  cycle.feed(sample({33: 1}))
  assert.equal(cycle.feed(sample({33: 2})).kind, 'preset')
  assert.equal(cycle.feed(sample({33: 1})).kind, 'cycle')

  const watch = new ContinuousMapper('free-watch')
  watch.feed(sample({117: 4}))
  watch.setWatchTag('Dim test')
  const step1 = watch.feed(sample({117: 3}))
  assert.equal(step1.kind, 'changed')
  assert.equal(step1.entry.action, 'Dim test')
  assert.equal(watch.matchesInitial, false)
  const step2 = watch.feed(sample({117: 4}))
  assert.equal(step2.kind, 'returned')
  assert.equal(watch.matchesInitial, true)

  // acceptReturn accepts a drifted state and moves on
  const driftMapper = new ContinuousMapper('brightness-sweep')
  driftMapper.feed(sample({117: 4}))
  driftMapper.feed(sample({117: 3}))
  driftMapper.feed(sample({117: 3, 10: 9}))
  const accepted = driftMapper.acceptReturn()
  assert.equal(accepted.status, 'accepted')
  assert.match(accepted.note, /0x0A/)
  assert.equal(driftMapper.prompt().shortcut, 'Fn + \\')

  // rebaseline during pending return marks it abandoned and excludes it from verified offsets
  const abandonedMapper = new ContinuousMapper('brightness-sweep')
  abandonedMapper.feed(sample({117: 4}))
  abandonedMapper.feed(sample({117: 3, 20: 9, 21: 8}))
  assert.equal(abandonedMapper.offsetOverview().brightness.size, 0)
  abandonedMapper.rebaseline()
  assert.equal(abandonedMapper.entries[0].status, 'abandoned')
  assert.equal(abandonedMapper.offsetOverview().brightness.size, 0)
  assert.equal(abandonedMapper.prompt().shortcut, 'Fn + ↓')

  // Rejects bad size or changed model identity
  assert.throws(() => watch.feed({...sample(), lighting: new Uint8Array(64)}), /128/)
  assert.throws(() => watch.feed({...sample(), tag: Uint8Array.of(3, 0, 0, 0, 0, 34)}), /identity changed/)
})

class VirtualReceiver extends EventTarget {
  vendorId = filter.vendorId
  productId = filter.productId
  collections = [{
    usagePage: filter.usagePage,
    usage: filter.usage,
    inputReports: [{reportId: 19, items: [{reportSize: 8, reportCount: 19}]}],
    outputReports: [{reportId: 19, items: [{reportSize: 8, reportCount: 19}]}],
  }]
  opened = false
  online = 1
  lighting = sample({33: 17, 117: 4}).lighting
  sent = []
  unstableRemaining = 0
  throwOnOpen = null

  async open() {
    if (this.throwOnOpen) throw this.throwOnOpen
    this.opened = true
  }
  async close() { this.opened = false }
  async sendReport(id, data) {
    const command = data[0]
    assert.equal(id, 19)
    assert.ok([7, 5, 68].includes(command))
    assert.deepEqual(data, query(command))
    this.sent.push(command)
    let payload
    if (command === 7) payload = [this.online]
    else if (command === 5) payload = [...tag, 0, 0, 16, 0]
    else {
      const copy = this.lighting.slice()
      if (this.unstableRemaining > 0) {
        // Flip a byte on the second 0x44 read of a poll to simulate mid-transition change
        const reads = this.sent.filter(c => c === 68).length
        if (reads % 2 === 0) {
          copy[117] ^= 1
          this.unstableRemaining--
        }
      }
      payload = copy
    }
    const count = Math.ceil(payload.length / 14)
    for (let index = 0; index < count; index++) {
      const chunk = payload.slice(14 * index, 14 * index + 14)
      const frame = new Uint8Array(19)
      frame.set([command, count, index, chunk.length, ...chunk])
      frame[18] = frame.reduce((sum, v) => sum + v, 19) & 255
      this.dispatchEvent(Object.assign(new Event('inputreport'), {
        device: this, reportId: id, data: new DataView(frame.buffer),
      }))
    }
  }
}

async function tick(t, ...intervals) {
  for (const ms of intervals) {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(ms)
  }
}

test('Session.watch settles transient mid-transition mismatches and stops cleanly', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const device = new VirtualReceiver()
  device.unstableRemaining = 1
  const hid = Object.assign(new EventTarget(), {requestDevice: async () => [device]})
  const events = []
  const session = new Session(hid, e => events.push(e))

  const watching = session.watch(500)
  // Poll 1: unstable -> settling (350ms), Poll 2: stable -> sample
  await tick(t, 20, 50, 150, 350, 20, 50, 150, 0)
  assert.ok(events.some(e => e.kind === 'watching' && e.state === 'settling'))
  assert.equal(events.filter(e => e.kind === 'sample').length, 1)
  assert.equal(device.opened, false)
  session.stopWatch()
  await watching
  assert.equal(events.at(-1).kind, 'watch-stopped')
  assert.equal(session.watching, false)
  assert.equal(getEventListeners(device, 'inputreport').length, 0)
})

test('Session.watch bounds repeated unstable reads instead of looping forever', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const device = new VirtualReceiver()
  device.unstableRemaining = 20
  const hid = Object.assign(new EventTarget(), {requestDevice: async () => [device]})
  const events = []
  const session = new Session(hid, e => events.push(e))

  const watching = session.watch(500)
  for (let i = 0; i < 10; i++) {
    await tick(t, 20, 50, 150, 350)
  }
  await watching
  assert.equal(events.at(-1).kind, 'error')
  assert.match(events.at(-1).message, /Lighting changed between reads/)
  assert.equal(session.watching, false)
})

test('Session.watch handles sleep/wake and rapid stop/restart without lock conflicts', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const device = new VirtualReceiver()
  let locked = false
  const locks = {
    request: async (_name, options, run) => {
      assert.ok(options.signal, 'waits a bounded time for the holder')
      if (locked) return run(null)
      locked = true
      try { return await run({}) } finally { locked = false }
    },
  }
  const hid = Object.assign(new EventTarget(), {requestDevice: async () => [device]})
  const events = []
  const session = new Session(hid, e => events.push(e), locks)

  // Wake recovery during watch
  device.online = 0
  const firstRun = session.watch(500)
  await tick(t, 2000)
  assert.ok(events.some(e => e.kind === 'watching' && e.state === 'waiting'))
  device.online = 1
  await tick(t, 2000, 200, 20, 50, 150, 0)
  assert.equal(events.at(-1).kind, 'sample')
  assert.equal(events.at(-1).woke, true)

  // Async close during rapid stopWatch -> watch must not trigger false multi-tab lock error
  const closing = Promise.withResolvers()
  device.close = async () => { await closing.promise; device.opened = false }
  await tick(t, 500, 20)
  session.stopWatch()
  const secondRun = session.watch(500)
  closing.resolve()
  await firstRun
  device.close = async () => { device.opened = false }
  await tick(t, 20, 50, 150, 0)
  assert.equal(events.some(e => e.kind === 'error'), false)
  assert.equal(events.filter(e => e.kind === 'sample').length, 2)
  session.stopWatch()
  await secondRun
})

test('continuous mapper UI auto-advances, pauses on cycle and preserves report on disconnect', async t => {
  const dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
  const device = new VirtualReceiver()
  const hid = Object.assign(new EventTarget(), {requestDevice: async () => [device]})
  let copied = ''
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    Option: dom.window.Option,
    navigator: {hid, clipboard: {writeText: async text => { copied = text }}},
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  t.after(() => dom.window.close())
  Object.defineProperty(window, 'isSecureContext', {value: true})
  // Cache-bust import so main.ts binds to this JSDOM window cleanly
  await import('../src/main.ts?mapper-ui-test')

  const el = selector => document.querySelector(selector)
  t.mock.timers.enable({apis: ['setTimeout']})
  const settle = () => new Promise(resolve => setImmediate(resolve))
  async function runPoll(intervalAfter = 550) {
    for (const ms of [20, 50, 150]) {
      await settle()
      t.mock.timers.tick(ms)
    }
    await settle()
    if (intervalAfter) {
      t.mock.timers.tick(intervalAfter)
      await settle()
    }
  }

  // Initial connect scan
  assert.equal(el('#mapper').hidden, true)
  el('#connect').click()
  await runPoll(0)
  assert.equal(el('#mapper').hidden, false)
  assert.equal(el('#state').textContent, 'MK75 verified')

  // Poll 1 error (before baseline) resets badge to error and displays the reason
  device.online = 2
  el('#mapper-start').click()
  await settle()
  assert.equal(el('#mapper-badge').dataset.state, 'error')
  assert.match(el('#mapper-mode-note').textContent, /Unknown keyboard status/)
  device.online = 1

  // Start brightness sweep with label "Wave"
  el('#mapper-preset').value = 'Wave'
  el('#mapper-start').click()
  // Poll 1: baseline
  await runPoll(550)
  assert.equal(el('#mapper-shortcut').textContent, 'Fn + ↓')
  assert.match(el('#mapper-step-title').textContent, /Wave · Brightness −1/)

  // Poll 2: dim brightness at 0x75 (4 -> 3)
  device.lighting[117] = 3
  await runPoll(550)
  assert.equal(el('#mapper-shortcut').textContent, 'Fn + ↑')

  // Poll 3: restore brightness (3 -> 4)
  device.lighting[117] = 4
  await runPoll(550)
  assert.equal(el('#mapper-shortcut').textContent, 'Fn + \\')

  // Poll 4: switch to Preset 2
  device.lighting[33] = 5
  device.lighting[93] = 4
  await runPoll(550)
  assert.match(el('#mapper-step-title').textContent, /Preset 2 · Brightness −1/)

  // Skip −1 and +1 on Preset 2 to go straight to Next preset (focus moves safely off hidden Skip)
  el('#mapper-skip').focus()
  el('#mapper-skip').click()
  assert.equal(el('#mapper-shortcut').textContent, 'Fn + ↑')
  el('#mapper-skip').click()
  assert.equal(el('#mapper-shortcut').textContent, 'Fn + \\')
  assert.equal(document.activeElement, el('#mapper-start'))

  // Poll 5: switch back to Preset 1 -> cycle detected & auto-pauses with Wave label
  device.lighting[33] = 17
  device.lighting[93] = 0
  await runPoll(0)
  assert.equal(el('#mapper-badge').dataset.state, 'cycle')
  assert.equal(el('#mapper-start').textContent, 'Resume mapping')
  assert.match(el('#mapper-hint').textContent, /matched Wave/)

  // Copy report works and clipboard failure falls back to manual textarea
  el('#mapper-copy').click()
  await settle()
  assert.match(copied, /Wave \| Brightness −1 \(Fn \+ ↓\) \| returned \| 0x75 0x04→0x03→0x04/)
  assert.match(copied, /Cycle detected back to Wave/)
  navigator.clipboard.writeText = async () => { throw Error('Clipboard blocked') }
  el('#mapper-copy').click()
  await settle()
  assert.equal(el('#mapper-manual-copy').hidden, false)
  assert.equal(el('#mapper-manual-copy textarea').value, copied)

  // Disconnect MUST preserve the mapper panel & report; reconnect allows resume
  hid.dispatchEvent(Object.assign(new Event('disconnect'), {device}))
  assert.equal(el('#mapper').hidden, false)
  assert.equal(el('#mapper-badge').dataset.state, 'disconnected')
  assert.equal(el('#mapper-copy').disabled, false)
  assert.ok(el('#mapper-log tbody').children.length >= 4)

  const replacement = new VirtualReceiver()
  hid.dispatchEvent(Object.assign(new Event('connect'), {device: replacement}))
  assert.equal(el('#mapper-badge').dataset.state, 'paused')
  assert.equal(el('#mapper-start').disabled, false)

  // Disconnect again then Clear hides mapper and returns focus to #connect
  hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: replacement}))
  el('#mapper-clear').click()
  assert.equal(el('#mapper').hidden, true)
  assert.equal(document.activeElement, el('#connect'))
})
