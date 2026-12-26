import {$, icon} from './dom.ts'
import {keys, type Key} from './keyboard-renderer.ts'
import {fixed} from './mk75-data.ts'
import {p} from './profiles.ts'
let paused = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true,
  phase = 0,
  lastTime = 0
function playState() {
  $('pause').replaceChildren(icon(paused ? 'play' : 'pause'))
  $('pause').ariaLabel = $('pause').title = paused ? 'Resume animation' : 'Pause animation'
}
export function resumeAnimation() {
  if (!paused) return
  paused = false
  playState()
  redraw()
}
$('pause').onclick = () => {
  paused = !paused
  playState()
  redraw()
}
playState()
let pulses: {x: number; y: number; start: number}[] = []
const clamp = (v: number) => Math.max(0, Math.min(1, v)),
  wave = (a: number) => 0.5 + 0.5 * Math.sin(a),
  fract = (a: number) => a - Math.floor(a)
// A single low-resolution plate handles animated light. Leave key geometry,
// shadows and labels on their own stationary layer above the canvas.
let paintRevision = 0
export function invalidatePaint() {
  paintRevision++
  redraw()
}
let draw: FrameRequestCallback | undefined
let queued = false
/**
 * Draws the board on the next frame. Frames repeat on their own only while something moves,
 * so call this after any change to the draft's lighting, the open tab or a key press.
 */
export function redraw() {
  if (queued || !draw) return
  queued = true
  window.requestAnimationFrame(draw)
}
export function animate(painting: () => boolean) {
  if (!window.requestAnimationFrame) return
  const plate = document.createElement('canvas')
  plate.width = 435
  plate.height = 186
  plate.className = 'light-plate'
  $('board').insertBefore(plate, keys.get('Escape')!.b)
  const context = plate.getContext('2d')
  const mask = plate.cloneNode() as HTMLCanvasElement
  const brush = mask.getContext('2d')
  if (!context || !brush) return
  const ctx = context
  // Bake the falloff once. Coordinates are in 25-pixel key units.
  const glow = brush.createRadialGradient(0, 0, 0, 0, 0, 1)
  glow.addColorStop(0, '#000')
  glow.addColorStop(0.45, '#000d')
  glow.addColorStop(0.78, '#0006')
  glow.addColorStop(1, '#0000')
  brush.fillStyle = glow
  const lights = Array.from(keys.values(), (k) => {
    const {x, y, width} = k
    const left = (x - width / 2) * 25 - 1.5
    const top = y * 25 - 2
    const w = width * 25 + 3
    brush.translate(x * 25, top + 21)
    brush.scale(w * 0.62, 22)
    brush.fillRect(-1, -1, 2, 1.36)
    brush.resetTransform()
    return {
      k, x, y, left, top, w,
      r: Math.hypot(x - 8, y - 4),
      a: Math.atan2(y - 4, x - 8),
      s: fract(Math.sin(x * 2.71 + y * 13.12) * 438.1),
    }
  })
  let hex = ''
  let rgb = ''
  let previous = ''
  const interval = 1000 / 30
  let nextFrame = 0

  function tick(now: number) {
    queued = false
    if (document.querySelector('dialog[open]')) return // The board is dimmed and out of reach. Closing it redraws.
    if (now + 0.5 < nextFrame) {
      redraw()
      return
    }
    nextFrame = (now - nextFrame >= interval ? now : nextFrame) + interval
    const l = p.light,
      m = painting() ? 18 : l.mode,
      speedIdx = Math.min(4, Math.max(0, Math.round(l.speed))),
      pulseMs = [1250, 950, 720, 520, 360][speedIdx],
      rippleRate = [9, 12, 15, 19, 24][speedIdx],
      dt = Math.min(100, now - lastTime)
    lastTime = now
    if (!paused) phase += dt * [0.00038, 0.00085, 0.0016, 0.0028, 0.0046][speedIdx]
    const t = phase,
      ambient = m !== 19 && (m === 18 || l.bright > 0)
    pulses = pulses.filter((q) => now - q.start < pulseMs)
    const animated = (m > 0 && m < 18 && m !== 11) || p.side === 1 || p.side === 2 || p.side === 4
    if (pulses.length || (animated && !paused)) redraw()
    const frame = [
      m,
      painting(),
      l.bright,
      speedIdx,
      l.color,
      l.colorful,
      p.side,
      m === 18 ? paintRevision : 0,
      animated ? phase : 0,
    ].join()
    if (frame === previous && !pulses.length) return
    previous = pulses.length ? '' : frame
    ctx.clearRect(0, 0, plate.width, plate.height)
    if (l.color !== hex) {
      hex = l.color
      const value = parseInt(hex.slice(1), 16)
      rgb = [value >> 16, (value >> 8) & 255, value & 255].join(',')
    }
    const spectrum = l.colorful || fixed(m)
    // Per-key colors have their own brightness. The paint tab always shows them in full.
    ctx.globalAlpha = m === 18 && !painting() ? l.bright / 4 : 1
    for (const {k, x, y, left, top, w, r, a, s} of lights) {
      let v = 1,
        h = x * 19 + y * 9 - t * 46
      switch (m) {
        case 0:
          h = x * 20
          break
        case 1:
          v = 0.08 + 0.92 * wave(t * 1.9)
          h = t * 39
          break
        case 2:
          h = x * 26 + Math.sin(y + t) * 48 - t * 75
          break
        case 3:
          v = wave(y * 1.7 - t * 2 + x * 7) ** 5
          h = 190 + v * 60
          break
        case 4:
          v = fract(s + t * 0.57) ** 7
          break
        case 5:
          v = 0.45 + 0.55 * wave(x * 0.6 + t + y * 0.43)
          h = 185 + 80 * Math.sin(a + t)
          break
        case 6:
          v = 0.08 + wave(r * 1.8 - t * 4) ** 4
          break
        case 7:
          v = wave(t * 3 + s * 26) ** 9
          break
        case 8:
          v = 1 - wave(x * 0.53 - t * 2) ** 2
          break
        case 9:
          v = fract((Math.floor(y) % 2 ? x : 17 - x) / 17 - t * 0.44) ** 5
          break
        case 10:
          v = 0.72 + 0.28 * wave(x * 0.6 + y * 0.8 - t * 2)
          h = x * 20 + y * 6 - t * 59
          break
        case 11:
          v = 0.025
          break
        case 12:
          v = 0.05 + 0.95 * clamp(1 - Math.abs(y - 4 + 2 * Math.sin(x * 0.65 - t * 2)) / 2)
          break
        case 13:
          v = wave(y * 2.1 - t * 5) ** 10
          break
        case 14:
          v = 0.1 + 0.9 * wave(a * 4 + t * 3) ** 3
          h = a * 57 + t * 55
          break
        case 15:
          v = fract(y * 0.14 - t * 0.54 + Math.sin(x * 3) * 0.2) ** 2
          h = 180 + y * 25 - t * 80
          break
        case 16:
          v = wave(r - t * 3) ** 2
          h = r * 42 - t * 80
          break
        case 17:
          v = fract((x + y) / 20 - t * 0.4) ** 6
          break
        case 19:
          v = 0
      }
      const color =
        m === 18
          ? p.paint[k.id] || 'transparent'
          : !ambient
            ? 'transparent'
            : spectrum
              ? `hsl(${Math.round(h)} 100% ${Math.round(15 * l.bright * v)}%)`
              : `rgba(${rgb},${clamp(0.32 * l.bright * v)})`
      if (m === 18 && color !== k.color) {
        k.b.style.setProperty('--paint', color)
        k.color = color
      }
      if (color === 'transparent') continue
      ctx.fillStyle = color
      ctx.fillRect(left, top, w, 29)
      if (m === 18) continue
      for (const q of pulses) {
        const age = (now - q.start) / pulseMs
        const d = Math.hypot(q.x - x, q.y - y)
        const power = clamp(1 - Math.abs(d - age * rippleRate) / 2.1) * (1 - age)
        if (power > 0) {
          ctx.fillStyle = `rgba(255,255,255,${power * 0.92})`
          ctx.fillRect(left, top, w, 29)
        }
      }
    }

    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(mask, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    const pulseAlpha = (0.18 + 0.82 * (0.5 + 0.5 * Math.sin(t * 2.8))).toFixed(3)
    for (const [i, id] of ['left', 'right'].entries()) {
      // Live MK75 byte 0x12 side-light modes: 0=Off, 1=Wave, 2=Cycle, 3=Solid, 4=Pulse
      const strip = [
        'transparent',
        'hsl(' + (t * 76 + i * 152) + ' 100% 60%)',
        'hsl(' + t * 48 + ' 100% 58%)',
        l.color,
        `rgba(${rgb},${pulseAlpha})`,
      ][p.side] ?? 'transparent'
      $(id).style.setProperty('--rgb', strip)
    }
  }
  draw = tick
  document.addEventListener('close', redraw, true) // Sent by a dialog
  redraw()
}
const held = new Map<Key, Set<string>>()
export function press(k: Key, source = 'tap') {
  if (!held.has(k)) held.set(k, new Set())
  held.get(k)!.add(source)
  clearTimeout(k.returnTimer)
  k.downAt = performance.now()
  k.b.classList.add('pressed')
  pulses.push({x: k.x, y: k.y, start: performance.now()})
  pulses = pulses.slice(-4)
  redraw()
  if (source === 'tap') setTimeout(() => release(k, source), 145)
}
export function release(k: Key, source: string) {
  const active = held.get(k)
  if (!active?.delete(source) || active.size) return
  const remaining = 105 - (performance.now() - k.downAt)
  if (remaining > 0 && source !== 'macro')
    k.returnTimer = setTimeout(() => k.b.classList.remove('pressed'), remaining)
  else k.b.classList.remove('pressed')
}
export function releaseSource(s: string) {
  for (const k of held.keys()) release(k, s)
}
