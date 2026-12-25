import {adjustments, byte, Comparison, type Adjustment} from './comparison.ts'
import {cleanLabel, describe, isBrightness, observation, summarize, trialReport, type Trial} from './brightness-trials.ts'
import type {ScanEvent, Session} from './session.ts'

export function setupComparison(session: Session) {
  const panel = document.querySelector<HTMLElement>('#comparison')!
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => panel.querySelector<T>(selector)!
  const setting = get<HTMLSelectElement>('#adjustment')
  const preset = get<HTMLInputElement>('#preset')
  const trials: Trial[] = []
  let label = ''
  const capture = get<HTMLButtonElement>('#capture')
  const restart = get<HTMLButtonElement>('#restart')
  const copy = get<HTMLButtonElement>('#copy')
  const fallback = get<HTMLTextAreaElement>('textarea')
  const message = get('#instruction')
  const steps = panel.querySelectorAll('.capture-steps li')
  let comparison = new Comparison()
  let requested = false

  for (const [key, [label]] of Object.entries(adjustments)) setting.add(new Option(label, key))

  function renderTrials() {
    get('#trials').hidden = !trials.length
    get('#coverage').textContent = trials.length ? summarize(trials) : ''
    const body = get<HTMLTableSectionElement>('#trials tbody')
    body.replaceChildren()
    for (const trial of trials) {
      const row = body.insertRow()
      for (const text of describe(trial)) row.insertCell().textContent = text
    }
    const names = new Set(trials.map(trial => trial.label))
    get('#recent-presets').replaceChildren(...Array.from(names, name => new Option(name, name)))
  }

  function instructions() {
    const [, change, restore] = adjustments[comparison.setting]
    const cycle = change === restore
    switch (comparison.phase) {
      case 'baseline':
        if (isBrightness(setting.value as Adjustment)) {
          const limit = setting.value === 'brighter' ? 'below maximum' : 'above minimum'
          return 'Name the visible effect or describe it. Start ' + limit + ' and capture the baseline before using the shortcut.'
        }
        return 'Leave the lighting as it is. Capture the original 128 bytes before changing a single setting.'
      case 'change':
        if (comparison.noChange) return 'No bytes changed. If the lights changed, restore them manually. At a limit, start over in the opposite direction.'
        return 'Press ' + change + ' once on the MK75. Wait for the lighting to settle, then read the change.'
      case 'restore':
        if (comparison.checkedRestore) return 'The original bytes have not all returned. Check the setting on the keyboard, then check again.'
        return (cycle ? 'Use ' + restore + ' to cycle back to the original setting.' :
          'Press ' + restore + ' once to undo the change on the keyboard.') + ' Then check the return.'
      case 'done':
        if (label) return 'All bytes restored. Undo any extra starting adjustment. Try the other direction with the same preset name, or start a new preset.'
        return 'Return verified. Copy the result or start another test. Repeat the experiment before assigning a meaning to any byte.'
    }
  }

  function render() {
    const phase = comparison.phase
    const index = ['baseline','change','restore','done'].indexOf(phase)
    steps.forEach((step, i) => {
      step.classList.toggle('passed', i < index)
      if (i === index) step.setAttribute('aria-current','step')
      else step.removeAttribute('aria-current')
    })
    setting.disabled = phase !== 'baseline'
    const brightness = isBrightness(setting.value as Adjustment)
    get('#preset-label').hidden = !brightness
    preset.disabled = !brightness || phase !== 'baseline'
    if (phase !== 'baseline') preset.value = label
    restart.hidden = phase === 'baseline'
    restart.textContent = phase === 'done' ? 'New trial' : 'Start over'
    restart.disabled = false
    capture.hidden = phase === 'done'
    capture.disabled = false
    capture.textContent = ['Capture baseline','Read change','Check return','Done'][index]
    message.textContent = instructions()

    const rows = comparison.rows
    get('#results').hidden = !comparison.summary
    get('#results .diff-scroll').hidden = !rows.length
    get('#results .caption').hidden = !rows.length
    get('#diff-summary').textContent = comparison.summary
    get('#diff-summary').classList.toggle('mismatch', comparison.checkedRestore && phase !== 'done')
    const body = get<HTMLTableSectionElement>('#results tbody')
    body.replaceChildren()
    for (const {offset, before, after, restored} of rows) {
      const row = body.insertRow()
      const position = document.createElement('th')
      position.scope = 'row'
      position.textContent = byte(offset) + ' (' + offset + ')'
      row.append(position)
      row.insertCell().textContent = byte(before)
      const delta = row.insertCell()
      delta.textContent = byte(after)
      if (before !== after) delta.className = 'changed'
      const result = row.insertCell()
      result.textContent = restored === undefined ? '—' : byte(restored) + (before === restored ? ' ✓' : ' ≠')
      result.classList.toggle('mismatch', restored !== undefined && restored !== before)
    }
    resetCopy()
    copy.disabled = false
    get<HTMLButtonElement>('#clear-trials').disabled = false
  }

  function resetCopy() {
    get('#manual-copy').hidden = true
    fallback.value = ''
    get('#copy-status').textContent = ''
  }

  setting.onchange = render
  capture.onclick = () => {
    if (requested) return
    if (comparison.phase === 'baseline') {
      const brightness = isBrightness(setting.value as Adjustment)
      label = brightness ? cleanLabel(preset.value) : ''
      if (brightness && !label) {
        message.textContent = 'Enter a preset name or a description of the current lighting effect.'
        preset.focus()
        return
      }
      preset.value = label
    }
    resetCopy()
    requested = true
    capture.disabled = true
    restart.disabled = true
    setting.disabled = true
    preset.disabled = true
    copy.disabled = true
    get<HTMLButtonElement>('#clear-trials').disabled = true
    message.textContent = 'Reading twice to verify this capture…'
    void session.read()
  }
  restart.onclick = () => {
    comparison = new Comparison()
    preset.value = label = ''
    render()
    if (preset.disabled) setting.focus()
    else preset.focus()
  }
  get('#clear-trials').onclick = () => {
    trials.length = 0
    renderTrials()
    resetCopy()
    if (capture.hidden) copy.focus()
    else capture.focus()
  }
  copy.onclick = () => copyReport(() => comparison.report(label), 'Comparison copied.')
  get('#copy-trials').onclick = () => copyReport(() => trialReport(trials), 'Trials copied.')

  async function copyReport(report: () => string, success: string) {
    resetCopy()
    const text = report()
    try {
      await navigator.clipboard.writeText(text)
      if (text === report()) get('#copy-status').textContent = success
    } catch {
      if (text !== report()) return
      get('#manual-copy').hidden = false
      fallback.value = text
      fallback.select()
    }
  }

  return (event: ScanEvent) => {
    if (event.kind === 'reading' || event.kind === 'waiting' || event.kind === 'watching') {
      capture.disabled = restart.disabled = copy.disabled = setting.disabled = preset.disabled = true
      get<HTMLButtonElement>('#clear-trials').disabled = true
      if (event.kind === 'waiting') message.textContent = 'Wake the keyboard with Shift. The scan will resume automatically.'
      return
    }
    if (event.kind === 'sample') return
    if (event.kind === 'watch-stopped') {
      render()
      return
    }
    const wasRequested = requested
    requested = false
    if (event.kind === 'cancelled') {
      render()
      if (wasRequested) message.textContent = 'Scan cancelled. No new reading saved. Retry without making another change.'
      return
    }
    if (event.kind === 'error') {
      if (session.selected) {
        render()
        if (wasRequested) message.textContent = event.message + ' No new reading saved. Retry without another change.'
      } else {
        comparison = new Comparison()
        preset.value = label = ''
        render()
        if (wasRequested) message.textContent = event.message
        if (!trials.length) panel.hidden = true
      }
      return
    }
    if (event.kind !== 'complete') {
      comparison = new Comparison()
      preset.value = label = ''
      trials.length = 0
      renderTrials()
      render()
      panel.hidden = true
      return
    }
    panel.hidden = false
    if (wasRequested) {
      try {
        comparison.capture(event.snapshot, setting.value as Adjustment)
      } catch (error) {
        comparison = new Comparison()
        render()
        message.textContent = (error as Error).message
        return
      }
      const trial = observation(comparison, label)
      if (trial) {
        trials.push(trial)
        if (trials.length > 20) trials.shift()
        renderTrials()
      }
    }
    render()
    if (wasRequested) {
      const next = capture.hidden ? copy : capture
      next.focus({preventScroll: true})
    }
  }
}
