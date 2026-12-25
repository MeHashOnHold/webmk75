import {setupComparison} from './compare-panel.ts'
import {TRANSPORT_LABELS} from './hardware/blocks.ts'
import {setupMapper} from './mapper-panel.ts'
import {type Transport} from './protocol/index.ts'
import {Session, type ScanEvent, type Snapshot} from './session.ts'
import {equalBytes, hexByte} from './shared.ts'
import {setDetectedTransport} from './ui/app.ts'
import {$, btn, flash, setText} from './ui/dom.ts'
import {createWorkbench} from './workbench.ts'

const STEPS = [
  'Opening device…',
  'Checking keyboard status…',
  'Verifying the model tag…',
  'Comparing two lighting reads…',
  'Scan complete.',
]
const WAKE = 'Tap Shift on the MK75 to wake it.'
const panel = $('diagnostics')
const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!
const connect = btn('connect')
const stability = btn('stability')
const cancel = btn('cancel')
const pair = btn('pair')
const details = get<HTMLDetailsElement>('details')
const history = get('.history')
const checks = panel.querySelectorAll('.panels li')
const now = () => new Date().toLocaleTimeString()
const hex = (data: Uint8Array) => Array.from(data, hexByte).join(' ')

let session: Session | undefined
let verified = false // The inspector has read and identified the selected device
let shown: Uint8Array | undefined

function status(title: string, message: string, state: string) {
  // Repeating the same text would make a screen reader announce it again.
  if ($('state').textContent !== title) $('state').textContent = title
  if ($('message').textContent !== message) $('message').textContent = message
  document.body.dataset.state = state
}

function log(message: string) {
  const item = document.createElement('li')
  const time = document.createElement('time')
  time.textContent = now()
  item.append(time, message)
  const list = history.querySelector('ol')!
  list.prepend(item)
  if (list.children.length > 8) list.lastElementChild!.remove()
  history.hidden = false
}

const transportOf = (): Transport | undefined =>
  (Object.keys(TRANSPORT_LABELS) as Transport[]).find(key => TRANSPORT_LABELS[key] === session?.transport)

function progress(step: number) {
  $('count').textContent = `${step} / 4`
  checks.forEach((item, i) => {
    item.classList.toggle('done', i < step)
    item.ariaLabel = `${item.textContent} ${i < step ? 'passed' : 'pending'}`
  })
  $('vid').textContent = !step ? '—' : transportOf() === 'bluetooth' ? '3554 : FA07' : '3554 : FA09'
  $('hid').textContent = step ? '0x13 · 19 B + ID' : '—'
}

function clearReading() {
  shown = undefined
  progress(0)
  details.open = false
  details.hidden = true
  get('pre').textContent = ''
  $('tag').textContent = $('size').textContent = '—'
}

function showReading({tag, lighting}: Snapshot) {
  if (shown && equalBytes(shown, lighting)) return
  shown = lighting.slice()
  $('tag').textContent = hex(tag)
  $('size').textContent = '128 B · 10 reports'
  get('pre').textContent = Array.from({length: 8}, (_, i) =>
    `${hexByte(i * 16)}    ${hex(lighting.subarray(i * 16, i * 16 + 16))}`).join('\n')
  details.hidden = false
  const transport = transportOf()
  if (transport) workbench.showLighting(lighting, transport)
}

const workbench = createWorkbench({
  log,
  status,
  stopReads() {
    if (session?.watching) session.stopWatch()
    else session?.cancel()
  },
  startSweep() {
    if ($('mapper').hidden) connect.click()
    else btn('mapper-start').click()
  },
  onChange: () => updateHeader(),
})

function render(event: ScanEvent) {
  const watching = event.kind === 'watching' || event.kind === 'sample'
  const running = watching || event.kind === 'reading' || event.kind === 'waiting'
  const hadFocus = [cancel, stability, connect].includes(document.activeElement as HTMLButtonElement)
  cancel.hidden = !running
  cancel.textContent = watching ? 'Stop mapping' : 'Cancel read'
  connect.hidden = running
  connect.disabled = event.kind === 'selecting'
  stability.hidden = event.kind !== 'complete' && !(event.kind === 'watch-stopped' && session!.selected)
  if (hadFocus) (running ? cancel : connect).focus({preventScroll: true})
  connect.querySelector('span')!.textContent = session!.selected ? 'Read again' : 'Connect'

  switch (event.kind) {
    case 'watching':
      if (event.state === 'waiting') {
        status('Waiting for keyboard', `${WAKE} Mapping resumes automatically.`, 'busy')
        log('Keyboard offline during mapping.')
      } else if (event.state === 'settling') {
        status('Continuous mapping', 'Lighting changed mid-read. Waiting for a stable snapshot…', 'busy')
      } else if (document.body.dataset.state !== 'success') {
        status('Continuous mapping', 'Watching the 128-byte lighting block…', 'busy')
      }
      return
    case 'sample':
      progress(4)
      showReading(event.snapshot)
      status('Continuous mapping', 'Live lighting verified. Follow the prompt above.', 'success')
      if (event.woke) log(`Keyboard woke during mapping · ${event.elapsed} ms`)
      return
    case 'watch-stopped':
      status('Mapping paused', `Stopped at ${now()}.`, 'idle')
      log('Mapping paused.')
      return
    case 'reading':
    case 'waiting':
      if (!event.step) clearReading()
      progress(event.step)
      if (event.kind === 'waiting') {
        status('Waiting for keyboard', `${WAKE} Checking every two seconds, up to eight times.`, 'busy')
        log('Keyboard offline. Waiting for wake.')
      } else {
        status(event.total === 1 ? 'Reading device' : `Scan ${event.pass} of ${event.total}`, STEPS[event.step], 'busy')
      }
      return
    case 'complete': {
      const {snapshot, elapsed, total, woke} = event
      showReading(snapshot)
      const summary = total === 3 ? '3 scans passed. All 6 lighting reads matched.' : 'Both lighting reads matched.'
      status('MK75 verified', `${summary} Device released at ${now()}.`, 'success')
      log(`${woke ? 'Keyboard woke. ' : ''}${summary} Model reply ${snapshot.identityLength} B · ${elapsed} ms`)
      return
    }
  }
  clearReading()
  switch (event.kind) {
    case 'wired':
      $('vid').textContent = '258A : 010C'
      $('hid').textContent = '0x06 · 519 B + ID'
      status('USB-C detected', 'Use Sync from MK75 below. Scans and mapping need 2.4 GHz or Bluetooth.', 'idle')
      return
    case 'selecting':
      status('Connecting', 'Select the MK75 or its receiver in the browser prompt.', 'busy')
      return
    case 'cleared':
      status('Session cleared', 'Connect the keyboard to take a fresh reading.', 'idle')
      return
    case 'error':
      status('Read incomplete', event.message, 'error')
      break
    case 'disconnected':
      status('Disconnected', 'Device removed. Reconnect it to start a fresh scan.', 'idle')
      break
    case 'reconnected':
      status('Receiver detected', 'Choose Read again to verify the keyboard on this connection.', 'idle')
      break
    case 'cancelled':
      status('Read cancelled', 'No new reading saved. You can start a fresh scan.', 'idle')
      break
  }
  log(`${$('state').textContent} · ${$('message').textContent}`)
}

function updateHeader(event?: ScanEvent) {
  const kind = event?.kind
  if (kind === 'sample' || kind === 'complete') verified = true
  else if (!session?.selected || kind === 'error' || kind === 'reconnected' || kind === 'wired') verified = false

  const {busy, transport: synced, power} = workbench
  const transport = synced ?? (verified ? transportOf() : undefined)
  const label = transport && TRANSPORT_LABELS[transport]
  setDetectedTransport(transport, transport ?? (session?.busy ? transportOf() : undefined), power)
  const waiting = kind === 'waiting' || (event?.kind === 'watching' && event.state === 'waiting')
  pair.disabled = kind === 'selecting' || !!busy
  setText(pair, transport || session?.busy ? 'Disconnect' : 'Connect')
  $('status').dataset.state = transport ? 'connected' : busy || waiting || session?.busy ? 'busy' : 'demo'
  setText($('status'), busy ?? (waiting ? 'Wake keyboard' : label ? `Connected · ${label}` : session?.busy ? 'Checking…' : 'Not connected'))
  $('status').title = $('message').textContent
  $('link').textContent = label ?? 'Demo'
  $('verification').textContent = transport ? 'MK75 verified' : 'Not connected'
  $('connLed').classList.toggle('lit', !!transport)
  // The inspector shares the device with a sync or write, so it waits.
  $('mapper').inert = $('comparison').inert = !!busy
  if (session) connect.disabled = stability.disabled = !!busy || kind === 'selecting'
  if (kind === 'error') openDiagnostics()
  if (waiting && !panel.open) flash(WAKE)
}

function openDiagnostics() {
  if (panel.open) return
  if (panel.showModal) panel.showModal()
  else panel.open = true
}
$('openDiagnostics').onclick = openDiagnostics
panel.onclose = () => session?.stopWatch()
$('help').onclick = () => $('helpDialog').showModal()
$('clear').onclick = () => {
  history.querySelector('ol')!.replaceChildren()
  history.hidden = true
  ;(cancel.hidden ? connect : cancel).focus()
}
pair.onclick = () => {
  if (!workbench.transport && !verified && !session?.busy) {
    void workbench.sync()
    return
  }
  session?.clear()
  workbench.disconnect()
}

if (!window.isSecureContext || !navigator.hid) {
  connect.disabled = pair.disabled = true
  status('WebHID unavailable', 'Open this page in desktop Chrome or Edge over HTTPS or localhost.', 'error')
  pair.title = 'Needs desktop Chrome or Edge over HTTPS or localhost'
} else {
  const active = session = new Session(navigator.hid, event => {
    render(event)
    updateHeader(event)
    updateMapper(event)
    updateComparison(event)
    workbench.render()
  }, navigator.locks, true)
  const updateMapper = setupMapper(active, entries => workbench.setSweep(entries))
  const updateComparison = setupComparison(active)
  window.addEventListener('pagehide', () => active.clear())
  connect.onclick = () => {
    openDiagnostics()
    void active.read()
  }
  stability.onclick = () => void active.read(3)
  cancel.onclick = () => (active.watching ? active.stopWatch() : active.cancel())
  updateHeader()
}
workbench.render()
