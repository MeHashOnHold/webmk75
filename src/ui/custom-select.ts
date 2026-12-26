import {el, icon} from './dom.ts'

const triggers = new WeakMap<HTMLSelectElement, HTMLButtonElement>()
let serial = 0
let dismiss: (() => void) | undefined

export function syncSelect(select: HTMLSelectElement) {
  const trigger = triggers.get(select)
  if (!trigger) return
  const value = select.selectedOptions[0]?.label ?? ''
  trigger.firstElementChild!.textContent = value
  trigger.title = value
  trigger.disabled = select.disabled || !select.length
}

// Keep form values, option lists and change handlers on the original select.
// Build menu items only while open. A long list can also hold just its chosen option until then:
// `fill` adds the rest on first use and keeps the choice.
export function customSelect(select: HTMLSelectElement, fill?: () => void) {
  const trigger = el('button', 'select-trigger ' + select.className)
  trigger.type = 'button'
  trigger.id = (select.id || 'step-' + ++serial) + '-trigger'
  const label = select.labels?.[0]
  trigger.ariaLabel = select.ariaLabel || label?.firstChild?.textContent?.trim() || 'Choose option'
  trigger.setAttribute('role', 'combobox')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.append(el('span'), icon('down'))
  select.hidden = true
  select.after(trigger)
  if (label) label.htmlFor = trigger.id
  triggers.set(select, trigger)
  const sync = () => syncSelect(select)
  select.addEventListener('change', sync)
  if (select.id) {
    new window.MutationObserver(sync).observe(select, {
      childList: true,
      subtree: true,
      attributeFilter: ['disabled', 'selected', 'label'],
    })
  }
  sync()

  let menu: HTMLElement | undefined
  let index = -1
  let prefix = ''
  let lastKey = 0
  function highlight(next: number) {
    if (!menu) return
    menu.children[index]?.classList.remove('highlight')
    index = Math.max(0, Math.min(select.length - 1, next))
    const item = menu.children[index] as HTMLElement
    item.classList.add('highlight')
    trigger.setAttribute('aria-activedescendant', item.id)
    item.scrollIntoView?.({block: 'nearest'})
  }
  function close() {
    if (!menu) return
    menu.remove()
    menu = undefined
    dismiss = undefined
    prefix = ''
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-controls')
    trigger.removeAttribute('aria-activedescendant')
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('scroll', scroll, true)
    window.removeEventListener('resize', close)
  }
  function outside(e: Event) {
    if (!e.composedPath().includes(trigger) && !e.composedPath().includes(menu!)) close()
  }
  function scroll(e: Event) {
    if (e.target !== menu) close()
  }
  function choose(next: number) {
    close()
    if (next === select.selectedIndex || select.disabled) return
    select.selectedIndex = next
    select.dispatchEvent(new window.Event('change', {bubbles: true}))
  }
  function open() {
    dismiss?.()
    fill?.()
    fill = undefined
    if (select.disabled || !select.length) return
    const rect = trigger.getBoundingClientRect()
    const below = window.innerHeight - rect.bottom
    const above = below < 240 && rect.top > below
    const width = Math.min(window.innerWidth - 16, Math.max(rect.width, 172))
    menu = el('div', 'select-menu')
    menu.id = trigger.id + '-list'
    menu.setAttribute('role', 'listbox')
    menu.ariaLabel = trigger.ariaLabel
    menu.popover = 'manual'
    Object.assign(menu.style, {
      width: width + 'px',
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) + 'px',
      [above ? 'bottom' : 'top']: (above ? window.innerHeight - rect.top : rect.bottom) + 5 + 'px',
      maxHeight: Math.min(300, (above ? rect.top : below) - 14) + 'px',
    })
    for (const option of select.options) {
      const item = el('div', '', option.label)
      item.id = menu.id + '-' + option.index
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(option.selected))
      item.onclick = () => choose(option.index)
      menu.append(item)
    }
    menu.onmousedown = (e) => e.preventDefault()
    const host = trigger.closest('dialog') ?? document.body
    host.append(menu)
    menu.showPopover?.()
    trigger.setAttribute('aria-expanded', 'true')
    trigger.setAttribute('aria-controls', menu.id)
    highlight(select.selectedIndex)
    dismiss = close
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', close)
  }
  trigger.onclick = () => (menu ? close() : open())
  trigger.onblur = close
  trigger.onkeydown = (e) => {
    const key = e.key
    if (e.ctrlKey || e.metaKey || key === 'Tab' || (key === 'Escape' && !menu)) return
    if (key === 'Escape') close()
    else if (key === 'Enter' || key === ' ') menu ? choose(index) : open()
    else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
      if (!menu) open()
      highlight(key === 'Home' ? 0 : key === 'End' ? select.length - 1 : index + (key === 'ArrowUp' ? -1 : 1))
    } else if (key.length === 1) {
      if (!menu) open()
      prefix = (e.timeStamp - lastKey < 700 ? prefix : '') + key.toLowerCase()
      lastKey = e.timeStamp
      const match = Array.from(select.options).find((o) => o.label.toLowerCase().startsWith(prefix))
      if (match) highlight(match.index)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
}
