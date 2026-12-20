import type { ColorMode, SceneSpec } from './shared'

export type Rgbw = [number, number, number, number]

// Ready-made scenes. Each one sets one color look and one brightness, so a
// scene never changes on its own after it is applied.
export const BUILTIN_SCENES: SceneSpec[] = [
  {
    id: 'builtin:warm-white',
    name: 'Warm White',
    builtin: true,
    colorMode: 'white',
    cct: 2700,
    brightness: 80,
  },
  {
    id: 'builtin:cool-white',
    name: 'Cool White',
    builtin: true,
    colorMode: 'white',
    cct: 6000,
    brightness: 90,
  },
  {
    id: 'builtin:reading',
    name: 'Reading',
    builtin: true,
    colorMode: 'white',
    cct: 4500,
    brightness: 100,
  },
  {
    id: 'builtin:movie',
    name: 'Movie',
    builtin: true,
    colorMode: 'color',
    rgbw: [255, 138, 40, 0],
    brightness: 20,
  },
  {
    id: 'builtin:night',
    name: 'Night',
    builtin: true,
    colorMode: 'white',
    cct: 2200,
    brightness: 10,
  },
  {
    id: 'builtin:party',
    name: 'Party',
    builtin: true,
    colorMode: 'color',
    rgbw: [255, 64, 170, 0],
    brightness: 100,
  },
]

export const CUSTOM_CCT_MIN = 1800
export const CUSTOM_CCT_MAX = 6500

export interface SceneInput {
  name: string
  colorMode: ColorMode
  brightness: number
  cct?: number
  rgbw?: Rgbw
}

export function normalizeSceneInput(raw: unknown): SceneInput | string {
  if (!raw || typeof raw !== 'object') return 'Scene data is missing.'
  const input = raw as Record<string, unknown>
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 30) : ''
  if (!name) return 'Enter a name for the scene.'
  const colorMode: ColorMode = input.colorMode === 'white' ? 'white' : 'color'
  const brightnessRaw = Number(input.brightness)
  const brightness = Math.min(100, Math.max(1, Math.round(Number.isFinite(brightnessRaw) ? brightnessRaw : 70)))
  if (colorMode === 'white') {
    const cctRaw = Number(input.cct)
    const cct = Math.min(
      CUSTOM_CCT_MAX,
      Math.max(CUSTOM_CCT_MIN, Math.round(Number.isFinite(cctRaw) ? cctRaw : 3500)),
    )
    return { name, colorMode, brightness, cct }
  }
  const rawColor = input.rgbw
  if (!Array.isArray(rawColor) || rawColor.length !== 4) {
    return 'Choose a color for the scene.'
  }
  const rgbw = rawColor.map((value) => {
    const number = Number(value)
    return Math.min(255, Math.max(0, Math.round(Number.isFinite(number) ? number : 0)))
  }) as Rgbw
  return { name, colorMode, brightness, rgbw }
}
