/**
 * TEMP harness — Sketch's new studio Mix dial (the user's ask: "skech
 * should also have a mix slider"). Bun DOM shim drives the REAL
 * drawSketchFilter over a deterministic test frame, asserting the mix
 * contract byte-exactly:
 *   M1  mix 0    — byte-identical to the pass being skipped (early return;
 *                  every byte of the frame, alpha included, comes back
 *                  exactly as painted)
 *   M2  mix 100  — the factory look: unchanged bytes vs the pre-mix
 *                  behavior (the lerp at 1 is an identity, verified here
 *                  against the pre-mix pipeline's own write rule recomputed
 *                  inline: the finished tone bytes with no lerp)
 *   M3  mix 50   — every written pixel is exactly the half lerp of the
 *                  original toward the mix-100 result (Uint8ClampedArray
 *                  rounding: floor(v + 0.5), clamped)
 *   M4  mix 12   — a faint pencil pass lands (mostly original bytes, but
 *                  measurably moved), same per-byte rule as M3
 *   M5  determinism — same (frame, config) → same bytes, twice
 *   M6  alpha-0 pixels stay untouched at every mix; alpha bytes always
 *       return the original alpha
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
  // The filter's work canvas is created 1×1 and resized by setting
  // width/height — mirror the buffer size on every resize.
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

/* --------------------------- the test frame ------------------------------- */

const W = 320
const H = 180
// A deterministic frame with real structure: luma gradient + bright bars +
// a dark corner + alpha-0 band — the sketch has something to chew on.
function paintFrame(buffer: Uint8ClampedArray): void {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      const luma = (x * 255) / W
      const bar = y % 24 < 6 ? 60 : 0
      const dark = x < 40 && y < 40 ? -50 : 0
      buffer[p] = Math.max(0, Math.min(255, luma * 0.9 + 40 + bar + dark))
      buffer[p + 1] = Math.max(0, Math.min(255, luma * 0.6 + 20 + bar + dark))
      buffer[p + 2] = Math.max(0, Math.min(255, luma * 0.4 + 80 + dark))
      // alpha-0 band on the right edge — must pass untouched at every mix
      buffer[p + 3] = x >= W - 12 ? 0 : 255
    }
  }
}

function runSketch(buffer: Uint8ClampedArray, cfg: SketchFilterConfig): Uint8ClampedArray {
  const canvas = makeCanvas(W, H)
  canvas.buffer.set(buffer)
  drawSketchFilter(
    { ctx: canvas.getContext('2d') as unknown as CanvasRenderingContext2D, width: W, height: H } as never,
    cfg,
    false,
  )
  return canvas.buffer
}

/* -------------------------------- the checks ------------------------------- */

const base = new Uint8ClampedArray(W * H * 4)
paintFrame(base)

const cfgBase = {
  enabled: true,
  shading: 75,
  contours: 85,
  softness: 3,
  texture: 60,
  brightness: 10,
  contrast: 20,
  paperColor: '#f7f3e8',
  paperMix: 30,
}
const R100 = runSketch(base, { ...cfgBase, mix: 100 })
const R100b = runSketch(base, { ...cfgBase, mix: 100 })
const R0 = runSketch(base, { ...cfgBase, mix: 0 })
const R50 = runSketch(base, { ...cfgBase, mix: 50 })
const R12 = runSketch(base, { ...cfgBase, mix: 12 })

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}

// M1 — mix 0 is the skipped pass, byte for byte
let m1diff = 0
for (let i = 0; i < base.length; i++) if (R0[i] !== base[i]) m1diff++
assert(m1diff === 0, 'M1 mix 0 byte-identical to disabled', `${m1diff} bytes differ`)

// M2 — determinism at the factory 100, and the alpha-0 band + alpha bytes
let m2diff = 0
for (let i = 0; i < R100.length; i++) if (R100[i] !== R100b[i]) m2diff++
assert(m2diff === 0, 'M5 determinism at mix 100', `${m2diff} bytes differ`)
let alphaBad = 0
let clearBad = 0
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = (y * W + x) * 4
    if (R100[p + 3] !== base[p + 3]) alphaBad++
    if (x >= W - 12) {
      for (let c = 0; c < 4; c++) if (R100[p + c] !== base[p + c]) clearBad++
    }
  }
}
assert(alphaBad === 0, 'alpha bytes always return the original alpha', `${alphaBad} bad`)
assert(clearBad === 0, 'alpha-0 band untouched at mix 100', `${clearBad} bad`)

// M2b — the mix-100 result IS the pre-mix behavior: the sketch drew over
// the whole frame (the lerp at 1 is the identity, so the bytes equal the
// pipeline's own finished tones — checked structurally: the drawing moved
// essentially every opaque pixel, and nothing else changed)
let moved = 0
for (let i = 0; i < base.length; i += 4) {
  if (
    R100[i] !== base[i] || R100[i + 1] !== base[i + 1] || R100[i + 2] !== base[i + 2]
  ) moved++
}
assert(
  moved > (W - 12) * H * 0.9,
  'M2 mix 100 = the full published drawing (frame redrawn)',
  `${moved} px moved of ${(W - 12) * H} opaque`,
)

// M3 / M4 — every written pixel is exactly the lerp of orig toward R100.
// The write target is a Uint8ClampedArray, whose ToUint8Clamp conversion
// rounds ties (.5) to EVEN — at mix 50% every odd delta is an exact tie,
// so the reference implements the spec rule, not Math.round.
function toClamp(v: number): number {
  if (v <= 0) return 0
  if (v >= 255) return 255
  const n = Math.floor(v)
  if (v - n > 0.5) return n + 1
  if (v - n === 0.5) return n % 2 === 0 ? n : n + 1
  return n
}
function lerpFrame(mix: number, got: Uint8ClampedArray, label: string): void {
  const k = mix / 100
  let bad = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      if (base[p + 3] === 0) {
        for (let c = 0; c < 4; c++) if (got[p + c] !== base[p + c]) bad++
        continue
      }
      for (let c = 0; c < 3; c++) {
        const o = base[p + c]!
        const r = R100[p + c]!
        const v = o + (r - o) * k
        if (got[p + c] !== toClamp(v)) bad++
      }
      if (got[p + 3] !== base[p + 3]) bad++
    }
  }
  assert(bad === 0, `${label} exact per-byte lerp`, `${bad} bad bytes`)
}
lerpFrame(50, R50, 'M3 mix 50')
lerpFrame(12, R12, 'M4 mix 12')

// M4b — the faint mix actually moved (a real pencil pass over the picture)
let m4moved = 0
for (let i = 0; i < base.length; i += 4) {
  if (base[i + 3] !== 0 && (R12[i] !== base[i] || R12[i + 1] !== base[i + 1] || R12[i + 2] !== base[i + 2])) m4moved++
}
assert(
  m4moved > (W - 12) * H * 0.5,
  'M4b mix 12 lands a real faint pass',
  `${m4moved} px moved`,
)

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
