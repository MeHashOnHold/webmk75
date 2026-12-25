import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {
  disposeAudio,
  isSoundEnabled,
  playKeyDown,
  playKeyUp,
  playKnobTick,
  setSoundEnabled,
} from '../src/ui/switch-audio.ts'
import {createBrandIcon} from '../src/ui/brand-icon.ts'

function withAudioGlobals(t, overrides) {
  const keys = ['AudioContext', 'webkitAudioContext']
  const originals = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  for (const k of keys) {
    if (k in overrides && overrides[k] !== undefined) {
      Object.defineProperty(globalThis, k, {value: overrides[k], configurable: true, writable: true})
    } else {
      delete globalThis[k]
    }
  }
  t.after(() => {
    disposeAudio()
    setSoundEnabled(false)
    for (const k of keys) {
      if (originals[k]) Object.defineProperty(globalThis, k, originals[k])
      else delete globalThis[k]
    }
  })
}

function createMockAudioContext(state = 'running') {
  const oscillators = []
  const bufferSources = []
  const filters = []
  let closed = false
  let resumed = 0

  function makeParam() {
    const calls = []
    return {
      calls,
      setValueAtTime(value, time) {
        calls.push(['set', value, time])
      },
      linearRampToValueAtTime(value, time) {
        calls.push(['linear', value, time])
      },
      exponentialRampToValueAtTime(value, time) {
        calls.push(['exp', value, time])
      },
    }
  }

  class MockAudioContext {
    constructor() {
      this.state = state
      this.currentTime = 1.25
      this.sampleRate = 44100
      this.destination = {kind: 'destination'}
    }
    createOscillator() {
      const osc = {
        type: 'sine',
        frequency: makeParam(),
        connected: [],
        startedAt: null,
        stoppedAt: null,
        connect(dest) {
          osc.connected.push(dest)
        },
        start(t) {
          osc.startedAt = t
        },
        stop(t) {
          osc.stoppedAt = t
        },
      }
      oscillators.push(osc)
      return osc
    }
    createGain() {
      return {
        gain: makeParam(),
        connect() {},
      }
    }
    createBiquadFilter() {
      const filter = {
        type: 'lowpass',
        frequency: makeParam(),
        Q: makeParam(),
        connect() {},
      }
      filters.push(filter)
      return filter
    }
    createBuffer(channels, length, sampleRate) {
      const data = new Float32Array(length)
      return {
        channels,
        length,
        sampleRate,
        getChannelData() {
          return data
        },
      }
    }
    createBufferSource() {
      const src = {
        buffer: null,
        startedAt: null,
        stoppedAt: null,
        connect() {},
        start(t) {
          src.startedAt = t
        },
        stop(t) {
          src.stoppedAt = t
        },
      }
      bufferSources.push(src)
      return src
    }
    resume() {
      resumed++
      return Promise.resolve()
    }
    close() {
      closed = true
      this.state = 'closed'
      return Promise.resolve()
    }
  }

  return {
    MockAudioContext,
    oscillators,
    bufferSources,
    filters,
    isClosed: () => closed,
    resumeCount: () => resumed,
  }
}

test('switch audio is muted by default and safely no-ops without AudioContext', (t) => {
  withAudioGlobals(t, {})
  assert.equal(isSoundEnabled(), false)

  setSoundEnabled(true)
  assert.equal(isSoundEnabled(), true)

  assert.doesNotThrow(() => playKeyDown())
  assert.doesNotThrow(() => playKeyDown(6.25))
  assert.doesNotThrow(() => playKeyUp(2))
  assert.doesNotThrow(() => playKnobTick())
  assert.doesNotThrow(() => disposeAudio())

  setSoundEnabled(false)
  assert.equal(isSoundEnabled(), false)
})

test('switch audio does not create or trigger nodes while muted or suspended', (t) => {
  let constructed = 0
  const mock = createMockAudioContext('suspended')
  class TrackingMock extends mock.MockAudioContext {
    constructor() {
      super()
      constructed++
    }
  }
  withAudioGlobals(t, {AudioContext: TrackingMock})

  playKeyDown()
  playKeyUp()
  playKnobTick()
  assert.equal(constructed, 0)
  assert.equal(mock.oscillators.length, 0)

  setSoundEnabled(true)
  assert.equal(constructed, 1)
  assert.equal(mock.resumeCount(), 1)

  playKeyDown()
  playKeyUp()
  playKnobTick()
  assert.equal(mock.oscillators.length, 0)
  assert.equal(mock.bufferSources.length, 0)
})

test('switch audio plays key down/up and knob tick with width pitch scaling when running', (t) => {
  const mock = createMockAudioContext('running')
  withAudioGlobals(t, {AudioContext: mock.MockAudioContext})

  setSoundEnabled(true)
  playKeyDown(1)
  playKeyDown(2)
  playKeyDown(6.25)
  playKeyUp(1)
  playKeyUp(6.25)
  playKnobTick()

  assert.equal(mock.oscillators.length, 6)
  assert.equal(mock.bufferSources.length, 6)
  assert.equal(mock.filters.length, 6)

  const startFreq = (index) => mock.oscillators[index].frequency.calls[0][1]
  // Wider keys resonate deeper on both downstroke and upstroke.
  assert.ok(startFreq(0) > startFreq(1), '2u key should be deeper than 1u key on keyDown')
  assert.ok(startFreq(1) > startFreq(2), '6.25u Space should be deeper than 2u key on keyDown')
  assert.ok(startFreq(3) > startFreq(4), '6.25u Space should be deeper than 1u key on keyUp')
  // Upstroke is higher-pitched than downstroke.
  assert.ok(startFreq(3) > startFreq(0), 'keyUp should be higher-pitched than keyDown')
  // The detent has a deeper body than a 1u press and a damped low-mid transient.
  assert.equal(mock.oscillators[5].type, 'triangle')
  assert.ok(startFreq(5) >= 150 && startFreq(5) < startFreq(0))
  const [, end] = mock.oscillators[5].frequency.calls[1]
  assert.ok(end >= 65 && end <= 100)
  assert.equal(mock.filters[5].type, 'bandpass')
  const noise = mock.filters[5].frequency.calls[0][1]
  assert.ok(noise >= 500 && noise <= 950)

  for (const osc of mock.oscillators) {
    assert.equal(osc.startedAt, 1.25)
    assert.ok(osc.stoppedAt > osc.startedAt)
  }
  for (const src of mock.bufferSources) {
    assert.ok(src.buffer)
    assert.equal(src.startedAt, 1.25)
    assert.ok(src.stoppedAt > src.startedAt)
  }

  disposeAudio()
  assert.equal(mock.isClosed(), true)
})

test('switch audio supports webkitAudioContext fallback and swallows runtime errors', (t) => {
  const mock = createMockAudioContext('running')
  withAudioGlobals(t, {webkitAudioContext: mock.MockAudioContext})
  setSoundEnabled(true)
  playKnobTick()
  assert.equal(mock.oscillators.length, 1)
  disposeAudio()

  class BrokenAudioContext {
    constructor() {
      throw new Error('blocked')
    }
  }
  withAudioGlobals(t, {AudioContext: BrokenAudioContext})
  setSoundEnabled(true)
  assert.doesNotThrow(() => playKeyDown())
  assert.doesNotThrow(() => playKeyUp())
  assert.doesNotThrow(() => playKnobTick())
  assert.doesNotThrow(() => disposeAudio())
})

test('createBrandIcon builds an accessible beveled SVG without innerHTML', (t) => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  const {window} = dom
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {value: window.document, configurable: true})
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else delete globalThis.document
    window.close()
  })

  const innerHtmlDescriptor = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML')
  let innerHtmlWrites = 0
  Object.defineProperty(window.Element.prototype, 'innerHTML', {
    configurable: true,
    get() {
      return innerHtmlDescriptor.get.call(this)
    },
    set(value) {
      innerHtmlWrites++
      return innerHtmlDescriptor.set.call(this, value)
    },
  })
  t.after(() => {
    Object.defineProperty(window.Element.prototype, 'innerHTML', innerHtmlDescriptor)
  })

  const svg = createBrandIcon()
  assert.equal(svg.tagName.toLowerCase(), 'svg')
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg')
  assert.equal(svg.getAttribute('aria-hidden'), 'true')
  assert.equal(innerHtmlWrites, 0, 'createBrandIcon must not use innerHTML')
  verifyBrand(svg)
})

function verifyBrand(svg) {
  assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg')
  assert.equal(svg.getAttribute('viewBox'), '0 0 96 96')
  assert.equal(svg.querySelector('text').textContent, 'MK75')
  assert.ok(svg.querySelectorAll('linearGradient').length >= 4)
  assert.ok(svg.querySelector('text ~ path'), 'chassis overlaps lettering')
  assert.ok(svg.querySelector('g circle'), 'rotary knob')
  assert.ok(svg.querySelectorAll('g rect').length >= 12, 'keycaps')
  for (const color of ['#1c2223', '#2c3536', '#75c6b7', '#ffae4c', '#d8f7f0']) {
    assert.ok(svg.querySelector('[fill="' + color + '"], [stop-color="' + color + '"]'), color)
  }
}

test('public/favicon.svg is a standalone dark green and orange MK75 emblem', (t) => {
  const favicon = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8')
  const {window} = new JSDOM(favicon, {contentType: 'image/svg+xml'})
  t.after(() => window.close())
  verifyBrand(window.document.documentElement)
  assert.doesNotMatch(favicon, /<script/i)
})
