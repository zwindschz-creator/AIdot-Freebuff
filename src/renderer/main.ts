import './style.css'
import { COUNTRIES, DEFAULT_COUNTRY } from '../countries'
import {
  BUILTIN_SCENES,
  CUSTOM_CCT_MAX,
  CUSTOM_CCT_MIN,
} from '../scenes'
import type {
  AppStatus,
  ApplySceneResult,
  ColorMode,
  LightCapabilities,
  LightCommand,
  LightInfo,
  LightState,
  LoginResult,
  Result,
  SceneSaveInput,
  SceneSpec,
} from '../shared'

const root = document.querySelector<HTMLDivElement>('#app')!
const toastEl = document.querySelector<HTMLDivElement>('#toast')!

const BULB_SVG = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1.1 1.3 1.3 2.2h4.6c.2-.9.7-1.7 1.3-2.2A6 6 0 0 0 12 3Z"/></svg>`

type Rgbw = [number, number, number, number]

const SWATCHES: { name: string; rgbw: Rgbw; css: string }[] = [
  { name: 'Red', rgbw: [255, 59, 48, 0], css: '#ff3b30' },
  { name: 'Orange', rgbw: [255, 149, 0, 0], css: '#ff9500' },
  { name: 'Yellow', rgbw: [255, 214, 10, 0], css: '#ffd60a' },
  { name: 'Green', rgbw: [52, 199, 89, 0], css: '#34c759' },
  { name: 'Teal', rgbw: [48, 213, 200, 0], css: '#30d5c8' },
  { name: 'Blue', rgbw: [10, 132, 255, 0], css: '#0a84ff' },
  { name: 'Purple', rgbw: [142, 92, 247, 0], css: '#8e5cf7' },
  { name: 'Pink', rgbw: [255, 79, 163, 0], css: '#ff4fa3' },
  { name: 'White', rgbw: [0, 0, 0, 255], css: '#ffffff' },
]

let lastStatus: AppStatus | null = null
let currentView: 'loading' | 'login' | 'lights' = 'loading'
let loginBusy = false
let loginError = ''
let loginPrefill = { email: '', country: DEFAULT_COUNTRY }
let loginRefs: {
  email: HTMLInputElement
  password: HTMLInputElement
  country: HTMLSelectElement
  remember: HTMLInputElement
  error: HTMLElement
  submit: HTMLButtonElement
} | null = null
let lightsRefs: {
  view: HTMLElement
  grid: HTMLElement
  empty: HTMLElement
  account: HTMLElement
  startup: HTMLButtonElement
  refresh: HTMLButtonElement
  logout: HTMLButtonElement
} | null = null
let scenesRefs: {
  tiles: HTMLElement
  newButton: HTMLButtonElement
  form: HTMLFormElement
  nameInput: HTMLInputElement
  modeButtons: { color: HTMLButtonElement; white: HTMLButtonElement }
  colorRow: HTMLElement
  colorInput: HTMLInputElement
  whiteRow: HTMLElement
  warmthInput: HTMLInputElement
  warmthValue: HTMLElement
  brightnessInput: HTMLInputElement
  brightnessValue: HTMLElement
  error: HTMLElement
} | null = null
let sceneFormMode: ColorMode = 'color'
let scenesSignature = ''
let sceneOptionsSignature = ''

const cards = new Map<string, Card>()
const lastSent = new Map<string, number>()
const trailing = new Map<
  string,
  { command: LightCommand; timer: number }
>()

interface Card {
  light: LightInfo
  activeScene: string | null
  el: HTMLElement
  name: HTMLElement
  summary: HTMLElement
  sceneChip: HTMLElement | null
  toggle: HTMLButtonElement
  controls: HTMLElement
  sceneSelect: HTMLSelectElement | null
  brightness: HTMLInputElement
  brightnessValue: HTMLElement
  modes: HTMLElement | null
  modeButtons: { white: HTMLButtonElement; color: HTMLButtonElement } | null
  whiteBox: HTMLElement | null
  warmth: HTMLInputElement | null
  warmthValue: HTMLElement | null
  colorBox: HTMLElement | null
  swatches: HTMLButtonElement[]
  colorInput: HTMLInputElement | null
  draggingBrightness: boolean
  draggingWarmth: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function sameRgbw(a: Rgbw, b: Rgbw): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  if (value.length !== 6) return [255, 255, 255]
  const parsed = Number.parseInt(value, 16)
  if (!Number.isFinite(parsed)) return [255, 255, 255]
  return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255]
}

function rgbwToHex(rgbw: Rgbw): string {
  const [r, g, b, w] = rgbw
  if (w > 0 && w >= Math.max(r, g, b)) {
    const mix = (c: number) => Math.round(c + (255 - c) * (w / 255))
    return `#${[mix(r), mix(g), mix(b)].map((c) => c.toString(16).padStart(2, '0')).join('')}`
  }
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

function rgbwToCss(rgbw: Rgbw): string {
  const [r, g, b, w] = rgbw
  if (r + g + b === 0) return '#fff3df'
  if (w > 0) {
    const mix = (c: number) => Math.round(c + (255 - c) * (w / 255))
    return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`
  }
  return `rgb(${r}, ${g}, ${b})`
}

function kelvinToCss(cct: number, min = 1800, max = 6500): string {
  const t = clamp((cct - min) / Math.max(1, max - min), 0, 1)
  const lerp = (a: number, b: number) => Math.round(a + (b - a) * t)
  return `rgb(${lerp(255, 208)}, ${lerp(184, 226)}, ${lerp(102, 255)})`
}

function glowFor(state: LightState, caps: LightCapabilities): string {
  if (caps.rgbw && state.colorMode === 'color') return rgbwToCss(state.rgbw)
  const min = caps.cct ? caps.cctMin : 2700
  const max = caps.cct ? caps.cctMax : 6500
  return kelvinToCss(state.cct, min, max)
}

function sceneColorCss(scene: SceneSpec): string {
  if (scene.colorMode === 'color' && scene.rgbw) return rgbwToCss(scene.rgbw)
  return kelvinToCss(scene.cct ?? 4000, CUSTOM_CCT_MIN, CUSTOM_CCT_MAX)
}

function sceneMeta(scene: SceneSpec): string {
  if (scene.colorMode === 'color') return `Color · ${scene.brightness}%`
  return `${scene.cct ?? 4000} K · ${scene.brightness}%`
}

function warmthStep(min: number, max: number): number {
  return (max - min) % 50 === 0 ? 50 : 1
}

function setFill(
  input: HTMLInputElement,
  value: number,
  min: number,
  max: number,
  color?: string,
): void {
  const percent = clamp(((value - min) / Math.max(1, max - min)) * 100, 0, 100)
  input.style.setProperty('--fill', `${percent}%`)
  if (color) input.style.setProperty('--fill-color', color)
}

let toastTimer = 0
function showToast(message: string): void {
  toastEl.textContent = message
  toastEl.classList.add('show')
  window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 3800)
}

function cleanIpcError(message: string): string {
  const index = message.lastIndexOf('Error: ')
  return index >= 0 ? message.slice(index + 7) : message
}

function allScenesFrom(status: AppStatus | null): SceneSpec[] {
  return [...BUILTIN_SCENES, ...(status?.customScenes ?? [])]
}

// ---------------------------------------------------------------- loading

function buildLoadingView(): void {
  currentView = 'loading'
  loginRefs = null
  lightsRefs = null
  scenesRefs = null
  cards.clear()
  root.innerHTML = `
    <div class="loading-view">
      <div>
        <div class="spinner" aria-hidden="true"></div>
        <p>Loading your lights…</p>
      </div>
    </div>`
}

// ------------------------------------------------------------------ login

function buildLoginView(): void {
  currentView = 'login'
  lightsRefs = null
  scenesRefs = null
  cards.clear()
  const options = [...COUNTRIES]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (country) =>
        `<option value="${country.code}"${country.code === loginPrefill.country ? ' selected' : ''}>${country.name}</option>`,
    )
    .join('')
  root.innerHTML = `
    <div class="login-view">
      <form class="login-card" novalidate>
        <div class="logo" aria-hidden="true">${BULB_SVG.replace('width="22" height="22"', 'width="28" height="28"')}</div>
        <h1>Your lights, one click away</h1>
        <p class="sub">Sign in with the email and password for your AiDot app. Your login stays on this computer.</p>
        <div class="field">
          <label for="login-email">Email</label>
          <input id="login-email" name="email" type="email" autocomplete="username" placeholder="you@example.com" spellcheck="false" />
        </div>
        <div class="field">
          <label for="login-password">Password</label>
          <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="AiDot password" />
        </div>
        <div class="field">
          <label for="login-country">Country</label>
          <select id="login-country" name="country">${options}</select>
        </div>
        <label class="check">
          <input type="checkbox" name="remember" checked />
          <span>Stay signed in on this computer</span>
        </label>
        <p class="form-error" role="alert" hidden></p>
        <button class="primary" type="submit">Sign in</button>
        <p class="hint">Your lights must already be added in the AiDot app. This app talks to the same AiDot account.</p>
      </form>
    </div>`

  const form = root.querySelector<HTMLFormElement>('.login-card')!
  const email = form.querySelector<HTMLInputElement>('#login-email')!
  const password = form.querySelector<HTMLInputElement>('#login-password')!
  const country = form.querySelector<HTMLSelectElement>('#login-country')!
  const remember = form.querySelector<HTMLInputElement>('input[name="remember"]')!
  const error = form.querySelector<HTMLElement>('.form-error')!
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
  email.value = loginPrefill.email
  loginRefs = { email, password, country, remember, error, submit }
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void handleLoginSubmit()
  })
  updateLoginUi()
  if (loginPrefill.email) password.focus()
  else email.focus()
}

function updateLoginUi(): void {
  if (!loginRefs) return
  const { email, password, country, remember, error, submit } = loginRefs
  email.disabled = password.disabled = country.disabled = remember.disabled = loginBusy
  submit.disabled = loginBusy
  submit.textContent = loginBusy ? 'Signing in…' : 'Sign in'
  error.textContent = loginError
  error.hidden = !loginError
}

async function handleLoginSubmit(): Promise<void> {
  if (!loginRefs || loginBusy) return
  const email = loginRefs.email.value.trim()
  const password = loginRefs.password.value
  const country = loginRefs.country.value
  const remember = loginRefs.remember.checked
  if (!email || !password) {
    loginError = 'Enter your email and password.'
    updateLoginUi()
    return
  }
  loginError = ''
  loginBusy = true
  updateLoginUi()
  let result: LoginResult
  try {
    result = await window.aidot.login({ country, email, password, remember })
  } catch {
    result = { ok: false, error: 'Could not sign in. Please try again.' }
  }
  loginBusy = false
  if (!result.ok) {
    loginError = result.error ?? 'Could not sign in.'
    if (currentView === 'login') updateLoginUi()
    return
  }
  loginError = ''
  const next = await window.aidot.getStatus()
  applyStatus(next)
}

// ----------------------------------------------------------------- lights

function buildLightsView(): void {
  currentView = 'lights'
  loginRefs = null
  scenesRefs = null
  scenesSignature = ''
  sceneOptionsSignature = ''
  cards.clear()
  root.innerHTML = `
    <div class="lights-view">
      <header class="topbar">
        <div class="brand">
          <span class="brand-dot" aria-hidden="true"></span>
          <h1>Lights</h1>
        </div>
        <div class="top-actions">
          <span class="account"></span>
          <button class="ghost startup-btn" id="startup-btn" type="button" role="switch" aria-checked="false" title="Open this app when you sign in to Windows">
            <span class="mini-knob" aria-hidden="true"></span>
            <span class="startup-label">Start with Windows</span>
          </button>
          <button class="ghost" id="refresh-btn" type="button">Refresh</button>
          <button class="ghost" id="logout-btn" type="button">Sign out</button>
        </div>
      </header>
      <section class="scenes" aria-labelledby="scenes-title">
        <div class="scenes-head">
          <div>
            <h2 id="scenes-title">Scenes</h2>
            <p class="scenes-sub">Click a scene to apply it to all lights. Use the Scene menu on a card for one light.</p>
          </div>
          <button class="ghost" id="new-scene-btn" type="button">+ New scene</button>
        </div>
        <div class="scene-tiles" role="group" aria-label="Scenes"></div>
        <form class="scene-form" hidden novalidate>
          <div class="scene-form-row">
            <label class="scene-field">
              <span>Name</span>
              <input class="sf-name" type="text" maxlength="30" placeholder="My scene" autocomplete="off" spellcheck="false" />
            </label>
            <div class="modes sf-modes" role="group" aria-label="Scene color type">
              <button type="button" data-scene-mode="color">Color</button>
              <button type="button" data-scene-mode="white">White</button>
            </div>
          </div>
          <div class="scene-form-row sf-color-row">
            <label class="scene-field inline">
              <span>Color</span>
              <input class="sf-color" type="color" value="#ffb347" aria-label="Scene color" />
            </label>
          </div>
          <div class="scene-form-row sf-white-row" hidden>
            <div class="control">
              <div class="control-head"><span class="label">Warmth</span><span class="value sf-warmth-value">3500 K</span></div>
              <input class="slider warmth sf-warmth" type="range" min="${CUSTOM_CCT_MIN}" max="${CUSTOM_CCT_MAX}" step="50" value="3500" aria-label="Scene color temperature" />
              <div class="scale"><span>Warm</span><span>Cool</span></div>
            </div>
          </div>
          <div class="scene-form-row">
            <div class="control sf-bright-wrap">
              <div class="control-head"><span class="label">Brightness</span><span class="value sf-bright-value">70%</span></div>
              <input class="slider sf-bright" type="range" min="1" max="100" step="1" value="70" aria-label="Scene brightness" />
            </div>
          </div>
          <div class="scene-form-actions">
            <button class="primary small" type="submit">Save scene</button>
            <button class="ghost" type="button" data-scene-cancel>Cancel</button>
            <p class="form-error" role="alert" hidden></p>
          </div>
        </form>
      </section>
      <div class="grid"></div>
      <div class="empty" hidden>
        <strong>No lights found</strong>
        Add your light in the AiDot app first, then press Refresh.
      </div>
    </div>`

  const view = root.querySelector<HTMLElement>('.lights-view')!
  const grid = root.querySelector<HTMLElement>('.grid')!
  const empty = root.querySelector<HTMLElement>('.empty')!
  const account = root.querySelector<HTMLElement>('.account')!
  const startup = root.querySelector<HTMLButtonElement>('#startup-btn')!
  const refresh = root.querySelector<HTMLButtonElement>('#refresh-btn')!
  const logout = root.querySelector<HTMLButtonElement>('#logout-btn')!
  refresh.addEventListener('click', () => void handleRefresh())
  logout.addEventListener('click', () => void handleLogout())
  startup.addEventListener('click', () => void handleStartupToggle())
  lightsRefs = { view, grid, empty, account, startup, refresh, logout }

  const form = root.querySelector<HTMLFormElement>('.scene-form')!
  const nameInput = form.querySelector<HTMLInputElement>('.sf-name')!
  const colorModeBtn = form.querySelector<HTMLButtonElement>('[data-scene-mode="color"]')!
  const whiteModeBtn = form.querySelector<HTMLButtonElement>('[data-scene-mode="white"]')!
  const colorRow = form.querySelector<HTMLElement>('.sf-color-row')!
  const colorInput = form.querySelector<HTMLInputElement>('.sf-color')!
  const whiteRow = form.querySelector<HTMLElement>('.sf-white-row')!
  const warmthInput = form.querySelector<HTMLInputElement>('.sf-warmth')!
  const warmthValue = form.querySelector<HTMLElement>('.sf-warmth-value')!
  const brightnessInput = form.querySelector<HTMLInputElement>('.sf-bright')!
  const brightnessValue = form.querySelector<HTMLElement>('.sf-bright-value')!
  const error = form.querySelector<HTMLElement>('.form-error')!
  scenesRefs = {
    tiles: root.querySelector<HTMLElement>('.scene-tiles')!,
    newButton: root.querySelector<HTMLButtonElement>('#new-scene-btn')!,
    form,
    nameInput,
    modeButtons: { color: colorModeBtn, white: whiteModeBtn },
    colorRow,
    colorInput,
    whiteRow,
    warmthInput,
    warmthValue,
    brightnessInput,
    brightnessValue,
    error,
  }

  scenesRefs.newButton.addEventListener('click', () => {
    if (scenesRefs?.form.hidden) openSceneForm()
    else closeSceneForm()
  })
  colorModeBtn.addEventListener('click', () => setSceneFormMode('color'))
  whiteModeBtn.addEventListener('click', () => setSceneFormMode('white'))
  form.querySelector<HTMLButtonElement>('[data-scene-cancel]')!.addEventListener('click', () => closeSceneForm())
  warmthInput.addEventListener('input', () => {
    updateSceneFormLabels()
  })
  brightnessInput.addEventListener('input', () => {
    updateSceneFormLabels()
  })
  nameInput.addEventListener('input', () => {
    error.hidden = true
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void handleSaveScene()
  })
  setSceneFormMode('color')
  updateSceneFormLabels()
}

function openSceneForm(): void {
  if (!scenesRefs) return
  scenesRefs.form.hidden = false
  scenesRefs.error.hidden = true
  scenesRefs.nameInput.value = ''
  scenesRefs.colorInput.value = '#ffb347'
  scenesRefs.warmthInput.value = '3500'
  scenesRefs.brightnessInput.value = '70'
  setSceneFormMode('color')
  updateSceneFormLabels()
  scenesRefs.nameInput.focus()
}

function closeSceneForm(): void {
  if (!scenesRefs) return
  scenesRefs.form.hidden = true
  scenesRefs.error.hidden = true
}

function setSceneFormMode(mode: ColorMode): void {
  if (!scenesRefs) return
  sceneFormMode = mode
  scenesRefs.modeButtons.color.classList.toggle('active', mode === 'color')
  scenesRefs.modeButtons.white.classList.toggle('active', mode === 'white')
  scenesRefs.colorRow.hidden = mode !== 'color'
  scenesRefs.whiteRow.hidden = mode !== 'white'
}

function updateSceneFormLabels(): void {
  if (!scenesRefs) return
  const bright = Number(scenesRefs.brightnessInput.value)
  scenesRefs.brightnessValue.textContent = `${bright}%`
  setFill(scenesRefs.brightnessInput, bright, 1, 100, '#f5a623')
  const cct = Number(scenesRefs.warmthInput.value)
  scenesRefs.warmthValue.textContent = `${cct} K`
  setFill(scenesRefs.warmthInput, cct, CUSTOM_CCT_MIN, CUSTOM_CCT_MAX, '#f5a623')
}

async function handleSaveScene(): Promise<void> {
  if (!scenesRefs) return
  const name = scenesRefs.nameInput.value.trim()
  if (!name) {
    scenesRefs.error.textContent = 'Enter a name for the scene.'
    scenesRefs.error.hidden = false
    scenesRefs.nameInput.focus()
    return
  }
  const brightness = Number(scenesRefs.brightnessInput.value)
  const input: SceneSaveInput =
    sceneFormMode === 'white'
      ? { name, colorMode: 'white', brightness, cct: Number(scenesRefs.warmthInput.value) }
      : {
          name,
          colorMode: 'color',
          brightness,
          rgbw: [...hexToRgb(scenesRefs.colorInput.value), 0] as Rgbw,
        }
  let result: Result
  try {
    result = await window.aidot.saveCustomScene(input)
  } catch {
    result = { ok: false, error: 'Could not save the scene.' }
  }
  if (!result.ok) {
    if (scenesRefs) {
      scenesRefs.error.textContent = result.error ?? 'Could not save the scene.'
      scenesRefs.error.hidden = false
    }
    return
  }
  closeSceneForm()
  applyStatus(await window.aidot.getStatus())
  showToast(`Saved scene "${name}".`)
}

async function handleDeleteScene(scene: SceneSpec): Promise<void> {
  if (!window.confirm(`Delete the scene "${scene.name}"?`)) return
  try {
    const result = await window.aidot.deleteCustomScene(scene.id)
    if (!result.ok) showToast(result.error ?? 'Could not delete the scene.')
  } catch {
    showToast('Could not delete the scene.')
  }
  applyStatus(await window.aidot.getStatus())
}

async function applyScene(sceneId: string, target: 'all' | string): Promise<boolean> {
  let result: ApplySceneResult
  try {
    result = await window.aidot.applyScene(sceneId, target)
  } catch (error) {
    const message = error instanceof Error ? cleanIpcError(error.message) : ''
    showToast(message || 'Could not apply the scene.')
    return false
  }
  if (!result.ok) {
    showToast(result.error ?? 'Could not apply the scene.')
    return false
  }
  if (result.offline > 0) {
    showToast(
      `Applied to ${result.applied} ${result.applied === 1 ? 'light' : 'lights'}. ${result.offline} offline skipped.`,
    )
  }
  applyStatus(await window.aidot.getStatus())
  return true
}

function renderScenes(next: AppStatus): void {
  if (!scenesRefs) return
  const scenes = allScenesFrom(next)
  const onlineIds = next.lights.filter((light) => light.state.online).map((light) => light.id)
  const signature = JSON.stringify([
    scenes.map((scene) => [scene.id, scene.name, scene.colorMode, scene.brightness, scene.cct ?? 0, scene.rgbw ?? 0]),
    onlineIds,
    Object.entries(next.activeScenes).filter(([id]) => onlineIds.includes(id)),
  ])
  if (signature === scenesSignature) return
  scenesSignature = signature

  const tiles = scenesRefs.tiles
  tiles.replaceChildren()
  for (const scene of scenes) {
    const activeCount = onlineIds.filter((id) => next.activeScenes[id] === scene.id).length
    const tile = document.createElement('div')
    tile.className = `scene-tile${activeCount > 0 ? ' active' : ''}`
    tile.dataset.scene = scene.id

    const main = document.createElement('button')
    main.type = 'button'
    main.className = 'scene-main'
    main.title = `Apply ${scene.name} to all lights`
    main.innerHTML = `<span class="scene-dot" aria-hidden="true"></span><span class="scene-info"><span class="scene-name"></span><span class="scene-meta"></span></span><span class="scene-state"></span>`
    main.querySelector<HTMLElement>('.scene-dot')!.style.setProperty('--c', sceneColorCss(scene))
    main.querySelector<HTMLElement>('.scene-name')!.textContent = scene.name
    main.querySelector<HTMLElement>('.scene-meta')!.textContent = sceneMeta(scene)
    const stateEl = main.querySelector<HTMLElement>('.scene-state')!
    if (activeCount > 0) {
      stateEl.textContent =
        onlineIds.length > 0 && activeCount === onlineIds.length
          ? 'All lights'
          : activeCount === 1
            ? '1 light'
            : `${activeCount} lights`
    } else {
      stateEl.hidden = true
    }
    main.addEventListener('click', () => void applyScene(scene.id, 'all'))
    tile.appendChild(main)

    if (!scene.builtin) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'scene-remove'
      remove.title = `Delete ${scene.name}`
      remove.setAttribute('aria-label', `Delete scene ${scene.name}`)
      remove.textContent = '×'
      remove.addEventListener('click', () => void handleDeleteScene(scene))
      tile.appendChild(remove)
    }
    tiles.appendChild(tile)
  }
}

async function handleStartupToggle(): Promise<void> {
  if (!lightsRefs || !lastStatus) return
  const next = !lastStatus.startWithWindows
  lightsRefs.startup.disabled = true
  try {
    const result = await window.aidot.setStartWithWindows(next)
    if (result.error) showToast(result.error)
    else
      showToast(
        result.enabled
          ? 'Aidot Lights will open when you sign in to Windows.'
          : 'Aidot Lights will not open when you sign in to Windows.',
      )
  } catch {
    showToast('Could not change the start-up setting.')
  }
  if (lightsRefs) lightsRefs.startup.disabled = false
  applyStatus(await window.aidot.getStatus())
}

async function handleRefresh(): Promise<void> {
  if (lightsRefs) lightsRefs.refresh.disabled = true
  try {
    const result = await window.aidot.refresh()
    if (!result.ok && result.error) showToast(result.error)
  } catch {
    showToast('Could not refresh your lights.')
  }
  const next = await window.aidot.getStatus()
  applyStatus(next)
}

async function handleLogout(): Promise<void> {
  const next = await window.aidot.logout()
  loginPrefill = { email: next.email ?? loginPrefill.email, country: next.country ?? loginPrefill.country }
  applyStatus(next)
}

function syncLights(next: AppStatus): void {
  if (!lightsRefs) return
  const { grid, empty, account, refresh, startup } = lightsRefs
  account.textContent = next.email ?? ''
  account.title = next.email ?? ''
  startup.setAttribute('aria-checked', String(next.startWithWindows))
  startup.title = next.startWithWindows
    ? 'Aidot Lights opens when you sign in to Windows. Click to turn off.'
    : 'Click to open Aidot Lights when you sign in to Windows.'
  refresh.disabled = !!next.busy
  refresh.textContent = next.busy ? 'Refreshing…' : 'Refresh'

  renderScenes(next)

  const wanted = new Set(next.lights.map((light) => light.id))
  for (const [id, card] of cards) {
    if (!wanted.has(id)) {
      card.el.remove()
      cards.delete(id)
    }
  }

  const scenes = allScenesFrom(next)
  const optionsSignature = scenes.map((scene) => `${scene.id}:${scene.name}`).join('|')
  if (optionsSignature !== sceneOptionsSignature) {
    sceneOptionsSignature = optionsSignature
    for (const card of cards.values()) fillSceneOptions(card, scenes)
  }

  next.lights.forEach((light, index) => {
    let card = cards.get(light.id)
    if (!card) {
      card = createCard(light)
      cards.set(light.id, card)
      fillSceneOptions(card, scenes)
    }
    card.activeScene = next.activeScenes[light.id] ?? null
    updateCard(card, light)
    if (grid.children[index] !== card.el) {
      grid.insertBefore(card.el, grid.children[index] ?? null)
    }
  })
  empty.hidden = next.lights.length > 0
  grid.hidden = next.lights.length === 0
}

function fillSceneOptions(card: Card, scenes: SceneSpec[]): void {
  const select = card.sceneSelect
  if (!select) return
  select.replaceChildren()
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = 'Choose scene…'
  select.appendChild(placeholder)
  const builtIn = document.createElement('optgroup')
  builtIn.label = 'Scenes'
  for (const scene of scenes.filter((item) => item.builtin)) {
    const option = document.createElement('option')
    option.value = scene.id
    option.textContent = scene.name
    builtIn.appendChild(option)
  }
  select.appendChild(builtIn)
  const custom = scenes.filter((item) => !item.builtin)
  if (custom.length > 0) {
    const group = document.createElement('optgroup')
    group.label = 'My scenes'
    for (const scene of custom) {
      const option = document.createElement('option')
      option.value = scene.id
      option.textContent = scene.name
      group.appendChild(option)
    }
    select.appendChild(group)
  }
  select.value = card.activeScene ?? ''
}

function createCard(light: LightInfo): Card {
  const el = document.createElement('article')
  el.className = 'card'
  el.dataset.id = light.id
  el.innerHTML = `
    <div class="card-head">
      <div class="bulb" aria-hidden="true">${BULB_SVG}</div>
      <div class="titles">
        <h3 class="name"></h3>
        <p class="summary"></p>
        <span class="scene-chip" hidden></span>
      </div>
      <button class="switch" type="button" role="switch" aria-checked="false"><span class="knob"></span></button>
    </div>
    <div class="controls">
      <div class="card-scene">
        <label class="scene-pick">
          <span>Scene</span>
          <select class="scene-select" aria-label="Apply a scene to this light"></select>
        </label>
      </div>
      <div class="control">
        <div class="control-head"><span class="label">Brightness</span><span class="value brightness-value"></span></div>
        <input class="slider brightness" type="range" min="1" max="100" step="1" aria-label="Brightness" />
      </div>
      <div class="modes" role="group" aria-label="Light mode" hidden>
        <button type="button" data-mode="white">White</button>
        <button type="button" data-mode="color">Color</button>
      </div>
      <div class="control white-box" hidden>
        <div class="control-head"><span class="label">Warmth</span><span class="value warmth-value"></span></div>
        <input class="slider warmth" type="range" aria-label="Color temperature" />
        <div class="scale"><span>Warm</span><span>Cool</span></div>
      </div>
      <div class="control color-box" hidden>
        <div class="swatches" role="group" aria-label="Colors"></div>
        <label class="custom-color">
          <span>Custom color</span>
          <input type="color" aria-label="Custom color" />
        </label>
      </div>
    </div>`

  const card: Card = {
    light,
    activeScene: null,
    el,
    name: el.querySelector<HTMLElement>('.name')!,
    summary: el.querySelector<HTMLElement>('.summary')!,
    sceneChip: el.querySelector<HTMLElement>('.scene-chip'),
    toggle: el.querySelector<HTMLButtonElement>('.switch')!,
    controls: el.querySelector<HTMLElement>('.controls')!,
    sceneSelect: el.querySelector<HTMLSelectElement>('.scene-select'),
    brightness: el.querySelector<HTMLInputElement>('.brightness')!,
    brightnessValue: el.querySelector<HTMLElement>('.brightness-value')!,
    modes: el.querySelector<HTMLElement>('.modes'),
    modeButtons: null,
    whiteBox: el.querySelector<HTMLElement>('.white-box'),
    warmth: el.querySelector<HTMLInputElement>('.warmth'),
    warmthValue: el.querySelector<HTMLElement>('.warmth-value'),
    colorBox: el.querySelector<HTMLElement>('.color-box'),
    swatches: [],
    colorInput: el.querySelector<HTMLInputElement>('.custom-color input[type="color"]'),
    draggingBrightness: false,
    draggingWarmth: false,
  }

  card.sceneSelect?.addEventListener('change', () => {
    const select = card.sceneSelect
    if (!select) return
    const sceneId = select.value
    if (!sceneId) return
    if (!card.light.state.online) {
      showToast('This light is offline. Check that it has power and Wi-Fi.')
      select.value = card.activeScene ?? ''
      return
    }
    void applyScene(sceneId, card.light.id).then((ok) => {
      if (!ok && card.sceneSelect) card.sceneSelect.value = card.activeScene ?? ''
    })
  })

  if (card.modes) {
    const white = card.modes.querySelector<HTMLButtonElement>('[data-mode="white"]')!
    const color = card.modes.querySelector<HTMLButtonElement>('[data-mode="color"]')!
    card.modeButtons = { white, color }
    white.addEventListener('click', () => {
      if (!card.light.state.online) return
      patchLocal(card, { colorMode: 'white' })
      void sendCommand(card, { type: 'mode', value: 'white' })
    })
    color.addEventListener('click', () => {
      if (!card.light.state.online) return
      patchLocal(card, { colorMode: 'color' })
      void sendCommand(card, { type: 'mode', value: 'color' })
    })
  }

  card.toggle.addEventListener('click', () => {
    if (!card.light.state.online) return
    const turnOn = !card.light.state.on
    void sendCommand(card, { type: turnOn ? 'on' : 'off' })
  })

  card.brightness.addEventListener('input', () => {
    if (!card.light.state.online) return
    card.draggingBrightness = true
    const value = Number(card.brightness.value)
    card.activeScene = null
    card.light.state.brightness = value
    card.light.state.on = true
    updateCard(card)
    queueSend(card, `${card.light.id}:brightness`, { type: 'brightness', value })
  })
  card.brightness.addEventListener('change', () => {
    card.draggingBrightness = false
    if (!card.light.state.online) return
    queueSend(
      card,
      `${card.light.id}:brightness`,
      { type: 'brightness', value: Number(card.brightness.value) },
      true,
    )
  })

  const warmthInput = card.warmth
  if (warmthInput) {
    warmthInput.addEventListener('input', () => {
      if (!card.light.state.online) return
      card.draggingWarmth = true
      const value = Number(warmthInput.value)
      card.activeScene = null
      card.light.state.cct = value
      card.light.state.colorMode = 'white'
      card.light.state.on = true
      updateCard(card)
      queueSend(card, `${card.light.id}:cct`, { type: 'cct', value })
    })
    warmthInput.addEventListener('change', () => {
      card.draggingWarmth = false
      if (!card.light.state.online) return
      queueSend(
        card,
        `${card.light.id}:cct`,
        { type: 'cct', value: Number(warmthInput.value) },
        true,
      )
    })
  }

  if (card.colorBox) {
    const swatchesEl = card.colorBox.querySelector<HTMLElement>('.swatches')!
    for (const preset of SWATCHES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'swatch'
      button.dataset.swatch = preset.name
      button.style.setProperty('--swatch', preset.css)
      button.title = preset.name
      button.setAttribute('aria-label', preset.name)
      button.addEventListener('click', () => {
        if (!card.light.state.online) return
        const value: Rgbw = [...preset.rgbw] as Rgbw
        card.activeScene = null
        patchLocal(card, { rgbw: value, colorMode: 'color', on: true })
        void sendCommand(card, { type: 'rgbw', value })
      })
      swatchesEl.appendChild(button)
      card.swatches.push(button)
    }
  }

  if (card.colorInput) {
    const colorInput = card.colorInput
    const applyColor = (immediate: boolean) => {
      if (!card.light.state.online) return
      const [r, g, b] = hexToRgb(colorInput.value)
      const value: Rgbw = [r, g, b, 0]
      card.activeScene = null
      card.light.state.rgbw = value
      card.light.state.colorMode = 'color'
      card.light.state.on = true
      updateCard(card)
      queueSend(card, `${card.light.id}:rgbw`, { type: 'rgbw', value }, immediate)
    }
    colorInput.addEventListener('input', () => applyColor(false))
    colorInput.addEventListener('change', () => applyColor(true))
  }

  return card
}

function updateCard(card: Card, light: LightInfo = card.light): void {
  card.light = light
  const { state, capabilities } = light
  const online = state.online
  const lit = online && state.on
  card.el.classList.toggle('offline', !online)
  card.el.classList.toggle('is-on', lit)
  card.name.textContent = light.name
  card.name.title = light.name
  card.toggle.setAttribute('aria-checked', String(lit))
  card.toggle.disabled = !online
  card.toggle.setAttribute(
    'aria-label',
    `${light.name}: turn ${state.on ? 'off' : 'on'}`,
  )

  let summary = 'Offline'
  if (online) {
    if (!state.on) {
      summary = 'Off'
    } else {
      const parts = [`${state.brightness}%`]
      if (capabilities.rgbw && state.colorMode === 'color') parts.push('Color')
      else if (capabilities.cct) parts.push(`${state.cct} K`)
      summary = `On · ${parts.join(' · ')}`
    }
  }
  card.summary.textContent = summary
  card.el.style.setProperty(
    '--glow',
    lit ? glowFor(state, capabilities) : '#e9e4d8',
  )

  if (card.sceneChip) {
    const scene = card.activeScene
      ? allScenesFrom(lastStatus).find((item) => item.id === card.activeScene)
      : undefined
    card.sceneChip.hidden = !scene
    card.sceneChip.textContent = scene ? `Scene: ${scene.name}` : ''
  }
  if (card.sceneSelect) {
    card.sceneSelect.disabled = !online
    if (document.activeElement !== card.sceneSelect) {
      card.sceneSelect.value = card.activeScene ?? ''
    }
  }

  card.brightness.disabled = !online
  if (!card.draggingBrightness) card.brightness.value = String(state.brightness)
  setFill(card.brightness, state.brightness, 1, 100, '#f5a623')
  card.brightnessValue.textContent = `${state.brightness}%`

  const showModes = capabilities.rgbw && capabilities.cct
  const colorMode = capabilities.rgbw && state.colorMode === 'color'

  if (card.modes && card.modeButtons) {
    card.modes.hidden = !showModes
    card.modeButtons.white.classList.toggle('active', !colorMode)
    card.modeButtons.color.classList.toggle('active', colorMode)
    card.modeButtons.white.disabled = !online
    card.modeButtons.color.disabled = !online
  }

  if (card.whiteBox && card.warmth && card.warmthValue) {
    card.whiteBox.hidden = !capabilities.cct || colorMode
    card.warmth.disabled = !online
    card.warmth.min = String(capabilities.cctMin)
    card.warmth.max = String(capabilities.cctMax)
    card.warmth.step = String(warmthStep(capabilities.cctMin, capabilities.cctMax))
    if (!card.draggingWarmth) {
      card.warmth.value = String(
        clamp(state.cct, capabilities.cctMin, capabilities.cctMax),
      )
    }
    card.warmth.style.setProperty(
      '--fill',
      `${clamp(((Number(card.warmth.value) - capabilities.cctMin) / Math.max(1, capabilities.cctMax - capabilities.cctMin)) * 100, 0, 100)}%`,
    )
    card.warmthValue.textContent = `${state.cct} K`
  }

  if (card.colorBox) {
    card.colorBox.hidden = !capabilities.rgbw || !colorMode
    for (const swatch of card.swatches) {
      const preset = SWATCHES.find((item) => item.name === swatch.dataset.swatch)
      swatch.classList.toggle('active', !!preset && sameRgbw(preset.rgbw, state.rgbw))
      swatch.disabled = !online
    }
    if (card.colorInput) {
      card.colorInput.disabled = !online
      if (document.activeElement !== card.colorInput) {
        card.colorInput.value = rgbwToHex(state.rgbw)
      }
    }
  }

  card.controls.classList.toggle('disabled', !online)
}

function patchLocal(card: Card, patch: Partial<LightState>): void {
  updateCard(card, {
    ...card.light,
    state: { ...card.light.state, ...patch },
  })
}

async function sendCommand(card: Card, command: LightCommand): Promise<void> {
  try {
    const info = await window.aidot.control(card.light.id, command)
    const current = cards.get(info.id)
    if (current) updateCard(current, info)
  } catch (error) {
    const message = error instanceof Error ? cleanIpcError(error.message) : ''
    showToast(message || 'Could not reach this light.')
  }
}

function queueSend(
  card: Card,
  key: string,
  command: LightCommand,
  immediate = false,
): void {
  const now = performance.now()
  const last = lastSent.get(key) ?? 0
  const pending = trailing.get(key)
  if (immediate) {
    if (pending) {
      window.clearTimeout(pending.timer)
      trailing.delete(key)
    }
    lastSent.set(key, now)
    void sendCommand(card, command)
    return
  }
  if (!pending && now - last >= 90) {
    lastSent.set(key, now)
    void sendCommand(card, command)
    return
  }
  if (pending) {
    pending.command = command
    return
  }
  const timer = window.setTimeout(
    () => {
      const entry = trailing.get(key)
      if (!entry) return
      trailing.delete(key)
      lastSent.set(key, performance.now())
      void sendCommand(card, entry.command)
    },
    Math.max(0, 90 - (now - last)),
  )
  trailing.set(key, { command, timer })
}

// ------------------------------------------------------------- root render

function applyStatus(next: AppStatus): void {
  lastStatus = next
  if (!next.loggedIn) {
    if (next.email) loginPrefill.email = next.email
    if (next.country) loginPrefill.country = next.country
    if (currentView !== 'login') {
      loginError = ''
      buildLoginView()
    } else {
      updateLoginUi()
    }
    return
  }
  if (currentView !== 'lights') buildLightsView()
  syncLights(next)
}

buildLoadingView()
window.aidot.onUpdate(applyStatus)
void window.aidot.getStatus().then(applyStatus)
