// DOM builders without page access, so modules that only build nodes stay importable in tests.
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}
export function button(text: string, action: () => void, cls = '') {
  const node = el('button', cls, text)
  node.type = 'button'
  node.onclick = action
  return node
}
