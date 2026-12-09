/**
 * Test fixture — a two-panel poster: the LEFT half is flat #111111, the
 * RIGHT half flat #eeeeee. For the "Show only on color" browser probe:
 * keying #111111 must confine the visualizer to the left panel.
 * Writes public/viz-key-bg.png (160x90, ~16:9 to cover the 675x380 canvas).
 * Run: bun scripts/make-viz-key-bg.ts
 */
import { deflateSync } from 'node:zlib'

const W = 160
const H = 90
const raw = Buffer.alloc(H * (1 + W * 3))
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3)
  raw[row] = 0 // filter: none
  for (let x = 0; x < W; x++) {
    const o = row + 1 + x * 3
    const dark = x < W / 2
    raw[o] = dark ? 0x11 : 0xee
    raw[o + 1] = dark ? 0x11 : 0xee
    raw[o + 2] = dark ? 0x11 : 0xee
  }
}

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type: string, data: Buffer): Buffer => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0)
ihdr.writeUInt32BE(H, 4)
ihdr[8] = 8 // bit depth
ihdr[9] = 2 // color type: truecolor RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
])
await Bun.write('public/viz-key-bg.png', png)
console.log('public/viz-key-bg.png written', png.length, 'bytes')
