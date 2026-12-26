import {customSelect, syncSelect} from './custom-select.ts'
import {$, btn, button, el, flash, icon, options} from './dom.ts'
import {EXTRA_KEY_NAMES, KEY_NAMES, MACRO_PREFIX} from '../key-actions.ts'
import {macroProblem} from '../hardware/profile-mapper.ts'
import {MAX_MACRO_BYTES} from '../protocol/index.ts'
import {keys} from './keyboard-renderer.ts'
import {bytes, loops, loopCodes, type Step} from './mk75-data.ts'
import {press, release, releaseSource} from './lighting-engine.ts'
import {p, change} from './profiles.ts'
import {MAX_MACRO_STEPS} from './storage.ts'
import {playKeyDown, playKeyUp} from './switch-audio.ts'
const names = [...KEY_NAMES.values(), ...EXTRA_KEY_NAMES].filter(name => name !== KEY_NAMES.get('FN'))
let mi = 0
export function resetMacro() {
  mi = 0
}
export function stopOnInput() {
  if (playing && macro().loop === 2) stop()
}
// Macro playback only drives the preview. No operating system key events are dispatched.
const macro = () => p.macros[mi]
export let playing = false
let timer: number
export function stop() {
  clearTimeout(timer)
  playing = false
  releaseSource('macro')
  $('simulate').textContent = macro().loop === 4 ? 'Hold to simulate' : 'Simulate'
  $('timeline').querySelector('.active')?.classList.remove('active')
}
function play() {
  if (playing) {
    stop()
    return
  }
  const m = macro()
  if (!m.steps.length) return
  let index = 0,
    count = 0
  playing = true
  $('simulate').textContent = m.loop === 4 ? 'Release' : 'Stop'
  function next() {
    $('timeline').querySelector('.active')?.classList.remove('active')
    if (index === m.steps.length) {
      releaseSource('macro')
      index = 0
      if (++count >= m.cycles && m.loop === 1) {
        stop()
        return
      }
    }
    const [type, value] = m.steps[index]
    $('timeline').children[index++].classList.add('active')
    if (type !== 1) {
      const k = [...keys.values()].find((k) => k.desc === value)
      if (k) {
        if (type === 0) {
          press(k, 'macro')
          playKeyDown(k.width)
        } else {
          release(k, 'macro')
          playKeyUp(k.width)
        }
      }
    }
    timer = setTimeout(next, type === 1 ? Math.max(1, value) : 95)
  }
  next()
}
$('simulate').onclick = () => {
  if (macro().loop !== 4) play()
}
$('simulate').onpointerdown = (e) => {
  if (macro().loop === 4) {
    $('simulate').setPointerCapture(e.pointerId)
    play()
  }
}
$('simulate').onlostpointercapture = () => {
  if (macro().loop === 4) stop()
}
$('simulate').onkeydown = (e) => {
  if (!e.repeat && macro().loop === 4 && [' ', 'Enter'].includes(e.key)) play()
}
$('simulate').onkeyup = () => {
  if (macro().loop === 4) stop()
}
function updateBudget() {
  const size = bytes(p.macros)
  $('meter').value = size
  $('budget').textContent = size + ` / ${MAX_MACRO_BYTES} B`
  btn('addStep').disabled = size + 4 > MAX_MACRO_BYTES || macro().steps.length >= MAX_MACRO_STEPS
  btn('newMacro').disabled = p.macros.length >= 100 || size + 80 > MAX_MACRO_BYTES
  btn('simulate').disabled = !macro().steps.length || size > MAX_MACRO_BYTES
  const problem = macroProblem(macro())
  $('macroProblem').textContent = problem ? `Cannot be stored yet. ${problem}.` : ''
}
function number(e: HTMLInputElement, n: number, min: number, max: number) {
  e.type = 'number'
  e.min = String(min)
  e.max = String(max)
  e.value = String(n)
  return e
}
function bounded(e: HTMLInputElement) {
  const n = Math.min(+e.max, Math.max(+e.min, Math.round(+e.value)))
  e.value = String(n)
  return n
}
/** Rebuilds the rows from step `from` on. Rows before it stay, so an edit near the end of a long macro is cheap. */
function drawSteps(from: number) {
  const {steps} = macro(),
    timeline = $('timeline')
  while (timeline.children.length > from) timeline.lastElementChild!.remove()
  timeline.append(...steps.slice(from).map((_, i) => stepRow(steps, from + i)))
}
function stepRow(steps: Step[], i: number) {
  const [type, val] = steps[i],
    row = el('div', 'step'),
    kind = el('select'),
    v = el(type === 1 ? 'input' : 'select')
  kind.ariaLabel = 'Step ' + (i + 1)
  options(kind, loops)
  kind.selectedIndex = type
  kind.onchange = () => {
    const t = kind.selectedIndex
    if (type === 1 && t !== 1 && bytes(p.macros) > MAX_MACRO_BYTES - 4) {
      kind.selectedIndex = 1
      syncSelect(kind)
      flash('Macro budget reached')
      return
    }
    stop()
    steps[i] = t === 1 ? [1, 200] : [t === 0 ? 0 : 2, type === 1 ? 'Space' : String(steps[i][1])]
    change()
    const focused = row.contains(document.activeElement)
    const next = stepRow(steps, i)
    row.replaceWith(next)
    updateBudget()
    if (focused) next.querySelector<HTMLButtonElement>('.select-trigger')?.focus()
  }
  if (type === 1) {
    number(v as HTMLInputElement, val, 1, 1048575)
    v.ariaLabel = 'Delay in milliseconds'
  } else {
    options(v as HTMLSelectElement, [val])
    v.ariaLabel = 'Event key'
  }
  v.onchange = () => {
    stop()
    steps[i][1] = type === 1 ? bounded(v as HTMLInputElement) : v.value
    change()
    updateBudget()
  }
  const del = button(
    '',
    () => {
      stop()
      steps.splice(i, 1)
      change()
      drawSteps(i)
      updateBudget()
    },
    'flat',
  )
  del.ariaLabel = 'Remove step ' + (i + 1)
  del.append(icon('x'))
  row.append(el('small', 'mono', String(i + 1).padStart(2, '0')), kind, v, del)
  customSelect(kind)
  if (v instanceof window.HTMLSelectElement) {
    customSelect(v, () => {
      const {value} = v
      options(v, names)
      v.value = value
    })
  }
  return row
}
export function macroPanel() {
  stop()
  const m = macro()
  options(
    $('macroList'),
    p.macros.map((x) => x.name),
  )
  $('macroList').selectedIndex = mi
  $('macroName').value = m.name
  btn('deleteMacro').disabled = p.macros.length === 1
  $('loop').selectedIndex = loopCodes.indexOf(m.loop)
  syncSelect($('macroList'))
  syncSelect($('loop'))
  $('cycles').hidden = m.loop !== 1
  $('cycles').value = String(m.cycles)
  $('timeline').replaceChildren()
  drawSteps(0)
  updateBudget()
  const label = MACRO_PREFIX + m.name
  const uses = p.maps.flatMap((map, layer) =>
    Object.keys(map).filter(id => map[id] === label).map(id => (layer ? 'FN1 ' : '') + KEY_NAMES.get(id)))
  $('macroUse').textContent = uses.length ? `Plays on ${uses.join(', ')}` : 'Not on any key yet'
}
$('addStep').onclick = () => {
  stop()
  const a = macro().steps,
    prev = a.at(-1)
  a.push(
    !prev || prev[0] === 2
      ? [0, 'Space']
      : prev[0] === 0
        ? [1, 150]
        : [2, String(a.findLast((x) => x[0] === 0)?.[1] || 'Space')],
  )
  change()
  drawSteps(a.length - 1)
  updateBudget()
  $('timeline').lastElementChild!.scrollIntoView({block: 'nearest'})
}
$('macroList').onchange = () => {
  mi = $('macroList').selectedIndex
  macroPanel()
}
$('newMacro').onclick = () => {
  let n = 1
  while (p.macros.some((x) => x.name === 'Macro ' + n)) n++
  mi =
    p.macros.push({
      name: 'Macro ' + n,
      loop: 1,
      cycles: 1,
      steps: [
        [0, 'A'],
        [1, 250],
        [2, 'A'],
      ],
    }) - 1
  change()
  macroPanel()
  $('macroName').select()
}
function references(old: string, name?: string) {
  for (const map of p.maps)
    for (const id of Object.keys(map))
      if (map[id] === MACRO_PREFIX + old) {
        if (name) map[id] = MACRO_PREFIX + name
        else delete map[id]
      }
}
$('macroName').onchange = () => {
  const m = macro(),
    name = $('macroName').value.trim()
  if (
    !name ||
    p.macros.some((x) => x !== m && x.name === name) ||
    bytes(p.macros) + 2 * (name.length - m.name.length) > MAX_MACRO_BYTES
  )
    flash('Choose a unique name within the profile budget')
  else {
    references(m.name, name)
    m.name = name
    change()
  }
  macroPanel()
}
$('deleteMacro').onclick = () => {
  references(macro().name)
  p.macros.splice(mi, 1)
  mi = 0
  change()
  macroPanel()
}
$('loop').onchange = () => {
  macro().loop = loopCodes[$('loop').selectedIndex]
  change()
  macroPanel()
}
$('cycles').onchange = () => {
  stop()
  macro().cycles = bounded($('cycles'))
  change()
}
