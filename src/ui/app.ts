import {LED_OPTIONS, encodeKeyAction, isProtectedSlot, type Transport} from '../protocol/index.ts'
import {TRANSPORT_LABELS, type Power} from '../hardware/blocks.ts'
import {
  ACTION_GROUPS, EXTRA_KEY_NAMES, FN_LABELS, KEY_NAMES, KEY_SLOTS, MACRO_PREFIX, MODIFIERS,
  defaultBytes, formatAction, hidFromName, parseAction,
} from '../key-actions.ts'
import {setupDock, setupTransportSwitch} from './workspace.ts'
import {customSelect, syncSelect} from './custom-select.ts'
import {$, all, btn, button, el, flash, icon, on, options, range, selectOne, setText} from './dom.ts'
import {dropdown} from './themes.ts'
import {keys, codes, arrows, game, frow, type Key} from './keyboard-renderer.ts'
import {OFF, SELF_DEFINE, SLEEP_LABELS, palette, effects, order, initialLight, fixed, type Profile} from './mk75-data.ts'
import {
  p, change, endGesture, setupProfiles, undo, redo, canUndo, canRedo, loadHardwareLighting, loadHardwareProfile,
} from './profiles.ts'
import {playing, stop, stopOnInput, macroPanel, resetMacro} from './macros.ts'
import {animate, invalidatePaint, press, release, releaseSource, resumeAnimation} from './lighting-engine.ts'
import {setupKnob, syncKnob} from './knob.ts'
import {art} from './glyphs.ts'
import {createBrandIcon} from './brand-icon.ts'
import {disposeAudio, isSoundEnabled, playKeyDown, playKeyUp, setSoundEnabled} from './switch-audio.ts'
import {refreshReview, setReviewTransport} from './review.ts'

const tested = new Set<string>()
const pointerHeld = new Set<Key>()
let tab = 'lighting',
  layer = 0,
  selected = 'W',
  category = 0,
  brush = 0,
  paintColor = palette[1],
  painting = false,
  testing = false,
  typePaint = false,
  shownUses = ''

$('brandMark').replaceChildren(createBrandIcon())

function syncSoundUi() {
  const enabled = isSoundEnabled()
  const label = 'Key switch sound: ' + (enabled ? 'On' : 'Off')
  $('soundBtn').replaceChildren(icon(enabled ? 'volume' : 'mute'))
  on($('soundBtn'), enabled)
  $('soundBtn').ariaLabel = $('soundBtn').title = label
  on($('soundToggle'), enabled)
  $('soundState').textContent = enabled ? 'On' : 'Off'
}

function toggleSound() {
  setSoundEnabled(!isSoundEnabled())
  syncSoundUi()
}

$('soundBtn').onclick = toggleSound
$('soundToggle').onclick = toggleSound

function syncHistoryUi() {
  btn('undo').disabled = !canUndo()
  btn('redo').disabled = !canRedo()
}

btn('undo').onclick = () => {
  if (undo()) flash('Undone', 'hud')
}
btn('redo').onclick = () => {
  if (redo()) flash('Redone', 'hud')
}

type PowerReading = Power & {readonly at: number}
function syncBattery(transport?: Transport, power?: PowerReading) {
  const percent = power && Math.min(100, power.percent)
  $('batteryPill').dataset.state = power?.charging ? 'charging' : !power ? 'unknown' : percent! <= 20 ? 'low' : 'live'
  $('batteryFill').style.width = `${percent ?? 0}%`
  $('batteryText').textContent = power ? `${power.charging ? '⚡ ' : ''}${percent}%` : '—'
  $('batteryPill').title = power
    ? `Battery ${percent}%, ${power.charging ? 'charging' : 'on battery'}. Read at ${new Date(power.at).toLocaleTimeString()}.`
    : transport ? 'Sync to read the battery level.' : 'Connect the MK75 to read its battery level.'
}

// With no keyboard, the mode switch on the board is a toy. A detected transport takes it over.
const showTransport = setupTransportSwitch()
export function setDetectedTransport(transport?: Transport, position = transport, power?: PowerReading) {
  showTransport(position)
  syncBattery(transport, power)
  setReviewTransport(transport)
}
export const getCurrentProfile = () => p
export const applyHardwareProfile = (profile: Profile, transport: Transport, written?: Profile) =>
  loadHardwareProfile(profile, TRANSPORT_LABELS[transport], written)
export const applyHardwareLighting = (block: Uint8Array, transport: Transport, colors?: Uint8Array) =>
  loadHardwareLighting(block, TRANSPORT_LABELS[transport], colors)

const protectedKey = (id: string) => isProtectedSlot(layer, KEY_SLOTS.get(id)!)
const original = (k: Key) => (layer ? FN_LABELS[k.id] ?? 'None' : k.desc)
const assigned = (k: Key) => p.maps[layer][k.id] ?? original(k)
const SHORT: [RegExp | string, string][] = [
  [MACRO_PREFIX, ''], [/(b)rightness/i, '$1right'], ['Bluetooth', 'BT'], ['Previous', 'Prev'], ['Volume down', 'Vol −'],
  ['Volume up', 'Vol +'], ['Print screen', 'PrtSc'], ['Scroll lock', 'ScrLk'], ['File Explorer', 'Files'],
  ['Backlight toggle', 'Light on/off'], [/Numpad /g, 'Num '], [/Left (?=Ctrl|Shift|Alt)/g, ''],
  [/Right (?=Ctrl|Shift|Alt|Win)/g, 'R '], [/ \+ /g, '+'],
]
/** An action name that fits on a keycap. */
const legend = (label: string) => SHORT.reduce((text, [from, to]) => text.replace(from, to), label)
function mark() {
  for (const k of keys.values()) {
    const b = k.b
    const label = p.maps[layer][k.id] ?? (layer ? FN_LABELS[k.id] : undefined)
    const mapping = tab === 'keys'
    b.classList.toggle('selected', mapping && selected === k.id)
    b.classList.toggle('changed', mapping && p.maps[layer][k.id] !== undefined)
    b.classList.toggle('empty', mapping && !!layer && !label && !protectedKey(k.id))
    b.classList.toggle('painted', tab === 'paint' && !!p.paint[k.id])
    const face = b.querySelector<HTMLElement>('.face')!
    const text = mapping && label ? legend(label) : undefined
    if (face.dataset.fn !== text) {
      if (text) face.dataset.fn = text
      else delete face.dataset.fn
      face.classList.toggle('one', text?.length === 1)
    }
    const name = k.desc + (label ? ' · ' + label : '')
    if (b.title !== name) b.ariaLabel = b.title = name
  }
}

function hideSelfDefinePrompt() {
  const pop = $('selfDefinePop')
  if (pop.hidden) return
  pop.hidden = true
  document.removeEventListener('pointerdown', closeSelfDefineOutside, true)
  window.removeEventListener('resize', hideSelfDefinePrompt)
}

function closeSelfDefineOutside(e: Event) {
  const target = e.target instanceof window.Element ? e.target : null
  if (target?.closest('#selfDefinePop, #effects button[data-mode="18"]')) return
  hideSelfDefinePrompt()
}

function showSelfDefinePrompt(anchor: HTMLElement) {
  const pop = $('selfDefinePop')
  pop.hidden = false
  const rect = anchor.getBoundingClientRect()
  const width = Math.min(256, Math.max(210, pop.offsetWidth || 236))
  const left = Math.max(10, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 10))
  const spaceAbove = rect.top
  pop.style.width = width + 'px'
  pop.style.left = left + 'px'
  if (spaceAbove >= 96 || !rect.height) {
    pop.style.top = 'auto'
    pop.style.bottom = Math.max(12, window.innerHeight - rect.top + 10) + 'px'
    pop.dataset.place = 'above'
  } else {
    pop.style.bottom = 'auto'
    pop.style.top = rect.bottom + 10 + 'px'
    pop.dataset.place = 'below'
  }
  document.addEventListener('pointerdown', closeSelfDefineOutside, true)
  window.addEventListener('resize', hideSelfDefinePrompt)
}

$('selfDefineYes').onclick = () => {
  hideSelfDefinePrompt()
  openTab('paint')
}
$('selfDefineNo').onclick = () => hideSelfDefinePrompt()

order.forEach((i) => {
  const b = button(
    effects[i],
    () => {
      p.light.mode = i
      change()
      lighting()
      mark()
      if (i === SELF_DEFINE) showSelfDefinePrompt(b)
      else hideSelfDefinePrompt()
    },
    'effect',
  )
  b.dataset.mode = String(i)
  b.prepend(art(i))
  b.title = effects[i] + (LED_OPTIONS[i].masked ? ' · Preview only, the MK75 firmware does not have it' : '')
  $('effects').append(b)
})
function buildPalette(id: string, apply: (color: string, gesture?: string) => void) {
  const e = $(id)
  e.className = 'palette'
  palette.forEach((c) => {
    const b = button('', () => apply(c), 'swatch')
    b.style.setProperty('--color', c)
    b.ariaLabel = c
    b.title = c
    e.append(b)
  })
  const label = el('label', 'picker'),
    c = el('input')
  c.type = 'color'
  c.ariaLabel = 'Custom color'
  // The picker reports every color it passes. All of them are one undo step.
  c.oninput = () => apply(c.value, id)
  c.onchange = c.onblur = endGesture
  label.append(c)
  e.append(label, el('output'))
}
function showColor(id: string, c: string, active = true) {
  const e = $(id)
  setText(e.querySelector('output')!, active || id === 'paints' ? c.toUpperCase() : '—')
  const input = e.querySelector('input')!
  if (input.value !== c) input.value = c
  e.querySelectorAll('button').forEach((b, i) => on(b, active && palette[i] === c))
  e.querySelector('label')!.classList.toggle('on', active && !palette.includes(c))
}
buildPalette('colors', (c, gesture) => {
  Object.assign(p.light, {color: c, colorful: false})
  change(gesture)
  lighting()
})
buildPalette('paints', (c) => {
  paintColor = c
  brush = 0
  paintPanel()
})
function lighting() {
  syncKnob()
  const l = p.light
  const {hasSpeed, hasColorful, masked} = LED_OPTIONS[l.mode]
  const multicolor = fixed(l.mode) || (hasColorful && l.colorful)
  selectOne('effects', order.indexOf(l.mode))
  for (const id of ['bright', 'speed'] as const) {
    const off = id === 'speed' ? !hasSpeed : l.mode === OFF
    $(id).disabled = off
    $(id).title = off ? 'This effect has no ' + (id === 'speed' ? 'speed' : 'brightness') : ''
    range(id, l[id])
    setText($(id + 'Out'), off ? '—' : l[id] + ' / 4')
  }
  btn('solidColor').disabled = btn('colorful').disabled = $('colors').disabled = !hasColorful
  on($('solidColor'), hasColorful && !multicolor)
  on($('colorful'), multicolor)
  setText($('lockHint'), masked ? 'Preview only' : fixed(l.mode) ? 'Fixed spectrum' : l.mode === SELF_DEFINE ? 'Per-key RGB' : '')
  showColor('colors', l.color, hasColorful && !multicolor)
}
for (const id of ['bright', 'speed'] as const) {
  const applyRange = () => {
    const next = Math.min(4, Math.max(0, Math.round(+$(id).value)))
    if (p.light[id] === next) return
    p.light[id] = next
    if (id === 'speed') resumeAnimation()
    lighting()
    change(id)
  }
  $(id).oninput = applyRange
  $(id).onchange = () => {
    applyRange()
    endGesture()
  }
}
$('solidColor').onclick = () => {
  if (!p.light.colorful) return
  p.light.colorful = false
  change()
  lighting()
}
$('colorful').onclick = () => {
  if (p.light.colorful) return
  p.light.colorful = true
  change()
  lighting()
}
$('reset').onclick = () => {
  p.light = initialLight()
  change()
  lighting()
  mark()
}

for (const k of keys.values()) {
  const b = k.b
  b.onpointerdown = (e) => {
    if (e.button !== 0) return
    painting = tab === 'paint'
    if (b.hasPointerCapture(e.pointerId)) b.releasePointerCapture(e.pointerId)
    hit(k, 'pointer')
  }
  b.onpointerenter = () => {
    if (painting) hit(k, 'pointer')
  }
  b.onpointerleave = () => {
    if (painting) {
      release(k, 'pointer')
      if (pointerHeld.delete(k)) playKeyUp(k.width)
    }
  }
  b.onclick = (e) => {
    if (!e.detail) hit(k)
  }
  // One Tab stop for the whole board, then arrow keys. After a mouse click the arrows stay ordinary keys.
  b.tabIndex = k.id === 'Escape' ? 0 : -1
  b.onfocus = () => {
    for (const other of keys.values()) if (other.b.tabIndex === 0) other.b.tabIndex = -1
    b.tabIndex = 0
  }
  b.onkeydown = (e) => {
    if (!arrows.includes(e.key) || e.ctrlKey || e.altKey || e.metaKey || !b.matches(':focus-visible')) return
    e.preventDefault()
    neighbour(k, e.key)?.b.focus()
  }
}
/** The closest key in the direction of an arrow key. */
function neighbour(from: Key, arrow: string) {
  const sideways = arrow === 'ArrowLeft' || arrow === 'ArrowRight'
  const sign = arrow === 'ArrowRight' || arrow === 'ArrowDown' ? 1 : -1
  let best: Key | undefined
  let least = Infinity
  for (const k of keys.values()) {
    const [dx, dy] = [k.x - from.x, k.y - from.y]
    if (sideways ? dx * sign <= 0 || Math.abs(dy) > 0.5 : dy * sign <= 0.5) continue
    const distance = Math.abs(dx) + Math.abs(dy) * (sideways ? 1 : 20)
    if (distance < least) [best, least] = [k, distance]
  }
  return best
}
function hit(k: Key, source = 'tap') {
  stopOnInput()
  press(k, source)
  playKeyDown(k.width)
  if (source === 'pointer') pointerHeld.add(k)
  else if (source === 'tap' && isSoundEnabled()) setTimeout(() => playKeyUp(k.width), 145)
  selected = k.id
  if (k.id === 'CapsLock' && source !== 'physical') $('capsLed').classList.toggle('lit')
  if (tab === 'keys') inspect()
  if (tab === 'paint' && (source !== 'physical' || typePaint)) paint([k.id], false, source === 'pointer' ? 'stroke' : undefined)
  if (tab === 'performance' && testing) {
    tested.add(k.id)
    testState(k.desc)
  }
}
function pointerEnd(emitSound = true) {
  if (painting) endGesture()
  painting = false
  if (emitSound) {
    for (const k of pointerHeld) playKeyUp(k.width)
  }
  pointerHeld.clear()
  releaseSource('pointer')
}
window.addEventListener('pointerup', () => pointerEnd(true))
window.addEventListener('pointercancel', () => pointerEnd(true))
window.addEventListener('blur', () => {
  pointerEnd(false)
  releaseSource('physical')
  stop()
})
window.addEventListener('pagehide', () => disposeAudio())
window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return
  if (e.key === 'Escape') {
    if (!$('selfDefinePop').hidden) {
      hideSelfDefinePrompt()
      return
    }
    if (!$('colorways').hidden) {
      dropdown(false)
      $('theme').focus()
      return
    }
    if (playing) {
      stop()
      return
    }
  }
  if (e.defaultPrevented) return
  if (e.target === $('simulate') && ['Enter', ' '].includes(e.key)) return
  const target = e.target instanceof window.Element ? e.target : null
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !target?.matches('input,textarea,[contenteditable]')) {
    const key = e.key.toLowerCase()
    if (key === 'z' && !e.shiftKey) {
      e.preventDefault()
      if (undo()) flash('Undone', 'hud')
      return
    }
    if (key === 'y' || (key === 'z' && e.shiftKey)) {
      e.preventDefault()
      if (redo()) flash('Redone', 'hud')
      return
    }
  }
  $('capsLed').classList.toggle('lit', e.getModifierState('CapsLock'))
  const physical = codes.get(e.code)
  if (testing && tab === 'performance' && physical) {
    tested.add(physical.id)
    testState(physical.desc)
  }

  if (target?.matches('input,select,textarea')) {
    if (physical && !e.repeat && target.matches('input[type=range],input[type=color]')) {
      press(physical, 'physical')
      playKeyDown(physical.width)
    }
    return
  }
  stopOnInput()
  const k = physical
  if (!k || e.repeat) return
  if (
    e.key === 'Tab' ||
    (target?.closest('button,a') && ['Enter', ' '].includes(e.key)) ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  ) {
    press(k, 'physical')
    playKeyDown(k.width)
    return
  }
  if ((testing && tab === 'performance') || !/^F\d+$/.test(e.key)) e.preventDefault()
  hit(k, 'physical')
})
window.addEventListener('keyup', (e) => {
  const k = codes.get(e.code)
  if (k) {
    release(k, 'physical')
    playKeyUp(k.width)
  }
})

// Modifiers held with the next key that is assigned.
const held = new Set<string>()
const keyNames = [...KEY_NAMES.values()].filter(name => name !== KEY_NAMES.get('FN')).concat(EXTRA_KEY_NAMES)
const KEY_GROUPS: [string, RegExp][] = [
  ['Letters', /^[A-Z]$/],
  ['Numbers and symbols', /^.$/],
  ['Function keys', /^F\d+$/],
  ['Ctrl, Shift, Alt and Win', /(Ctrl|Shift|Alt|Win)$/],
  ['Numpad', /^Num/],
  ['International', /^(Intl|Kana|Convert|Non Convert|Lang)/],
]
const groupOf = (name: string) => KEY_GROUPS.findIndex(([, pattern]) => pattern.test(name))
const keyGroups: [string, string[]][] = [
  ['Shortcuts and off', Object.keys(ACTION_GROUPS.shortcuts)],
  ['Editing and navigation', keyNames.filter(name => groupOf(name) < 0)],
  ...KEY_GROUPS.map(([title], i): [string, string[]] => [title, keyNames.filter(name => groupOf(name) === i)]),
]
const categories: [string, () => [string, string[]][]][] = [
  ['Keys', () => keyGroups],
  ['Media', () => [['', Object.keys(ACTION_GROUPS.media)]]],
  ['Mouse', () => [['', Object.keys(ACTION_GROUPS.mouse)]]],
  ['Macros', () => [['', p.macros.map(macro => MACRO_PREFIX + macro.name)]]],
  ['MK75 Controls', () => [['', Object.keys(ACTION_GROUPS.controls)]]],
]
const MACRO_CATEGORY = 3
const withModifiers = (label: string) => {
  if (!held.size || hidFromName(label) === undefined) return label
  return formatAction(parseAction([...held, label].join(' + '))) ?? label
}
function assign(label: string) {
  const slot = KEY_SLOTS.get(selected)!
  const isDefault = !label.startsWith(MACRO_PREFIX) &&
    encodeKeyAction(parseAction(label)).join() === defaultBytes(layer, slot).join()
  if (isDefault) delete p.maps[layer][selected]
  else p.maps[layer][selected] = label
  change()
  inspect()
}
function actions() {
  const query = $('search').value.trim().toLowerCase()
  const groups: [string, string[]][] = query
    ? [['', categories.flatMap(([, list]) => list()).flatMap(([, names]) => names).filter(name => name.toLowerCase().includes(query))]]
    : categories[category][1]()
  const current = assigned(keys.get(selected)!)
  const locked = protectedKey(selected)
  $('actions').replaceChildren(...groups.flatMap(([title, names]) => [
    ...(title ? [el('h4', '', title)] : []),
    ...names.map(name => {
      const label = withModifiers(name)
      const b = button(name, () => assign(label), 'choice')
      b.disabled = locked
      on(b, label === current)
      return b
    }),
  ]))
  if (!groups.some(([, names]) => names.length)) $('actions').append(el('small', '', query ? 'No matches' : 'Nothing here yet'))
  selectOne('categories', query ? -1 : category)
  $('modifiers').hidden = !query && category !== 0
}
categories.forEach(([name], i) => $('categories').append(button(name, () => {
  category = i
  $('search').value = ''
  actions()
}, 'choice')))
for (const name of MODIFIERS) {
  const b = button(name, () => {
    if (!held.delete(name)) held.add(name)
    on(b, held.has(name))
    actions()
  }, 'choice')
  on(b, false)
  $('modifiers').append(b)
}
$('search').oninput = actions
function inspect() {
  const k = keys.get(selected)!
  $('selected').textContent = k.desc
  $('original').textContent = original(k)
  $('assigned').textContent = assigned(k)
  $('guard').textContent = protectedKey(selected)
    ? 'Protected. The keyboard needs this key for layers, recovery or switching systems.'
    : 'Select a key on the keyboard, then choose its action.'
  btn('restoreKey').disabled = p.maps[layer][selected] === undefined
  changedKeys()
  actions()
  mark()
}
/** Every remapped key on both layers. A click opens it. */
function changedKeys() {
  const list = p.maps.flatMap((map, at) => Object.entries(map).map(([id, label]) => ({at, id, label})))
  $('changedKeys').hidden = !list.length
  $('changedKeys').replaceChildren(el('strong', '', `Changed keys (${list.length})`), ...list.map(({at, id, label}) =>
    button(`${at ? 'FN1 ' : ''}${keys.get(id)!.desc} → ${label}`, () => {
      selected = id
      setLayer(at)
      inspect()
    }, 'choice')))
}
$('restoreKey').onclick = () => {
  delete p.maps[layer][selected]
  change()
  inspect()
}
function setLayer(next: number) {
  layer = next
  selectOne('layers', next)
}
all('#layers button').forEach(
  (b, i) =>
    (b.onclick = () => {
      setLayer(i)
      if (tab === 'keys') inspect()
      else mark()
      flash((i ? 'FN1' : 'Base') + ' layer', 'hud')
    }),
)
function paintPanel() {
  invalidatePaint()
  showColor('paints', paintColor)
  selectOne('brush', brush)
  setText($('paintCount'), Object.keys(p.paint).length + ' / 81 keys')
  paintUses()
  mark()
}
/** The colors on the board, most used first. A click on one makes it the brush. */
function paintUses() {
  const uses = new Map<string, string[]>()
  for (const [id, color] of Object.entries(p.paint)) uses.set(color, [...uses.get(color) ?? [], id])
  const list = [...uses].sort(([, a], [, b]) => b.length - a.length)
  const shown = JSON.stringify([list, paintColor])
  if (shown === shownUses) return
  shownUses = shown
  $('paintUses').replaceChildren(...list.map(([color, ids]) => {
    const row = el('div', 'use-row')
    const pick = button('', () => {
      paintColor = color
      brush = 0
      paintPanel()
    }, 'swatch')
    pick.style.setProperty('--color', color)
    pick.ariaLabel = pick.title = `Paint with ${color.toUpperCase()}`
    const names = ids.map(id => keys.get(id)!.desc)
    const text = el('span')
    text.append(el('strong', 'mono', color.toUpperCase()),
      el('small', '', `${ids.length} key${ids.length === 1 ? '' : 's'} · ${names.slice(0, 5).join(', ')}${names.length > 5 ? '…' : ''}`))
    const recolor = button('Change to brush', () => {
      brush = 0
      paint(ids)
    })
    recolor.disabled = color === paintColor
    row.append(pick, text, recolor)
    return row
  }))
  if (!list.length) $('paintUses').append(el('p', 'sub', 'No key has a color yet.'))
}
function paint(ids: string[], clear = false, gesture?: string) {
  if (brush === 2 && !clear) {
    const color = p.paint[ids[0]]
    if (color) {
      paintColor = color
      brush = 0
      paintPanel()
    } else flash('Select a painted key')
    painting = false
    return
  }
  for (const id of ids) {
    if (brush || clear) delete p.paint[id]
    else p.paint[id] = paintColor
  }
  p.light.mode = SELF_DEFINE
  change(gesture)
  paintPanel()
}
all('#brush button').forEach(
  (b, i) =>
    (b.onclick = () => {
      brush = i
      paintPanel()
    }),
)
for (const [name, ids] of Object.entries({
  WASD: game.slice(1, 5),
  Arrows: arrows,
  'F-Row': frow,
  'MK75 Game': game,
  All: [...keys.keys()],
  Clear: [...keys.keys()],
}))
  $('groups').append(button(name, () => paint(ids, name === 'Clear')))
$('typePaint').onclick = () => {
  typePaint = !typePaint
  on($('typePaint'), typePaint)
}
$('assignMacro').onclick = () => {
  category = MACRO_CATEGORY
  $('search').value = ''
  openTab('keys')
}
$('showCustom').onclick = () => {
  p.light.mode = SELF_DEFINE
  change()
  openTab('lighting')
}
function testState(key?: string) {
  $('tested').textContent = tested.size + ' / 81 keys'
  $('testInfo').textContent = testing
    ? key
      ? 'Last input · ' + key
      : 'Press a key to start.'
    : 'Enable the tester to track distinct key presses.'
  for (const k of keys.values()) k.b.classList.toggle('selected', testing && tested.has(k.id))
  on($('tester'), testing)
}
$('tester').onclick = () => {
  testing = !testing
  testState()
}
$('clearTest').onclick = () => {
  tested.clear()
  testState()
}
options($('sleep'), SLEEP_LABELS)
for (const id of ['debounce', 'sleep'] as const)
  $(id).onchange = () => {
    p[id] = $(id).selectedIndex
    change()
  }
function performancePanel() {
  for (const id of ['debounce', 'sleep'] as const) {
    $(id).selectedIndex = p[id]
    syncSelect($(id))
  }
  testState()
}
const showDock = setupDock()
function openTab(id: string) {
  stop()
  hideSelfDefinePrompt()
  tab = id
  pointerEnd()
  all('.tab').forEach((b) => on(b, b.dataset.tab === id))
  all('#panel section').forEach((s) => (s.hidden = s.id !== id))
  $('layerBox').hidden = id !== 'keys'
  showDock(id)
  $('panel').scrollTop = 0
  document.documentElement.scrollTop = 0 // Narrow windows scroll the page instead
  mark()
  const panels: Record<string, () => void> = {
    lighting,
    keys: inspect,
    paint: paintPanel,
    macros: macroPanel,
    performance: performancePanel,
  }
  panels[tab]()
  syncSelect($('profile'))
}
all('.tab').forEach((b) => (b.onclick = () => openTab(b.dataset.tab!)))

function setSide(mode: number) {
  if (p.side === mode) return
  p.side = mode
  change()
  sideState()
}
let litSide = 1 // What On goes back to
const sidePower = all('#sidePower button')
sidePower[0].onclick = () => setSide(p.side || litSide)
sidePower[1].onclick = () => setSide(0)
const sideButtons = all('#sideModes button')
sideButtons.forEach((b, i) => {
  const hwMode = Number(b.dataset.side ?? i)
  b.onclick = () => setSide(hwMode)
})
function sideState() {
  const btnIdx = sideButtons.findIndex((b) => Number(b.dataset.side) === p.side)
  if (p.side) litSide = p.side
  selectOne('sidePower', p.side ? 0 : 1)
  selectOne('sideModes', btnIdx >= 0 ? btnIdx : sideButtons.length - 1)
  syncKnob()
}
function refresh() {
  invalidatePaint()
  resetMacro()
  sideState()
  openTab(tab)
}
selectOne('layers', layer)
setupKnob(lighting)
setupProfiles({
  refresh,
  stop,
  onChange() {
    syncHistoryUi()
    refreshReview()
  },
})
document.querySelectorAll('select').forEach(customSelect)
syncBattery()
syncSoundUi()
syncHistoryUi()
refreshReview()
refresh()
animate(() => tab === 'paint')
