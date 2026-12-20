import {
  createCipheriv,
  createDecipheriv,
  createHash,
  constants,
  publicEncrypt,
} from 'node:crypto'

// Application id used by the official AiDot library (python-AiDot).
export const APP_ID = '1383974540041977857'

const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCtQAnPCi8ksPnS1Du6z96PsKfN
p2Gp/f/bHwlrAdplbX3p7/TnGpnbJGkLq8uRxf6cw+vOthTsZjkPCF7CatRvRnTj
c9fcy7yE0oXa5TloYyXD6GkxgftBbN/movkJJGQCc7gFavuYoAdTRBOyQoXBtm0m
kXMSjXOldI/290b9BQIDAQAB
-----END PUBLIC KEY-----`

export function rsaEncryptPassword(password: string): string {
  return publicEncrypt(
    { key: PUBLIC_KEY_PEM, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(password, 'utf8'),
  ).toString('base64')
}

// The device protocol uses AES in ECB mode with PKCS#7 padding. Keys are
// zero padded (or cut) to the key size, the same way the AiDot library does.
function fitKey(key: Buffer, size: number): Buffer {
  const out = Buffer.alloc(size)
  key.copy(out, 0, 0, Math.min(key.length, size))
  return out
}

export function aesEncrypt(data: Buffer, key: Buffer, keySize = 16): Buffer {
  const cipher = createCipheriv(
    `aes-${keySize * 8}-ecb`,
    fitKey(key, keySize),
    null,
  )
  cipher.setAutoPadding(true)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

export function aesDecrypt(data: Buffer, key: Buffer, keySize = 16): Buffer {
  const decipher = createDecipheriv(
    `aes-${keySize * 8}-ecb`,
    fitKey(key, keySize),
    null,
  )
  decipher.setAutoPadding(true)
  return Buffer.concat([decipher.update(data), decipher.final()])
}

export function md5(text: string): string {
  return createHash('md5').update(text).digest('hex')
}
