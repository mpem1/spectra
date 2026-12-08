/**
 * TEMP harness — Sketch (Vayce Sketch Effect port) fidelity + determinism.
 * Bun DOM shim drives the REAL drawSketchFilter; the reference side is
 * Vayce's own algorithm transcribed 1:1 from their published bundle
 * (algorithm.Bv4wPOjc.js, fetched from /_astro/ off the tool page).
 * Unlike the comic port, the sketch pipeline has no canvas-primitive
 * dependency, so both sides run the FULL pipeline (hatching included).
 */
import { drawSketchFilter } from '../src/lib/visualizer/sketch-filter'
import type { SketchFilterConfig } from '../src/lib/visualizer/types'

/* ------------------------------- DOM shim -------------------------------- */

interface MockCtx {
  canvas: MockCanvas
  drawImage(src: MockCanvas, dx: number, dy: number): void
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray; width: number; height: number }
  putImageData(img: { data: Uint8ClampedArray }, x: number, y: number): void
  setTransform(..._a: unknown[]): void
}

interface MockCanvas {
  width: number
  height: number
  getContext(_kind: string, _opts?: unknown): MockCtx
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
        drawImage(src, _dx, _dy) {
          if (src.width === self.width && src.height === self.height) {
            self.buffer.set(src.buffer)
          } else {
            throw new Error('shim drawImage: size mismatch — scale not needed for this harness')
          }
        },
        getImageData(x, y, w2, h2) {
          if (x !== 0 || y !== 0 || w2 !== self.width || h2 !== self.height) {
            throw new Error('shim getImageData: full-frame only')
          }
          return { data: self.buffer.slice(), width: w2, height: h2 }
        },
        putImageData(img) {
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

/* --------------------- the site's algorithm, transcribed ------------------- */

function refSketch(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  opts: {
    shading?: number
    contours?: number
    softness?: number
    texture?: number
    brightness?: number
    contrast?: number
    paperColor?: string
    paperMix?: number
    seed?: number
  },
): void {
  const clamp2 = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
  const lerp2 = (a: number, b: number, k: number) => a + (b - a) * k
  const hexToRgb = (e: string) => {
    const t = (e || '').replace('#', '')
    return t.length === 6
      ? { r: parseInt(t.slice(0, 2), 16), g: parseInt(t.slice(2, 4), 16), b: parseInt(t.slice(4, 6), 16) }
      : { r: 255, g: 255, b: 255 }
  }
  const prng = (seed: number) => {
    let t = seed >>> 0
    return () => {
      t += 1831565813
      let e = t
      e = Math.imul(e ^ (e >>> 15), e | 1)
      e ^= e + Math.imul(e ^ (e >>> 7), e | 61)
      return ((e ^ (e >>> 14)) >>> 0) / 4294967296
    }
  }
  const boxBlur = (src: Uint8Array, w2: number, h2: number, radius: number): Uint8Array => {
    const a = Math.max(0, radius | 0)
    if (a <= 0) return new Uint8Array(src)
    const win = 2 * a + 1
    const tmp = new Uint8Array(w2 * h2)
    const out = new Uint8Array(w2 * h2)
    for (let y = 0; y < h2; y++) {
      const row = y * w2
      let sum = 0
      for (let i = -a; i <= a; i++) sum += src[row + clamp2(i, 0, w2 - 1)]!
      for (let x = 0; x < w2; x++) {
        tmp[row + x] = (sum / win) | 0
        sum += src[row + clamp2(x + a + 1, 0, w2 - 1)]! - src[row + clamp2(x - a, 0, w2 - 1)]!
      }
    }
    for (let x = 0; x < w2; x++) {
      let sum = 0
      for (let i = -a; i <= a; i++) sum += tmp[clamp2(i, 0, h2 - 1) * w2 + x]!
      for (let y2 = 0; y2 < h2; y2++) {
        out[y2 * w2 + x] = (sum / win) | 0
        sum += tmp[clamp2(y2 + a + 1, 0, h2 - 1) * w2 + x]! - tmp[clamp2(y2 - a, 0, h2 - 1) * w2 + x]!
      }
    }
    return out
  }
  const lineIntegral = (src: Uint8Array, w2: number, h2: number, angleDeg: number, radius: number): Uint8Array => {
    const rad = (angleDeg * Math.PI) / 180
    const cs = Math.cos(rad)
    const sn = Math.sin(rad)
    const out = new Uint8Array(w2 * h2)
    for (let y = 0; y < h2; y++) {
      for (let x = 0; x < w2; x++) {
        let sum = 0
        let count = 0
        for (let l = -radius; l <= radius; l++) {
          const sx = Math.round(x + l * cs)
          const sy = Math.round(y + l * sn)
          if (sx >= 0 && sx < w2 && sy >= 0 && sy < h2) {
            sum += src[sy * w2 + sx]!
            count++
          }
        }
        out[y * w2 + x] = (sum / count) | 0
      }
    }
    return out
  }

  const {
    shading = 60,
    contours = 75,
    softness = 12,
    texture = 40,
    brightness = 5,
    contrast = 15,
    paperColor = '#f4efe6',
    paperMix = 80,
    seed = 1,
  } = opts
  const out = data
  const x = w * h
  const S = new Uint8Array(x)
  const C = new Uint8Array(x)
  for (let i = 0; i < x; i++) {
    const t = i * 4
    C[i] = out[t + 3]!
    S[i] = (0.299 * out[t]! + 0.587 * out[t + 1]! + 0.114 * out[t + 2]!) | 0
  }
  const w2 = new Uint8Array(x)
  for (let i = 0; i < x; i++) w2[i] = 255 - S[i]!
  const T = boxBlur(w2, w, h, Math.max(1, softness))
  const E = new Uint8Array(x)
  for (let i = 0; i < x; i++) {
    const t = S[i]!
    const n = T[i]!
    E[i] = n === 255 ? 255 : Math.min(255, (t << 8) / (255 - n))
  }
  const D = boxBlur(S, w, h, 1)
  const O = boxBlur(S, w, h, 4)
  const k = new Uint8Array(x)
  const A = (contours / 100) * 15
  for (let i = 0; i < x; i++) k[i] = clamp2(255 - Math.max(0, (D[i]! - O[i]!) * A), 0, 255)
  let j: Uint8Array | null = null
  if (texture > 0) {
    const rng = prng(seed)
    const noise = new Uint8Array(x)
    for (let i = 0; i < x; i++) noise[i] = rng() * 255 | 0
    j = lineIntegral(noise, w, h, 45, 8)
  }
  const M = shading / 100
  const N = texture / 100
  const P = new Uint8Array(x)
  for (let i = 0; i < x; i++) {
    let n = lerp2(255, E[i]!, M) * k[i]! / 255
    if (j) {
      const r = (255 - n) / 255
      n = (n * lerp2(255, j[i]!, r * N)) / 255
    }
    P[i] = n
  }
  const F = clamp2(brightness, -50, 50) * 2.55
  const I = clamp2(contrast, -50, 50) * 2
  const L = (259 * (I + 255)) / (255 * (259 - I))
  for (let i = 0; i < x; i++) P[i] = clamp2((L * (P[i]! - 128) + 128 + F) | 0, 0, 255)
  const R = clamp2(paperMix, 0, 100) / 100
  const z = hexToRgb(/^#[0-9a-fA-F]{6}$/.test(paperColor) ? paperColor : '#f4efe6')
  for (let i = 0; i < x; i++) {
    const p = i * 4
    const r = P[i]!
    const pr = (z.r * r) / 255
    const pg = (z.g * r) / 255
    const pb = (z.b * r) / 255
    out[p] = lerp2(r, pr, R) | 0
    out[p + 1] = lerp2(r, pg, R) | 0
    out[p + 2] = lerp2(r, pb, R) | 0
    out[p + 3] = C[i]!
  }
}

/* -------------------------------- frames ---------------------------------- */

const W = 331
const H = 189 // odd sizes exercise the clamped blur edges hardest

function frameDarkShapes(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      const inBar = y > 60 && y < 120 && ((x / 29) | 0) % 3 === 0
      const inGlow = (x - W / 2) * (x - W / 2) + (y - H / 2) * (y - H / 2) < 900
      if (inBar) { d[p] = 40; d[p + 1] = 220; d[p + 2] = 130 }
      else if (inGlow) { d[p] = 250; d[p + 1] = 90; d[p + 2] = 60 }
      else { d[p] = 12; d[p + 1] = 14; d[p + 2] = 20 }
      d[p + 3] = 255
    }
  }
  return d
}

function frameGradient(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      d[p] = (x / W) * 255
      d[p + 1] = (y / H) * 255
      d[p + 2] = 128 + 120 * Math.sin((x + y) / 17)
      d[p + 3] = 255
    }
  }
  return d
}

function frameFlatNoise(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(W * H * 4)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      const n = ((x * 31 + y * 17) % 23) - 11
      d[p] = 120 + n
      d[p + 1] = 118 + n
      d[p + 2] = 116 + n
      d[p + 3] = 255
    }
  }
  return d
}

/* ------------------------------ the harness -------------------------------- */

interface Combo {
  name: string
  cfg: Partial<SketchFilterConfig>
}

const combos: Combo[] = [
  { name: 'published defaults', cfg: {} },
  { name: 'shading 0 (contour map only)', cfg: { shading: 0 } },
  { name: 'shading 100', cfg: { shading: 100 } },
  { name: 'contours 0', cfg: { contours: 0 } },
  { name: 'contours 100', cfg: { contours: 100 } },
  { name: 'softness 0 (floor 1)', cfg: { softness: 0 } },
  { name: 'softness 12 (max blur)', cfg: { softness: 12 } },
  { name: 'texture 0 (no hatch)', cfg: { texture: 0 } },
  { name: 'texture 100', cfg: { texture: 100 } },
  { name: 'tone extremes b-50/c-50', cfg: { brightness: -50, contrast: -50 } },
  { name: 'tone extremes b+50/c+50', cfg: { brightness: 50, contrast: 50 } },
  { name: 'cool blueprint paper', cfg: { paperColor: '#1e3a5f', paperMix: 70 } },
  { name: 'paper mix 0', cfg: { paperMix: 0 } },
  { name: 'paper mix 100', cfg: { paperMix: 100 } },
]

const frames: [string, Uint8ClampedArray][] = [
  ['dark shapes', frameDarkShapes()],
  ['gradient', frameGradient()],
  ['flat noise', frameFlatNoise()],
]

function runPort(frame: Uint8ClampedArray, combo: Combo): Uint8ClampedArray {
  const canvas = makeCanvas(W, H)
  canvas.buffer.set(frame)
  const ctx = canvas.getContext('2d')
  const cfg: SketchFilterConfig = {
    enabled: true,
    shading: 75,
    contours: 85,
    softness: 3,
    texture: 60,
    brightness: 10,
    contrast: 20,
    paperColor: '#f7f3e8',
    paperMix: 30,
    ...combo.cfg,
  }
  drawSketchFilter({ ctx: ctx as unknown as CanvasRenderingContext2D, width: W, height: H } as never, cfg, false)
  return canvas.buffer.slice()
}

function runSite(frame: Uint8ClampedArray, combo: Combo): Uint8ClampedArray {
  const d = frame.slice()
  // the SAME merged config the port side runs — the ref's destructuring
  // defaults are the site's internal code fallbacks, not the published
  // UI defaults the port pins
  const cfg = {
    shading: 75,
    contours: 85,
    softness: 3,
    texture: 60,
    brightness: 10,
    contrast: 20,
    paperColor: '#f7f3e8',
    paperMix: 30,
    ...combo.cfg,
  }
  refSketch(d, W, H, cfg)
  return d
}

let maxDiff = 0
let diffCount = 0
let totalCh = 0
let worst = ''

for (const [fname, frame] of frames) {
  for (const combo of combos) {
    const mine = runPort(frame, combo)
    const site = runSite(frame, combo)
    let localMax = 0
    for (let i = 0; i < mine.length; i++) {
      const dv = Math.abs(mine[i]! - site[i]!)
      totalCh++
      if (dv > 0) diffCount++
      if (dv > localMax) localMax = dv
      if (dv > maxDiff) {
        maxDiff = dv
        worst = `${fname} / ${combo.name} @byte ${i}`
      }
    }
    if (localMax > 0) console.log(`  diff ${fname} / ${combo.name}: max ${localMax}`)
  }
}

console.log(`\nfidelity: ${diffCount}/${totalCh} bytes differ, max byte diff ${maxDiff}${maxDiff > 0 ? ` (${worst})` : ' — EXACT'}`)

/* determinism — the same (frame, config) twice through the real module */
{
  const frame = frameDarkShapes()
  const a = runPort(frame, combos[0]!)
  const b = runPort(frame, combos[0]!)
  let exact = true
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { exact = false; break }
  console.log(`determinism: ${exact ? 'EXACT' : 'DIFFERS'}`)
}

/* alpha rule — alpha-0 pixels pass untouched through the real module */
{
  const frame = frameDarkShapes()
  // carve a transparent hole
  for (let y = 30; y < 60; y++) {
    for (let x = 30; x < 60; x++) {
      const p = (y * W + x) * 4
      frame[p] = 200
      frame[p + 1] = 30
      frame[p + 2] = 90
      frame[p + 3] = 0
    }
  }
  const out = runPort(frame, combos[0]!)
  let untouched = true
  for (let y = 30; y < 60; y++) {
    for (let x = 30; x < 60; x++) {
      const p = (y * W + x) * 4
      if (out[p] !== 200 || out[p + 1] !== 30 || out[p + 2] !== 90 || out[p + 3] !== 0) {
        untouched = false
      }
    }
  }
  console.log(`alpha-0 pass-through: ${untouched ? 'EXACT' : 'WRITTEN OVER'}`)
}
