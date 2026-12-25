import {type Transport} from '../protocol/index.ts'
import {$, selectOne} from './dom.ts'

// A marker preserves each group's exact order without cloning any live controls.
export function setupDock() {
  const wide = window.matchMedia?.('(min-width: 1080px) and (1.18 <= aspect-ratio < 1.95)')
  const dock = $('dock')
  const groups = new Map<string, HTMLElement>()
  for (const group of document.querySelectorAll<HTMLElement>(
    '.lighting-controls, .keys-meta, .paint-tools, .macros-config, .perf-tester',
  )) {
    groups.set(group.closest('section')!.id, group)
  }
  const marker = document.createComment('Docked settings')
  let tab = ''
  function update(id: string) {
    tab = id
    const next = wide?.matches ? groups.get(id) : undefined
    const current = dock.firstElementChild
    if (current === (next ?? null)) return
    const focused = document.activeElement
    const restore = focused instanceof window.HTMLElement && (next ?? current)?.contains(focused)
    if (current) marker.replaceWith(current)
    dock.hidden = !next
    if (next) {
      next.before(marker)
      dock.append(next)
    }
    if (restore) focused.focus({preventScroll: true})
  }
  wide?.addEventListener?.('change', () => update(tab))
  return update
}

export function setupTransportSwitch() {
  const positions: Record<Transport, number> = {wireless: 0, wired: 1, bluetooth: 2}
  const switches = Array.from($('switch').querySelectorAll('button'))
  let demoPosition = 0
  function showTransport(transport?: Transport) {
    selectOne('switch', transport ? positions[transport] : demoPosition)
    $('switch').ariaLabel = transport ? 'Connected transport' : 'Preview connection mode'
    for (const button of switches) button.disabled = !!transport
  }
  switches.forEach((button, i) => {
    button.onclick = () => {
      if (button.disabled) return
      demoPosition = i
      showTransport()
    }
    button.onkeydown = (event) => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
      event.preventDefault()
      const step = event.key === 'ArrowUp' ? -1 : 1
      const next = switches[(i + step + switches.length) % switches.length]
      next.focus()
      next.click()
    }
  })
  showTransport()
  return showTransport
}
