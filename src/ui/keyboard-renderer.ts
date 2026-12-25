import {KEY_NAMES} from '../key-actions.ts'
import {$, el, icon} from './dom.ts'
export interface Key {
  id: string
  x: number
  y: number
  width: number
  b: HTMLButtonElement
  desc: string
  downAt: number
  returnTimer?: number
  color?: string
}
export const keys = new Map<string, Key>(),
  codes = new Map<string, Key>()
const board = $('board')
function place(node: HTMLElement, x: number, y: number, w: number, h: number) {
  Object.assign(node.style, {
    left: x / 17.4 + '%',
    top: y / 7.41 + '%',
    width: w / 17.4 + '%',
    height: h / 7.41 + '%',
  })
  board.append(node)
}
for (const [x, y, w, h] of [
  [52, 53, 100, 100],
  [222, 53, 400, 100],
  [640, 53, 400, 100],
  [1058, 53, 400, 100],
  [52, 187, 1500, 300],
  [52, 487, 1350, 100],
  [52, 587, 1300, 100],
  [1594, 187, 100, 400],
  [1372, 606, 300, 100],
  [1472, 506, 100, 100],
])
  place(el('div', 'well'), x - 4, y - 4, w + 8, h + 8)
const labels: Record<string, string> = {
  Backquote: '~',
  Minus: '_',
  Equal: '+',
  Backspace: '← Backspace',
  CapsLock: 'Caps Lock',
  ShiftLeft: '⇧ Shift',
  ShiftRight: '⇧ Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  MetaLeft: 'Win',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  Space: '',
  Enter: '↵ Enter',
  ArrowUp: '↑',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowDown: '↓',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  BracketLeft: '{',
  BracketRight: '}',
  Backslash: '|',
  Semicolon: ':',
  Quote: '"',
  Comma: '<',
  Period: '>',
  Slash: '?',
  Tab: 'Tab ⇥',
}
const sub: Record<string, string> = {
  Backquote: String.fromCharCode(96),
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  MetaLeft: 'Opt',
  AltLeft: '⌘',
  AltRight: '⌘',
  Q: 'Android',
  W: 'Win',
  E: 'Mac',
}
const fIcons = [
  'home',
  'mail',
  'grid',
  'folder',
  'minus',
  'plus',
  'prev',
  'play',
  'next',
  'mute',
  'minus',
  'volume',
]
export const arrows = ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight'],
  game = ['Escape', 'W', 'A', 'S', 'D', ...arrows],
  frow: string[] = []
function key(id: string, x: number, y: number, width = 1, kind = '') {
  const code = /^[A-Z]$/.test(id) ? 'Key' + id : /^\d$/.test(id) ? 'Digit' + id : id
  const name = labels[id] ?? (id === 'Escape' ? 'Esc' : id),
    desc = KEY_NAMES.get(id)!
  const b = el(
    'button',
    'cap ' +
      kind +
      (width > 1.46 ? ' wide' : name.length > 1 || id === 'FN' ? ' small' : '') +
      (['F', 'J'].includes(id) ? ' marked' : '') +
      (id === 'Space' ? ' space' : ''),
  )
  b.ariaLabel = desc
  b.title = desc
  b.dataset.key = id
  const face = el('span', 'face', name)
  if (sub[id]) face.append(el('b', '', sub[id]))
  if (frow.includes(id)) face.append(icon(fIcons[+id.slice(1) - 1]))
  if (['Space', 'Enter', 'Backspace', 'ShiftLeft', 'ShiftRight'].includes(id))
    b.append(el('span', 'stabilizer'))
  b.append(el('span', 'skirt'), el('span', 'stem'), face)
  place(b, x, y, width * 100, 100)
  const k = {id, width, downAt: 0, x: x / 100 + width / 2, y: y / 100, b, desc}
  keys.set(id, k)
  codes.set(code, k)
}
key('Escape', 52, 53, 1, 'hot')
for (let i = 0; i < 12; i++) {
  frow.push('F' + (i + 1))
  key(frow[i], 222 + i * 100 + Math.floor(i / 4) * 18, 53, 1, i >= 4 && i <= 7 ? 'mod' : '')
}
const rows = [
  'Backquote 1 2 3 4 5 6 7 8 9 0 Minus Equal Backspace:2',
  'Tab:1.5 Q W E R T Y U I O P BracketLeft BracketRight Backslash:1.5',
  'CapsLock:1.75 A S D F G H J K L Semicolon Quote Enter:2.25',
  'ShiftLeft:2.25 Z X C V B N M Comma Period Slash ShiftRight:1.75',
  'ControlLeft:1.25 MetaLeft:1.25 AltLeft:1.25 Space:6.25 AltRight FN ControlRight',
]
rows.forEach((row, i) => {
  let x = 52
  const y = 187 + i * 100
  row.split(' ').forEach((s) => {
    const [id, w = 1] = s.split(':')
    if (/^\d$/.test(id)) labels[id] = ')!@#$%^&*('[+id]
    const number = /^\d$/.test(id)
    if (number) sub[id] = id
    key(
      id,
      x,
      y,
      +w,
      ['Enter', 'Space'].includes(id) ? 'hot' : i === 4 || (+w > 1 && id !== 'Backslash') ? 'mod' : '',
    )

    x += 100 * +w
  })
  if (i < 4) key(['Delete', 'End', 'PageUp', 'PageDown'][i], 1594, y, 1, 'mod')
})
arrows.forEach((id, i) => key(id, [1372, 1472, 1472, 1572][i], i === 1 ? 506 : 606, 1, 'hot'))
