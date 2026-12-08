/**
 * TEMP harness — the Fish-eye filter (vayce's Fisheye Video Effect, VID-045)
 * ported as a full-frame re-projection. Bun DOM shim drives the REAL
 * drawFisheyeFilter over a deterministic radial-structure frame, asserting:
 *   F1  disabled / transparent — byte-identical skip
 *   F2  curvature 0 + zoom 100 — the flat lens is the identity (early
 *       return), byte for byte, circular and full-frame alike
 *   F3  the inverse map against an in-harness reference (direct Math.pow,
 *       no LUT): max per-channel diff ≤ 3 (the LUT's ≤ ~0.002R position
 *       error on a 255-range ramp + 8-bit rounding) across 6 configs —
 *       full-frame and circular, curvature 0..100, zoom 50..200
 *   F4  circular lens — THE user contract: outside the rim feather the
 *       bytes are EXACTLY the original (the same background stays in the
 *       background); inside the lens essentially everything moved; the
 *       feather band blends (no hard staircase)
 *   F5  zoom semantics — zoom 200 crops in past the rim (output rim shows
 *       source radius (1/z)^(1+k) < 1; corners never show in full-frame),
 *       covered by the F3 reference match + a direct rim probe
 *   F6  beat contract — rest: bass 0 with beat on == beat off, byte for
 *       byte; punch: bass 1 with beat on differs (bulge deepens); no
 *       reaction when off; deterministic twice
 *   F7  determinism — same (frame, config, bass) → same bytes, twice
 *   F8  alpha stays 255 on an opaque frame (the warp resamples RGBA, the
 *       coverage never leaks); full-frame corners actually change
 *   F9  perf probe at the 960×540 preview size
 */
import { drawFisheyeFilter, fisheyeLensRadius } from '../src/lib/visualizer/fisheye-filter'
import type { FisheyeFilterConfig } from '../src/lib/visualizer/types'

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
// A deterministic frame with real radial structure: a radius ramp (the
// lens has something to bend — center bright, rim dark), an x-ramp green
// and a y-ramp blue so the bilinear averaging has asymmetric neighbors.
function paintFrame(buffer: Uint8ClampedArray, w: number, h: number): void {
  const cx = w / 2
  const cy = h / 2
  const maxD = Math.hypot(cx, cy)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
      buffer[p] = Math.max(0, Math.min(255, 255 - (d / maxD) * 200))
      buffer[p + 1] = Math.max(0, Math.min(255, (x / w) * 220 + 20))
      buffer[p + 2] = Math.max(0, Math.min(255, (y / h) * 200 + 40))
      buffer[p + 3] = 255
    }
  }
}

function runFilter(
  base: Uint8ClampedArray,
  cfg: FisheyeFilterConfig,
  bass: number,
): Uint8ClampedArray {
  const canvas = makeCanvas(W, H)
  canvas.buffer.set(base)
  drawFisheyeFilter(
    { ctx: canvas.getContext('2d') as unknown as CanvasRenderingContext2D, width: W, height: H } as never,
    cfg,
    { time: 0, styleTime: 0, bass, freq: new Float32Array(8), wave: new Float32Array(8), rms: 0 } as never,
    false,
  )
  return canvas.buffer
}

/* ------------------------- the reference mapping --------------------------- */

/**
 * The filter's documented inverse map, recomputed WITHOUT the LUT (direct
 * Math.pow per pixel) — the port's own spec written out. Same feather,
 * same bilinear clamp, same coverage lerp; only the source-radius lookup
 * differs (table vs direct evaluation), which is the F3 tolerance's job to
 * absorb.
 */
function refFisheye(base: Uint8ClampedArray, cfg: FisheyeFilterConfig, bass: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(base)
  // beat-punched curvature, same contract as the filter (rest at the dialed
  // look, +up to 40 on a full kick at full strength)
  const punch = cfg.beatReactive ? (cfg.beatStrength ?? 0.5) * Math.max(0, Math.min(1, bass)) * 40 : 0
  const k = Math.max(0, (cfg.curvature ?? 80) + punch) / 100
  const z = Math.min(200, Math.max(50, cfg.zoom ?? 100)) / 100
  const circular = !!cfg.circularLens
  const R = fisheyeLensRadius(cfg, W, H)
  const featherT = circular ? 1.5 / R : 0
  const cx = W / 2
  const cy = H / 2
  const w1 = W - 1
  const h1 = H - 1
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      const dx = x + 0.5 - cx
      const t = Math.hypot(dx, dy) / R
      if (circular && t >= 1 + featherT) continue
      const cov = t > 1 ? 1 - (t - 1) / featherT : 1
      const tc = t > 1 ? 1 : t
      const sn = Math.pow(tc / z, 1 + k)
      const ratio = t > 1e-6 ? sn / t : 0
      const sx = cx + dx * ratio
      const sy = cy + dy * ratio
      const fxr = sx < 0 ? 0 : sx > w1 ? w1 : sx
      const fyr = sy < 0 ? 0 : sy > h1 ? h1 : sy
      const x0 = fxr | 0
      const y0 = fyr | 0
      const x1 = x0 < w1 ? x0 + 1 : w1
      const y1 = y0 < h1 ? y0 + 1 : h1
      const fx = fxr - x0
      const fy = fyr - y0
      const p00 = (y0 * W + x0) * 4
      const p10 = (y0 * W + x1) * 4
      const p01 = (y1 * W + x0) * 4
      const p11 = (y1 * W + x1) * 4
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy
      const r = w00 * base[p00]! + w10 * base[p10]! + w01 * base[p01]! + w11 * base[p11]!
      const g = w00 * base[p00 + 1]! + w10 * base[p10 + 1]! + w01 * base[p01 + 1]! + w11 * base[p11 + 1]!
      const b = w00 * base[p00 + 2]! + w10 * base[p10 + 2]! + w01 * base[p01 + 2]! + w11 * base[p11 + 2]!
      const a = w00 * base[p00 + 3]! + w10 * base[p10 + 3]! + w01 * base[p01 + 3]! + w11 * base[p11 + 3]!
      out[p] = base[p]! + (r - base[p]!) * cov
      out[p + 1] = base[p + 1]! + (g - base[p + 1]!) * cov
      out[p + 2] = base[p + 2]! + (b - base[p + 2]!) * cov
      out[p + 3] = base[p + 3]! + (a - base[p + 3]!) * cov
    }
  }
  return out
}

/* -------------------------------- the checks ------------------------------- */

const base = new Uint8ClampedArray(W * H * 4)
paintFrame(base, W, H)

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}
const bytesDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => {
  let n = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++
  return n
}

// F1 — disabled and transparent are the skipped pass
{
  const off = runFilter(base, { enabled: false, curvature: 80, zoom: 100, circularLens: true, lensSize: 70, beatReactive: false, beatStrength: 0.5 }, 0)
  assert(bytesDiff(off, base) === 0, 'F1 disabled = byte-identical skip', `${bytesDiff(off, base)} bytes differ`)
}

// F2 — the flat lens (curvature 0, zoom 100) is the identity, both modes
{
  const idC = runFilter(base, { enabled: true, curvature: 0, zoom: 100, circularLens: true, lensSize: 100, beatReactive: false, beatStrength: 0.5 }, 0)
  const idF = runFilter(base, { enabled: true, curvature: 0, zoom: 100, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }, 0)
  assert(bytesDiff(idC, base) === 0, 'F2 flat lens (circular) = identity', `${bytesDiff(idC, base)} bytes differ`)
  assert(bytesDiff(idF, base) === 0, 'F2 flat lens (full-frame) = identity', `${bytesDiff(idF, base)} bytes differ`)
}

// F3 — the inverse map matches the direct-pow reference within LUT noise
const F3_CONFIGS: Array<[string, FisheyeFilterConfig]> = [
  ['curv 60 / zoom 115 / full', { enabled: true, curvature: 60, zoom: 115, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }],
  ['curv 60 / zoom 115 / circular', { enabled: true, curvature: 60, zoom: 115, circularLens: true, lensSize: 100, beatReactive: false, beatStrength: 0.5 }],
  ['curv 100 / zoom 50 / circular 70', { enabled: true, curvature: 100, zoom: 50, circularLens: true, lensSize: 70, beatReactive: false, beatStrength: 0.5 }],
  ['curv 30 / zoom 200 / full', { enabled: true, curvature: 30, zoom: 200, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }],
  ['curv 0 / zoom 115 / circular (zoom-only crop)', { enabled: true, curvature: 0, zoom: 115, circularLens: true, lensSize: 100, beatReactive: false, beatStrength: 0.5 }],
  ['curv 80 / zoom 100 / circular 45', { enabled: true, curvature: 80, zoom: 100, circularLens: true, lensSize: 45, beatReactive: false, beatStrength: 0.5 }],
]
for (const [name, cfg] of F3_CONFIGS) {
  const got = runFilter(base, cfg, 0)
  const ref = refFisheye(base, cfg, 0)
  let maxDiff = 0
  let inLensMoved = 0
  const R = fisheyeLensRadius(cfg, W, H)
  const cx = W / 2
  const cy = H / 2
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      for (let c = 0; c < 3; c++) {
        const dd = Math.abs((got[p + c] as number) - (ref[p + c] as number))
        if (dd > maxDiff) maxDiff = dd
      }
      const inLens = !cfg.circularLens || Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < R - 2
      if (inLens && (got[p] !== base[p] || got[p + 1] !== base[p + 1] || got[p + 2] !== base[p + 2])) inLensMoved++
    }
  }
  assert(maxDiff <= 3, `F3 map matches reference — ${name}`, `max channel diff ${maxDiff}`)
  assert(inLensMoved > 0, `F3 lens actually warps — ${name}`, `${inLensMoved} px moved`)
}

// F4 — the circular lens keeps the same background: outside the rim the
// bytes are EXACTLY the original; inside essentially everything moved; the
// band between blends (no hard edge, no warp leak)
{
  const cfg: FisheyeFilterConfig = { enabled: true, curvature: 80, zoom: 100, circularLens: true, lensSize: 70, beatReactive: false, beatStrength: 0.5 }
  const got = runFilter(base, cfg, 0)
  const R = fisheyeLensRadius(cfg, W, H)
  const cx = W / 2
  const cy = H / 2
  const feather = 1.5 / R
  let outsideDiff = 0
  let outsideChecked = 0
  let insideMoved = 0
  let insideChecked = 0
  let bandBlend = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      const t = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / R
      if (t >= 1 + feather + 0.01) {
        outsideChecked++
        for (let c = 0; c < 4; c++) if (got[p + c] !== base[p + c]) outsideDiff++
      } else if (t <= 1 - 0.02) {
        insideChecked++
        if (got[p] !== base[p] || got[p + 1] !== base[p + 1] || got[p + 2] !== base[p + 2]) insideMoved++
      } else {
        bandBlend++
      }
    }
  }
  assert(outsideDiff === 0, 'F4 circular: outside = EXACT original background', `${outsideDiff}/${outsideChecked} bytes differ`)
  assert(insideMoved > insideChecked * 0.9, 'F4 circular: inside = the warp', `${insideMoved}/${insideChecked} px moved`)
  assert(bandBlend > 0, 'F4 circular: rim feather band exists', `${bandBlend} px`)
}

// F5 — zoom 200 crops in past the stretched rim: in full-frame mode the
// frame corners can no longer show the source corners (the rim of the warp
// samples source radius (1/z)^(1+k) < 1)
{
  const cfg: FisheyeFilterConfig = { enabled: true, curvature: 0, zoom: 200, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }
  const got = runFilter(base, cfg, 0)
  // the corner pixel's value must come from source radius t/2 — the corner
  // radius in the ramp's scale
  const maxD = Math.hypot(W / 2, H / 2)
  const pCorner = 0 // (0,0)
  const cornerT = Math.hypot(0.5 - W / 2, 0.5 - H / 2) / maxD
  const srcR = cornerT / 2
  const expected = Math.max(0, Math.min(255, 255 - (srcR * maxD / maxD) * 200))
  const dd = Math.abs((got[pCorner] as number) - expected)
  assert(dd <= 4, 'F5 zoom 200: corner samples source at t/2', `corner got ${got[0]} vs expected ~${Math.round(expected)} (diff ${dd})`)
}

// F6 — the beat contract
{
  const dialed: FisheyeFilterConfig = { enabled: true, curvature: 45, zoom: 100, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }
  const beatOn: FisheyeFilterConfig = { ...dialed, beatReactive: true, beatStrength: 1 }
  const rest = runFilter(base, beatOn, 0)
  const quiet = runFilter(base, dialed, 0)
  const kicked = runFilter(base, beatOn, 1)
  const kickedB = runFilter(base, beatOn, 1)
  const quietBass = runFilter(base, dialed, 1)
  assert(bytesDiff(rest, quiet) === 0, 'F6 rest: bass 0 + beat on == beat off', `${bytesDiff(rest, quiet)} bytes differ`)
  assert(bytesDiff(kicked, rest) > 0, 'F6 punch: bass 1 + beat on moves the lens', `${bytesDiff(kicked, rest)} bytes differ`)
  assert(bytesDiff(kicked, kickedB) === 0, 'F6 punch deterministic', `${bytesDiff(kicked, kickedB)} bytes differ`)
  assert(bytesDiff(quietBass, quiet) === 0, 'F6 no reaction when beat off', `${bytesDiff(quietBass, quiet)} bytes differ`)
}

// F7 — determinism at the factory look
{
  const cfg: FisheyeFilterConfig = { enabled: true, curvature: 80, zoom: 100, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }
  const a = runFilter(base, cfg, 0)
  const b = runFilter(base, cfg, 0)
  assert(bytesDiff(a, b) === 0, 'F7 determinism (factory dials, full-frame)', `${bytesDiff(a, b)} bytes differ`)
}

// F8 — alpha: an opaque frame stays opaque everywhere the warp writes
{
  const cfg: FisheyeFilterConfig = { enabled: true, curvature: 80, zoom: 115, circularLens: false, lensSize: 100, beatReactive: false, beatStrength: 0.5 }
  const got = runFilter(base, cfg, 0)
  let alphaBad = 0
  for (let i = 3; i < got.length; i += 4) if (got[i] !== 255) alphaBad++
  assert(alphaBad === 0, 'F8 alpha stays 255 across the warp', `${alphaBad} bad`)
  // and the full-frame warp really fills the rectangle (corners move too)
  const cornerMoved = got[0] !== base[0] || got[1] !== base[1] || got[2] !== base[2]
  assert(cornerMoved, 'F8 full-frame warp fills the rectangle (corner moved)')
}

// F9 — perf probe at the preview size
{
  const PW = 960
  const PH = 540
  const pb = new Uint8ClampedArray(PW * PH * 4)
  paintFrame(pb, PW, PH)
  const canvas = makeCanvas(PW, PH)
  canvas.buffer.set(pb)
  const rc = { ctx: canvas.getContext('2d') as unknown as CanvasRenderingContext2D, width: PW, height: PH } as never
  const cfg: FisheyeFilterConfig = { enabled: true, curvature: 80, zoom: 115, circularLens: true, lensSize: 100, beatReactive: false, beatStrength: 0.5 }
  drawFisheyeFilter(rc, cfg, { time: 0, styleTime: 0, bass: 0, freq: new Float32Array(8), wave: new Float32Array(8), rms: 0 } as never, false)
  const t0 = performance.now()
  drawFisheyeFilter(rc, cfg, { time: 0, styleTime: 0, bass: 0, freq: new Float32Array(8), wave: new Float32Array(8), rms: 0 } as never, false)
  const warm = performance.now() - t0
  console.log(`F9 warm pass @960×540: ${warm.toFixed(1)}ms`)
}

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
