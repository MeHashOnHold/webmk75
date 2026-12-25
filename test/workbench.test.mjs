import {after, before, test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {createMemoryStorage} from './helpers.mjs'
import {createVirtualKeyboard, factoryLighting, macroImage} from './virtual-keyboard.mjs'

// The whole app against a virtual keyboard with memory: connect, edit, unlock, apply, restore.
const saved = new Map()
let dom
let chosen
let app
const hid = Object.assign(new EventTarget(), {requestDevice: async () => (chosen ? [chosen.device] : [])})
const q = (selector) => document.querySelector(selector)
const click = (selector) => q(selector).click()
const cards = () => q('#hwWorkbench')
const cardButton = (text) => [...cards().querySelectorAll('button')].find((node) => node.textContent === text)
const banner = () => (q('#hwBanner').hidden ? '' : `${q('#hwBanner .hw-banner-title').textContent}: ${q('#hwBanner .hw-banner-detail').textContent}`)
const bannerButton = (text) => banner() && [...q('#hwBanner .hw-banner-actions').children].find((node) => node.textContent === text)

async function until(check, what) {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.fail(`Timed out waiting for ${what}. Banner: ${banner()}`)
}
const idle = () => until(() => !q('#writeModeToggle').disabled, 'the job to end')

const isConnected = () => /Read at/.test(cards().textContent)

// The header button disconnects when a keyboard is already connected.
async function connect(transport, prepare) {
  if (isConnected()) click('#pair')
  chosen = createVirtualKeyboard(transport)
  prepare?.(chosen)
  click('#pair')
  await until(() => q('#writeModeToggle').disabled, 'the sync to start')
  await idle()
  return chosen
}
const allowWriting = () => { if (q('#writeModeToggle').getAttribute('aria-pressed') === 'false') click('#writeModeToggle') }
async function apply() {
  click('#reviewBtn')
  allowWriting()
  click('#dryRunApply')
  await until(() => q('#writeModeToggle').disabled, 'Apply to start')
}
before(async () => {
  dom = new JSDOM(readFileSync(new URL('../index.html', import.meta.url), 'utf8'))
  Object.defineProperty(dom.window, 'isSecureContext', {value: true})
  const locks = {request: async (name, options, run) => run({name})}
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, Option: dom.window.Option,
    navigator: {hid, locks, clipboard: {writeText: async () => {}}}, localStorage: createMemoryStorage(),
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {value, configurable: true})
  }
  await import('../src/main.ts')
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

test('Connect reads the keyboard into the editor and saves a backup', async () => {
  const keyboard = await connect('wired', ({memory}) => {
    memory.lighting[0].set(factoryLighting({0x0a: 2, 0x3c: 1, 0x03: 3}))
    memory.gameLeds[0][14] = 255
    memory.macros[0].set(macroImage(2, 'Dash'))
  })
  const {light, debounce, paint, macros} = app.getCurrentProfile()
  assert.deepEqual([light.mode, light.bright, debounce], [1, 1, 3])
  assert.deepEqual(paint, {W: '#ff0000'})
  assert.deepEqual(macros.map((macro) => macro.name), ['Dash'])
  assert.equal(banner(), '')
  assert.match(cards().textContent, /USB-C/)
  assert.match(cards().textContent, /Sync over USB-C/)
  assert.deepEqual(keyboard.writes, [])
  assert.equal(q('#reviewBtn').disabled, true, 'nothing to apply right after a sync')
  assert.equal(q('#status').dataset.state, 'connected')
})

test('Apply stays locked until unlocked, then writes, verifies and can be restored', async () => {
  const keyboard = await connect('wired')
  const original = structuredClone(keyboard.memory)
  click('[data-tab=keys]')
  click('[data-key=J]')
  ;[...document.querySelectorAll('#actions button')].find((node) => node.textContent === 'Esc').click()
  assert.equal(q('#reviewCount').textContent, '1')
  assert.equal(q('#dryRunApply').disabled, true)
  assert.equal(cardButton('Restore').disabled, true)

  click('#writeModeToggle')
  assert.equal(q('#dryRunApply').disabled, false)
  await apply()
  await idle()
  assert.match(banner(), /^Applied and verified: Base keymap/)
  assert.deepEqual([...keyboard.memory.matrix[0].subarray(45 * 4, 45 * 4 + 4)], [0, 0, 0, 0x29])
  assert.deepEqual([...new Set(keyboard.writes)], ['matrix'], 'only the changed block is written')
  assert.equal(q('#reviewBtn').disabled, true)
  assert.equal(app.getCurrentProfile().maps[0].J, 'Esc')
  assert.match(cards().textContent, /Before writing/)
  assert.equal(keyboard.device.opened, false)

  cardButton('Restore').click()
  await until(() => /^Backup restored/.test(banner()), 'the restore')
  await idle()
  assert.deepEqual(keyboard.memory, original)
  assert.equal(app.getCurrentProfile().maps[0].J, undefined)
})

test('Apply keeps bytes that changed on the keyboard since the sync', async () => {
  const keyboard = await connect('wired')
  keyboard.memory.lighting[0][0x16] = 7 // Not an editor setting
  q('#debounce').selectedIndex = 2
  q('#debounce').dispatchEvent(new window.Event('change'))
  await apply()
  await idle()
  assert.match(banner(), /Applied and verified/)
  assert.deepEqual([keyboard.memory.lighting[0][0x03], keyboard.memory.lighting[0][0x16]], [2, 7])
})

test('a failed write is rolled back and the draft is kept', async () => {
  const keyboard = await connect('wired')
  const original = structuredClone(keyboard.memory)
  let faults = 1
  keyboard.onWrite = ({name}) => (name === 'gameLeds' && faults-- > 0 ? 'ignore' : undefined)
  click('[data-tab=paint]')
  click('[data-key=Q]')
  await apply()
  await idle()
  assert.match(banner(), /^Apply failed: .*restored and verified/)
  assert.deepEqual(keyboard.memory, original)
  assert.ok(app.getCurrentProfile().paint.Q)
  // The review window stays open and shows the reason and the way on
  assert.ok(q('#dryRunDialog').hasAttribute('open'))
  assert.equal(q('#dryRunResult').hidden, false)
  assert.match(q('#dryRunResult').textContent, /Apply failed.*restored and verified/s)
  q('#dryRunResult button.primary').click()
  await until(() => /Applied and verified/.test(banner()), 'the retry')
  await idle()
  assert.notDeepEqual(keyboard.memory, original)
})

test('an unplug mid-write asks for a restore, which works on the replugged keyboard', async () => {
  const keyboard = await connect('wired')
  const original = structuredClone(keyboard.memory)
  click('[data-tab=paint]')
  click('[data-key=E]')
  keyboard.onWrite = () => {
    hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: keyboard.device}))
    return 'unplug'
  }
  await apply()
  await idle()
  assert.match(banner(), /^The keyboard needs a restore/)
  assert.match(q('#dryRunResult').textContent, /needs a restore/)
  keyboard.memory.gameLeds[0].fill(9) // Whatever a torn write leaves behind
  keyboard.onWrite = undefined
  bannerButton('Restore Backup').click()
  await until(() => /^Backup restored/.test(banner()), 'the restore')
  await idle()
  assert.deepEqual(keyboard.memory, original)
  assert.equal(q('#dryRunDialog').hasAttribute('open'), false)
})

test('a report that never returns after an unplug still ends in a restore, also on the next connect', async () => {
  const keyboard = await connect('wired')
  const original = structuredClone(keyboard.memory)
  click('[data-tab=keys]')
  click('[data-key=J]')
  click('#categories button')
  ;[...document.querySelectorAll('#actions button')].find((node) => node.textContent === 'Esc').click()
  q('#debounce').selectedIndex = 4
  q('#debounce').dispatchEvent(new window.Event('change'))
  keyboard.onWrite = ({name}) => {
    if (name !== 'matrix') return
    setTimeout(() => hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: keyboard.device})), 20)
    return 'hang'
  }
  const started = Date.now()
  await apply()
  await idle()
  assert.ok(Date.now() - started < 3000, 'it does not wait for the report')
  assert.match(banner(), /^The keyboard needs a restore: The USB-C connection dropped/)
  assert.notDeepEqual(keyboard.memory, original, 'lighting was already written')

  // Connecting instead of restoring, as after a reload, still says so. Nothing is written until the owner agrees.
  const again = await connect('wired', ({memory}) => Object.assign(memory, structuredClone(keyboard.memory)))
  assert.match(banner(), /^The last save was cut off/)
  assert.deepEqual(again.writes, [])
  bannerButton('Allow writing and restore').click()
  await until(() => /^Backup restored/.test(banner()), 'the restore')
  await idle()
  assert.deepEqual(again.memory, original)
  await connect('wired')
  assert.doesNotMatch(banner(), /cut off/)
})

test('connecting keeps unapplied edits within reach, and disconnecting locks writing again', async () => {
  await connect('wired')
  allowWriting()
  click('[data-tab=keys]')
  click('[data-key=J]')
  ;[...document.querySelectorAll('#actions button')].find((node) => node.textContent === 'Esc').click()
  click('#pair')
  assert.equal(q('#writeModeToggle').getAttribute('aria-pressed'), 'false')
  await connect('wired', ({memory}) => memory.lighting[0].set(factoryLighting({0x03: 4})))
  assert.match(banner(), /^1 edit set aside/)
  assert.deepEqual([app.getCurrentProfile().maps[0].J, app.getCurrentProfile().debounce], [undefined, 4])
  bannerButton('Bring them back').click()
  assert.equal(banner(), '')
  assert.deepEqual([app.getCurrentProfile().maps[0].J, app.getCurrentProfile().debounce], ['Esc', 4])
  assert.equal(q('#reviewCount').textContent, '1')
  click('#undo')
})

test('cancelling a sync changes nothing, and unplugging ends the session', async () => {
  if (isConnected()) click('#pair')
  const before = structuredClone(app.getCurrentProfile())
  chosen = createVirtualKeyboard('wired')
  chosen.memory.lighting[0][0x03] = 4
  click('#pair')
  await until(() => bannerButton('Cancel'), 'the Cancel button')
  bannerButton('Cancel').click()
  await idle()
  assert.equal(banner(), '')
  assert.deepEqual(app.getCurrentProfile(), before)
  assert.equal(chosen.device.opened, false)

  const keyboard = await connect('wired')
  hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: createVirtualKeyboard('wired').device}))
  assert.ok(isConnected(), 'another device leaving is ignored')
  hid.dispatchEvent(Object.assign(new Event('disconnect'), {device: keyboard.device}))
  assert.equal(isConnected(), false)
})

test('the battery level follows the keyboard while the page is in use', async () => {
  const keyboard = await connect('wireless', ({memory}) => { memory.power[0] = Uint8Array.of(64, 1) })
  assert.equal(q('#batteryText').textContent, '64%')
  const synced = keyboard.reads.length
  keyboard.memory.power[0] = Uint8Array.of(63, 0x10)
  window.dispatchEvent(new window.Event('focus'))
  await until(() => q('#batteryText').textContent === '⚡ 63%', 'a fresh battery level')
  assert.deepEqual(keyboard.reads.slice(synced), ['online', 'identity', 'power'])
  assert.deepEqual(keyboard.writes, [])
  assert.equal(keyboard.device.opened, false)
})

test('the lighting trial restores the old lighting, over 2.4 GHz too', async () => {
  const keyboard = await connect('wireless')
  const original = structuredClone(keyboard.memory)
  const slider = q('#bright')
  slider.value = '1'
  slider.dispatchEvent(new window.Event('input'))
  slider.dispatchEvent(new window.Event('change'))
  allowWriting()
  cardButton('Run reversible trial').click()
  await until(() => /^Trial/.test(banner()), 'the trial')
  await idle()
  assert.match(banner(), /^Trial passed: Wrote 0x3A/)
  assert.deepEqual(keyboard.memory, original)
  assert.equal(app.getCurrentProfile().light.bright, 1, 'the draft is kept')
})

// Bytes the real keyboard returned over USB-C on 2026-12-25: Self-define stored as mode 21.
test('Self-define stored as mode 21 can be trialled and applied', async () => {
  const selfDefine = {0x09: 1, 0x0a: 21, 0x38: 0xff, 0x39: 0xff}
  const keyboard = await connect('wired', ({memory}) => memory.lighting[0].set(factoryLighting(selfDefine)))
  const original = structuredClone(keyboard.memory)
  assert.equal(app.getCurrentProfile().light.mode, 18)
  const slider = q('#bright')
  slider.value = '3'
  slider.dispatchEvent(new window.Event('input'))
  slider.dispatchEvent(new window.Event('change'))
  allowWriting()
  cardButton('Run reversible trial').click()
  await until(() => /^Trial|stopped/.test(banner()), 'the trial')
  await idle()
  assert.match(banner(), /^Trial passed: Wrote 0x75,/)
  assert.deepEqual(keyboard.memory, original)

  await apply()
  await idle()
  assert.deepEqual(keyboard.memory.lighting[0], factoryLighting({...selfDefine, 0x75: 3}), 'only brightness changed')
})

test('edits apply by themselves only when that is on and writing is allowed', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const debounce = (index) => {
    q('#debounce').selectedIndex = index
    q('#debounce').dispatchEvent(new window.Event('change'))
  }
  const keyboard = await connect('wired')
  const stored = () => keyboard.memory.lighting[0][0x03]
  const start = stored()
  assert.equal(q('#autoApply .on').textContent, 'When I click Apply', 'off by default')
  allowWriting()
  debounce(4)
  await wait(1800)
  assert.deepEqual(keyboard.writes, [], 'off: an edit waits for Apply')

  click('#writeModeToggle')
  click('#autoApply button')
  debounce(3)
  await wait(1800)
  assert.deepEqual(keyboard.writes, [], 'writing is locked')

  // Allowing writing applies what is pending. The banner stays out of the way and the page is not rebuilt.
  allowWriting()
  await until(() => stored() === 3, 'the first automatic Apply')
  await idle()
  assert.equal(banner(), '')
  assert.equal(q('#reviewBtn').disabled, true)

  // Quick edits become one write.
  let count = keyboard.writes.length
  const written = () => keyboard.writes.slice(count)
  for (const index of [0, 1, 2]) debounce(index)
  await until(() => stored() === 2, 'the second automatic Apply')
  await idle()
  assert.deepEqual(written(), ['lighting'])

  // More of them do not fill up the backups. The one from before the first automatic Apply stays.
  const backups = () => cards().textContent.match(/Before writing/g).length
  const kept = backups()
  for (const index of [4, 1, 3]) {
    debounce(index)
    await until(() => stored() === index, 'another automatic Apply')
    await idle()
  }
  assert.ok(backups() <= kept + 1, `${kept} backups grew to ${backups()}`)
  assert.equal(written().length, 4)

  // A failure is shown, undone, and not repeated until the user asks.
  let faults = 1
  keyboard.onWrite = () => (faults-- > 0 ? 'ignore' : undefined)
  debounce(0)
  await until(() => /Automatic Apply is paused/.test(banner()), 'the failure')
  await idle()
  keyboard.onWrite = undefined
  assert.equal(stored(), 3)
  count = keyboard.writes.length
  debounce(1)
  await wait(1800)
  assert.deepEqual(written(), [], 'paused after a failure')
  bannerButton('Retry').click()
  await until(() => stored() === 1, 'the retry')
  await idle()
  debounce(start)
  await until(() => stored() === start, 'automatic Apply to resume')
  await idle()
  click('#autoApply button:last-child')
})

test('the source never builds HTML from strings', () => {
  const root = new URL('../src/', import.meta.url)
  const files = readdirSync(root, {recursive: true}).filter((name) => name.endsWith('.ts'))
  assert.ok(files.length > 30)
  for (const name of files) {
    const text = readFileSync(new URL(name.replaceAll('\\', '/'), root), 'utf8')
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/, name)
  }
})
