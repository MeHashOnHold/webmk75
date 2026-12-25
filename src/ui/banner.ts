import {$, button, setText} from './dom.ts'

export type BannerAction = {label: string; primary?: boolean; onClick: () => void}
export type Banner = {
  tone: 'busy' | 'warn' | 'danger' | 'ok'
  title: string
  detail: string
  progress?: number | 'indeterminate'
  actions?: readonly BannerAction[]
}

export function showProgress(bar: HTMLProgressElement, value: number | 'indeterminate') {
  if (value === 'indeterminate') bar.removeAttribute('value')
  else bar.value = Math.max(0, Math.min(100, Math.round(value)))
}

let current: readonly BannerAction[] = []

function show(host: HTMLElement, {tone, title, detail}: Banner) {
  host.dataset.tone = tone
  setText(host.querySelector('.hw-banner-title')!, title)
  setText(host.querySelector('.hw-banner-detail')!, detail)
  // Rebuilding on every progress step would drop focus from the Cancel button.
  const box = host.querySelector<HTMLElement>('.hw-banner-actions')!
  const labels = current.map(action => action.label).join('\n')
  if (box.dataset.actions === labels) return
  box.dataset.actions = labels
  box.replaceChildren(...current.map(({label, primary}, i) =>
    button(label, () => current[i].onClick(), primary ? 'primary' : '')))
}

/**
 * The status strip above the keyboard. Problems also show inside the review window, which covers the strip.
 * A keyboard that needs a restore keeps its strip until it is restored or synced.
 */
export function setBanner(view?: Banner) {
  const [strip, result, bar] = [$('hwBanner'), $('dryRunResult'), $('hwBannerBar')]
  strip.hidden = !view
  result.hidden = view?.tone !== 'warn' && view?.tone !== 'danger'
  if (!view) return
  const {tone, progress, actions = []} = view
  current = tone === 'busy' || tone === 'danger' ? actions : [...actions, {label: 'Dismiss', onClick: () => setBanner()}]
  bar.hidden = progress === undefined
  if (progress !== undefined) showProgress(bar, progress)
  show(strip, view)
  if (!result.hidden) show(result, view)
}
