import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {FN_LABELS} from '../src/key-actions.ts'
import {bytes, effects, loopCodes, order, profile} from '../src/ui/mk75-data.ts'
import {mergeEdits} from '../src/ui/profile-diff.ts'
import {isWiredDevice} from '../src/hardware/wired-transport.ts'
import {Session} from '../src/session.ts'
import {wiredFilter, bluetoothFilter, filter} from '../src/receiver.ts'

test('all lighting slots are unique, FN1 defaults and macro metadata use documented counts', () => {
  assert.equal(effects.length, 20)
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    Array.from({length: 20}, (_, i) => i),
  )
  assert.equal(Object.keys(FN_LABELS).length, 39)
  assert.deepEqual(loopCodes, [1, 2, 4])
  assert.equal(
    bytes([
      {
        name: 'A',
        steps: [
          [0, 'A'],
          [1, 300],
          [2, 'A'],
        ],
      },
    ]),
    15,
  )
})

test('the inspector session recognizes USB-C and never opens a device or sends reports', async () => {
  const report = {reportId: 6, items: [{reportCount: 519, reportSize: 8}]}
  const device = {...wiredFilter, collections: [{...wiredFilter, featureReports: [report]}]}
  const events = []
  const hid = Object.assign(new EventTarget(), {
    requestDevice: async ({filters}) => {
      assert.deepEqual(filters, [filter, bluetoothFilter, wiredFilter])
      return [device]
    },
  })
  const session = new Session(hid, (event) => events.push(event.kind), undefined, true)
  await session.read()
  assert.equal(session.transport, 'USB-C')
  assert.deepEqual(events, ['selecting', 'wired'])
  await session.watch()
  assert.equal(events.at(-1), 'error')
  session.clear()
  assert.equal(session.transport, undefined)
  report.items[0].reportCount = 520
  assert.equal(isWiredDevice(device), false)
})

test('editor previews changes, guards recovery keys, simulates macros and keeps profiles separate', async (t) => {
  const dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
  const {window} = dom
  const {document, Option} = window
  for (const [key, value] of Object.entries({window, document, Option})) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable: true})
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  t.after(() => window.close())
  t.mock.timers.enable({apis: ['setTimeout']})
  const wide = Object.assign(new window.EventTarget(), {matches: true})
  window.matchMedia = (query) => query.includes('aspect-ratio') ? wide : {matches: true}
  await import('../src/ui/app.ts')
  const app = await import('../src/ui/app.ts')
  const {isSoundEnabled} = await import('../src/ui/switch-audio.ts')
  const q = (s) => document.querySelector(s)
  const all = (s) => [...document.querySelectorAll(s)]
  const click = (s) => q(s).click()
  const select = (s, i) => {
    q(s).selectedIndex = i
    q(s).dispatchEvent(new window.Event('change'))
  }
  assert.equal(new Set(all('[id]').map((e) => e.id)).size, all('[id]').length)
  const keyList = all('.cap')
  assert.equal(keyList.filter((b) => b.tabIndex === 0).length, 1, 'the board is one Tab stop')
  // Brand icon & favicon (H3)
  const faviconLink = q('link[rel="icon"]')
  assert.equal(faviconLink.getAttribute('href'), '/favicon.svg')
  assert.equal(faviconLink.getAttribute('type'), 'image/svg+xml')
  const brandIcon = q('#brandMark svg.brand-icon')
  assert.ok(brandIcon, 'expected custom SVG brand icon mounted in #brandMark')
  assert.equal(brandIcon.getAttribute('viewBox'), '0 0 96 96')
  assert.equal(brandIcon.namespaceURI, 'http://www.w3.org/2000/svg')
  assert.equal(brandIcon.querySelector('text').textContent, 'MK75')
  assert.equal(brandIcon.querySelectorAll('g rect[fill="#ffae4c"]').length, 3)
  assert.ok(brandIcon.querySelector('circle'), 'expected rotary knob in brand icon')
  assert.ok(brandIcon.querySelectorAll('rect').length >= 10, 'expected keycaps in brand icon')
  // Sound toggle starts muted and syncs between Settings and top preview bar (H3)
  assert.equal(isSoundEnabled(), false)
  assert.equal(q('#soundState').textContent, 'Off')
  assert.equal(q('#soundBtn').getAttribute('aria-pressed'), 'false')
  assert.equal(q('#soundToggle').getAttribute('aria-pressed'), 'false')
  click('#soundToggle')
  assert.equal(isSoundEnabled(), true)
  assert.equal(q('#soundState').textContent, 'On')
  assert.equal(q('#soundBtn').getAttribute('aria-pressed'), 'true')
  assert.equal(q('#soundToggle').getAttribute('aria-pressed'), 'true')
  click('#soundBtn')
  assert.equal(isSoundEnabled(), false)
  assert.equal(q('#soundState').textContent, 'Off')
  assert.equal(q('#soundBtn').getAttribute('aria-pressed'), 'false')
  assert.equal(q('#soundToggle').getAttribute('aria-pressed'), 'false')
  assert.equal(all('.cap').length, 81)
  assert.equal(all('.stabilizer').length, 5)
  assert.equal(all('#colorways button').length, 4)
  assert.equal(all('#effects button').length, 20)
  assert.ok(all('#effects svg').every((svg) => svg.children.length === 1))
  assert.equal(q('.title h1').textContent, 'LINGBAO MK75 Live Preview')
  const positions = all('#switch button')
  assert.equal(positions.length, 3)
  positions[1].click()
  assert.equal(q('#switch .on'), positions[1])
  positions[1].dispatchEvent(new window.KeyboardEvent('keydown', {key: 'ArrowDown', cancelable: true}))
  assert.equal(document.activeElement, positions[2])
  assert.equal(q('#switch .on'), positions[2])
  app.setDetectedTransport(undefined, 'wired')
  assert.equal(q('#switch .on'), positions[1])
  assert.ok(positions.every((b) => b.disabled))
  for (const [i, transport] of ['wireless', 'wired', 'bluetooth'].entries()) {
    app.setDetectedTransport(transport)
    assert.ok(positions.every((b) => b.disabled))
    positions[(i + 1) % 3].click()
    assert.equal(q('#switch .on'), positions[i])
    assert.equal(q('#switch [aria-pressed=true]'), positions[i])
  }
  app.setDetectedTransport()
  assert.ok(positions.every((b) => !b.disabled))
  assert.equal(q('#switch .on'), positions[2])
  positions[0].click()
  const sliders = q('#dock .sliders')
  assert.ok(sliders)
  wide.matches = false
  wide.dispatchEvent(new window.Event('change'))
  assert.equal(q('#lighting .sliders'), sliders)
  assert.ok(q('#dock').hidden)
  wide.matches = true
  wide.dispatchEvent(new window.Event('change'))
  assert.equal(q('#dock .sliders'), sliders)
  const profileKey = (key) => q('#profile-trigger').dispatchEvent(
    new window.KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}),
  )
  click('#profile-trigger')
  profileKey('ArrowDown')
  profileKey('Escape')
  assert.equal(q('#profile').selectedIndex, 0)
  assert.equal(q('#profile-trigger').getAttribute('aria-expanded'), 'false')
  profileKey('ArrowDown')
  profileKey('Enter')
  assert.equal(q('#profile').selectedIndex, 1)
  assert.equal(q('#profile-trigger').textContent, 'Gaming')
  select('#profile', 0)
  for (const key of Object.keys(FN_LABELS)) assert.ok(q('[data-key="' + key + '"]'))
  click('#effects button')
  assert.equal(q('#speed').disabled, true)
  click('#effects button:last-child')
  for (const s of ['#colors', '#speed', '#bright', '#colorful']) assert.ok(q(s).disabled)
  click('#reset')
  const side = (name) => all('#sideModes button').find((b) => b.textContent === name).click()
  side('Cycle')
  assert.equal(q('#sideModes .on').textContent, 'Cycle')
  side('Off')
  assert.equal(q('#sideModes .on').textContent, 'Off')
  assert.equal(q('#sidePower .on').textContent, 'Off')
  click('#sidePower button')
  assert.equal(q('#sideModes .on').textContent, 'Cycle', 'On brings the last side light back')
  click('#sidePower button:last-child')
  assert.equal(q('#sideModes .on').textContent, 'Off')
  click('#knobModes button:last-child')
  assert.equal(q('#knobModes .on').textContent, 'Brightness')
  click('#knobModes button')
  click('#dial')
  assert.match(q('#knob').textContent, /Volume 0%/)
  click('#knob')
  assert.match(q('#knob').textContent, /Brightness 100%/)
  assert.equal(q('#knob').getAttribute('aria-pressed'), 'true')
  click('#knob')
  click('[data-tab=keys]')
  assert.ok(q('#dock #inspect'))
  click('#layers button:last-child')
  click('[data-key=Escape]')
  assert.ok(q('#actions button').disabled)
  click('[data-key=W]')
  assert.equal(q('#original').textContent, 'Windows')
  assert.ok(q('#actions button').disabled, 'system switch keys on FN1 are protected')
  click('[data-key=F1]')
  const factory = q('#original').textContent
  assert.equal(q('#assigned').textContent, factory)
  const choose = (name) => all('#actions button').find((b) => b.textContent === name).click()
  const face = (key) => q(`[data-key=${key}] .face`).dataset.fn
  choose('Esc')
  assert.equal(q('#assigned').textContent, 'Esc')
  // The board shows what each key does now, and the list below it opens a changed key
  assert.deepEqual([face('F1'), face('F6'), face('J')], ['Esc', 'Bright +', undefined])
  assert.ok(q('[data-key=F1]').matches('.changed') && q('[data-key=J]').matches('.empty'))
  assert.match(q('#changedKeys').textContent, /Changed keys \(1\).*FN1 F1 → Esc/)
  click('#layers button:first-child')
  assert.equal(face('F1'), undefined)
  click('#changedKeys button')
  assert.equal(q('#layers .on').textContent, 'FN1')
  assert.equal(q('#selected').textContent, 'F1')
  click('#restoreKey')
  assert.equal(q('#assigned').textContent, factory)
  assert.equal(q('#changedKeys').hidden, true)
  const titles = all('#actions h4').map((e) => e.textContent)
  assert.deepEqual(titles.slice(0, 3), ['Shortcuts and off', 'Editing and navigation', 'Letters'])
  assert.equal(new Set(all('#actions button').map((e) => e.textContent)).size, all('#actions button').length)
  // Modifiers combine with the next key, and picking a key's own default clears the override
  click('#layers button:first-child')
  click('[data-key=J]')
  click('#modifiers button')
  choose('C')
  assert.equal(q('#assigned').textContent, 'Left Ctrl + C')
  click('#modifiers button')
  choose('J')
  assert.equal(q('#assigned').textContent, 'J')
  assert.ok(q('#restoreKey').disabled)
  click('[data-tab=paint]')
  assert.ok(q('#dock #groups'))
  click('#groups button:last-child')
  click('[data-key=H]')
  assert.match(q('#paintCount').textContent, /^1 /)
  click('#brush button:last-child')
  click('[data-key=H]')
  assert.equal(q('#brush .on').textContent, 'Paint')
  // Typing only paints when asked to
  const type = (code, key) => {
    for (const name of ['keydown', 'keyup']) window.dispatchEvent(new window.KeyboardEvent(name, {code, key, cancelable: true}))
  }
  type('KeyK', 'k')
  assert.match(q('#paintCount').textContent, /^1 /)
  click('#typePaint')
  type('KeyK', 'k')
  assert.match(q('#paintCount').textContent, /^2 /)
  click('#typePaint')
  assert.match(q('#paintUses').textContent, /#FF8A24\s*2 keys · H, K/)
  // One stroke, or one trip through the color picker, is one undo step
  const pointer = (type, key) => (key ? q(`[data-key=${key}]`) : window).dispatchEvent(
    Object.assign(new window.MouseEvent(type, {button: 0, bubbles: true}), {pointerId: 1}))
  for (const k of keyList) k.hasPointerCapture = () => false
  pointer('pointerdown', 'Z')
  for (const key of ['X', 'C', 'V']) pointer('pointerenter', key)
  pointer('pointerup')
  assert.match(q('#paintCount').textContent, /^6 /)
  click('#undo')
  assert.match(q('#paintCount').textContent, /^2 /)
  click('[data-tab=lighting]')
  click('#effects button')
  const [picker, colorBefore] = [q('#colors input'), app.getCurrentProfile().light.color]
  for (let i = 0; i < 60; i++) {
    picker.value = '#0000' + (16 + i).toString(16)
    picker.dispatchEvent(new window.Event('input'))
  }
  picker.dispatchEvent(new window.Event('change'))
  assert.equal(app.getCurrentProfile().light.color, '#00004b')
  click('#undo')
  assert.equal(app.getCurrentProfile().light.color, colorBefore)
  assert.equal(q('#effects .on').textContent, effects[0])
  click('#undo')
  click('[data-tab=paint]')
  click('[data-tab=macros]')
  assert.ok(q('#dock #simulate'))
  // Editing a step only touches the rows it has to. The result must equal a full rebuild.
  window.Element.prototype.scrollIntoView = () => {}
  const steps = () => app.getCurrentProfile().macros[0].steps
  const rows = () => all('#timeline .step').map((row) => [
    row.querySelector('small').textContent,
    ...[...row.querySelectorAll('.select-trigger')].flatMap((b) => [b.ariaLabel, b.textContent]),
    row.querySelector('input')?.value,
    row.querySelector('.flat').ariaLabel,
  ])
  const sameAsRebuilt = (what) => {
    const shown = rows()
    click('[data-tab=macros]')
    assert.deepEqual(shown, rows(), what)
    assert.equal(shown.length, steps().length, what)
  }
  const before = structuredClone(steps())
  const first = q('#timeline .step')
  click('#addStep')
  assert.equal(q('#timeline .step'), first, 'adding a step keeps the rows before it')
  sameAsRebuilt('added')
  const eventKey = q('#timeline .step .select-trigger[aria-label="Event key"]')
  assert.equal(eventKey.previousElementSibling.options.length, 1, 'the key list waits until it is opened')
  eventKey.click()
  const items = all('.select-menu [role=option]')
  assert.equal(items.length, eventKey.previousElementSibling.options.length)
  assert.ok(items.length > 100)
  assert.equal(q('.select-menu [aria-selected=true]').textContent, steps()[0][1])
  items.find((item) => item.textContent === 'J').click()
  assert.deepEqual([steps()[0], eventKey.textContent], [[0, 'J'], 'J'])
  const kind = q('#timeline .step select')
  kind.selectedIndex = 2
  kind.dispatchEvent(new window.Event('change'))
  assert.deepEqual(steps()[0], [2, 'J'], 'a new step type keeps the chosen key')
  sameAsRebuilt('changed')
  all('#timeline .step .flat')[1].click()
  assert.equal(steps().length, before.length)
  sameAsRebuilt('removed')
  for (let i = 0; i < 4; i++) click('#undo')
  assert.deepEqual(steps(), before)
  sameAsRebuilt('undone')
  click('#simulate')
  assert.ok(q('[data-key=Space].pressed'))
  for (const delay of [95, 300, 95]) t.mock.timers.tick(delay)
  assert.equal(q('#simulate').textContent, 'Simulate')
  assert.equal(q('.pressed'), null)
  select('#loop', 1)
  click('#simulate')
  click('[data-key=J]')
  assert.equal(q('#simulate').textContent, 'Simulate')
  select('#loop', 2)
  assert.equal(q('#simulate').textContent, 'Hold to simulate')
  assert.equal(q('#macroUse').textContent, 'Not on any key yet')
  click('#assignMacro')
  assert.equal(q('#keys').hidden, false)
  assert.equal(q('#categories .on').textContent, 'Macros')
  click('[data-tab=performance]')
  assert.ok(q('#dock #tester'))
  assert.equal(q('#debounce').selectedIndex, 1)
  click('#tester')
  click('[data-key=A]')
  assert.match(q('#tested').textContent, /^1 /)
  select('#profile', 1)
  assert.equal(q('#sideModes .on').textContent, 'Wave')
  select('#profile', 0)
  assert.equal(q('#sideModes .on').textContent, 'Off')
  click('#policy button:last-child')
  side('Wave')
  select('#profile', 1)
  assert.equal(q('#profile').selectedIndex, 0)
  assert.equal(q('#profile-trigger').textContent, 'Default')
  click('#save')
  select('#profile', 1)
  assert.equal(q('#profile').selectedIndex, 1)

  // Undo/Redo buttons & keyboard shortcuts with input/modal guards (H1)
  select('#profile', 2)
  assert.equal(q('#undo').disabled, true)
  assert.equal(q('#redo').disabled, true)
  click('[data-tab=lighting]')
  side('Off')
  assert.equal(q('#sideModes .on').textContent, 'Off')
  assert.equal(q('#undo').disabled, false)
  assert.equal(q('#redo').disabled, true)
  click('#undo')
  assert.equal(q('#sideModes .on').textContent, 'Wave')
  assert.equal(q('#undo').disabled, true)
  assert.equal(q('#redo').disabled, false)
  click('#redo')
  assert.equal(q('#sideModes .on').textContent, 'Off')
  assert.equal(q('#undo').disabled, false)
  assert.equal(q('#redo').disabled, true)
  // Ctrl+Z undoes, Ctrl+Y and Ctrl+Shift+Z redo
  window.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'z', ctrlKey: true, bubbles: true}))
  assert.equal(q('#sideModes .on').textContent, 'Wave')
  window.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'y', ctrlKey: true, bubbles: true}))
  assert.equal(q('#sideModes .on').textContent, 'Off')
  window.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'z', ctrlKey: true, bubbles: true}))
  assert.equal(q('#sideModes .on').textContent, 'Wave')
  window.dispatchEvent(
    new window.KeyboardEvent('keydown', {key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true}),
  )
  assert.equal(q('#sideModes .on').textContent, 'Off')
  // Typing inside an input must not trigger global Ctrl+Z undo
  click('[data-tab=keys]')
  q('#search').dispatchEvent(new window.KeyboardEvent('keydown', {key: 'z', ctrlKey: true, bubbles: true}))
  assert.equal(q('#sideModes .on').textContent, 'Off')

  // Live read-only hardware sync + Dry-Run Diff modal (H2)
  const hwBlock = new Uint8Array(128)
  hwBlock[0x03] = 3 // 4 Stage debounce
  hwBlock[0x09] = 0
  hwBlock[0x0a] = 2 // Breathing (index 1)
  hwBlock[0x18] = 6 // 3 min (index 4)
  for (let off = 0x3a; off <= 0x5e; off += 2) {
    hwBlock[off] = 0x02 // bright 2
    hwBlock[off + 1] = 0x30 // speed 3, colorful false
  }
  hwBlock[0x7e] = 0x5a
  hwBlock[0x7f] = 0xa5
  app.applyHardwareLighting(hwBlock, 'bluetooth')
  app.setDetectedTransport('bluetooth')
  assert.equal(q('#reviewBtn').disabled, true)
  assert.equal(q('#reviewLabel').textContent, 'No changes')
  click('[data-tab=performance]')
  assert.equal(q('#debounce').selectedIndex, 3)
  assert.equal(q('#sleep').selectedIndex, 4)
  click('[data-tab=lighting]')
  assert.equal(q('#brightOut').textContent, '2 / 4')
  assert.equal(q('#speedOut').textContent, '3 / 4')
  assert.equal(q('#colorful').getAttribute('aria-pressed'), 'false')

  // Draft edits appear on the Apply button, on their tabs and in its window
  side('Off')
  click('[data-tab=keys]')
  click('#layers button:first-child')
  click('#categories button')
  click('[data-key=W]')
  choose('Esc')
  click('[data-tab=paint]')
  click('[data-key=Q]')
  click('[data-tab=performance]')
  select('#debounce', 0)
  assert.equal(q('#reviewBtn').disabled, false)
  assert.ok(Number(q('#reviewCount').textContent) >= 4)
  assert.deepEqual([q('[data-tab=keys]').dataset.count, q('[data-tab=macros]').dataset.count], ['1', undefined])

  // Open via the Apply button and verify its sections
  click('#reviewBtn')
  assert.equal(q('#dryRunDialog').hasAttribute('open'), true)
  // Modal open blocks Ctrl+Z shortcut
  window.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'z', ctrlKey: true, bubbles: true}))
  const modalText = q('#dryRunDialog').textContent
  for (const text of [/Connect the MK75 to apply/, /Technical details/, /MK75 over BT 5\.0/, /0x13/, /Lighting/, /Keymap/, /Per-key RGB/, /Performance/, /4096 B/, /Blocks to write/]) {
    assert.match(modalText, text)
  }
  click('#dryRunClose')
  assert.equal(q('#dryRunDialog').hasAttribute('open'), false)

  // Open via Settings modal "Apply changes" button & verify restore points
  click('#settings')
  assert.equal(q('#preferences').hasAttribute('open'), true)
  click('#snapshot')
  assert.equal(q('#restore').disabled, false)
  click('#openDryRun')
  assert.equal(q('#preferences').hasAttribute('open'), false)
  assert.equal(q('#dryRunDialog').hasAttribute('open'), true)
  click('#dryRunClose')
  assert.equal(q('#dryRunDialog').hasAttribute('open'), false)

  // Speed slider updates on animated effects, color mode uses segmented switch, and battery showcase tracks transport
  click('[data-tab=lighting]')
  click('#effects button:nth-child(2)')
  assert.equal(q('#speed').disabled, false)
  q('#speed').value = '4'
  q('#speed').dispatchEvent(new window.Event('input', {bubbles: true}))
  assert.equal(q('#speedOut').textContent, '4 / 4')
  click('#colorful')
  assert.equal(q('#colorful').getAttribute('aria-pressed'), 'true')
  assert.equal(q('#solidColor').getAttribute('aria-pressed'), 'false')
  click('#solidColor')
  assert.equal(q('#colorful').getAttribute('aria-pressed'), 'false')
  assert.equal(q('#solidColor').getAttribute('aria-pressed'), 'true')
  app.setDetectedTransport('wired')
  assert.equal(q('#batteryText').textContent, '—', 'no level is shown before one is read')
  for (const [percent, charging, state, text] of [[80, true, 'charging', '⚡ 80%'], [55, false, 'live', '55%'], [9, false, 'low', '9%']]) {
    app.setDetectedTransport('wireless', 'wireless', {percent, flags: 0, charging, at: 0})
    assert.deepEqual([q('#batteryPill').dataset.state, q('#batteryText').textContent, q('#batteryFill').style.width], [state, text, `${percent}%`])
  }
  app.setDetectedTransport(undefined)
  assert.equal(q('#batteryPill').dataset.state, 'unknown')
  assert.equal(q('#batteryText').textContent, '—')

  // Clicking Self-define opens a prompt above the tile with Yes (Per-Key RGB) and No (stay)
  click('#effects button[data-mode="18"]')
  assert.equal(q('#selfDefinePop').hidden, false)
  click('#selfDefineNo')
  assert.equal(q('#selfDefinePop').hidden, true)
  assert.equal(q('#lighting').hidden, false)
  click('#effects button[data-mode="18"]')
  assert.equal(q('#selfDefinePop').hidden, false)
  click('#selfDefineYes')
  assert.equal(q('#selfDefinePop').hidden, true)
  assert.equal(q('#paint').hidden, false)

  // Apply stays locked until writes are unlocked on a synced keyboard
  const review = await import('../src/ui/review.ts')
  assert.equal(q('#writeModeToggle').getAttribute('aria-pressed'), 'false')
  assert.equal(q('#footerSafetyBadge').textContent, 'v0.6 · Read-only')
  assert.equal(q('#hwBanner').hidden, true)
  let toggledTo
  let applied = 0
  review.bindDevice({onToggleUnlock: (next) => { toggledTo = next }, onApply: () => applied++, onRestore() {}, onCancel() {}, onReview() {}})
  const snapshot = {transport: 'bluetooth', modelTag: Uint8Array.of(3, 0, 0, 0, 0, 198), capturedAt: 0, lighting: hwBlock}
  const state = {snapshot, backupDigest: '8E2C360B', unlocked: false, busy: false}
  assert.equal(q('#dryRunGate').hidden, true, 'nothing to allow without a keyboard')
  review.setDeviceState(state)
  click('#reviewBtn')
  assert.equal(q('#dryRunDialog').hasAttribute('open'), true)
  assert.equal(q('#dryRunGate').hidden, false)
  assert.equal(q('#dryRunApply').disabled, true)
  click('#writeModeToggle')
  assert.equal(toggledTo, true)
  review.setDeviceState({...state, unlocked: true})
  assert.equal(q('#footerSafetyBadge').textContent, 'v0.6 · Writing allowed')
  assert.equal(q('#writeModeState').textContent, 'Writing is allowed')
  assert.match(q('#dryRunApply').textContent, /^Apply \d+ changes$/)
  assert.match(q('#dryRunBody').textContent, /Will not be written.*Base keymap, Per-key RGB could not be read/)
  assert.equal(q('#dryRunApply').disabled, false)
  click('#dryRunApply')
  assert.equal(applied, 1)
  review.setDeviceState({...state, unlocked: true, busy: true, canCancel: true, progressText: 'Writing'})
  assert.equal(q('#dryRunApply').disabled, true)
  assert.equal(q('#dryRunProgress').hidden, false)
  click('#dryRunClose')
  review.setDeviceState({unlocked: false, busy: false})

  // Interrupted-write recovery banner displays actions and dismisses cleanly
  let retryCount = 0
  const {setBanner} = await import('../src/ui/banner.ts')
  setBanner({
    tone: 'warn',
    title: 'Sync interrupted (BT 5.0)',
    detail: 'Keep keyboard awake and retry.',
    progress: 45,
    actions: [
      {label: 'Retry Sync', primary: true, onClick: () => { retryCount++ }},
    ],
  })
  assert.equal(q('#hwBanner').hidden, false)
  assert.equal(q('#hwBanner').dataset.tone, 'warn')
  assert.equal(q('#hwBanner .hw-banner-title').textContent, 'Sync interrupted (BT 5.0)')
  assert.equal(q('#dryRunResult').hidden, false, 'a problem also shows in the review window')
  const bannerButtons = all('#hwBanner .hw-banner-actions button')
  assert.equal(bannerButtons.length, 2)
  bannerButtons[0].click()
  assert.equal(retryCount, 1)
  bannerButtons[1].click()
  assert.equal(q('#hwBanner').hidden, true)
  assert.equal(q('#dryRunResult').hidden, true)
  setBanner({tone: 'danger', title: 'The keyboard needs a restore', detail: '', actions: [{label: 'Restore Backup', onClick() {}}]})
  assert.deepEqual(all('#dryRunResult button').map((b) => b.textContent), ['Restore Backup'], 'cannot be dismissed')
  setBanner()
})

test('edits set aside by a sync can be repeated on top of the keyboard settings', () => {
  const game = ['Escape', 'W']
  const [base, onto] = [profile(0, game), profile(0, game)]
  const draft = structuredClone(base)
  Object.assign(onto, {debounce: 4, sleep: 6, macros: [{name: 'Own', loop: 1, cycles: 1, steps: [[0, 'A'], [2, 'A']]}]})
  onto.light.mode = 3
  onto.paint = {W: '#111111', Q: '#222222'}
  onto.maps = [{J: 'Macro · Own', K: 'A'}, {}]
  draft.light.bright = 1
  draft.sleep = 0
  delete draft.paint.W
  draft.paint.E = '#333333'
  draft.maps[0].PageDown = 'Macro · Double tap'
  assert.deepEqual(mergeEdits(base, base, onto), onto, 'no edits change nothing')
  const merged = mergeEdits(base, draft, onto)
  assert.deepEqual([merged.light.mode, merged.light.bright, merged.debounce, merged.sleep], [3, 1, 4, 0])
  assert.deepEqual(merged.paint, {Q: '#222222', E: '#333333'})
  assert.deepEqual(merged.maps[0], {J: 'Macro · Own', K: 'A', PageDown: 'Macro · Double tap'})
  assert.deepEqual(merged.macros.map((macro) => macro.name), ['Own', 'Double tap'], 'a macro a key needs comes along')
  draft.macros = draft.macros.slice(1)
  assert.equal(mergeEdits(base, draft, onto).macros.length, 2)
})
