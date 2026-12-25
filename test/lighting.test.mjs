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
function frame() {
  drawn = []
  nextFrame(now += 1000)
  return drawn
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
  const {paint, light} = app.getCurrentProfile()
  const colors = Object.values(paint).sort()
  assert.ok(paint.Q)
  const glow = () => frame().map(({color}) => color).sort()
  assert.deepEqual(glow(), colors)
  assert.equal(document.querySelectorAll('.cap.painted').length, colors.length)

  click('[data-tab=lighting]')
  assert.deepEqual(glow(), colors, 'every painted key still glows in its own color')
  assert.equal(document.querySelectorAll('.cap.painted').length, 0)
  light.bright = 2
  assert.ok(frame().every(({alpha}) => alpha === 0.5), 'the glow follows the brightness')
})
