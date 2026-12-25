// Node's built-in TypeScript loader exercises the exact browser protocol module.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Session} from '../src/session.ts'
import {getEventListeners} from 'node:events'
import {inspect, filter, selectReceiver} from '../src/receiver.ts'
import {query} from './helpers.mjs'

const reports = [{reportId: 19, items: [{reportSize: 8, reportCount: 19}]}]
const collection = {usagePage: 0xff02, usage: 2, inputReports: reports, outputReports: reports}

// Use an offset view so accidentally reading the backing buffer fails.
function response(command, data, index = 0, count = 1) {
  const bytes = new Uint8Array(24).subarray(3, 22)
  bytes.set([command, count, index, data.length, ...data])
  bytes[18] = (19 + bytes.reduce((sum, b) => sum + b, 0)) & 255
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
}

// Every byte differs from its neighbour, inside a block the protocol accepts.
const block = Uint8Array.from({length:128}, (_, i) => i)
block.set([1], 0x09)
block.set([0x5a,0xa5], 0x7e)
const flat = value => (index, size) => Array.from({length:size}, (_, j) => {
  const offset = index * 14 + j
  return offset === 0x7e ? 0x5a : offset === 0x7f ? 0xa5 : value
})

class Receiver extends EventTarget {
  vendorId = filter.vendorId
  productId = filter.productId
  collections = [collection]
  opened = false
  sent = []
  online = 1
  tag = [3, 0, 0, 0, 0, 198, 0, 0, 16, 0]
  async open() { this.opened = true }
  async close() { this.opened = false }
  emit(data, reportId = 19) {
    this.dispatchEvent(Object.assign(new Event('inputreport'), {data, device:this, reportId}))
  }
  lighting() {
    const chunks = Array.from({length:10}, (_, i) => response(68,
      Array.from({length: i === 9 ? 2 : 14}, (_, j) => block[i * 14 + j]), i, 10))
    this.emit(chunks[1])
    for (const frame of chunks.reverse()) this.emit(frame)
  }
  async sendReport(id, data) {
    assert.equal(this.opened, true)
    assert.equal(id, 19)
    assert.deepEqual(data, query(data[0]))
    this.sent.push(data[0])
    this.emit(response(10, [5,100,1,0]))
    this.emit(response(9, []), 6)
    if (data[0] === 7) this.emit(response(7, [this.online]))
    else if (data[0] === 5) this.emit(response(5, this.tag))
    else if (data[0] === 68) this.lighting()
    else assert.fail('Unexpected command')
  }
}

async function read(device, controller = new AbortController()) {
  const steps = []
  try {
    const result = await inspect(device, controller.signal, n => steps.push(n))
    assert.deepEqual(steps, [1,2,3,4])
    return result
  } finally {
    assert.equal(device.opened, false)
    assert.equal(getEventListeners(device,'inputreport').length, 0)
    assert.equal(getEventListeners(controller.signal,'abort').length, 0)
  }
}

test('reject missing, ambiguous and incorrect receiver descriptors', () => {
  const d = new Receiver()
  assert.throws(() => selectReceiver([]), /No receiver/)
  assert.throws(() => selectReceiver([d, new Receiver()]), /Multiple/)
  for (const field of [{usage:1}, {usagePage:1}, {inputReports:[]}, {outputReports:[]},
    {inputReports:[{reportId:19, items:[{reportSize:8,reportCount:20}]}]}]) {
    d.collections = [{...collection, ...field}]
    assert.throws(() => selectReceiver([d]), /missing/)
  }
  d.collections = [collection]
  d.vendorId = 0
  assert.throws(() => selectReceiver([d]), /missing/)
})
test('10-byte identity, interleaved status, duplicates and out-of-order replies', async () => {
  const d = new Receiver()
  const result = await read(d)
  assert.deepEqual([...result.tag], d.tag.slice(0,6))
  assert.deepEqual(result.lighting, block)
  assert.deepEqual(d.sent, [7,5,68,68])
})
async function tick(t, ...intervals) {
  for (const ms of intervals) {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(ms)
  }
}

test('offline or mismatched keyboard never reaches lighting', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const d = new Receiver()
  d.online = 0
  const offline = assert.rejects(read(d), /offline/)
  await tick(t,...Array(8).fill(2000))
  await offline
  assert.deepEqual(d.sent, Array(9).fill(7))
  d.sent = []
  d.online = 1
  d.tag[5] = 34
  const mismatch = assert.rejects(read(d), /different model/)
  await tick(t, 20)
  await mismatch
  assert.deepEqual(d.sent, [7,5])
})
test('reject truncated or corrupt input, flags, wrong command, bad length and missing indices', async () => {
  const corrupt = response(7, [1])
  corrupt.setUint8(18, 0)
  for (const view of [new DataView(new ArrayBuffer(3)), corrupt, response(7,[1],0,129),
    response(135,[1]),response(5,[1]),response(7,[1,1]),response(7,[1],1)]) {
    const d = new Receiver()
    d.sendReport = async () => d.emit(view)
    await assert.rejects(read(d), /Invalid|Unexpected/)
  }
})
test('detect conflicting fragments', async () => {
  const d = new Receiver()
  d.lighting = () => {
    for (const b of [0,1]) d.emit(response(68, Array(14).fill(b), 0, 10))
  }
  await assert.rejects(read(d), /Conflicting/)
})
test('do not present an unstable snapshot', async () => {
  const d = new Receiver()
  d.lighting = () => {
    for (let i=0;i<10;i++) d.emit(response(68,flat(d.sent.length === 3 ? 0 : 1)(i,i===9?2:14),i,10))
  }
  await assert.rejects(read(d), /changed/)
})
test('disconnect during a pending send cancels the transaction', async () => {
  const d = new Receiver()
  const controller = new AbortController()
  d.sendReport = () => {
    controller.abort()
    return new Promise(() => {})
  }
  await assert.rejects(read(d,controller), {name:'AbortError'})
})
test('bound an incomplete multi-report read', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const d = new Receiver()
  d.lighting = () => d.emit(response(68,Array(14).fill(0),0,10))
  const failed = assert.rejects(read(d), /No complete reply/)
  for (const ms of [20,50,5000]) {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(ms)
  }
  await failed
  assert.deepEqual(d.sent,[7,5,68,68,68,68], 'asks again every 1.5 s, then gives up')
})

function harness(device = new Receiver(), locks) {
  const hid = new EventTarget()
  let picks = 0
  hid.requestDevice = async options => {
    assert.deepEqual(options.filters, [filter])
    picks++
    return [device]
  }
  const events = []
  const session = new Session(hid, e => events.push(e), locks)
  return {
    device, session, events, hid,
    picks: () => picks,
    plug: (type, target = device) => hid.dispatchEvent(Object.assign(new Event(type), {device: target}))
  }
}

test('wake resumes with status confirmation, model check and both reads', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {device, session, events} = harness()
  device.online = 0
  const scan = session.read()
  await tick(t,2000)
  assert.equal(events.at(-1).kind, 'waiting')
  assert.deepEqual(device.sent,[7,7])
  device.online = 1
  await tick(t,2000,200,20,50,150)
  await scan
  assert.equal(events.at(-1).kind,'complete')
  assert.equal(events.at(-1).woke,true)
  assert.deepEqual(device.sent,[7,7,7,5,68,68])
})

test('unknown status stops without retries', async () => {
  const {device,session,events} = harness()
  device.online = 2
  await session.read()
  assert.match(events.at(-1).message,/Unknown keyboard status/)
  assert.deepEqual(device.sent,[7])
})

test('cancel a wake wait and retry with the same permission', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {session,device,events,picks} = harness()
  device.online = 0
  const scan = session.read()
  await tick(t,0)
  session.cancel()
  await scan
  await tick(t,20000)
  assert.equal(events.at(-1).kind,'cancelled')
  assert.deepEqual(device.sent,[7])
  assert.equal(device.opened,false)
  device.online = 1
  const retry = session.read()
  await tick(t,20,50,150)
  await retry
  assert.equal(picks(),1)
  assert.equal(events.at(-1).kind,'complete')
})

test('unplug during partial data, ignore unrelated connections and re-identify on explicit read', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {device,session,events,plug,picks} = harness()
  device.lighting = () => device.emit(response(68,Array(14).fill(0),0,10))
  const scan = session.read()
  await tick(t,20,50,0)
  plug('disconnect',new Receiver())
  assert.equal(events.at(-1).kind,'reading')
  plug('disconnect')
  await scan
  assert.equal(events.at(-1).kind,'disconnected')
  assert.equal(device.opened,false)
  assert.equal(getEventListeners(device,'inputreport').length,0)
  const other = new Receiver()
  other.vendorId = 1
  plug('connect',other)
  assert.equal(session.selected,false)
  const fresh = new Receiver()
  plug('connect',fresh)
  assert.equal(events.at(-1).kind,'reconnected')
  assert.deepEqual(fresh.sent,[])
  const retry = session.read()
  await tick(t,20,50,150)
  await retry
  assert.deepEqual(fresh.sent,[7,5,68,68])
  assert.equal(events.at(-1).kind,'complete')
  assert.equal(picks(),1)
  plug('disconnect',fresh)
  assert.equal(events.at(-1).kind,'disconnected')
  assert.equal(session.selected,false)
})

test('a delayed open from a disconnected session cannot publish after reconnect', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {session,device,plug,events} = harness()
  const pending = Promise.withResolvers()
  device.open = async () => { await pending.promise; device.opened = true }
  const old = session.read()
  await tick(t,0)
  plug('disconnect')
  const replacement = new Receiver()
  plug('connect',replacement)
  const retry = session.read()
  await tick(t,20,50,150)
  await retry
  const count = events.length
  pending.resolve()
  await old
  assert.equal(events.length,count)
  assert.equal(events.at(-1).kind,'complete')
  assert.deepEqual(device.sent,[])
  assert.equal(device.opened,false)
})

test('three complete scans re-open, re-identify and close each time without overlapping', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {session,device,events,picks} = harness()
  const sequence = []
  device.open = async () => { sequence.push('open'); device.opened = true }
  device.close = async () => { sequence.push('close'); device.opened = false }
  const scan = session.read(3)
  await session.read()
  await tick(t,20,50,150,600,20,50,150,600,20,50,150)
  await scan
  assert.equal(picks(),1)
  assert.deepEqual(sequence,Array(3).fill(['open','close']).flat())
  assert.deepEqual(device.sent,Array(3).fill([7,5,68,68]).flat())
  assert.equal(events.at(-1).total,3)
  assert.equal(events.filter(e=>e.kind==='complete').length,1)
})

test('a different block between stable pairs stops the series', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {session,device,events} = harness()
  device.lighting = () => {
    for (let i=0;i<10;i++) device.emit(response(68,flat(device.sent.length>4?1:0)(i,i===9?2:14),i,10))
  }
  const scan = session.read(3)
  await tick(t,20,50,150,600,20,50,150)
  await scan
  assert.match(events.at(-1).message,/between scans/)
  assert.equal(events.some(e=>e.kind==='complete'),false)
  assert.equal(device.sent.length,8)
})

test('another tab holding the receiver lock prevents device access', async () => {
  const {session,device,events} = harness(new Receiver(),{
    request: async (name,options,run) => {
      assert.equal(options.ifAvailable,true)
      return run(null)
    }
  })
  await session.read()
  assert.match(events.at(-1).message,/Another tab/)
  assert.deepEqual(device.sent,[])
})

test('page hide invalidates a late selection without opening the device', async () => {
  const {session,hid,device,events} = harness()
  const chooser = Promise.withResolvers()
  hid.requestDevice = () => chooser.promise
  const read = session.read()
  session.clear()
  chooser.resolve([device])
  await read
  assert.equal(events.at(-1).kind,'cleared')
  assert.equal(session.selected,false)
  assert.deepEqual(device.sent,[])
})

test('disconnect while the handle is closing prevents stale completion', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {device,session,events,plug} = harness()
  const closing = Promise.withResolvers()
  device.close = async () => { await closing.promise; device.opened = false }
  const scan = session.read()
  await tick(t,20,50,150,0)
  plug('disconnect')
  closing.resolve()
  await scan
  assert.equal(events.at(-1).kind,'disconnected')
  assert.equal(events.some(e=>e.kind==='complete' || e.step===4),false)
})

test('each scan checks the model again even after initial success', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const {session,device,events} = harness()
  const scan = session.read(3)
  await tick(t,20,50,150,0)
  device.tag[5] = 34
  await tick(t,600,20)
  await scan
  assert.equal(events.at(-1).kind,'error')
  assert.deepEqual(device.sent,[7,5,68,68,7,5])
  assert.equal(device.opened,false)
})

test('direct Bluetooth skips dongle status, requires the MK75 tag and compares lighting twice', async () => {
  const device = new Receiver()
  device.productId = 0xfa07
  const hid = Object.assign(new EventTarget(), {requestDevice: async () => [device]})
  const events = []
  const session = new Session(hid, event => events.push(event), undefined, true)
  await session.read()
  assert.equal(session.transport, 'BT 5.0')
  assert.equal(events.at(-1).kind, 'complete')
  assert.deepEqual(device.sent, [5, 68, 68])
  device.tag[5] = 0
  await session.read()
  assert.equal(events.at(-1).kind, 'error')
  assert.deepEqual(device.sent, [5, 68, 68, 5])
  assert.equal(device.opened, false)
})
