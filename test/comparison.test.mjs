import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {Comparison} from '../src/comparison.ts'
import {observation, summarize, trialReport} from '../src/brightness-trials.ts'

const sample = () => ({
  lighting: new Uint8Array(128),
  identityLength: 10,
  tag: Uint8Array.of(3, 0, 0, 0, 0, 198),
})

test('comparison copies input and reports only differing offsets across the entire block', () => {
  const c = new Comparison()
  const snapshot = sample()
  c.capture(snapshot, 'dimmer')
  snapshot.lighting[0] = 255
  snapshot.lighting[127] = 1
  c.capture(snapshot, 'dimmer')
  snapshot.lighting.fill(0)
  assert.equal(c.phase, 'restore')
  assert.deepEqual(c.rows.map(r => r.offset), [0,127])
  assert.match(c.report(), /0x00 \| 0x00 \| 0xFF \| pending/)
  c.capture(snapshot, 'dimmer')
  assert.equal(c.phase, 'done')
  assert.match(c.report(), /0x7F \| 0x00 \| 0x01 \| 0x00/)
  assert.equal(c.report().split('\n').length,5)
  assert.throws(() => c.capture(snapshot, 'dimmer'), /new comparison/)
})

test('no change stays on the second capture until a real difference appears', () => {
  const c = new Comparison()
  c.capture(sample(), 'slower')
  c.capture(sample(), 'slower')
  assert.equal(c.phase, 'change')
  assert.equal(c.noChange, true)
  assert.match(c.report(), /No byte changed/)
  const newer = sample()
  newer.lighting[1] = 2
  c.capture(newer, 'slower')
  assert.equal(c.noChange, false)
  assert.equal(c.phase, 'restore')
})

test('detects drift outside the changed bytes and permits a corrected restore', () => {
  const c = new Comparison()
  c.capture(sample(), 'brighter')
  const b = sample()
  b.lighting[7] = 2
  c.capture(b, 'brighter')
  const r = sample()
  r.lighting[105] = 9
  c.capture(r, 'brighter')
  assert.equal(c.phase, 'restore')
  assert.match(c.summary, /1 byte still differs/)
  assert.deepEqual(c.rows.map(x => x.offset), [7,105])
  c.capture(sample(), 'brighter')
  assert.equal(c.phase, 'done')
  assert.match(c.summary, /All 128 bytes returned/)
  assert.deepEqual(c.rows.map(x => x.offset), [7])
})

test('rejects invalid sizes, a changed test, model tag or identity length', () => {
  const c = new Comparison()
  for (const size of [0,127,129]) {
    assert.throws(() => c.capture({...sample(),lighting:new Uint8Array(size)},'effect'),/128/)
  }
  c.capture(sample(), 'effect')
  assert.throws(() => c.capture(sample(), 'color'), /changed/)
  assert.throws(() => c.capture({...sample(), identityLength:6}, 'effect'), /changed/)
  assert.throws(() => c.capture({...sample(), tag:new Uint8Array(6)}, 'effect'), /changed/)
  assert.equal(c.phase, 'change')
})

function brightnessTrial(label, setting, offset, delta, {drift = false, extra = false} = {}) {
  const c = new Comparison()
  const r = sample()
  r.lighting[offset] = 3
  c.capture(r, setting)
  assert.equal(observation(c, label), undefined)
  r.lighting[offset] += delta
  if (extra) r.lighting[10]++
  c.capture(r, setting)
  if (delta) {
    assert.equal(observation(c, label), undefined)
    r.lighting[offset] = 3
    r.lighting[10] = drift ? 1 : 0
    c.capture(r, setting)
  }
  return observation(c, label)
}

test('pairs directions per user label and reports different offsets without assuming a layout', () => {
  const down = brightnessTrial(' Wave |\n Blue ', 'dimmer', 117, -1)
  const up = brightnessTrial('wave blue', 'brighter', 117, 1)
  const other = brightnessTrial('B', 'brighter', 58, 1)
  assert.equal(down.label, 'Wave Blue')
  assert.match(summarize([down, down, other]), /^0 presets/)
  assert.match(summarize([down, up, other]), /^1 preset tested/)
  const report = trialReport([down, up, other, brightnessTrial('B', 'dimmer', 58, -1)])
  assert.match(report, /2 presets tested in both directions.*0x75, 0x3A/)
  assert.match(report, /differed between preset labels/)
  assert.match(summarize([down, {...other, label:down.label}]), /under the same preset label/)
  assert.match(report, /Wave Blue \| Brightness −1 \| Returned \| 0x75  0x03 → 0x02 → 0x03/)
  assert.equal(report.split('\n').length, 7)
})

test('retains inconclusive trials but excludes them from coverage', () => {
  const trials = [
    brightnessTrial('A', 'brighter', 2, 1, {drift:true}),
    brightnessTrial('A', 'dimmer', 3, -1, {extra:true}),
    brightnessTrial('A', 'dimmer', 4, 0),
    brightnessTrial('A', 'dimmer', 5, 1),
    brightnessTrial('A', 'brighter', 6, 2),
  ]
  assert.match(summarize(trials), /^0 presets tested in both directions\. 5 inconclusive results excluded/)
  assert.match(trialReport(trials), /Mismatch.*0x0A/)
  assert.match(trialReport(trials), /Unchanged.*No byte changed/)
  assert.equal(brightnessTrial('A', 'slower', 2, -1), undefined)
  assert.equal(brightnessTrial(' | ', 'dimmer', 2, -1), undefined)
})

// Fully synthetic interface. Requests pass through the actual app and session code.
class VirtualDevice extends EventTarget {
  vendorId = 0x3554
  productId = 0xfa09
  collections = []
  lighting = sample().lighting.with(126, 0x5a).with(127, 0xa5)
  sent = []
  hold = false

  constructor() {
    super()
    const reports = [{reportId:19,items:[{reportSize:8,reportCount:19}]}]
    this.collections = [{usagePage:0xff02,usage:2,inputReports:reports,outputReports:reports}]
  }
  async open() { this.opened = true }
  async close() { this.opened = false }
  async sendReport(id, data) {
    const command = data[0]
    this.sent.push(command)
    assert.equal(id,19)
    assert.ok([7,5,68].includes(command))
    if (this.hold) return
    const bytes = command === 7 ? [1] : command === 5 ? [...sample().tag,0,0,16,0] : this.lighting
    const count = Math.ceil(bytes.length / 14)
    for (let index = 0; index < count; index++) {
      const chunk = bytes.slice(14 * index, 14 * index + 14)
      const frame = new Uint8Array(19)
      frame.set([command,count,index,chunk.length,...chunk])
      frame[18] = frame.reduce((sum,v) => sum + v,19) & 255
      this.dispatchEvent(Object.assign(new Event('inputreport'), {
        device:this, reportId:id, data:new DataView(frame.buffer)
      }))
    }
  }
}

test('inspector UI captures, cancels, verifies return, copies differences and clears on unplug', async t => {
  const dom = new JSDOM(readFileSync(new URL('../index.html',import.meta.url),'utf8'))
  const device = new VirtualDevice()
  const hid = Object.assign(new EventTarget(), {requestDevice:async () => [device]})
  let copied
  for (const [key,value] of Object.entries({
    window:dom.window,document:dom.window.document,Option:dom.window.Option,
    navigator:{hid,clipboard:{writeText:async text => { copied = text }}}
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis,key,original)
      else delete globalThis[key]
    })
  }
  t.after(() => dom.window.close())
  Object.defineProperty(window,'isSecureContext',{value:true})
  await import('../src/main.ts')
  const el = selector => document.querySelector(selector)
  t.mock.timers.enable({apis:['setTimeout']})
  const settle = () => new Promise(resolve => setImmediate(resolve))
  async function scan(selector) {
    el(selector).click()
    for (const ms of [20,50,150]) {
      await settle()
      t.mock.timers.tick(ms)
    }
    await settle()
    assert.equal(el('#state').textContent,'MK75 verified')
    assert.equal(device.opened,false)
  }

  assert.equal(el('#comparison').hidden,true)
  await scan('#connect')
  assert.equal(el('#comparison').hidden,false)
  const trialRows = () => el('#trials tbody').children.length
  el('#preset').value = ' | '
  el('#capture').click()
  assert.equal(document.activeElement, el('#preset'))
  assert.match(el('#instruction').textContent,/Enter a preset/)
  assert.equal(device.sent.length,4)
  el('#preset').value = '<b>Wave</b>'
  await scan('#capture')
  assert.equal(el('#preset').disabled,true)
  assert.equal(el('#adjustment').disabled,true)
  assert.match(el('#instruction').textContent,/Fn \+ ↓/)
  await scan('#capture')
  assert.match(el('#diff-summary').textContent,/No byte changed/)
  assert.equal(trialRows(),1)
  assert.equal(el('#trials tbody td').textContent,'<b>Wave</b>')
  assert.equal(el('#trials b'),null)
  device.lighting[37] = 4
  device.hold = true
  el('#capture').click()
  await settle()
  el('#cancel').click()
  await settle()
  assert.equal(el('#capture').textContent,'Read change')
  assert.equal(trialRows(),1)
  device.hold = false
  await scan('#capture')
  assert.match(el('#results tbody').textContent,/0x25/)
  assert.match(el('#instruction').textContent,/Fn \+ ↑/)
  device.lighting[37] = 0
  device.lighting[2] = 5
  await scan('#capture')
  assert.equal(document.querySelectorAll('#results tbody tr').length,2)
  assert.equal(trialRows(),2)
  assert.equal(el('#capture').hidden,false)
  device.lighting.fill(0, 0, 126)
  await scan('#capture')
  assert.equal(el('#capture').hidden,true)
  assert.match(el('#diff-summary').textContent,/All 128/)
  el('#copy').click()
  await settle()
  assert.match(copied,/0x25 \| 0x00 \| 0x04 \| 0x00/)
  assert.match(copied,/Preset <b>Wave<\/b>/)
  assert.equal(copied.split('\n').length,4)
  const threeReads = Array(3).fill([7,5,68,68]).flat()
  assert.deepEqual(device.sent,[...threeReads,7,...threeReads])
  await scan('#connect')
  assert.equal(trialRows(),3)
  el('#copy-trials').click()
  await settle()
  assert.match(copied,/Unchanged[\s\S]*Mismatch[\s\S]*Returned/)
  const history = copied
  el('#copy').click()
  await settle()
  navigator.clipboard.writeText = async () => { throw Error('Clipboard unavailable') }
  el('#copy').click()
  await settle()
  assert.equal(el('#manual-copy').hidden,false)
  assert.equal(el('#manual-copy textarea').value,copied)
  el('#restart').click()
  assert.equal(el('#results').hidden,true)
  assert.equal(el('#manual-copy textarea').value,'')
  assert.equal(el('#preset').value,'')
  assert.equal(el('#recent-presets option').value,'<b>Wave</b>')
  el('#copy-trials').click()
  await settle()
  assert.equal(el('#manual-copy').hidden,false)
  assert.equal(el('#manual-copy textarea').value,history)
  el('#clear-trials').click()
  assert.equal(el('#manual-copy textarea').value,'')
  assert.equal(el('#trials').hidden,true)
  assert.equal(trialRows(),0)
  const choose = setting => {
    el('#adjustment').value = setting
    el('#adjustment').dispatchEvent(new window.Event('change'))
  }
  choose('slower')
  assert.equal(el('#preset-label').hidden,true)
  await scan('#capture')
  assert.match(el('#instruction').textContent,/Fn \+ ←/)
  el('#restart').click()
  for (const [setting, before, after] of [['dimmer',4,3],['brighter',3,4]]) {
    choose(setting)
    el('#preset').value = 'Wave'
    for (const value of [before, after, before]) {
      device.lighting[117] = value
      await scan('#capture')
    }
    el('#restart').click()
  }
  assert.match(el('#coverage').textContent,/1 preset tested in both directions.*0x75/)
  assert.equal(trialRows(),2)
  el('#preset').value = 'Wave'
  await scan('#capture')
  for (let i = 0; i < 19; i++) await scan('#capture')
  assert.equal(trialRows(),20)
  assert.match(el('#trials tbody tr').textContent,/Brightness \+1/)
  assert.match(el('#coverage').textContent,/0 presets tested.*19 inconclusive/)
  hid.dispatchEvent(Object.assign(new Event('disconnect'),{device}))
  assert.equal(el('#comparison').hidden,true)
  assert.equal(el('#capture').textContent,'Capture baseline')
  assert.equal(el('#results tbody').children.length,0)
  assert.equal(trialRows(),0)
  assert.equal(el('#recent-presets').children.length,0)
  assert.equal(el('#preset').value,'')
})
