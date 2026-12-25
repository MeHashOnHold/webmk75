import {byte} from './comparison.ts'
import {chainModes, ContinuousMapper, formatDiffs, type ChainMode, type MapperEntry} from './continuous-mapper.ts'
import type {ScanEvent, Session} from './session.ts'
import {errorText} from './shared.ts'

function playTone(kind: 'step' | 'confirm' | 'cycle' | 'warn') {
  const Ctx = (globalThis as {AudioContext?: typeof AudioContext}).AudioContext
  if (!Ctx) return
  try {
    const ctx = new Ctx()
    const notes: [number, number, number][] =
      kind === 'step' ? [[520, 0, 0.07]] :
      kind === 'confirm' ? [[660, 0, 0.06], [880, 0.07, 0.09]] :
      kind === 'cycle' ? [[523, 0, 0.07], [659, 0.08, 0.07], [784, 0.16, 0.14]] :
      [[300, 0, 0.1]]
    const now = ctx.currentTime
    for (const [freq, offset, dur] of notes) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.08, now + offset)
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + offset)
      osc.stop(now + offset + dur + 0.01)
    }
    setTimeout(() => { void ctx.close().catch(() => {}) }, 450)
  } catch {
    // Audio playback is optional and may be blocked by browser policy.
  }
}

const ASLEEP = 'Keyboard is sleeping. Tap Shift on the MK75 to wake it and continue.'
const SETTLING = 'Lighting changed mid-read. Waiting for the next stable snapshot…'

export function setupMapper(session: Session, onEntriesChange?: (entries: readonly MapperEntry[]) => void) {
  const panel = document.querySelector<HTMLElement>('#mapper')!
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!
  const modeSelect = get<HTMLSelectElement>('#mapper-mode')
  const presetInput = get<HTMLInputElement>('#mapper-preset')
  const soundToggle = get<HTMLInputElement>('#mapper-sound')
  const startBtn = get<HTMLButtonElement>('#mapper-start')
  const skipBtn = get<HTMLButtonElement>('#mapper-skip')
  const acceptBtn = get<HTMLButtonElement>('#mapper-accept')
  const rebaselineBtn = get<HTMLButtonElement>('#mapper-rebaseline')
  const copyBtn = get<HTMLButtonElement>('#mapper-copy')
  const clearBtn = get<HTMLButtonElement>('#mapper-clear')
  const badge = get('#mapper-badge')
  const modeNote = get('#mapper-mode-note')
  const promptCard = get('#mapper-prompt')
  const shortcutEl = get('#mapper-shortcut')
  const stepTitleEl = get('#mapper-step-title')
  const hintEl = get('#mapper-hint')
  const metaEl = get('#mapper-meta')
  const driftEl = get('#mapper-drift')
  const summaryEl = get('#mapper-summary')
  const overviewEl = get('#mapper-overview')
  const logWrap = get('#mapper-log')
  const logBody = get<HTMLTableSectionElement>('#mapper-log tbody')
  const manualCopy = get('#mapper-manual-copy')
  const fallback = get<HTMLTextAreaElement>('#mapper-manual-copy textarea')
  const copyStatus = get('#mapper-copy-status')

  for (const [key, info] of Object.entries(chainModes)) {
    modeSelect.add(new Option(info.label, key))
  }

  let mapper: ContinuousMapper | undefined
  let watchState: 'idle' | 'polling' | 'settling' | 'waiting' | 'paused' | 'cycle' | 'disconnected' | 'error' = 'idle'
  let lastElapsed = 0
  let statusNotice = ''
  let logVersion = 0
  let renderedVersion = -1

  function createMapper() {
    const mode = modeSelect.value as ChainMode
    const next = new ContinuousMapper(mode, mode === 'free-watch' ? '' : presetInput.value)
    if (mode === 'free-watch') next.setWatchTag(presetInput.value)
    return next
  }

  function beep(kind: 'step' | 'confirm' | 'cycle' | 'warn') {
    if (soundToggle.checked) playTone(kind)
  }

  function resetCopy() {
    manualCopy.hidden = true
    fallback.value = ''
    copyStatus.textContent = ''
  }

  function renderOverview() {
    if (!mapper || !mapper.entries.length) {
      overviewEl.hidden = true
      overviewEl.replaceChildren()
      return
    }
    const overview = mapper.offsetOverview()
    const items: [string, Map<number, Set<string>>][] = [
      ['Brightness', overview.brightness],
      ['Speed', overview.speed],
      ['Color', overview.color],
      ['Preset switch', overview.preset],
    ]
    overviewEl.replaceChildren()
    let shown = 0
    for (const [title, map] of items) {
      if (!map.size) continue
      shown++
      const chip = document.createElement('div')
      chip.className = 'offset-chip'
      const label = document.createElement('span')
      label.className = 'offset-chip-label'
      label.textContent = title
      const values = document.createElement('code')
      values.textContent = [...map.keys()].sort((a, b) => a - b).map(byte).join(', ')
      chip.append(label, values)
      overviewEl.append(chip)
    }
    overviewEl.hidden = shown === 0
  }

  function renderTable() {
    renderedVersion = logVersion
    summaryEl.textContent = mapper ? mapper.summarize() : ''
    onEntriesChange?.(mapper ? mapper.entries : [])
    renderOverview()
    logBody.replaceChildren()
    if (!mapper) return
    const entries = [...mapper.entries].reverse()
    for (const entry of entries) {
      const row = logBody.insertRow()
      const idCell = document.createElement('th')
      idCell.scope = 'row'
      idCell.textContent = String(entry.id)
      row.append(idCell)
      row.insertCell().textContent = entry.presetLabel
      row.insertCell().textContent = entry.action + ' (' + entry.shortcut + ')'
      const statusCell = row.insertCell()
      statusCell.textContent = entry.status + (entry.note ? ' · ' + entry.note : '')
      statusCell.className = 'status-' + entry.status
      row.insertCell().textContent = formatDiffs(entry.diffs)
    }
  }

  function render() {
    const mode = modeSelect.value as ChainMode
    const active = session.watching
    const busyOther = session.busy && !active
    const hasLog = !!mapper?.entries.length
    const hasStarted = !!mapper?.started

    modeSelect.disabled = active || hasStarted
    startBtn.disabled = busyOther || (!session.selected && !active)
    startBtn.textContent = active ? 'Pause mapping' : hasStarted ? 'Resume mapping' : 'Start mapping'

    const badgeText: Record<typeof watchState, string> = {
      idle: 'Ready',
      polling: 'Watching',
      settling: 'Settling…',
      waiting: 'Waiting for wake',
      paused: 'Paused',
      cycle: 'Cycle complete',
      disconnected: 'Disconnected · data kept',
      error: 'Paused on error',
    }
    badge.textContent = badgeText[watchState]
    badge.dataset.state = watchState

    const showPrompt = !!mapper && (active || hasStarted)
    promptCard.hidden = !showPrompt
    modeNote.textContent = !showPrompt && statusNotice ? statusNotice : chainModes[mode].summary
    modeNote.classList.toggle('mismatch', !showPrompt && watchState === 'error' && !!statusNotice)

    if (mapper && showPrompt) {
      const p = mapper.prompt()
      const nextTitle = mapper.mode === 'free-watch'
        ? p.title
        : mapper.presetLabel + ' · ' + p.title
      const nextHint = statusNotice || p.hint
      if (shortcutEl.textContent !== p.shortcut) shortcutEl.textContent = p.shortcut
      if (stepTitleEl.textContent !== nextTitle) stepTitleEl.textContent = nextTitle
      if (hintEl.textContent !== nextHint) hintEl.textContent = nextHint

      const initialNote = mapper.started
        ? (mapper.matchesInitial
          ? 'Matches start baseline (128/128 B)'
          : mapper.diffFromInitialCount + ' B differ from start')
        : 'Waiting for first verified snapshot'
      metaEl.textContent = [
        mapper.presets.length ? mapper.presets.length + (mapper.presets.length === 1 ? ' preset' : ' presets') : '',
        lastElapsed ? 'Last read ' + lastElapsed + ' ms' : '',
        initialNote,
      ].filter(Boolean).join(' · ')

      const drift = mapper.driftRows
      driftEl.hidden = !drift.length
      driftEl.textContent = drift.length ? 'Remaining diff vs baseline: ' + formatDiffs([...drift], 8) : ''

      skipBtn.hidden = !p.canSkip
      skipBtn.disabled = !active
      acceptBtn.hidden = !p.canAccept
      acceptBtn.disabled = !active
      rebaselineBtn.hidden = !hasStarted || mapper.mode === 'free-watch'
      rebaselineBtn.disabled = !active
      presetInput.placeholder = mapper.mode === 'free-watch'
        ? 'Optional tag for next change'
        : 'Name ' + mapper.presetLabel + ' (e.g. Wave)'
    } else {
      presetInput.placeholder = mode === 'free-watch'
        ? 'Optional tag for next change'
        : 'Optional first preset name (e.g. Wave)'
    }

    const showLog = hasLog || (hasStarted && watchState !== 'idle')
    logWrap.hidden = !showLog
    copyBtn.disabled = !mapper || (!hasLog && !hasStarted)
    clearBtn.disabled = active || (!mapper && !hasLog)

    if (renderedVersion !== logVersion) renderTable()
  }

  modeSelect.onchange = () => {
    if (!mapper?.started) {
      mapper = undefined
      if (watchState === 'error') {
        watchState = 'idle'
        statusNotice = ''
      }
      logVersion++
    }
    render()
  }

  presetInput.oninput = () => {
    if (!mapper) return
    if (mapper.mode === 'free-watch') {
      mapper.setWatchTag(presetInput.value)
    } else {
      mapper.renamePreset(mapper.presetIndex, presetInput.value)
      logVersion++
      render()
    }
  }

  startBtn.onclick = () => {
    resetCopy()
    statusNotice = ''
    if (session.watching) {
      session.stopWatch()
      return
    }
    if (!mapper) {
      mapper = createMapper()
      logVersion++
    }
    watchState = 'polling'
    render()
    void session.watch(550)
  }

  skipBtn.onclick = () => {
    if (!mapper || !session.watching) return
    statusNotice = ''
    const skipped = mapper.skip()
    if (skipped) {
      beep('step')
      logVersion++
    }
    render()
    if (skipBtn.hidden || skipBtn.disabled) startBtn.focus({preventScroll: true})
  }

  acceptBtn.onclick = () => {
    if (!mapper || !session.watching) return
    statusNotice = ''
    const accepted = mapper.acceptReturn()
    if (accepted) {
      beep('confirm')
      logVersion++
    }
    render()
    if (acceptBtn.hidden || acceptBtn.disabled) startBtn.focus({preventScroll: true})
  }

  rebaselineBtn.onclick = () => {
    if (!mapper || !session.watching) return
    statusNotice = 'Preset baseline updated to the latest verified snapshot.'
    mapper.rebaseline()
    logVersion++
    render()
  }

  clearBtn.onclick = () => {
    if (session.watching) return
    mapper = undefined
    watchState = 'idle'
    lastElapsed = 0
    statusNotice = ''
    presetInput.value = ''
    logVersion++
    resetCopy()
    if (!session.selected) panel.hidden = true
    render()
    if (panel.hidden) {
      document.querySelector<HTMLButtonElement>('#connect')?.focus({preventScroll: true})
    } else {
      startBtn.focus({preventScroll: true})
    }
  }

  copyBtn.onclick = async () => {
    if (!mapper) return
    resetCopy()
    const currentMapper = mapper
    const text = currentMapper.report()
    try {
      await navigator.clipboard.writeText(text)
      if (mapper === currentMapper && text === currentMapper.report()) {
        copyStatus.textContent = 'Mapping report copied.'
      }
    } catch {
      if (mapper !== currentMapper || text !== currentMapper.report()) return
      manualCopy.hidden = false
      fallback.value = text
      fallback.select()
    }
  }

  render()

  // Drops the session but keeps the panel's chosen chain.
  function reset() {
    mapper = undefined
    watchState = 'idle'
    statusNotice = ''
    logVersion++
  }

  function feed(event: Extract<ScanEvent, {kind: 'sample'}>) {
    lastElapsed = event.elapsed
    mapper ??= createMapper()
    try {
      const result = mapper.feed(event.snapshot)
      if (result.kind === 'unchanged') return
      logVersion++
      statusNotice = ''
      if (result.kind === 'preset' || result.kind === 'cycle') presetInput.value = ''
      if (result.kind === 'cycle') {
        watchState = 'cycle'
        statusNotice = `Cycle detected: matched ${result.matchedLabel} (all 128 B). Mapping paused so you can copy your report.`
        session.stopWatch()
      }
      beep(result.kind === 'cycle' ? 'cycle' : result.kind === 'drift' ? 'warn' : result.kind === 'changed' ? 'step' : 'confirm')
    } catch (error) {
      watchState = 'error'
      statusNotice = errorText(error)
      beep('warn')
      session.stopWatch()
    }
  }

  return (event: ScanEvent) => {
    const hasLog = !!mapper?.entries.length
    switch (event.kind) {
      case 'complete':
        panel.hidden = false
        if (watchState === 'disconnected' || watchState === 'error') {
          watchState = mapper?.started ? 'paused' : 'idle'
          if (!mapper?.started) statusNotice = ''
        }
        break
      case 'watching':
        panel.hidden = false
        watchState = event.state
        if (event.state === 'waiting') statusNotice = ASLEEP
        else if (event.state === 'settling') statusNotice = SETTLING
        else if (statusNotice === ASLEEP || statusNotice === SETTLING) statusNotice = ''
        break
      case 'sample':
        feed(event)
        break
      case 'watch-stopped':
        if (watchState !== 'cycle' && watchState !== 'error') watchState = mapper?.started ? 'paused' : 'idle'
        break
      case 'error': {
        const keep = !!mapper?.started || hasLog
        if (!keep) reset()
        if (keep || session.selected) {
          watchState = 'error'
          statusNotice = event.message + (keep ? ' Recorded results are preserved below.' : '')
        }
        panel.hidden = !keep && !session.selected
        break
      }
      case 'disconnected':
        panel.hidden = !hasLog
        if (hasLog) {
          watchState = 'disconnected'
          statusNotice = 'Receiver disconnected. Your recorded mapping report is kept below so you can copy it.'
        } else reset()
        break
      case 'cleared':
        reset()
        lastElapsed = 0
        presetInput.value = ''
        resetCopy()
        panel.hidden = true
        break
      case 'reconnected':
        if (hasLog) {
          watchState = 'paused'
          statusNotice = 'Receiver reconnected. Click Resume mapping or Copy report.'
        }
        break
      case 'wired':
      case 'selecting':
        return
    }
    render()
  }
}
