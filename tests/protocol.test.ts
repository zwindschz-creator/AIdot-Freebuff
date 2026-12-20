import { expect, test } from 'bun:test'
import net from 'node:net'
import { aesDecrypt, aesEncrypt } from '../electron/aidot/crypto'
import {
  DeviceConnection,
  decodeRgbw,
  encodeRgbw,
  parseCapabilities,
} from '../electron/aidot/device'
import type { CloudDevice } from '../electron/aidot/cloud'
import { normalizeSceneInput } from '../src/scenes'
import type { SceneSpec } from '../src/shared'

const KEY = Buffer.from('0123456789abcdef', 'utf8')
const MAGIC = 0x1eed

function packet(msgtype: number, message: unknown): Buffer {
  const raw = Buffer.from(JSON.stringify(message), 'utf8')
  const body = aesEncrypt(raw, KEY, 16)
  const header = Buffer.alloc(8)
  header.writeUInt16BE(MAGIC, 0)
  header.writeInt16BE(msgtype, 2)
  header.writeUInt32BE(body.length, 4)
  return Buffer.concat([header, body])
}

// A fake AiDot light on localhost that speaks the same encrypted protocol.
async function startFakeLight(initial: Record<string, number>) {
  const received: Array<Record<string, any>> = []
  const state: Record<string, number> = { ...initial }
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer | string) => {
      const data = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      buffer = Buffer.concat([buffer, data])
      while (buffer.length >= 8) {
        const size = buffer.readUInt32BE(4)
        if (buffer.length < 8 + size) return
        const body = buffer.subarray(8, 8 + size)
        buffer = buffer.subarray(8 + size)
        const message = JSON.parse(
          aesDecrypt(body, KEY, 16).toString('utf8'),
        ) as Record<string, any>
        received.push(message)
        if (message.method === 'loginReq') {
          socket.write(
            packet(1, {
              service: 'device',
              method: 'loginReq',
              ack: { code: 200 },
              payload: { ascNumber: 7 },
            }),
          )
        } else if (message.method === 'getDevAttrReq') {
          socket.write(
            packet(1, {
              service: 'device',
              method: 'getDevAttrReq',
              ack: { code: 200 },
              payload: { ascNumber: 8, attr: { ...state } },
            }),
          )
        } else if (message.method === 'setDevAttrReq') {
          Object.assign(state, message.payload.attr)
          socket.write(
            packet(1, {
              service: 'device',
              method: 'setDevAttrReq',
              ack: { code: 200 },
              payload: { ascNumber: 9, attr: { ...state } },
            }),
          )
        }
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  return {
    port,
    received,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function makeDevice(): CloudDevice {
  return {
    id: 'light-1',
    name: 'Desk lamp',
    modelId: 'aidot.light.rgbw',
    simpleVersion: '1',
    password: 'devpass',
    aesKey: ['0123456789abcdef'],
    properties: { ipAddress: '127.0.0.1' },
    product: { serviceModules: [{ identity: 'control.light.rgbw' }] },
  }
}

async function connectFake(
  fake: Awaited<ReturnType<typeof startFakeLight>>,
  options: { colorMode?: 'white' | 'color' } = {},
) {
  const connection = new DeviceConnection(
    makeDevice(),
    'user-1',
    () => {},
    { port: fake.port, reconnectMs: 60000, colorMode: options.colorMode },
  )
  connection.start()
  for (let i = 0; i < 100 && !connection.getInfo().state.online; i++) {
    await Bun.sleep(20)
  }
  await Bun.sleep(60)
  return connection
}

test('rgbw packing matches the AiDot integer format', () => {
  expect(encodeRgbw([255, 0, 0, 0])).toBe(-16777216)
  expect(decodeRgbw(encodeRgbw([10, 20, 30, 40]))).toEqual([10, 20, 30, 40])
  expect(decodeRgbw(0)).toEqual([0, 0, 0, 0])
})

test('capabilities come from product service modules', () => {
  const rgbw = {
    id: 'd1',
    product: { serviceModules: [{ identity: 'control.light.rgbw' }] },
  } as CloudDevice
  expect(parseCapabilities(rgbw)).toEqual({
    brightness: true,
    cct: true,
    rgbw: true,
    cctMin: 2700,
    cctMax: 6500,
  })
  const cctOnly = {
    id: 'd2',
    product: {
      serviceModules: [
        {
          identity: 'control.light.cct',
          properties: [{ minValue: '2000', maxValue: '5000' }],
        },
      ],
    },
  } as CloudDevice
  expect(parseCapabilities(cctOnly)).toEqual({
    brightness: true,
    cct: true,
    rgbw: false,
    cctMin: 2000,
    cctMax: 5000,
  })
})

test('device connection logs in, reads status and sends commands', async () => {
  const fake = await startFakeLight({ OnOff: 0, Dimming: 30, RGBW: 0, CCT: 3000 })
  let updates = 0
  const connection = new DeviceConnection(
    makeDevice(),
    'user-1',
    () => {
      updates += 1
    },
    { port: fake.port, reconnectMs: 60000 },
  )
  connection.start()
  for (let i = 0; i < 100 && !connection.getInfo().state.online; i++) {
    await Bun.sleep(20)
  }
  expect(connection.getInfo().state.online).toBe(true)
  await Bun.sleep(60)
  // RGBW 0 in a white-mode status must not flip the light to color mode.
  expect(connection.getInfo().state).toMatchObject({
    on: false,
    brightness: 30,
    cct: 3000,
    colorMode: 'white',
  })

  const login = fake.received.find((message) => message.method === 'loginReq')!
  expect(login.payload.userId).toBe('user-1')
  expect(login.payload.password).toBe('devpass')
  expect(login.payload.ascNumber).toBe(1)

  // Wait for each device reply before the next command, like a person using
  // the app one control at a time.
  expect(connection.turnOn()).toBe(true)
  await Bun.sleep(30)
  expect(connection.setBrightness(80)).toBe(true)
  await Bun.sleep(30)
  expect(connection.setCct(4500)).toBe(true)
  await Bun.sleep(30)
  expect(connection.setRgbw([10, 20, 30, 0])).toBe(true)
  await Bun.sleep(60)

  const sets = fake.received.filter(
    (message) => message.method === 'setDevAttrReq',
  )
  expect(sets.map((message) => message.payload.attr)).toEqual([
    { OnOff: 1 },
    { Dimming: 80 },
    { CCT: 4500 },
    { RGBW: encodeRgbw([10, 20, 30, 0]) },
  ])
  expect(sets[0].payload.ascNumber).toBe(8)
  expect(sets[0].seq).toBe('ha9300003')
  expect(connection.getInfo().state).toMatchObject({
    on: true,
    brightness: 80,
    cct: 4500,
    colorMode: 'color',
  })
  expect(connection.getInfo().state.rgbw).toEqual([10, 20, 30, 0])
  expect(updates).toBeGreaterThan(0)

  connection.close()
  await fake.close()
})

test('a white scene brings an off light on with one combined command', async () => {
  const fake = await startFakeLight({ OnOff: 0, Dimming: 50, RGBW: 0, CCT: 3000 })
  const connection = await connectFake(fake)
  const warmWhite: SceneSpec = {
    id: 'builtin:warm-white',
    name: 'Warm White',
    builtin: true,
    colorMode: 'white',
    cct: 2700,
    brightness: 80,
  }
  expect(connection.applyScene(warmWhite)).toBe(true)
  await Bun.sleep(60)
  const sets = fake.received.filter(
    (message) => message.method === 'setDevAttrReq',
  )
  expect(sets.map((message) => message.payload.attr)).toEqual([
    { OnOff: 1, Dimming: 80, CCT: 2700 },
  ])
  expect(connection.getInfo().state).toMatchObject({
    online: true,
    on: true,
    brightness: 80,
    cct: 2700,
    colorMode: 'white',
  })
  connection.close()
  await fake.close()
})

test('a color scene sets color and brightness and stays in color mode', async () => {
  const fake = await startFakeLight({ OnOff: 0, Dimming: 50, RGBW: 0, CCT: 3000 })
  const connection = await connectFake(fake)
  const party: SceneSpec = {
    id: 'builtin:party',
    name: 'Party',
    builtin: true,
    colorMode: 'color',
    rgbw: [255, 64, 170, 0],
    brightness: 100,
  }
  expect(connection.applyScene(party)).toBe(true)
  await Bun.sleep(60)
  const sets = fake.received.filter(
    (message) => message.method === 'setDevAttrReq',
  )
  expect(sets.map((message) => message.payload.attr)).toEqual([
    { OnOff: 1, Dimming: 100, RGBW: encodeRgbw([255, 64, 170, 0]) },
  ])
  expect(connection.getInfo().state).toMatchObject({
    online: true,
    on: true,
    brightness: 100,
    colorMode: 'color',
  })
  expect(connection.getInfo().state.rgbw).toEqual([255, 64, 170, 0])
  connection.close()
  await fake.close()
})

test('custom scene input is checked and clamped', () => {
  expect(
    normalizeSceneInput({
      name: '  Sunset  ',
      colorMode: 'color',
      brightness: 140,
      rgbw: [300, 100, -5, 0],
    }),
  ).toEqual({
    name: 'Sunset',
    colorMode: 'color',
    brightness: 100,
    rgbw: [255, 100, 0, 0],
  })
  expect(
    normalizeSceneInput({
      name: 'Soft',
      colorMode: 'white',
      brightness: 0,
      cct: 9000,
    }),
  ).toEqual({ name: 'Soft', colorMode: 'white', brightness: 1, cct: 6500 })
  expect(normalizeSceneInput({ name: '   ', colorMode: 'white' })).toBe(
    'Enter a name for the scene.',
  )
  expect(normalizeSceneInput({ name: 'Bad', colorMode: 'color', rgbw: [1, 2] })).toBe(
    'Choose a color for the scene.',
  )
})
