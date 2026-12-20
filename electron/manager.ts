import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { AuthError, CloudClient, CloudError, type CloudDevice, type LoginInfo } from './aidot/cloud'
import { DeviceConnection } from './aidot/device'
import { Discovery } from './aidot/discover'
import { md5 } from './aidot/crypto'
import { COUNTRIES, DEFAULT_COUNTRY } from '../src/countries'
import { BUILTIN_SCENES, normalizeSceneInput } from '../src/scenes'
import type {
  AppStatus,
  ApplySceneResult,
  ColorMode,
  LightCommand,
  LightInfo,
  LoginInput,
  LoginResult,
  Result,
  SceneSpec,
} from '../src/shared'

interface StoredSession {
  countryCode: string
  email: string
  passwordEnc?: string
  loginInfo?: LoginInfo
}

interface StoredSettings {
  customScenes?: SceneSpec[]
  activeScenes?: Record<string, string>
  modes?: Record<string, ColorMode>
}

function countryByCode(code: string) {
  return (
    COUNTRIES.find((country) => country.code === code) ??
    COUNTRIES.find((country) => country.code === DEFAULT_COUNTRY)!
  )
}

// Owns the Aidot cloud session and one local connection per light.
export class LightManager {
  private cloud: CloudClient | null = null
  private readonly connections = new Map<string, DeviceConnection>()
  private discovery: Discovery | null = null
  private email: string | null = null
  private countryCode = DEFAULT_COUNTRY
  private busy = false
  private customScenes: SceneSpec[] = []
  private readonly activeScenes = new Map<string, string>()
  private readonly modes = new Map<string, ColorMode>()
  startWithWindowsProvider: () => boolean = () => false
  onChange?: (status: AppStatus) => void

  constructor(private readonly dataDir: string) {
    this.loadSettings()
  }

  private get sessionFile(): string {
    return path.join(this.dataDir, 'session.json')
  }

  private get settingsFile(): string {
    return path.join(this.dataDir, 'settings.json')
  }

  private get terminalFile(): string {
    return path.join(this.dataDir, 'terminal-id')
  }

  private loadSettings(): void {
    try {
      const stored = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) as StoredSettings
      if (Array.isArray(stored.customScenes)) {
        this.customScenes = stored.customScenes.filter(
          (scene): scene is SceneSpec =>
            !!scene &&
            typeof scene.id === 'string' &&
            typeof scene.name === 'string' &&
            (scene.colorMode === 'white' || scene.colorMode === 'color'),
        )
      }
      if (stored.activeScenes && typeof stored.activeScenes === 'object') {
        for (const [lightId, sceneId] of Object.entries(stored.activeScenes)) {
          if (typeof lightId === 'string' && typeof sceneId === 'string') {
            this.activeScenes.set(lightId, sceneId)
          }
        }
      }
      if (stored.modes && typeof stored.modes === 'object') {
        for (const [lightId, mode] of Object.entries(stored.modes)) {
          if (mode === 'white' || mode === 'color') this.modes.set(lightId, mode)
        }
      }
    } catch {
      // No saved settings yet.
    }
  }

  private persistSettings(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      const data: StoredSettings = {
        customScenes: this.customScenes,
        activeScenes: Object.fromEntries(this.activeScenes),
        modes: Object.fromEntries(this.modes),
      }
      fs.writeFileSync(this.settingsFile, JSON.stringify(data, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      })
    } catch {
      // A failed save keeps the current state for this run.
    }
  }

  private rememberMode(lightId: string, mode: ColorMode): void {
    if (this.modes.get(lightId) === mode) return
    this.modes.set(lightId, mode)
    this.persistSettings()
  }

  private emit(): void {
    this.onChange?.(this.getStatus())
  }

  allScenes(): SceneSpec[] {
    return [...BUILTIN_SCENES, ...this.customScenes]
  }

  private findScene(sceneId: string): SceneSpec | undefined {
    return this.allScenes().find((scene) => scene.id === sceneId)
  }

  getStatus(): AppStatus {
    const activeScenes: Record<string, string> = {}
    for (const lightId of this.connections.keys()) {
      const sceneId = this.activeScenes.get(lightId)
      if (sceneId && this.findScene(sceneId)) activeScenes[lightId] = sceneId
    }
    return {
      loggedIn: this.cloud !== null,
      email: this.email ?? undefined,
      country: this.countryCode,
      busy: this.busy,
      lights: [...this.connections.values()]
        .map((connection) => connection.getInfo())
        .sort((a, b) => a.name.localeCompare(b.name)),
      activeScenes,
      customScenes: this.customScenes.map((scene) => ({ ...scene })),
      startWithWindows: this.startWithWindowsProvider(),
    }
  }

  private encryptPassword(password: string): string | undefined {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.encryptString(password).toString('base64')
      }
    } catch {
      // Fall through: do not store a plain password.
    }
    return undefined
  }

  private decryptPassword(encrypted: string): string | null {
    try {
      if (!safeStorage.isEncryptionAvailable()) return null
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
    } catch {
      return null
    }
  }

  private readStored(): StoredSession | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.sessionFile, 'utf8')) as StoredSession
      if (parsed && typeof parsed.email === 'string') return parsed
    } catch {
      // No saved session.
    }
    return null
  }

  private persist(session: StoredSession): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true })
      fs.writeFileSync(this.sessionFile, JSON.stringify(session, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      })
    } catch {
      // A failed save only means the next start asks for a login again.
    }
  }

  private clearStored(): void {
    try {
      fs.rmSync(this.sessionFile, { force: true })
    } catch {
      // ignore
    }
  }

  // A stable, non-reversible id for this computer, like the official app.
  private terminalId(): string {
    let raw: string | null = null
    try {
      raw = fs.readFileSync(this.terminalFile, 'utf8').trim()
    } catch {
      // Create one below.
    }
    if (!raw) {
      raw = randomUUID()
      try {
        fs.mkdirSync(this.dataDir, { recursive: true })
        fs.writeFileSync(this.terminalFile, raw, { encoding: 'utf8', mode: 0o600 })
      } catch {
        // Still usable for this run.
      }
    }
    return md5(raw)
  }

  private makeCloud(countryCode: string): CloudClient {
    const country = countryByCode(countryCode)
    return new CloudClient(country.region, country.name)
  }

  private rememberSession(cloud: CloudClient, email: string, countryCode: string, password: string | null): void {
    const passwordEnc = password ? this.encryptPassword(password) : this.readStored()?.passwordEnc
    cloud.onTokenRefresh = (loginInfo) => {
      this.persist({ countryCode, email, passwordEnc, loginInfo })
    }
  }

  async restore(): Promise<void> {
    const stored = this.readStored()
    if (!stored) {
      this.emit()
      return
    }
    this.email = stored.email
    this.countryCode = countryByCode(stored.countryCode).code
    const password = stored.passwordEnc ? this.decryptPassword(stored.passwordEnc) : null
    const cloud = this.makeCloud(this.countryCode)
    this.busy = true
    this.emit()
    try {
      if (password) {
        await cloud.login(stored.email, password, this.terminalId())
      } else if (stored.loginInfo?.accessToken && stored.loginInfo.refreshToken) {
        cloud.setLoginInfo(stored.loginInfo)
      } else {
        this.busy = false
        this.clearStored()
        this.email = null
        this.emit()
        return
      }
      this.cloud = cloud
      this.rememberSession(cloud, stored.email, this.countryCode, password)
      await this.loadLights()
    } catch (error) {
      this.cloud = null
      this.email = null
      if (error instanceof AuthError) {
        this.clearStored()
      }
    }
    this.busy = false
    this.emit()
  }

  async login(input: LoginInput): Promise<LoginResult> {
    const email = input.email.trim()
    if (!email || !input.password) {
      return { ok: false, error: 'Enter your email and password.' }
    }
    const country = countryByCode(input.country)
    const cloud = this.makeCloud(country.code)
    this.busy = true
    this.emit()
    try {
      const info = await cloud.login(email, input.password, this.terminalId())
      this.cloud = cloud
      this.email = email
      this.countryCode = country.code
      if (input.remember) {
        this.persist({
          countryCode: country.code,
          email,
          passwordEnc: this.encryptPassword(input.password),
          loginInfo: info,
        })
      } else {
        this.clearStored()
      }
      this.rememberSession(cloud, email, country.code, input.remember ? input.password : null)
      if (!input.remember) {
        cloud.onTokenRefresh = undefined
      }
      await this.loadLights()
      this.busy = false
      this.emit()
      return { ok: true }
    } catch (error) {
      this.busy = false
      this.emit()
      if (error instanceof AuthError || error instanceof CloudError) {
        return { ok: false, error: error.message }
      }
      return { ok: false, error: 'Could not sign in. Please try again.' }
    }
  }

  async refresh(): Promise<LoginResult> {
    if (!this.cloud) return { ok: false, error: 'Please sign in.' }
    this.busy = true
    this.emit()
    try {
      await this.loadLights()
      this.busy = false
      this.emit()
      return { ok: true }
    } catch (error) {
      this.busy = false
      if (error instanceof AuthError) {
        this.signOut(false)
        return { ok: false, error: error.message }
      }
      this.emit()
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not load your lights.',
      }
    }
  }

  logout(): AppStatus {
    this.signOut(true)
    return this.getStatus()
  }

  private signOut(clearSaved: boolean): void {
    for (const connection of this.connections.values()) connection.close()
    this.connections.clear()
    this.discovery?.stop()
    this.discovery = null
    this.cloud = null
    this.email = null
    this.busy = false
    if (clearSaved) this.clearStored()
    this.emit()
  }

  private async loadLights(): Promise<void> {
    const cloud = this.cloud
    const userId = cloud?.loginInfo?.id
    if (!cloud || !userId) throw new AuthError('Not signed in.')
    const list: CloudDevice[] = await cloud.listLights()
    const seen = new Set<string>()
    for (const device of list) {
      seen.add(device.id)
      const existing = this.connections.get(device.id)
      if (existing) {
        existing.updateDevice(device)
      } else {
        const connection = new DeviceConnection(
          device,
          userId,
          () => {
            this.rememberMode(connection.getInfo().id, connection.getInfo().state.colorMode)
            this.emit()
          },
          { colorMode: this.modes.get(device.id) },
        )
        this.connections.set(device.id, connection)
        connection.start()
      }
    }
    for (const [id, connection] of this.connections) {
      if (!seen.has(id)) {
        connection.close()
        this.connections.delete(id)
      }
    }
    this.startDiscovery(userId)
  }

  private startDiscovery(userId: string): void {
    if (this.discovery) return
    this.discovery = new Discovery(userId, (deviceId, ip) => {
      this.connections.get(deviceId)?.setIp(ip)
    })
    this.discovery.start()
  }

  control(id: string, command: LightCommand): LightInfo {
    const connection = this.connections.get(id)
    if (!connection) throw new Error('This light is no longer in your list.')
    let ok = false
    switch (command.type) {
      case 'on':
        ok = connection.turnOn()
        break
      case 'off':
        ok = connection.turnOff()
        break
      case 'brightness':
        ok = connection.setBrightness(Number(command.value))
        break
      case 'cct':
        ok = connection.setCct(Number(command.value))
        break
      case 'rgbw':
        ok = connection.setRgbw(command.value)
        break
      case 'mode':
        ok = connection.setMode(command.value === 'color' ? 'color' : 'white')
        break
    }
    if (ok) {
      // A manual change to brightness or color means the scene no longer
      // matches the light. An on/off toggle keeps the scene.
      if (command.type !== 'on' && command.type !== 'off') {
        if (this.activeScenes.delete(id)) this.persistSettings()
      }
      this.rememberMode(id, connection.getInfo().state.colorMode)
    }
    this.emit()
    if (!ok) throw new Error('This light is offline. Check that it has power and Wi-Fi.')
    return connection.getInfo()
  }

  // Applies one scene to every online light or to a single light. Each light
  // gets one command with power, brightness and color together.
  applyScene(sceneId: string, target: 'all' | string): ApplySceneResult {
    const scene = this.findScene(sceneId)
    if (!scene) {
      return { ok: false, applied: 0, offline: 0, error: 'This scene no longer exists.' }
    }
    const entries: Array<[string, DeviceConnection]> = []
    if (target === 'all') {
      for (const entry of this.connections) entries.push(entry)
    } else {
      const connection = this.connections.get(target)
      if (connection) entries.push([target, connection])
    }
    if (entries.length === 0) {
      return { ok: false, applied: 0, offline: 0, error: 'No lights found.' }
    }
    let applied = 0
    let offline = 0
    for (const [id, connection] of entries) {
      if (connection.applyScene(scene)) {
        applied += 1
        this.activeScenes.set(id, sceneId)
        this.rememberMode(id, connection.getInfo().state.colorMode)
      } else {
        offline += 1
      }
    }
    this.persistSettings()
    this.emit()
    if (applied === 0) {
      return {
        ok: false,
        applied,
        offline,
        error:
          target === 'all'
            ? 'All lights are offline. Check that they have power and Wi-Fi.'
            : 'This light is offline. Check that it has power and Wi-Fi.',
      }
    }
    return { ok: true, applied, offline }
  }

  saveCustomScene(raw: unknown): Result {
    const input = normalizeSceneInput(raw)
    if (typeof input === 'string') return { ok: false, error: input }
    if (this.customScenes.length >= 24) {
      return { ok: false, error: 'You can save up to 24 custom scenes.' }
    }
    const scene: SceneSpec = {
      id: `custom:${randomUUID()}`,
      name: input.name,
      builtin: false,
      colorMode: input.colorMode,
      brightness: input.brightness,
      ...(input.colorMode === 'white' ? { cct: input.cct } : { rgbw: input.rgbw }),
    }
    this.customScenes.push(scene)
    this.persistSettings()
    this.emit()
    return { ok: true }
  }

  deleteCustomScene(sceneId: string): Result {
    const index = this.customScenes.findIndex((scene) => scene.id === sceneId)
    if (index < 0) return { ok: false, error: 'This scene does not exist.' }
    this.customScenes.splice(index, 1)
    for (const [lightId, activeId] of this.activeScenes) {
      if (activeId === sceneId) this.activeScenes.delete(lightId)
    }
    this.persistSettings()
    this.emit()
    return { ok: true }
  }

  shutdown(): void {
    for (const connection of this.connections.values()) connection.close()
    this.connections.clear()
    this.discovery?.stop()
    this.discovery = null
  }
}

export function defaultDataDir(): string {
  return app.getPath('userData')
}
