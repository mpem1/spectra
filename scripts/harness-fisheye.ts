/**
 * TEMP harness — the Fish-eye filter (vayce's Fisheye Video Effect, VID-045)
 * ported as a full-frame re-projection. Bun DOM shim drives the REAL
 * drawFisheyeFilter over a deterministic radial-structure frame, asserting:
 *   F1  disabled / transparent — byte-identical skip
 *   F2  curvature 0 + zoom 100 — the flat lens is the identity (early
 *       return), byte for byte, circular and full-frame alike
 *   F3  the inverse map against an in-harness reference (direct Math.pow,
 *       no LUT): max per-channel diff ≤ 3 (the LUT's ≤ ~0.002R position
 *       error on a 255-range ramp + 8-bit rounding) across 7 configs —
 *       full-frame and circular, curvature 0..100, zoom 50..200, and the
 *       NEW geometry: an off-center + panned circular lens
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
 *   F10 THE MOVABLE CIRCLE — an off-center circular lens (Position X/Y):
 *       the warp runs about the PARKED center, and the background around
 *       the moved circle is still EXACTLY the original (the same
 *       background stays in the background around a circle you placed)
 *   F11 THE INNER PAN — Pan X/Y slide the picture inside the circle: a
 *       pan-only flat lens moves pixels inside vs the un-panned run, the
 *       lens center samples the source at center + pan, and the background
 *       outside never moves; with curvature on, pan rides the warp (F3)
 *   F12 full-frame mode ignores position and pan — byte-equal to the same
 *       config with the new dials parked at extremes
 *   F13 determinism at an off-center + panned look
 */
import { drawFisheyeFilter, fisheyeLensCenter, fisheyeLensRadius } from '../src/lib/visualizer/fisheye-filter'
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

/** Full config from a partial — the house factory look as the base, so
 *  each check spells only the dials it is about. */
function C(p: Partial<FisheyeFilterConfig>): FisheyeFilterConfig {
  return {
    enabled: true,
    curvature: 80,
    zoom: 100,
    circularLens: false,
    lensSize: 100,
    lensX: 50,
    lensY: 50,
    panX: 0,
    panY: 0,
    beatReactive: false,
    beatStrength: 0.5,
    ...p,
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
 * absorb. Mirrors the NEW geometry too: the movable lens center
 * (fisheyeLensCenter) and the inner pan offsets.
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
  const lens = fisheyeLensCenter(cfg, W, H)
  const cx = lens.x
  const cy = lens.y
  const panX = circular ? (Math.min(100, Math.max(-100, cfg.panX ?? 0)) / 100) * R : 0
  const panY = circular ? (Math.min(100, Math.max(-100, cfg.panY ?? 0)) / 100) * R : 0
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
      const sx = cx + dx * ratio + panX
      const sy = cy + dy * ratio + panY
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

/** Outside/inside sweep about an arbitrary lens center — shared by F4
 *  (centered) and F10 (parked): counts bytes differing from the ORIGINAL
 *  frame outside the rim feather (must be 0 — the same-background
 *  contract) and pixels moved inside the lens (must be ~all). */
function sweepLensRegion(
  got: Uint8ClampedArray,
  cx: number,
  cy: number,
  R: number,
): { outsideDiff: number; outsideChecked: number; insideMoved: number; insideChecked: number; bandBlend: number } {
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
  return { outsideDiff, outsideChecked, insideMoved, insideChecked, bandBlend }
}

// F1 — disabled and transparent are the skipped pass
{
  const off = runFilter(base, C({ enabled: false, circularLens: true, lensSize: 70 }), 0)
  assert(bytesDiff(off, base) === 0, 'F1 disabled = byte-identical skip', `${bytesDiff(off, base)} bytes differ`)
}

// F2 — the flat lens (curvature 0, zoom 100, no pan) is the identity, both modes
{
  const idC = runFilter(base, C({ curvature: 0, zoom: 100, circularLens: true, lensSize: 100 }), 0)
  const idF = runFilter(base, C({ curvature: 0, zoom: 100, circularLens: false }), 0)
  assert(bytesDiff(idC, base) === 0, 'F2 flat lens (circular) = identity', `${bytesDiff(idC, base)} bytes differ`)
  assert(bytesDiff(idF, base) === 0, 'F2 flat lens (full-frame) = identity', `${bytesDiff(idF, base)} bytes differ`)
}

// F3 — the inverse map matches the direct-pow reference within LUT noise
const F3_CONFIGS: Array<[string, FisheyeFilterConfig]> = [
  ['curv 60 / zoom 115 / full', C({ curvature: 60, zoom: 115, circularLens: false })],
  ['curv 60 / zoom 115 / circular', C({ curvature: 60, zoom: 115, circularLens: true })],
  ['curv 100 / zoom 50 / circular 70', C({ curvature: 100, zoom: 50, circularLens: true, lensSize: 70 })],
  ['curv 30 / zoom 200 / full', C({ curvature: 30, zoom: 200, circularLens: false })],
  ['curv 0 / zoom 115 / circular (zoom-only crop)', C({ curvature: 0, zoom: 115, circularLens: true })],
  ['curv 80 / zoom 100 / circular 45', C({ curvature: 80, zoom: 100, circularLens: true, lensSize: 45 })],
  ['curv 80 / circular 60 parked 25/70 + pan 40/-30', C({ curvature: 80, zoom: 100, circularLens: true, lensSize: 60, lensX: 25, lensY: 70, panX: 40, panY: -30 })],
]
for (const [name, cfg] of F3_CONFIGS) {
  const got = runFilter(base, cfg, 0)
  const ref = refFisheye(base, cfg, 0)
  let maxDiff = 0
  let inLensMoved = 0
  const R = fisheyeLensRadius(cfg, W, H)
  const lens = fisheyeLensCenter(cfg, W, H)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4
      for (let c = 0; c < 3; c++) {
        const dd = Math.abs((got[p + c] as number) - (ref[p + c] as number))
        if (dd > maxDiff) maxDiff = dd
      }
      const inLens = !cfg.circularLens || Math.hypot(x + 0.5 - lens.x, y + 0.5 - lens.y) < R - 2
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
  const cfg = C({ curvature: 80, zoom: 100, circularLens: true, lensSize: 70 })
  const got = runFilter(base, cfg, 0)
  const R = fisheyeLensRadius(cfg, W, H)
  const lens = fisheyeLensCenter(cfg, W, H)
  const { outsideDiff, outsideChecked, insideMoved, insideChecked, bandBlend } = sweepLensRegion(got, lens.x, lens.y, R)
  assert(outsideDiff === 0, 'F4 circular: outside = EXACT original background', `${outsideDiff}/${outsideChecked} bytes differ`)
  assert(insideMoved > insideChecked * 0.9, 'F4 circular: inside = the warp', `${insideMoved}/${insideChecked} px moved`)
  assert(bandBlend > 0, 'F4 circular: rim feather band exists', `${bandBlend} px`)
}

// F5 — zoom 200 crops in past the stretched rim: in full-frame mode the
// frame corners can no longer show the source corners (the rim of the warp
// samples source radius (1/z)^(1+k) < 1)
{
  const cfg = C({ curvature: 0, zoom: 200, circularLens: false })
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
  const dialed = C({ curvature: 45, zoom: 100, circularLens: false })
  const beatOn = C({ curvature: 45, zoom: 100, circularLens: false, beatReactive: true, beatStrength: 1 })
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
  const cfg = C({ curvature: 80, zoom: 100, circularLens: false })
  const a = runFilter(base, cfg, 0)
  const b = runFilter(base, cfg, 0)
  assert(bytesDiff(a, b) === 0, 'F7 determinism (factory dials, full-frame)', `${bytesDiff(a, b)} bytes differ`)
}

// F8 — alpha: an opaque frame stays opaque everywhere the warp writes
{
  const cfg = C({ curvature: 80, zoom: 115, circularLens: false })
  const got = runFilter(base, cfg, 0)
  let alphaBad = 0
  for (let i = 3; i < got.length; i += 4) if (got[i] !== 255) alphaBad++
  assert(alphaBad === 0, 'F8 alpha stays 255 across the warp', `${alphaBad} bad`)
  // and the full-frame warp really fills the rectangle (corners move too)
  const cornerMoved = got[0] !== base[0] || got[1] !== base[1] || got[2] !== base[2]
  assert(cornerMoved, 'F8 full-frame warp fills the rectangle (corner moved)')
}

// F10 — THE MOVABLE CIRCLE: an off-center lens warps about the PARKED
// center and the background around the moved circle is still EXACTLY the
// original (the user's contract survives the move)
{
  const cfg = C({ curvature: 80, zoom: 100, circularLens: true, lensSize: 60, lensX: 25, lensY: 70 })
  const got = runFilter(base, cfg, 0)
  const ref = refFisheye(base, cfg, 0)
  let maxDiff = 0
  for (let i = 0; i < got.length; i++) {
    const dd = Math.abs((got[i] as number) - (ref[i] as number))
    if (dd > maxDiff) maxDiff = dd
  }
  assert(maxDiff <= 3, 'F10 parked lens matches reference', `max channel diff ${maxDiff}`)
  const R = fisheyeLensRadius(cfg, W, H)
  const lens = fisheyeLensCenter(cfg, W, H)
  assert(lens.x === 0.25 * W && lens.y === 0.7 * H, 'F10 lens center is where Position put it', `center ${lens.x},${lens.y}`)
  const { outsideDiff, outsideChecked, insideMoved, insideChecked } = sweepLensRegion(got, lens.x, lens.y, R)
  assert(outsideDiff === 0, 'F10 parked lens: outside = EXACT original background', `${outsideDiff}/${outsideChecked} bytes differ`)
  assert(insideMoved > insideChecked * 0.9, 'F10 parked lens: inside = the warp', `${insideMoved}/${insideChecked} px moved`)
  // and the parked warp really differs from the centered warp's footprint:
  // pixels near the OLD (frame) center but outside the parked circle must
  // be untouched — the circle actually moved
  const oldCenterP = ((H >> 1) * W + (W >> 1)) * 4
  const oldCenterT = Math.hypot(W / 2 + 0.5 - lens.x, H / 2 + 0.5 - lens.y) / R
  if (oldCenterT > 1.05) {
    const untouched =
      got[oldCenterP] === base[oldCenterP] && got[oldCenterP + 1] === base[oldCenterP + 1] && got[oldCenterP + 2] === base[oldCenterP + 2]
    assert(untouched, 'F10 the frame center (outside the parked circle) is untouched')
  }
}

// F11 — THE INNER PAN: Pan X/Y slide the picture inside the circle. A
// pan-only flat lens (curvature 0, zoom 100) is no longer the identity —
// the circle shows the picture slid by the pan — while the background
// outside never moves, and the lens center samples the source at
// center + pan.
{
  const panCfg = C({ curvature: 0, zoom: 100, circularLens: true, lensSize: 60, panX: 40, panY: -30 })
  const got = runFilter(base, panCfg, 0)
  const noPan = runFilter(base, C({ curvature: 0, zoom: 100, circularLens: true, lensSize: 60 }), 0)
  const R = fisheyeLensRadius(panCfg, W, H)
  const lens = fisheyeLensCenter(panCfg, W, H)
  const { outsideDiff, outsideChecked } = sweepLensRegion(got, lens.x, lens.y, R)
  assert(outsideDiff === 0, 'F11 pan: outside = EXACT original background', `${outsideDiff}/${outsideChecked} bytes differ`)
  let insideMovedVsNoPan = 0
  let insideChecked = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const t = Math.hypot(x + 0.5 - lens.x, y + 0.5 - lens.y) / R
      if (t <= 0.95) {
        const p = (y * W + x) * 4
        insideChecked++
        if (got[p] !== noPan[p] || got[p + 1] !== noPan[p + 1] || got[p + 2] !== noPan[p + 2]) insideMovedVsNoPan++
      }
    }
  }
  assert(insideMovedVsNoPan > insideChecked * 0.8, 'F11 pan: the picture inside the circle moved', `${insideMovedVsNoPan}/${insideChecked} px differ from the un-panned run`)
  // the lens center reads the source at center + pan (ratio ≈ 1 on the
  // flat lens; LUT quantization keeps it sub-pixel) — direct bilinear read
  const panPxX = (panCfg.panX / 100) * R
  const panPxY = (panCfg.panY / 100) * R
  const sx = Math.min(W - 1, Math.max(0, lens.x + panPxX))
  const sy = Math.min(H - 1, Math.max(0, lens.y + panPxY))
  const x0 = sx | 0
  const y0 = sy | 0
  const x1 = x0 < W - 1 ? x0 + 1 : x0
  const y1 = y0 < H - 1 ? y0 + 1 : y0
  const fx = sx - x0
  const fy = sy - y0
  const q = (xx: number, yy: number, c: number) => base[(yy * W + xx) * 4 + c] as number
  const expR = (1 - fx) * (1 - fy) * q(x0, y0, 0) + fx * (1 - fy) * q(x1, y0, 0) + (1 - fx) * fy * q(x0, y1, 0) + fx * fy * q(x1, y1, 0)
  const expG = (1 - fx) * (1 - fy) * q(x0, y0, 1) + fx * (1 - fy) * q(x1, y0, 1) + (1 - fx) * fy * q(x0, y1, 1) + fx * fy * q(x1, y1, 1)
  // the nearest pixel to the lens center
  const px = Math.round(lens.x) === W ? W - 1 : Math.round(lens.x)
  const py = Math.round(lens.y) === H ? H - 1 : Math.round(lens.y)
  const p = (py * W + px) * 4
  const ddR = Math.abs((got[p] as number) - expR)
  const ddG = Math.abs((got[p + 1] as number) - expG)
  assert(ddR <= 3 && ddG <= 3, 'F11 pan: lens center samples source at center + pan', `R diff ${ddR}, G diff ${ddG}`)
}

// F12 — full-frame mode ignores position and pan: byte-equal to the same
// config with the new dials parked at extremes
{
  const plain = runFilter(base, C({ curvature: 65, zoom: 120, circularLens: false }), 0)
  const weird = runFilter(base, C({ curvature: 65, zoom: 120, circularLens: false, lensX: 5, lensY: 95, panX: 100, panY: -100 }), 0)
  assert(bytesDiff(plain, weird) === 0, 'F12 full-frame ignores position/pan', `${bytesDiff(plain, weird)} bytes differ`)
}

// F13 — determinism at an off-center + panned look
{
  const cfg = C({ curvature: 75, zoom: 110, circularLens: true, lensSize: 55, lensX: 30, lensY: 65, panX: 25, panY: -15 })
  const a = runFilter(base, cfg, 0)
  const b = runFilter(base, cfg, 0)
  assert(bytesDiff(a, b) === 0, 'F13 determinism (off-center + panned lens)', `${bytesDiff(a, b)} bytes differ`)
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
  const cfg = C({ curvature: 80, zoom: 115, circularLens: true, lensSize: 100, lensX: 30, lensY: 40, panX: 20 })
  drawFisheyeFilter(rc, cfg, { time: 0, styleTime: 0, bass: 0, freq: new Float32Array(8), wave: new Float32Array(8), rms: 0 } as never, false)
  const t0 = performance.now()
  drawFisheyeFilter(rc, cfg, { time: 0, styleTime: 0, bass: 0, freq: new Float32Array(8), wave: new Float32Array(8), rms: 0 } as never, false)
  const warm = performance.now() - t0
  console.log(`F9 warm pass @960×540 (parked + panned lens): ${warm.toFixed(1)}ms`)
}

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
