import {$, button, el, icon, selectOne} from './dom.ts'
const themes: Record<string, string[]> = {
  black: ['Black Transparent', '#232635', '#5cd8ff', '#f0b86e'],
  green: ['Dark Green Orange', '#323539', '#75c6b7', '#ffae4c'],
  cream: ['Cream White', '#fff8ed', '#dfb7aa', '#f5d182'],
  summer: ['Summer Wilderness', '#fcfdff', '#77a6c4', '#64dbbf'],
}
function samples(t: string) {
  const s = el('span', 'samples')
  themes[t].slice(1).forEach((c) => {
    const i = el('i')
    i.style.background = c
    s.append(i)
  })
  return s
}
export function dropdown(open: boolean) {
  $('colorways').hidden = !open
  $('theme').setAttribute('aria-expanded', String(open))
}
function theme(t: string) {
  document.documentElement.dataset.theme = t
  $('theme').replaceChildren(samples(t), themes[t][0], icon('down'))
  selectOne('colorways', Object.keys(themes).indexOf(t))
  dropdown(false)
}
Object.keys(themes).forEach((t) => {
  const b = button(themes[t][0], () => {
    theme(t)
    $('theme').focus()
  })
  b.prepend(samples(t))
  $('colorways').append(b)
})
$('theme').onclick = () => dropdown(!!$('colorways').hidden)
document.addEventListener('click', (e) => {
  if (e.target instanceof window.Element && !e.target.closest('.theme')) dropdown(false)
})
theme('green')
