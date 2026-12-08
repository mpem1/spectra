/** TEMP probe — per-pass cost of the posterize filter at the live preview
 * size (838×471) with the real module. */
import { drawPosterizeFilter } from '../src/lib/visualizer/posterize-filter'
import type { PosterizeFilterConfig } from '../src/lib/visualizer/types'

const W = 838
const H = 471

interface MockCanvas {
  width: number
  height: number
  getContext(_kind: string, _opts?: unknown): unknown
  buffer: Uint8ClampedArray
}

function makeCanvas(w: number, h: number): MockCanvas {
  const canvas: MockCanvas = {
    width: w,
    height: h,
    buffer: new Uint8ClampedArray(w * h * 4),
    getContext() {
      const self = canvas
      return {
        canvas: self,
        drawImage(src: MockCanvas) {
          self.buffer.set(src.buffer)
        },
        getImageData(x: number, y: number, w2: number, h2: number) {
          void x
          void y
          return { data: self.buffer.slice(), width: w2, height: h2 }
        },
        putImageData(img: { data: Uint8ClampedArray }) {
          self.buffer.set(img.data)
        },
        setTransform() {},
      }
    },
  }
  let curW = w
  let curH = h
  Object.defineProperty(canvas, 'width', {
    get: () => curW,
    set: (v: number) => {
      curW = v
      canvas.buffer = new Uint8ClampedArray(curW * curH * 4)
    },
  })
  Object.defineProperty(canvas, 'height', {
    get: () => curH,
    set: (v: number) => {
      curH = v
      canvas.buffer = new Uint8ClampedArray(curW * curH * 4)
    },
  })
  return canvas
}

;(globalThis as unknown as { document: unknown }).document = {
  createElement(tag: string) {
    if (tag !== 'canvas') throw new Error('shim: only canvas')
    return makeCanvas(1, 1)
  },
}

// A visualizer-class frame (dark + bright bars + noise)
const frame = new Uint8ClampedArray(W * H * 4)
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4
    let r = 18
    let g = 14
    let b = 22
    const bar = Math.floor(x / 30)
    const hgt = 60 + ((bar * 53) % 240)
    if (H - 1 - y < hgt) {
      const t = (H - 1 - y) / hgt
      r = 90 + 165 * t
      g = 20 + 120 * t
      b = 60 + 90 * t
    }
    if (((x * 13 + y * 7) % 97) < 3) {
      r += 40
      g += 40
      b += 40
    }
    frame[p] = r
    frame[p + 1] = g
    frame[p + 2] = b
    frame[p + 3] = 255
  }
}

const canvas = makeCanvas(W, H)
const ctx = canvas.getContext('2d') as never

function run(cfg: PosterizeFilterConfig): void {
  canvas.buffer.set(frame)
  drawPosterizeFilter({ ctx, width: W, height: H } as never, cfg, false)
}

// warm-up (scratch allocation + JIT) — run every config plenty of times
const cfgA = { enabled: true, look: 'classic-comic', strength: 86, texture: 0 } as const
const cfgB = { enabled: true, look: 'pop-art', strength: 86, texture: 100 } as const
const cfgC = { enabled: true, look: 'classic-comic', strength: 86, texture: 100 } as const
for (let i = 0; i < 12; i++) {
  run(cfgA)
  run(cfgB)
  run(cfgC)
}

// interleaved measurement rounds — each config's median over 5 rounds
const N = 5
const samplesA: number[] = []
const samplesB: number[] = []
const samplesC: number[] = []
for (let round = 0; round < 7; round++) {
  for (const [cfg, samples] of [
    [cfgA, samplesA],
    [cfgB, samplesB],
    [cfgC, samplesC],
  ] as const) {
    const t = performance.now()
    for (let i = 0; i < N; i++) run(cfg)
    samples.push((performance.now() - t) / N)
  }
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!
const comicOnly = median(samplesA)
const full = median(samplesB)
const classicFull = median(samplesC)

console.log(`comic only (texture 0): ${comicOnly.toFixed(1)} ms/frame`)
console.log(`full pop-art CMYK dots + texture: ${full.toFixed(1)} ms/frame`)
console.log(`full classic shadow dots + texture: ${classicFull.toFixed(1)} ms/frame`)
console.log(`samples A/B/C: ${samplesA.map((x) => x.toFixed(0)).join('/')} | ${samplesB.map((x) => x.toFixed(0)).join('/')} | ${samplesC.map((x) => x.toFixed(0)).join('/')}`)
