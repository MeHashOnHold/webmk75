export type Step = [0 | 2, string] | [1, number]
export type Macro = {name: string; loop: 1 | 2 | 4; cycles: number; steps: Step[]}
export type Profile = {
  light: ReturnType<typeof initialLight>
  side: number
  paint: Record<string, string>
  maps: Record<string, string>[]
  debounce: number
  sleep: number
  macros: Macro[]
}
export const loopCodes = [1, 2, 4] as const
// Indexes into `effects` that are not animated effects.
export const SELF_DEFINE = 18
export const OFF = 19
export const SLEEP_LABELS =
  ['30 s', '1 min', '90 s', '2 min', '3 min', '4 min', '5 min', '10 min', '15 min', '20 min', 'Off']
// The keyboard counts in units of 30 s.
export const SLEEP_STEPS = [1, 2, 3, 4, 6, 8, 10, 20, 30, 40, 0]
export const palette = [
  '#ff3d4e',
  '#ff8a24',
  '#ffd62b',
  '#3fe36e',
  '#19e2d2',
  '#368cff',
  '#9b6bff',
  '#ff55b2',
  '#ffffff',
]
export const loops = ['Key Down', 'Delay (ms)', 'Key Up']
export const initialLight = () => ({mode: 10, bright: 4, speed: 2, color: '#19e2d2', colorful: true})
export function profile(i: number, game: string[]): Profile {
  const light = initialLight()
  if (i) Object.assign(light, {mode: i === 1 ? 18 : 0, colorful: false})
  return {
    light,
    side: 1,
    paint: Object.fromEntries(game.map((k) => [k, '#368cff'])),
    maps: [{}, {}],
    debounce: 1,
    sleep: 3,
    macros: [
      {
        name: 'Quick jump',
        loop: 1,
        cycles: 1,
        steps: [
          [0, 'Space'],
          [1, 300],
          [2, 'Space'],
        ],
      },
      {
        name: 'Double tap',
        loop: 1,
        cycles: 2,
        steps: [
          [0, 'W'],
          [1, 160],
          [2, 'W'],
          [1, 180],
        ],
      },
    ],
  }
}
export const lockKeys = ['Escape', 'Backquote', '1', '2', '3']
export const effects = [
  'Always On',
  'Breathing',
  'Rainbow Wave',
  'Snowing',
  'Raindrop',
  'Aurora',
  'Ripple',
  'Starry',
  'Shadow',
  'Running',
  'Neon Stream',
  'Reaction',
  'Sine Wave',
  'Laser',
  'Cross',
  'Waterfall',
  'Blossom',
  'Comet',
  'Self-define',
  'Off',
]
export const fixed = (i: number) => [2, 14, 15, 16].includes(i)
export const order = [0, 1, 10, 2, 11, 6, 4, 3, 9, 12, 8, 16, 13, 14, 7, 5, 15, 17, 18, 19]
export function bytes(ms: Macro[]) {
  return ms.reduce((n, m) => n + 5 + 2 * m.name.length + 4 * m.steps.filter((s) => s[0] !== 1).length, 0)
}
