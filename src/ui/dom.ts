export {el, button} from './el.ts'
type Control<I> = I extends 'preferences' | 'contribute' | 'diagnostics' | 'helpDialog' | 'dryRunDialog'
  ? HTMLDialogElement
  : I extends 'profile' | 'loop' | 'points' | 'macroList' | 'debounce' | 'sleep'
    ? HTMLSelectElement
    : I extends 'file' | 'search' | 'cycles' | 'macroName' | 'speed' | 'bright'
      ? HTMLInputElement
      : I extends 'meter' | 'hwBannerBar' | 'dryRunProgressBar'
        ? HTMLProgressElement
        : I extends 'colors'
          ? HTMLFieldSetElement
          : HTMLElement
export const $ = <I extends string>(id: I) => document.getElementById(id) as Control<I>
export const all = (q: string) => Array.from(document.querySelectorAll<HTMLElement>(q))
export const btn = (id: string) => document.getElementById(id) as HTMLButtonElement
export function svg(tag: string, attrs: Record<string, string | number | boolean>) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, String(v))
  return s
}
const paths: Record<string, string> = {
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  keyboard:
    'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2M6 9h.3m3.7 0h.3m3.7 0h.3m3.7 0h.3M6 12h.3m3.7 0h.3m3.7 0h.3m3.7 0h.3M8 15h8',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  macro: 'M6 3h12v5H6zM4 16h6v5H4zM14 16h6v5h-6zM12 8v4H7v4m5-4h5v4',
  gauge: 'M3 18a10 10 0 1 1 18 0H3zM12 14l5-6M6 12l1 1m3-6 .5 1',
  settings:
    'M10 2h4l.7 2.6 2 .9 2.5-1.1 2.1 3.5-2 2v4.2l2 2-2.1 3.5-2.5-1.1-2 .9L14 22h-4l-.7-2.6-2-.9-2.5 1.1-2.1-3.5 2-2V9.9l-2-2 2.1-3.5 2.5 1.1 2-.9zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  battery: 'M2 6h17v12H2zM22 10v4M5 9v6m3-6v6m3-6v6m3-6v6',
  radio: 'M2 8q10-9 20 0M5 12q7-7 14 0M8 16q4-4 8 0M12 20h.1',
  usb: 'M12 22V2l-3 4m3-4 3 4M12 18l-6-5V9m6 6 6-5V7',
  bt: 'M5 6l13 11-6 5V2l6 5L5 18',
  down: 'M5 9l7 7 7-7',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  x: 'M6 6l12 12M18 6 6 18',
  pause: 'M9 5v14m6-14v14',
  play: 'M6 4l13 8-13 8z',
  expand: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  mute: 'M11 4 6 9H2v6h4l5 5zM16 9l6 6m0-6-6 6',
  volume: 'M11 4 6 9H2v6h4l5 5zM15 9q3 3 0 6m3-9q6 6 0 12',
  reset: 'M3 11a9 9 0 1 1 2 7M3 4v7h7',
  trash: 'M3 6h18m-15 0 1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  shield: 'M12 2l8 3v7q0 6-8 10-8-4-8-10V5zM8 12l3 3 5-6',
  branch:
    'M5 6v12m14 0V9q0-4-5-4h-3l3-3m-3 3 3 3M7 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M7 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  github:
    'M9 22v-4q-3 1-5-2m11 6v-4q0-1-.7-2 7-1 7-7 0-2-2-4l-.2-3-4 1.5a13 13 0 0 0-6.2 0L5 2l-.4 3Q2 7 3 11q1 4 7 5l-1 2',
  home: 'M2 11 12 3l10 8m-17-2v12h14V9',
  mail: 'M2 5h20v14H2zM2 5l10 8L22 5',
  folder: 'M2 5h8l2 3h10v12H2z',
  prev: 'M5 5v14M19 5 8 12l11 7z',
  next: 'M19 5v14M5 5l11 7-11 7z',
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 1 1 0 11H11',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 1 0 0 11H13',
  diff: 'M4 7h7M4 12h7M4 17h7M15 8h5M17.5 5.5v5M15 16h5',
}
export function icon(name: string) {
  const s = svg('svg', {class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': true})
  s.append(svg('path', {d: paths[name]}))
  return s
}
all('[data-icon]').forEach((e) => e.prepend(icon(e.dataset.icon!)))
/** Writing the same text again would still lay the page out again. */
export function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text
}
export function on(b: Element, v: boolean) {
  b.classList.toggle('on', !!v)
  b.setAttribute('aria-pressed', String(v))
}
export function selectOne(id: string, n: number) {
  ;[...$(id).children].forEach((b, i) => on(b, i === n))
}
export function flash(message: string, id = 'toast') {
  const e = $(id) as HTMLElement & {timer?: number}
  e.textContent = message
  e.hidden = false
  clearTimeout(e.timer)
  e.timer = setTimeout(() => (e.hidden = true), id === 'hud' ? 1350 : 2500)
}
export function range(id: 'bright' | 'speed', n: number) {
  const r = $(id)
  r.value = String(n)
  r.style.setProperty('--pct', (100 * n) / (+r.max || 100) + '%')
}
export function options(e: HTMLSelectElement, a: string[]) {
  e.replaceChildren(...a.map((v) => new Option(v, v)))
}
export function openModal(d: HTMLDialogElement) {
  if (d.open) return
  if (typeof d.showModal === 'function') d.showModal()
  else d.setAttribute('open', '')
}
export function closeModal(d: HTMLDialogElement) {
  if (typeof d.close === 'function') d.close()
  else d.removeAttribute('open')
}
