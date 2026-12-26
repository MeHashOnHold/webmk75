import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'

// Draws real preview frames onto a canvas that only records the colors used.
const saved = new Map()
let dom
let app
let nextFrame
let now = 0
let drawn = []
const click = (selector) => document.querySelector(selector).click()
const set = (selector, value) => {
  const input = document.querySelector(selector)
  input.value = value
  input.dispatchEvent(new dom.window.Event('input', {bubbles: true}))
}
// Runs the frame the preview asked for. Nothing asked for means the preview is at rest.
function frame() {
  assert.ok(nextFrame, 'the preview asked for a frame')
  const run = nextFrame
  nextFrame = undefined
  drawn = []
  run(now += 1000)
  return drawn
}
function settle() {
  for (let left = 10; nextFrame && left; left--) frame()
  assert.equal(nextFrame, undefined, 'the preview comes to rest')
}
before(async () => {
  dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
  dom.window.requestAnimationFrame = (run) => { nextFrame = run }
  dom.window.HTMLCanvasElement.prototype.getContext = () => ({
    createRadialGradient: () => ({addColorStop() {}}),
    translate() {}, scale() {}, resetTransform() {}, clearRect() {}, drawImage() {},
    fillRect() { drawn.push({color: this.fillStyle, alpha: this.globalAlpha}) },
  })
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, Option: dom.window.Option, navigator: {},
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {value, configurable: true})
  }
  app = await import('../src/ui/app.ts')
  await (await import('../src/ui/profiles.ts')).ready
})
after(() => {
  for (const [key, original] of saved) {
    if (original) Object.defineProperty(globalThis, key, original)
    else delete globalThis[key]
  }
  dom.window.close()
})

test('Self-define glows in the painted colors, marked only while painting', () => {
  click('[data-tab=paint]')
  click('[data-key=Q]')
  const {paint} = app.getCurrentProfile()
  const colors = Object.values(paint).sort()
  assert.ok(paint.Q)
  const glow = () => frame().map(({color}) => color).sort()
  assert.deepEqual(glow(), colors)
  assert.equal(document.querySelectorAll('.cap.painted').length, colors.length)

  click('[data-tab=lighting]')
  assert.deepEqual(glow(), colors, 'every painted key still glows in its own color')
  assert.equal(document.querySelectorAll('.cap.painted').length, 0)
  click('[data-side="3"]') // Solid, so nothing moves
  settle()
  set('#bright', 2)
  assert.ok(frame().every(({alpha}) => alpha === 0.5), 'the glow follows the brightness')
})

test('The preview rests when nothing moves and wakes for edits, keys, play and closed dialogs', () => {
  click('[data-tab=lighting]')
  click('[data-mode="11"]') // A still effect
  click('[data-side="3"]')
  settle()
  set('#bright', 3)
  frame()
  settle()
  click('[data-key=Q]')
  frame()
  settle()

  click('[data-mode="1"]') // A moving effect
  for (let i = 0; i < 5; i++) frame()
  assert.ok(nextFrame, 'a playing effect keeps asking for frames')

  const dialog = document.querySelector('#preferences')
  dialog.setAttribute('open', '')
  assert.deepEqual(frame(), [], 'nothing is drawn behind a dialog')
  assert.equal(nextFrame, undefined)
  dialog.removeAttribute('open')
  dialog.dispatchEvent(new dom.window.Event('close'))
  assert.ok(frame().length, 'closing the dialog draws again')
  assert.ok(nextFrame, 'and the effect keeps playing')

  click('#pause')
  settle()
})
