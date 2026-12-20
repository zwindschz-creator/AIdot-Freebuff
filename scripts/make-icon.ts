// Builds build/icon.ico and build/icon.png from build/icon-source.jpg.
import sharp from 'sharp'

const source = 'build/icon-source.jpg'
const sizes = [16, 24, 32, 48, 64, 128, 256]

// Round the outer corners so the tile looks clean on any taskbar color.
const mask = Buffer.from(
  `<svg width="1024" height="1024"><rect x="0" y="0" width="1024" height="1024" rx="220" ry="220" fill="#fff"/></svg>`,
)

const rounded = await sharp(source)
  .resize(1024, 1024)
  .composite([{ input: mask, blend: 'dest-in' }])
  .png()
  .toBuffer()

const pngs: Buffer[] = []
for (const size of sizes) {
  pngs.push(
    await sharp(rounded).resize(size, size, { kernel: 'lanczos3' }).png().toBuffer(),
  )
}

// ICO container with PNG images (supported on Windows Vista and later).
const count = sizes.length
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(count, 4)
const directory = Buffer.alloc(16 * count)
let offset = 6 + 16 * count
sizes.forEach((size, index) => {
  const data = pngs[index]
  const entry = 16 * index
  directory.writeUInt8(size >= 256 ? 0 : size, entry)
  directory.writeUInt8(size >= 256 ? 0 : size, entry + 1)
  directory.writeUInt8(0, entry + 2)
  directory.writeUInt8(0, entry + 3)
  directory.writeUInt16LE(1, entry + 4)
  directory.writeUInt16LE(32, entry + 6)
  directory.writeUInt32LE(data.length, entry + 8)
  directory.writeUInt32LE(offset, entry + 12)
  offset += data.length
})
await Bun.write(
  'build/icon.ico',
  Buffer.concat([header, directory, ...pngs]),
)

await sharp(rounded).resize(512, 512).png().toFile('build/icon.png')
console.log(`Wrote build/icon.ico (${count} sizes) and build/icon.png`)
