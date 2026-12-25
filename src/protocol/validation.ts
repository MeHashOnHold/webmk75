export function integer(value: number, min: number, max: number, name: string) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw RangeError(`${name} must be an integer in ${min}..${max}`)
  }
  return value
}

export function requireBytes(bytes: Uint8Array, size: number) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== size) throw RangeError(`Expected ${size} bytes`)
}

export function requireBlock(bytes: Uint8Array, layout: {size: number, offset: number, trailer: readonly number[]}) {
  requireBytes(bytes, layout.size)
  if (!layout.trailer.every((b, i) => bytes[layout.offset + i] === b)) throw Error('Invalid block trailer')
}

export function requireFields(value: object, allowed: readonly string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
      Object.keys(value).some(k => !allowed.includes(k))) throw Error('Invalid or unsupported fields')
}
