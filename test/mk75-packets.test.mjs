// Offline reconstruction from OemDrv.exe. No HID access or captured traffic.
// Run with node --test test/mk75-packets.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import {query} from './helpers.mjs'

const REPORT_ID = 0x13
const MK75 = [0x03, 0, 0, 0, 0, 0xc6]

// The desktop buffer includes the report ID. WebHID passes it separately.
function frame(command, count, index, selector, bytes) {
  assert.ok(count >= 1 && count <= 127 && index >= 0 && index < count)
  assert.ok(selector >= 0 && selector <= 15 && bytes.length <= 14)
  const f = new Uint8Array(20)
  f.set([REPORT_ID, command, count, index, (selector << 4) | bytes.length])
  f.set(bytes, 5)
  f[19] = f.reduce((sum, byte) => sum + byte, 0) & 0xff
  return { reportId: f[0], data: f.slice(1) }
}

function lightingFrames(block) {
  // Synthetic blocks only. The hardware block size and fields are unverified.
  const count = Math.ceil(block.length / 14)
  assert.ok(count > 0 && count <= 127)
  return Array.from({length: count}, (_, i) =>
    frame(0x04, count, i, 0, block.slice(i * 14, (i + 1) * 14)))
}

test('candidate query frames, with zero selector and no data', () => {
  for (const [command, sum] of [[0x07, 0x1b], [0x05, 0x19], [0x44, 0x58]]) {
    const { reportId, data } = frame(command, 1, 0, 0, [])
    assert.equal(reportId, 0x13)
    assert.deepEqual(query(command), data)
    assert.deepEqual([...data], [command, 1, 0, 0, ...Array(14).fill(0), sum])
  }
})

test('the installed model tags distinguish four layouts on the same receiver ID', () => {
  const matches = tag => tag.length === 6 && MK75.every((v, i) => v === tag[i])
  assert.ok(matches([3, 0, 0, 0, 0, 198]))
  for (const suffix of [[2, 0x22], [1, 0x98], [2, 0x12], [0], [0, 198, 0]]) {
    assert.equal(matches([3, 0, 0, 0, ...suffix]), false)
  }
})

test('a candidate 128-byte lighting block yields nine full chunks and a short tail', () => {
  const bytes = Uint8Array.from({length: 128}, (_, i) => i)
  const frames = lightingFrames(bytes)
  assert.equal(frames.length, 10)
  const result = []
  frames.forEach(({ data }, i) => {
    assert.deepEqual([...data.slice(0, 4)], [4, 10, i, i === 9 ? 2 : 14])
    result.push(...data.slice(4, 4 + data[3]))
  })
  assert.deepEqual(result, [...bytes])
})

test('chunking, zero padding, index, and additive checksum wrap', () => {
  const block = new Uint8Array(15).fill(0xff)
  const [first, last] = lightingFrames(block)
  assert.deepEqual([...first.data], [4, 2, 0, 14, ...Array(14).fill(255), 0x19])
  assert.deepEqual([...last.data], [4, 2, 1, 1, 255, ...Array(13).fill(0), 0x1a])
  assert.equal(lightingFrames(block.slice(0, 14)).length, 1)
  assert.throws(() => lightingFrames([]))
  assert.throws(() => lightingFrames(new Uint8Array(127 * 14 + 1)))
})
