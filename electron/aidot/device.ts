import net from 'node:net'
import { aesDecrypt, aesEncrypt } from './crypto'
import type { CloudDevice } from './cloud'
import type {
  ColorMode,
  LightCapabilities,
  LightInfo,
  LightState,
  SceneSpec,
} from '../../src/shared'

const MAGIC = 0x1eed
const DEFAULT_PORT = 10000
const MODEL_D0006 = 'lk.WIFI-RGBWLight-D0006'
const RECONNECT_MS = 15000
const CONNECT_TIMEOUT_MS = 5000
const SYNC_D0006 = ['OnOff', 'Dimming', 'RGBW', 'CCT']

const PING_DATA = {
  service: 'test',
  method: 'pingreq',
  seq: '123456',
  srcAddr: '123456',
  payload: {},
}

export interface DeviceConnectionOptions {
  port?: number
  reconnectMs?: number
  colorMode?: ColorMode
}

interface IncomingMessage {
  service?: string
  method?: string
  ack?: { code?: number | string }
  payload?: {
    ascNumber?: number | string
    attr?: Record<string, unknown>
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function pad(value: number, size: number): string {
  return String(value).padStart(size, '0')
}

// Matches Python's datetime.now().strftime("%Y-%m-%d %H:%M:%S.%f").
function timestamp(): string {
  const now = new Date()
  return (
    `${now.getFullYear()}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)} ` +
    `${pad(now.getHours(), 2)}:${pad(now.getMinutes(), 2)}:${pad(now.getSeconds(), 2)}.` +
    pad(now.getMilliseconds() * 1000, 6)
  )
}

export function parseCapabilities(device: CloudDevice): LightCapabilities {
  const caps: LightCapabilities = {
    brightness: true,
    cct: false,
    rgbw: false,
    cctMin: 2700,
    cctMax: 6500,
  }
  const modules = device.product?.serviceModules
  if (Array.isArray(modules)) {
    for (const service of modules) {
      if (service?.identity === 'control.light.rgbw') {
        caps.rgbw = true
        caps.cct = true
      } else if (service?.identity === 'control.light.cct') {
        caps.cct = true
        const property = Array.isArray(service.properties)
          ? service.properties[0]
          : undefined
        const min = Number(property?.minValue)
        const max = Number(property?.maxValue)
        if (Number.isFinite(min) && min > 0) caps.cctMin = Math.round(min)
        if (Number.isFinite(max) && max > 0) caps.cctMax = Math.round(max)
      }
    }
  }
  if (caps.cctMin >= caps.cctMax) {
    caps.cctMin = 2700
    caps.cctMax = 6500
  }
  return caps
}

export function decodeRgbw(value: number): [number, number, number, number] {
  const unsigned = value >>> 0
  return [
    (unsigned >>> 24) & 0xff,
    (unsigned >>> 16) & 0xff,
    (unsigned >>> 8) & 0xff,
    unsigned & 0xff,
  ]
}

export function encodeRgbw(rgbw: [number, number, number, number]): number {
  const [r, g, b, w] = rgbw.map((v) => clamp(Math.round(v), 0, 255))
  // Signed 32-bit integer, the same value Java and Python send.
  return ((r << 24) | (g << 16) | (b << 8) | w) | 0
}

export class DeviceConnection {
  readonly id: string
  readonly capabilities: LightCapabilities
  readonly state: LightState
  private device: CloudDevice
  private readonly userId: string
  private readonly port: number
  private readonly reconnectMs: number
  private readonly aesKey: Buffer | null
  private readonly isD0006: boolean
  private readonly syncProperties: string[]
  private readonly onUpdate: () => void

  private socket: net.Socket | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private connected = false
  private connecting = false
  private closed = false
  private ip: string | undefined
  private seqNum = 0
  private loginCounter = 0
  private ascNumber = 1
  private pingCount = 0
  private pingTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private pendingLogin: ((message: IncomingMessage) => void) | null = null

  constructor(
    device: CloudDevice,
    userId: string,
    onUpdate: () => void,
    options: DeviceConnectionOptions = {},
  ) {
    this.device = device
    this.id = device.id
    this.userId = userId
    this.onUpdate = onUpdate
    this.port = options.port ?? DEFAULT_PORT
    this.reconnectMs = options.reconnectMs ?? RECONNECT_MS
    this.capabilities = parseCapabilities(device)
    this.isD0006 = device.modelId === MODEL_D0006
    this.syncProperties = this.isD0006 ? [...SYNC_D0006] : []
    const keyString = Array.isArray(device.aesKey) ? device.aesKey[0] : null
    this.aesKey =
      typeof keyString === 'string' && keyString.length > 0
        ? Buffer.from(keyString, 'utf8')
        : null
    this.state = {
      online: false,
      on: false,
      brightness: 100,
      cct: 4000,
      rgbw: [255, 0, 0, 0],
      colorMode: options.colorMode === 'color' ? 'color' : 'white',
    }
    const ip = device.properties?.ipAddress
    this.ip = typeof ip === 'string' && ip.trim() ? ip.trim() : undefined
  }

  getInfo(): LightInfo {
    return {
      id: this.id,
      name: this.device.name || 'Light',
      model: this.device.modelId || '',
      capabilities: { ...this.capabilities },
      state: { ...this.state, rgbw: [...this.state.rgbw] as LightState['rgbw'] },
    }
  }

  start(): void {
    void this.open()
  }

  updateDevice(device: CloudDevice): void {
    this.device = device
    const ip = device.properties?.ipAddress
    if (typeof ip === 'string' && ip.trim()) this.setIp(ip.trim())
  }

  setIp(ip: string): void {
    if (!ip || ip === this.ip) return
    this.ip = ip
    if (this.connected || this.connecting) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    void this.open()
  }

  close(): void {
    this.closed = true
    this.stopTimers()
    const socket = this.socket
    this.socket = null
    this.connected = false
    this.connecting = false
    this.pendingLogin = null
    this.state.online = false
    try {
      socket?.destroy()
    } catch {
      // ignore
    }
  }

  private stopTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.pingTimer = null
    this.reconnectTimer = null
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.open()
    }, this.reconnectMs)
  }

  private async open(): Promise<void> {
    if (this.closed || this.connecting || this.connected) return
    if (!this.ip) {
      this.scheduleReconnect()
      return
    }
    this.connecting = true
    const socket = net.connect({ host: this.ip, port: this.port })
    socket.setNoDelay(true)
    this.socket = socket
    this.buffer = Buffer.alloc(0)

    socket.on('data', (chunk: Buffer) => {
      if (this.socket === socket) this.handleData(chunk)
    })
    socket.on('error', () => {
      // The close event handles reconnects.
    })
    socket.on('close', () => this.handleClose(socket))

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.destroy()
          reject(new Error('timeout'))
        }, CONNECT_TIMEOUT_MS)
        socket.once('connect', () => {
          clearTimeout(timer)
          resolve()
        })
        socket.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
      })
      this.seqNum = 1
      this.loginCounter = 1
      this.pingCount = 0
      const ok = await this.login(socket)
      if (!ok) {
        socket.destroy()
        return
      }
      if (this.socket === socket) {
        this.connected = true
        this.connecting = false
        this.state.online = true
        this.onUpdate()
        this.startPing()
        this.sendAction(this.syncProperties, 'getDevAttrReq')
      }
    } catch {
      // Connection failed. The close handler or the block below retries.
      this.connecting = false
      if (this.socket === socket && !socket.destroyed) socket.destroy()
      if (this.socket === socket) this.handleClose(socket)
    }
  }

  private handleClose(socket: net.Socket): void {
    if (this.socket !== socket) return
    this.socket = null
    this.connected = false
    this.connecting = false
    this.pendingLogin = null
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
    if (this.state.online) {
      this.state.online = false
      this.onUpdate()
    }
    this.scheduleReconnect()
  }

  private login(socket: net.Socket): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const seq = String(Date.now() + this.loginCounter++).slice(-9)
      const request = {
        service: 'device',
        method: 'loginReq',
        seq,
        srcAddr: this.userId,
        deviceId: this.id,
        payload: {
          userId: this.userId,
          password: this.device.password,
          timestamp: timestamp(),
          ascNumber: 1,
        },
      }
      const timer = setTimeout(() => {
        if (this.pendingLogin) {
          this.pendingLogin = null
          resolve(false)
        }
      }, CONNECT_TIMEOUT_MS)
      this.pendingLogin = (message) => {
        clearTimeout(timer)
        if (Number(message.ack?.code) !== 200) {
          resolve(false)
          return
        }
        const asc = Number(message.payload?.ascNumber)
        this.ascNumber = (Number.isFinite(asc) ? asc : 0) + 1
        resolve(true)
      }
      if (this.socket !== socket || !this.sendPacket(socket, 1, request)) {
        clearTimeout(timer)
        this.pendingLogin = null
        resolve(false)
      }
    })
  }

  private sendPacket(
    socket: net.Socket,
    msgtype: number,
    message: unknown,
  ): boolean {
    const raw = Buffer.from(JSON.stringify(message), 'utf8')
    const body = this.aesKey ? aesEncrypt(raw, this.aesKey, 16) : raw
    const header = Buffer.alloc(8)
    header.writeUInt16BE(MAGIC, 0)
    header.writeInt16BE(msgtype, 2)
    header.writeUInt32BE(body.length, 4)
    try {
      socket.write(Buffer.concat([header, body]))
      return true
    } catch {
      return false
    }
  }

  private sendAction(attr: unknown, method: string): boolean {
    const socket = this.socket
    if (!socket || socket.destroyed) return false
    this.seqNum += 1
    const simpleVersion = this.device.simpleVersion
    const payload =
      simpleVersion !== undefined && simpleVersion !== null
        ? {
            devId: this.id,
            parentId: this.id,
            userId: this.userId,
            password: this.device.password,
            attr,
            channel: 'tcp',
            ascNumber: this.ascNumber,
          }
        : {
            devId: '',
            parentId: '',
            userId: '',
            password: '',
            attr,
            channel: 'tcp',
            ascNumber: this.ascNumber,
          }
    const request = {
      method,
      service: 'device',
      clientId:
        simpleVersion !== undefined && simpleVersion !== null
          ? `ha-${this.userId}`
          : '',
      srcAddr: `0.${this.userId}`,
      seq: `ha93${pad(this.seqNum, 5)}`,
      payload,
      tst: Date.now(),
      deviceId: this.id,
    }
    return this.sendPacket(socket, 1, request)
  }

  private startPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    const interval = this.isD0006 ? 10000 : 30000
    this.pingTimer = setInterval(() => this.ping(), interval)
  }

  private ping(): void {
    if (!this.connected) return
    if (this.pingCount >= 3) {
      this.socket?.destroy()
      return
    }
    this.pingCount += 1
    if (this.isD0006) {
      this.sendAction(this.syncProperties, 'getDevAttrReq')
    } else if (this.socket) {
      this.sendPacket(this.socket, 2, PING_DATA)
    }
  }

  private handleData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 8) {
      const magic = this.buffer.readUInt16BE(0)
      if (magic !== MAGIC) {
        this.buffer = this.buffer.subarray(1)
        continue
      }
      const size = this.buffer.readUInt32BE(4)
      if (size > 1024 * 1024) {
        this.buffer = this.buffer.subarray(1)
        continue
      }
      if (this.buffer.length < 8 + size) return
      const body = this.buffer.subarray(8, 8 + size)
      this.buffer = this.buffer.subarray(8 + size)
      this.handlePacket(body)
    }
  }

  private handlePacket(body: Buffer): void {
    let message: IncomingMessage
    try {
      const data = this.aesKey ? aesDecrypt(body, this.aesKey, 16) : body
      message = JSON.parse(data.toString('utf8')) as IncomingMessage
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    this.pingCount = 0
    if (this.pendingLogin) {
      const resolve = this.pendingLogin
      this.pendingLogin = null
      resolve(message)
      return
    }
    if (message.service === 'test') return
    const payload = message.payload
    if (!payload) return
    const asc = Number(payload.ascNumber)
    if (Number.isFinite(asc) && asc > 0) this.ascNumber = asc
    if (payload.attr) {
      this.applyAttr(payload.attr)
      this.onUpdate()
    }
  }

  private applyAttr(attr: Record<string, unknown>): void {
    const num = (value: unknown): number | undefined => {
      if (value === null || value === undefined || value === '') return undefined
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : undefined
    }
    const onOff = num(attr.OnOff)
    if (onOff !== undefined) this.state.on = onOff !== 0
    const dimming = num(attr.Dimming)
    if (dimming !== undefined) {
      this.state.brightness = clamp(Math.round(dimming), 0, 100)
    }
    const rgbw = num(attr.RGBW)
    const hasColorValue = rgbw !== undefined && rgbw !== 0
    if (rgbw !== undefined) {
      const decoded = decodeRgbw(rgbw)
      if (decoded.some((v) => v !== 0)) {
        this.state.rgbw = decoded
      } else if (this.state.colorMode === 'color') {
        // The protocol treats RGBW 0 as plain red in color mode.
        this.state.rgbw = [255, 0, 0, 0]
      }
    }
    const cct = num(attr.CCT)
    if (cct !== undefined) this.state.cct = Math.round(cct)
    // Only switch the shown mode when the light reports one clear kind of
    // color. RGBW 0 also shows up in white mode and must not flip the panel.
    if (hasColorValue && cct === undefined) this.state.colorMode = 'color'
    else if (cct !== undefined && !hasColorValue) this.state.colorMode = 'white'
  }

  private setDevAttr(attr: Record<string, unknown>): boolean {
    if (!this.connected) return false
    if (!this.state.on && attr.OnOff === undefined) {
      this.state.on = true
      attr.OnOff = 1
    }
    if (!this.sendAction(attr, 'setDevAttrReq')) return false
    return true
  }

  turnOn(): boolean {
    if (!this.setDevAttr({ OnOff: 1 })) return false
    this.state.on = true
    this.onUpdate()
    return true
  }

  turnOff(): boolean {
    if (!this.setDevAttr({ OnOff: 0 })) return false
    this.state.on = false
    this.onUpdate()
    return true
  }

  setBrightness(percent: number): boolean {
    const value = clamp(Math.round(percent), 0, 100)
    if (!this.setDevAttr({ Dimming: value })) return false
    this.state.brightness = value
    this.onUpdate()
    return true
  }

  setCct(kelvin: number): boolean {
    const value = clamp(
      Math.round(kelvin),
      this.capabilities.cctMin,
      this.capabilities.cctMax,
    )
    if (!this.setDevAttr({ CCT: value })) return false
    this.state.cct = value
    this.state.colorMode = 'white'
    this.onUpdate()
    return true
  }

  setRgbw(rgbw: [number, number, number, number]): boolean {
    const channels = rgbw.map((v) => clamp(Math.round(v), 0, 255)) as [
      number,
      number,
      number,
      number,
    ]
    if (!this.setDevAttr({ RGBW: encodeRgbw(channels) })) return false
    this.state.rgbw = channels
    this.state.colorMode = 'color'
    this.onUpdate()
    return true
  }

  setMode(mode: ColorMode): boolean {
    if (!this.connected) return false
    this.state.colorMode = mode
    this.onUpdate()
    return true
  }

  // One command that sets power, brightness and color together, so the light
  // goes straight to the scene look, even when it was off.
  applyScene(scene: SceneSpec): boolean {
    if (!this.connected) return false
    const brightness = clamp(Math.round(scene.brightness), 1, 100)
    const attr: Record<string, unknown> = { OnOff: 1, Dimming: brightness }
    const useColor =
      scene.colorMode === 'color' &&
      this.capabilities.rgbw &&
      Array.isArray(scene.rgbw)
    if (useColor && scene.rgbw) {
      const channels = scene.rgbw.map((v) =>
        clamp(Math.round(v), 0, 255),
      ) as [number, number, number, number]
      attr.RGBW = encodeRgbw(channels)
      if (!this.setDevAttr(attr)) return false
      this.state.rgbw = channels
      this.state.colorMode = 'color'
    } else {
      if (this.capabilities.cct) {
        const kelvin = clamp(
          Math.round(scene.cct ?? 4000),
          this.capabilities.cctMin,
          this.capabilities.cctMax,
        )
        attr.CCT = kelvin
        this.state.cct = kelvin
      }
      if (!this.setDevAttr(attr)) return false
      if (this.capabilities.cct) this.state.colorMode = 'white'
    }
    this.state.on = true
    this.state.brightness = brightness
    this.onUpdate()
    return true
  }
}
