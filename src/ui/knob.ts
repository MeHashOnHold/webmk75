import {$, all, icon, flash, selectOne, setText} from './dom.ts'
import {OFF} from './mk75-data.ts'
import {p, change, endGesture} from './profiles.ts'
import {playKnobTick} from './switch-audio.ts'
let brightness = false,
  volume = 68,
  previous = 68,
  lastTickVolume = 68,
  shownIcon = ''
const dial = $('dial')
function value() {
  return brightness ? p.light.bright * 25 : volume
}
export function syncKnob() {
  const n = value()
  $('knob').setAttribute('aria-pressed', String(brightness))
  $('knob').ariaLabel = 'Knob brightness mode'
  $('knob').ariaDescription = (brightness ? 'Brightness ' : 'Volume ') + n + '%'
  selectOne('knobModes', brightness ? 1 : 0)
  setText($('knobMode'), brightness ? 'Brightness ' : 'Volume ')
  setText($('knobValue'), n + '%')
  const name = brightness ? 'sun' : volume ? 'volume' : 'mute'
  if (name !== shownIcon) dial.replaceChildren(icon(shownIcon = name))
  dial.style.setProperty('--turn', n * 2.7 - 135 + 'deg')
  dial.ariaLabel = 'Preview ' + (brightness ? 'brightness' : 'volume') + ' ' + n + '%'
  dial.title =
    'Click to toggle ' + (brightness ? 'brightness' : 'mute') + ' · Drag, scroll or use arrow keys to rotate'
}
export function setupKnob(refresh: () => void) {
  all('#knobModes button').forEach((button, i) => {
    button.onclick = () => {
      brightness = i === 1
      syncKnob()
    }
  })
  $('knob').onclick = () => {
    brightness = !brightness
    syncKnob()
  }
  function rotate(n: number, fromDrag = false) {
    const prev = value()
    n = Math.round(Math.min(100, Math.max(0, n)))
    if (brightness) {
      if (p.light.mode === OFF) {
        flash('Brightness unavailable for this effect')
        return
      }
      const nextBright = Math.round(n / 25)
      if (nextBright !== p.light.bright) {
        p.light.bright = nextBright
        change(fromDrag ? 'knob' : undefined)
        refresh()
        playKnobTick()
      }
    } else {
      volume = n
      if (volume !== prev) {
        if (!fromDrag || Math.abs(volume - lastTickVolume) >= 3) {
          playKnobTick()
          lastTickVolume = volume
        }
      }
    }
    syncKnob()
  }
  let drag: number[] | null = null,
    moved = false
  $('dial').onpointerdown = (e) => {
    drag = [e.clientX, e.clientY, value()]
    lastTickVolume = volume
    moved = false
    dial.setPointerCapture(e.pointerId)
  }
  $('dial').onpointermove = (e) => {
    if (!drag) return
    const delta = e.clientX - drag[0] + drag[1] - e.clientY
    if (Math.abs(delta) > 2 || moved) {
      moved = true
      rotate(drag[2] + delta * (brightness ? 1 : 0.5), true)
    }
  }
  $('dial').onlostpointercapture = () => {
    drag = null
    endGesture()
  }
  $('dial').onclick = (e) => {
    if (moved && e.detail) return
    if (brightness) {
      if (p.light.mode === OFF) {
        brightness = false
        syncKnob()
        return
      }
      rotate(value() ? 0 : 100)
    } else {
      if (volume) previous = volume
      rotate(value() ? 0 : previous)
    }
  }
  $('dial').onwheel = (e) => {
    e.preventDefault()
    rotate(value() - Math.sign(e.deltaY) * (brightness ? 25 : 3))
  }
  $('dial').onkeydown = (e) => {
    if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      rotate(value() + (/Up|Right/.test(e.key) ? 1 : -1) * (brightness ? 25 : 2))
    }
  }

  syncKnob()
}
