const SVG_NS = 'http://www.w3.org/2000/svg'

function node<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS(SVG_NS, tag)
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value))
  return el
}

export function createBrandIcon() {
  const icon = node('svg', {
    class: 'brand-icon', viewBox: '0 0 96 96', 'aria-hidden': 'true', focusable: 'false',
  })
  const defs = node('defs', {})
  icon.append(defs)
  function finish(id: string, colors: string[], diagonal = false) {
    const gradient = node('linearGradient', {id, x2: diagonal ? 0.6 : 0, y2: 1})
    colors.forEach((color, i) =>
      gradient.append(node('stop', {offset: i / (colors.length - 1), 'stop-color': color})),
    )
    defs.append(gradient)
    return 'url(#' + id + ')'
  }
  const mint = '#d8f7f0', teal = '#75c6b7', orange = '#ffae4c', charcoal = '#1c2223'
  const rim = finish('mk-rim', [mint, teal, '#385856', '#101718'], true)
  const face = finish('mk-face', ['#486461', '#2c3536', charcoal], true)
  const deck = finish('mk-deck', ['#54736f', '#253334', '#131d1e'])
  const shadow = finish('mk-shadow', ['#08101000', '#081010d9'])
  const keys = finish('mk-keys', ['#a2e5d8', teal, '#519e92'])
  icon.append(
    node('rect', {x: 1, y: 3, width: 94, height: 93, rx: 20, fill: '#0a1011'}),
    node('rect', {x: 1, y: 1, width: 94, height: 91, rx: 19, fill: rim}),
    node('rect', {x: 5, y: 5, width: 86, height: 83, rx: 15, fill: face, stroke: charcoal, 'stroke-width': 3}),
    node('path', {d: 'M9 22Q9 9 23 9H60', fill: 'none', stroke: mint, opacity: 0.45}),
  )
  const name = node('text', {
    x: 48, y: 46, 'text-anchor': 'middle', textLength: 74, lengthAdjust: 'spacingAndGlyphs',
    'font-family': "'Segoe UI', system-ui, Arial, sans-serif", 'font-size': 39, 'font-weight': 900,
    'letter-spacing': -1, fill: mint,
  })
  name.textContent = 'MK75'
  icon.append(
    name,
    node('rect', {x: 9, y: 35, width: 78, height: 14, fill: shadow}),
    node('path', {d: 'M8 74v5q0 7 7 7h66q7 0 7-7v-5Z', fill: '#0a1011'}),
    node('path', {
      d: 'M17 43H79Q84 43 84 48L88 74Q89 81 82 81H14Q7 81 8 74L12 48Q12 43 17 43Z',
      fill: deck, stroke: teal, 'stroke-width': 1.6,
    }),
  )
  const keyboard = node('g', {stroke: '#10191a', 'stroke-width': 1.4})
  function key(x: number, y: number, width: number, fill = keys) {
    keyboard.append(node('rect', {x, y, width, height: 9, rx: 2, fill}))
  }
  const mod = '#526366'
  key(16, 47, 10, orange)
  for (let i = 0; i < 4; i++) key(27 + i * 11, 47, 10)
  keyboard.append(node('circle', {cx: 76, cy: 51, r: 5, fill: orange}))
  key(14, 57, 13, mod)
  for (let i = 0; i < 4; i++) key(28 + i * 11, 57, 10)
  key(72, 57, 10, orange)
  key(13, 67, 12, mod)
  key(26, 67, 43, orange)
  key(70, 67, 13, mod)
  icon.append(keyboard)
  return icon
}
