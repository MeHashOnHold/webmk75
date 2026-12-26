import test from 'node:test'
import assert from 'node:assert/strict'

// Stands in for the browser's worker. `answer` finishes a wait the way the real worker would.
const sent = []
let port
globalThis.Worker = class {
  constructor() { port = this }
  postMessage(message) { sent.push(message) }
}
const answer = ({id}) => port.onmessage({data: id})
const {after} = await import('../src/timer.ts')
const {delay} = await import('../src/shared.ts')

test('a wait ends on the worker while the page timer is held back', async t => {
  t.mock.timers.enable({apis: ['setTimeout']}) // Never ticks, like the timers of a hidden page
  let done = false
  const wait = delay(30).then(() => { done = true })
  assert.equal(sent.at(-1).ms, 30)
  assert.equal(done, false)
  answer(sent.at(-1))
  await wait
  assert.equal(done, true)
})

test('the page timer ends a wait when the worker stays silent, and each task runs once', t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  let runs = 0
  after(30, () => runs++)
  t.mock.timers.tick(30)
  assert.equal(runs, 1)
  answer(sent.at(-1))
  assert.equal(runs, 1)
})

test('a cancelled wait never runs', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  after(30, () => assert.fail('ran after cancel'))()
  answer(sent.at(-1))
  const stop = new AbortController()
  const wait = delay(30, stop.signal)
  stop.abort(Error('stopped'))
  answer(sent.at(-1))
  t.mock.timers.tick(30)
  await assert.rejects(wait, /stopped/)
})
