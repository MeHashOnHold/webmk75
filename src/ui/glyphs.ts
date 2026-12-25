import {svg} from './dom.ts'

// Indexed by effect ID, independent of the order in the picker.
const shapes = [
  'M10 6v12M18 6v12M26 6v12',
  'M3 12h4c5 0 5-8 11-8s6 8 11 8h4M7 16q11 8 22 0',
  'M3 9q7-9 15 0t15 0M3 16q7-9 15 0t15 0',
  'M18 3v18M10 7l16 10M10 17 26 7',
  'M11 5l-4 8M21 9l-5 10M29 4l-3 6',
  'M3 16Q10-5 18 10T33 8M8 19Q13 7 19 16T32 14',
  'M4 13a14 7 0 1 0 28 0 14 7 0 1 0-28 0M13 13a5 2.5 0 1 0 10 0 5 2.5 0 1 0-10 0',
  'M14 3Q15 11 22 12Q15 13 14 21Q13 13 6 12Q13 11 14 3ZM27 4v6M24 7h6',
  'M18 4a8 8 0 1 0 0 16ZM23 5a8 8 0 0 1 0 14',
  'M6 6l6 6-6 6M15 6l6 6-6 6M24 6l6 6-6 6',
  'M3 9h9c5 0 5 7 10 7h11M6 16h6m10-7h8',
  'M13 12a5 5 0 1 0 10 0 5 5 0 1 0-10 0M9 5Q2 12 9 19M27 5Q34 12 27 19',
  'M2 12C7 12 6 4 11 4S20 20 25 20 29 12 34 12',
  'M4 16 13 7M12 20 28 4M24 17l8-8',
  'M7 4l22 16M7 20 29 4',
  'M7 4v8M14 7v13M21 4v11M28 9v9',
  'M18 12C5 9 17-4 18 12C21-3 33 10 18 12C33 15 20 27 18 12C15 27 2 14 18 12Z',
  'M24 10a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 15l15-5M10 19l11-5',
  'M8 6h4v4H8zM16 6h4v4h-4zM24 6h4v4h-4zM8 14h4v4H8zM16 14h4v4h-4zM24 14h4v4h-4z',
  'M18 3v9M13 6a8 8 0 1 0 10 0',
]

export function art(i: number) {
  const s = svg('svg', {viewBox: '0 0 36 24', 'aria-hidden': true})
  const colors = ['#ffb45f', '#65decb', '#c29aff', '#87bcff', '#64dbff', '#ff91ae']
  s.append(svg('path', {
    d: shapes[i],
    fill: i === 18 ? 'currentColor' : 'none',
    stroke: i === 19 ? 'var(--sub)' : colors[i % colors.length],
    'stroke-width': i === 18 ? 1 : 2.4,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  }))
  return s
}
