import { APP_ID, rsaEncryptPassword } from './crypto'

export class AuthError extends Error {}

export class CloudError extends Error {}

export interface LoginInfo {
  id: string
  accessToken: string
  refreshToken: string
  [key: string]: unknown
}

export interface CloudDevice {
  id: string
  name?: string
  mac?: string
  type?: string
  modelId?: string
  productId?: string
  simpleVersion?: string | null
  aesKey?: (string | null)[]
  password?: string
  properties?: { ipAddress?: string; [key: string]: unknown }
  product?: {
    id?: string
    serviceModules?: Array<{
      identity?: string
      properties?: Array<{ minValue?: string | number; maxValue?: string | number }>
    }>
    [key: string]: unknown
  }
  [key: string]: unknown
}

const TIMEOUT_MS = 15000
const TOKEN_EXPIRED = 21026
const LOGIN_INVALID = [21025, 21027, 21041, 560080]

function toList(data: unknown): unknown[] {
  if (Array.isArray(data)) return data
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    for (const key of ['data', 'result', 'list', 'records', 'items']) {
      if (Array.isArray(record[key])) return record[key] as unknown[]
    }
  }
  return []
}

function errorCode(data: unknown): number {
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const code = Number((data as Record<string, unknown>).code)
    if (Number.isFinite(code) && code !== 0) return code
  }
  return NaN
}

function networkError(): CloudError {
  return new CloudError(
    'Could not reach the AiDot cloud. Check your internet connection.',
  )
}

export class CloudClient {
  readonly region: string
  readonly countryName: string
  loginInfo: LoginInfo | null = null
  onTokenRefresh?: (info: LoginInfo) => void

  constructor(region: string, countryName: string) {
    this.region = region
    this.countryName = countryName
  }

  setLoginInfo(info: LoginInfo): void {
    this.loginInfo = info
  }

  get baseUrl(): string {
    return `https://prod-${this.region}-api.arnoo.com/v35`
  }

  private async parse(response: Response): Promise<unknown> {
    const text = await response.text()
    try {
      return JSON.parse(text)
    } catch {
      throw new CloudError(
        `The AiDot server sent an unexpected reply (HTTP ${response.status}).`,
      )
    }
  }

  async login(
    username: string,
    password: string,
    terminalId: string,
  ): Promise<LoginInfo> {
    let response: Response
    try {
      response = await fetch(
        `${this.baseUrl}/users/loginWithFreeVerification`,
        {
          method: 'POST',
          headers: {
            Appid: APP_ID,
            Terminal: 'app',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            countryKey: `region:${this.countryName.trim()}`,
            username,
            password: rsaEncryptPassword(password),
            terminalId,
            webVersion: '0.5.0',
            area: 'Asia/Shanghai',
            UTC: 'UTC+8',
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      )
    } catch {
      throw networkError()
    }
    const data = await this.parse(response)
    const record =
      data && typeof data === 'object'
        ? (data as Record<string, unknown>)
        : {}
    if (!response.ok || typeof record.accessToken !== 'string') {
      const code = Number(record.code)
      if (LOGIN_INVALID.includes(code) || response.status === 401) {
        throw new AuthError('Email or password is incorrect.')
      }
      if (response.status === 400) {
        throw new AuthError('Email or password is incorrect.')
      }
      throw new CloudError(`Aidot login failed (HTTP ${response.status}).`)
    }
    this.loginInfo = record as LoginInfo
    return this.loginInfo
  }

  async refreshToken(): Promise<void> {
    const info = this.loginInfo
    if (!info?.refreshToken) {
      throw new AuthError('Your session has expired. Please sign in again.')
    }
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}/users/refreshToken`, {
        method: 'POST',
        headers: {
          Appid: APP_ID,
          Terminal: 'app',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ refreshToken: info.refreshToken }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw networkError()
    }
    const data = await this.parse(response)
    const record =
      data && typeof data === 'object'
        ? (data as Record<string, unknown>)
        : {}
    if (!response.ok || typeof record.accessToken !== 'string') {
      const code = Number(record.code)
      if (!response.ok || LOGIN_INVALID.includes(code)) {
        throw new AuthError('Your session has expired. Please sign in again.')
      }
      throw new CloudError('Could not refresh the AiDot login.')
    }
    info.accessToken = record.accessToken
    if (typeof record.refreshToken === 'string') {
      info.refreshToken = record.refreshToken
    }
    this.onTokenRefresh?.(info)
  }

  private async get(path: string, retry = true): Promise<unknown> {
    const info = this.loginInfo
    if (!info?.accessToken) throw new AuthError('Not signed in.')
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        headers: {
          Terminal: 'app',
          Token: info.accessToken,
          Appid: APP_ID,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
    } catch {
      throw networkError()
    }
    const data = await this.parse(response)
    const code = errorCode(data)
    if (code === TOKEN_EXPIRED && retry) {
      await this.refreshToken()
      return this.get(path, false)
    }
    if (LOGIN_INVALID.includes(code) || response.status === 401) {
      throw new AuthError('Your session has expired. Please sign in again.')
    }
    if (!response.ok) {
      throw new CloudError(`Aidot cloud request failed (HTTP ${response.status}).`)
    }
    return data
  }

  async listLights(): Promise<CloudDevice[]> {
    const houses = toList(await this.get('/houses')) as Array<
      Record<string, unknown>
    >
    const devices: CloudDevice[] = []
    for (const house of houses) {
      if (!house || typeof house !== 'object' || house.isOwner === false) continue
      if (typeof house.id !== 'string' || !house.id) continue
      const list = toList(
        await this.get(`/devices?houseId=${encodeURIComponent(house.id)}`),
      ) as CloudDevice[]
      for (const device of list) {
        if (device && typeof device === 'object') devices.push(device)
      }
    }
    if (devices.length === 0) return []

    const productIds = [
      ...new Set(
        devices
          .map((device) => device.productId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ]
    if (productIds.length > 0) {
      try {
        const products = toList(
          await this.get(
            `/products/${productIds.map(encodeURIComponent).join(',')}`,
          ),
        ) as Array<Record<string, unknown>>
        for (const device of devices) {
          device.product = products.find((product) => product?.id === device.productId)
        }
      } catch (error) {
        if (error instanceof AuthError) throw error
        // Without product data we still show the lights with basic controls.
      }
    }

    return devices.filter((device) => {
      if (typeof device.id !== 'string' || !device.id) return false
      const hasKey = Array.isArray(device.aesKey) && device.aesKey.some(Boolean)
      return device.type === 'light' || (!device.type && hasKey)
    })
  }
}
