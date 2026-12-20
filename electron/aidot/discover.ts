import dgram from 'node:dgram'
import { aesDecrypt, aesEncrypt } from './crypto'

// Local network discovery. Lights answer a broadcast on UDP port 6666 with
// their id, so the app can find a light whose address changed.
const DISCOVER_KEY = Buffer.from('T54uednca587', 'utf8')
const DISCOVER_PORT = 6666
const FAST_MS = 6000
const SLOW_MS = 120000

export class Discovery {
  private socket: dgram.Socket | null = null
  private timer: NodeJS.Timeout | null = null
  private count = 0
  private stopped = false

  constructor(
    private readonly userId: string,
    private readonly onDevice: (deviceId: string, ip: string) => void,
  ) {}

  start(): void {
    if (this.socket) return
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    this.socket = socket
    socket.on('error', () => {
      // No network for broadcast. Direct connections still work.
    })
    socket.on('message', (message, rinfo) => {
      try {
        const data = JSON.parse(
          aesDecrypt(message, DISCOVER_KEY, 32).toString('utf8'),
        ) as { payload?: { devId?: unknown } }
        const deviceId = data?.payload?.devId
        if (typeof deviceId === 'string' && deviceId) {
          this.onDevice(deviceId, rinfo.address)
        }
      } catch {
        // Not a discovery reply.
      }
    })
    socket.bind(() => {
      try {
        socket.setBroadcast(true)
      } catch {
        // ignore
      }
      this.broadcast()
    })
  }

  private broadcast(): void {
    if (this.stopped || !this.socket) return
    const now = Date.now()
    const request = {
      protocolVer: '2.0.0',
      service: 'device',
      method: 'devDiscoveryReq',
      seq: String(now + 1).slice(-9),
      srcAddr: `0.${this.userId}`,
      tst: now,
      payload: {
        extends: {},
        localCtrFlag: 1,
        timestamp: String(now),
      },
    }
    try {
      const data = aesEncrypt(
        Buffer.from(JSON.stringify(request), 'utf8'),
        DISCOVER_KEY,
        32,
      )
      this.socket.send(
        data,
        0,
        data.length,
        DISCOVER_PORT,
        '255.255.255.255',
        () => {},
      )
    } catch {
      // ignore
    }
    const interval = this.count < 5 ? FAST_MS : SLOW_MS
    this.count += 1
    this.timer = setTimeout(() => this.broadcast(), interval)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    const socket = this.socket
    this.socket = null
    try {
      socket?.close()
    } catch {
      // ignore
    }
  }
}
