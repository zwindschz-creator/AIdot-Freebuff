// Types shared between the Electron main process and the UI.

export type ColorMode = 'white' | 'color'

export interface LightCapabilities {
  brightness: boolean
  cct: boolean
  rgbw: boolean
  cctMin: number
  cctMax: number
}

export interface LightState {
  online: boolean
  on: boolean
  /** Brightness in percent, 0..100. */
  brightness: number
  /** Color temperature in kelvin. */
  cct: number
  /** Red, green, blue and white channels, each 0..255. */
  rgbw: [number, number, number, number]
  colorMode: ColorMode
}

export interface LightInfo {
  id: string
  name: string
  model: string
  capabilities: LightCapabilities
  state: LightState
}

export type LightCommand =
  | { type: 'on' }
  | { type: 'off' }
  | { type: 'brightness'; value: number }
  | { type: 'cct'; value: number }
  | { type: 'rgbw'; value: [number, number, number, number] }
  | { type: 'mode'; value: ColorMode }

export interface SceneSpec {
  id: string
  name: string
  builtin: boolean
  colorMode: ColorMode
  /** Brightness in percent, 1..100. */
  brightness: number
  /** Color temperature in kelvin for a white scene. */
  cct?: number
  /** Red, green, blue and white channels for a color scene. */
  rgbw?: [number, number, number, number]
}

export interface SceneSaveInput {
  name: string
  colorMode: ColorMode
  brightness: number
  cct?: number
  rgbw?: [number, number, number, number]
}

export interface ApplySceneResult {
  ok: boolean
  applied: number
  offline: number
  error?: string
}

export interface Result {
  ok: boolean
  error?: string
}

export interface AppStatus {
  loggedIn: boolean
  email?: string
  country?: string
  lights: LightInfo[]
  busy?: boolean
  /** Light id -> active scene id. Cleared when the light is changed by hand. */
  activeScenes: Record<string, string>
  customScenes: SceneSpec[]
  startWithWindows: boolean
}

export interface LoginInput {
  country: string
  email: string
  password: string
  remember: boolean
}

export interface LoginResult {
  ok: boolean
  error?: string
}

export interface AidotApi {
  getStatus(): Promise<AppStatus>
  login(input: LoginInput): Promise<LoginResult>
  logout(): Promise<AppStatus>
  refresh(): Promise<LoginResult>
  control(id: string, command: LightCommand): Promise<LightInfo>
  applyScene(sceneId: string, target: 'all' | string): Promise<ApplySceneResult>
  saveCustomScene(input: SceneSaveInput): Promise<Result>
  deleteCustomScene(sceneId: string): Promise<Result>
  setStartWithWindows(enabled: boolean): Promise<{ enabled: boolean; error?: string }>
  onUpdate(callback: (status: AppStatus) => void): () => void
}

declare global {
  interface Window {
    aidot: AidotApi
  }
}
