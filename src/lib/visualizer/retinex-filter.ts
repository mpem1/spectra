/**
 * Retinex — Vayce's "Retinex Filter (Multiscale Retinex)" picture tool
 * (IMG-146), rebuilt as a Spectra color stage.
 *
 * Retinex treats a picture as two things multiplied together: the surfaces
 * in the scene, and the light falling on them. The light changes slowly
 * across the frame and the surfaces change quickly, so dividing each pixel
 * by a blurred copy of its surroundings removes most of the light and keeps
 * the surfaces — dark areas come up, areas brighter than their surroundings
 * come down, and local detail gains contrast. A backlit silhouette opens up
 * without washing out the window behind it, a frame lit from one side evens
 * out, detail that sits in the bottom tenth of the range comes back.
 *
 * Multiscale Retinex does the comparison at THREE blur sizes and averages
 * the results — the classic Jobson scale set (15/80/250 normalized to
 * 0.06 / 0.32 / 1.0): the small scale pulls out texture, the large one
 * evens out the lighting. Each scale's blur is three box-blur passes, the
 * classic box-sum approximation of a gaussian.
 *
 * Vayce publishes three dials and a colour mode (their tool page's own
 * ranges, steps and defaults):
 *   · Colour — "Keep original colours" (the MSRCP intensity variant: one
 *     gain per pixel, hue and saturation survive) vs "Correct colour cast"
 *     (the classic MSRCR form: red, green and blue each judged against
 *     their own surroundings, with the Jobson color-restoration term — a
 *     scene that is blue everywhere loses the blue; its known side effect
 *     is large single-colour areas drifting toward grey).
 *   · Strength 0..100% default 80 — how far to move from the original to
 *     the full Retinex result.
 *   · Scale 2..40% default 20 — the size of the largest neighbourhood as a
 *     share of the frame's short side (the two smaller scales follow it).
 *   · Contrast 0..100% default 50 — how tightly the result is stretched:
 *     after the lighting is divided out the values are placed back into a
 *     visible range by mapping a window around their mean (±(3.2 − 2.4·
 *     contrast)·deviation wide) to black and white; low keeps nearly
 *     everything inside (soft), high clips the darkest and brightest
 *     areas (hard — the published "high values clip" note).
 *
 * Speed follows the site's own trick: the blur comparison runs on a grid
 * of ~360px cell averages (the short side divided by 360, exactly their
 * grid step), the multiscale blur runs ON the grid planes via integral-
 * image box sums, and the per-pixel rebuild bilinearly samples those
 * planes back — the same center-anchored lattice geometry the Adaptive
 * Equalizer uses. Each frame measures its OWN lighting (per-frame
 * equalization like the site's), so in Spectra the recovery rides the
 * music: bright shapes crossing the frame re-shape the division every
 * frame. Hot-loop logs run through lookup tables (14-bit on the float
 * inputs — tighter than the site's own 12-bit sRGB encode LUT; exact
 * tables on the byte inputs), and the per-pixel color-restoration term
 * memoizes per (channel, channel-sum) pair, so the pass costs the same
 * class as the other full-frame color stages.
 *
 * Position: second in the color stage, directly after the Adaptive
 * Equalizer — both are Vayce's recovery steps (per-tile contrast, then
 * even lighting), and every look beneath (neon split, grade, gradient
 * map, film stock, halation) grades from the recovered tones. Skipped on
 * transparent backgrounds like every full-frame filter; pixels with
 * alpha 0 pass untouched (the site's own skip).
 */
import type { RenderContext, RetinexFilterConfig } from './types'
import { getWork, resetWork } from './filter-utils'

/* ------------------------------- the spec -------------------------------- */

/** The three multiscale blur sizes as shares of the largest — the classic
 *  Jobson 15/80/250 scale set, normalized. */
const MSR_SCALES = [0.06, 0.32, 1]
/** Grid cell step — the short side divides into cells of about this many
 *  pixels (Vayce's own grid step; the blur comparison runs per cell). */
const GRID_TARGET = 360
/** Statistics deviation floor — the window mapping never divides by less. */
const DEV_FLOOR = 0.02
/** Keep-original-colours gain ceiling — a pixel is never multiplied past
 *  8×, and never past the level that would push a channel through white. */
const GAIN_CAP = 8
/** Color-restoration constants — the Jobson MSRCR term's gain and offset. */
const RESTORE_GAIN = 125
const RESTORE_EPS = 3

/* --------------------------- lookup tables ------------------------------- */

/** log1p of every byte value — exact (the cast per-pixel response). */
const LOG1P_BYTE = (() => {
  const t = new Float32Array(256)
  for (let v = 0; v < 256; v++) t[v] = Math.log(v + 1)
  return t
})()

/** log1p of every channel-sum / 3 — exact (the keep per-pixel response). */
const LOG1P_SUM = (() => {
  const t = new Float32Array(766)
  for (let v = 0; v < 766; v++) t[v] = Math.log(v / 3 + 1)
  return t
})()

/* Float-input logs ride 14-bit tables — an error of at most 0.008 in log
 * space (the site's own pixelMath quantizes harder: its sRGB encode LUT is
 * 12-bit). Index helpers clamp the rounding tail. */
const LUT_BITS = 16384
const LOG1P_255 = new Float32Array(LUT_BITS + 1)
for (let i = 0; i <= LUT_BITS; i++) LOG1P_255[i] = Math.log((i / LUT_BITS) * 255 + 1)
const LOG1P_T = new Float32Array(LUT_BITS + 1)
for (let i = 0; i <= LUT_BITS; i++) LOG1P_T[i] = Math.log((i / LUT_BITS) * 125 + 1)

/** log1p of a value in [0, 255] (cell averages, blurred planes — floats). */
function log1p255(x: number): number {
  let i = (x * (LUT_BITS / 255) + 0.5) | 0
  if (i > LUT_BITS) i = LUT_BITS
  else if (i < 0) i = 0
  return LOG1P_255[i]
}

/** log1p of the restoration ratio 125·x/(sum+3) — always ≤ 125 because the
 *  sum includes x (float cell-average inputs, the cast stats field). */
function log1pT(t: number): number {
  let i = (t * (LUT_BITS / 125) + 0.5) | 0
  if (i > LUT_BITS) i = LUT_BITS
  else if (i < 0) i = 0
  return LOG1P_T[i]
}

/** The per-pixel color-restoration term log(1 + 125·ch/(sum+3)) memoized
 *  per (byte channel, byte channel-sum) pair — exact, filled on demand so
 *  the first frame only pays for the pairs it actually shows. */
let crVals: Float32Array | null = null
let crMarks: Uint8Array | null = null
function crExact(ch: number, sum: number): number {
  const idx = ch * 766 + sum
  const vals = crVals ?? (crVals = new Float32Array(256 * 766))
  const marks = crMarks ?? (crMarks = new Uint8Array(256 * 766))
  if (!marks[idx]) {
    vals[idx] = Math.log(1 + (RESTORE_GAIN * ch) / (sum + RESTORE_EPS))
    marks[idx] = 1
  }
  return vals[idx]
}

/* ------------------------------ geometry caches --------------------------- */

/** Per-size lattice — reallocated only when the frame size or the grid cell
 *  actually changes, never per frame. Same center-anchored bilinear lattice
 *  the Adaptive Equalizer uses, sampled at the grid planes' resolution. */
let geoW = 0
let geoH = 0
let geoCell = 0
let geoSW = 0
let geoSH = 0
let latX0: Int16Array | null = null
let latX1: Int16Array | null = null
let latXF: Float32Array | null = null
let latY0: Int16Array | null = null
let latY1: Int16Array | null = null
let latYF: Float32Array | null = null

function ensureGeometry(W: number, H: number, cell: number): void {
  if (geoW === W && geoH === H && geoCell === cell && latX0 && latY0) return
  const sw = Math.ceil(W / cell)
  const sh = Math.ceil(H / cell)
  latX0 = new Int16Array(W)
  latX1 = new Int16Array(W)
  latXF = new Float32Array(W)
  latY0 = new Int16Array(H)
  latY1 = new Int16Array(H)
  latYF = new Float32Array(H)
  for (let x = 0; x < W; x++) {
    // Center-anchored: a pixel sitting on a cell's center samples that
    // cell alone; positions outside the lattice clamp onto the edge cells.
    const f = (x + 0.5) / cell - 0.5
    let i = Math.floor(f)
    let w = f - i
    if (i < 0) {
      w = 0
      i = 0
    }
    if (i > sw - 1) {
      w = 0
      i = sw - 1
    }
    latX0[x] = i
    latX1[x] = Math.min(sw - 1, i + 1)
    latXF[x] = w
  }
  for (let y = 0; y < H; y++) {
    const f = (y + 0.5) / cell - 0.5
    let i = Math.floor(f)
    let w = f - i
    if (i < 0) {
      w = 0
      i = 0
    }
    if (i > sh - 1) {
      w = 0
      i = sh - 1
    }
    latY0[y] = i
    latY1[y] = Math.min(sh - 1, i + 1)
    latYF[y] = w
  }
  geoW = W
  geoH = H
  geoCell = cell
  geoSW = sw
  geoSH = sh
}

/** Grid-plane scratch — zero-alloc per frame, grown as needed. */
let binSW = 0
let binSH = 0
let integral: Float64Array | null = null
let blurA: Float32Array | null = null
let blurB: Float32Array | null = null
let avgR: Float32Array | null = null
let avgG: Float32Array | null = null
let avgB: Float32Array | null = null
let avgC: Float32Array | null = null
let msrR: Float32Array | null = null
let msrG: Float32Array | null = null
let msrB: Float32Array | null = null
let msrI: Float32Array | null = null
let resp: Float32Array | null = null
let keepT: Float32Array | null = null

function ensureBins(sw: number, sh: number): void {
  const n = sw * sh
  if (binSW !== sw || binSH !== sh || !integral) {
    integral = new Float64Array((sw + 1) * (sh + 1))
    blurA = new Float32Array(n)
    blurB = new Float32Array(n)
    avgR = new Float32Array(n)
    avgG = new Float32Array(n)
    avgB = new Float32Array(n)
    avgC = new Float32Array(n)
    msrR = new Float32Array(n)
    msrG = new Float32Array(n)
    msrB = new Float32Array(n)
    msrI = new Float32Array(n)
    resp = new Float32Array(n * 3)
    keepT = new Float32Array(n)
    binSW = sw
    binSH = sh
  }
}

/* ------------------------------- the passes ------------------------------- */

/** One box-blur pass over a Float32 plane via a summed-area table — the
 *  window clamps at the plane edges (the site's own edge behavior). */
function boxBlurPlane(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const ig = integral!
  const stride = w + 1
  // Only the zero row/column need clearing — the build loop writes the rest.
  ig.fill(0, 0, stride)
  for (let y = 1; y <= h; y++) {
    let rowSum = 0
    const srcRow = (y - 1) * w
    const igRow = y * stride
    const igPrev = igRow - stride
    for (let x = 1; x <= w; x++) {
      rowSum += src[srcRow + x - 1]
      ig[igRow + x] = ig[igPrev + x] + rowSum
    }
    ig[igRow] = 0
  }
  for (let y = 0; y < h; y++) {
    const y0 = y - r < 0 ? 0 : y - r
    const y1 = y + r > h - 1 ? h - 1 : y + r
    const rows = y1 - y0 + 1
    const top = y0 * stride
    const bottom = (y1 + 1) * stride
    let o = y * w
    for (let x = 0; x < w; x++, o++) {
      const x0 = x - r < 0 ? 0 : x - r
      const x1 = x + r > w - 1 ? w - 1 : x + r
      const area =
        ig[bottom + x1 + 1] - ig[top + x1 + 1] - ig[bottom + x0] + ig[top + x0]
      dst[o] = area / ((x1 - x0 + 1) * rows)
    }
  }
}

/** Three box passes with one radius — the classic gaussian approximation
 *  (the site derives the box radius from the blur sigma the same way). */
function blur3(src: Float32Array, w: number, h: number, sigma: number): void {
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  boxBlurPlane(src, blurA!, w, h, r)
  boxBlurPlane(blurA!, blurB!, w, h, r)
  boxBlurPlane(blurB!, blurA!, w, h, r)
  // Result ends in blurA.
}

/** Multiscale Retinex of one plane, accumulated into `acc`: for each of
 *  the three scales, log1p of the blurred plane, averaged over the scales. */
function msrInto(acc: Float32Array, src: Float32Array, w: number, h: number, sigma: number): void {
  acc.fill(0)
  for (let s = 0; s < MSR_SCALES.length; s++) {
    blur3(src, w, h, Math.max(0.5, sigma * MSR_SCALES[s]!))
    const b = blurA!
    for (let i = 0; i < acc.length; i++) acc[i] += log1p255(b[i]) / 3
  }
}

/** Mean and deviation of a response field (the deviation never drops below
 *  the floor — the window mapping never divides by ~0). */
function meanDev(a: Float32Array): { mean: number; dev: number } {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i]
  const mean = sum / a.length
  let v = 0
  for (let i = 0; i < a.length; i++) {
    const d = a[i]! - mean
    v += d * d
  }
  return { mean, dev: Math.max(DEV_FLOOR, Math.sqrt(v / a.length)) }
}

/* --------------------------------- the pass -------------------------------- */

export function drawRetinexFilter(
  rc: RenderContext,
  cfg: RetinexFilterConfig | undefined,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  // Strength — how far to move from the original to the full Retinex result.
  const mix = Math.min(100, Math.max(0, cfg.strength ?? 80)) / 100
  if (mix <= 0.001) return
  const mode = cfg.mode === 'cast' ? 'cast' : 'keep'
  // Scale — the largest neighbourhood as a share of the short side.
  const scaleF = Math.min(40, Math.max(2, cfg.scale ?? 20)) / 100
  // Contrast — the window width around the response mean: 0 → ±3.2·dev
  // (soft, nearly everything inside), 100 → ±0.8·dev (hard, clips both ends).
  const win = 3.2 - 2.4 * Math.min(1, Math.max(0, (cfg.contrast ?? 50) / 100))

  // snapshot → retinex → draw back
  const work = getWork('retinex:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  const short = W < H ? W : H
  const cell = Math.max(1, Math.ceil(short / GRID_TARGET))
  ensureGeometry(W, H, cell)
  const sw = geoSW
  const sh = geoSH
  ensureBins(sw, sh)
  const n = sw * sh

  /* ---- pass 1: the grid of per-cell average colors (all pixels count —
            the site's own cell averages make no alpha distinction) ---- */
  for (let cy = 0; cy < sh; cy++) {
    const yEnd = Math.min(H, (cy + 1) * cell)
    for (let cx = 0; cx < sw; cx++) {
      const xEnd = Math.min(W, (cx + 1) * cell)
      let r = 0
      let g = 0
      let b = 0
      let count = 0
      for (let y = cy * cell; y < yEnd; y++) {
        let p = (y * W + cx * cell) * 4
        for (let x = cx * cell; x < xEnd; x++, p += 4) {
          r += d[p]
          g += d[p + 1]
          b += d[p + 2]
          count++
        }
      }
      const idx = cy * sw + cx
      avgR![idx] = r / count
      avgG![idx] = g / count
      avgB![idx] = b / count
    }
  }

  // The blur sigma lives in GRID units: the largest neighbourhood is the
  // dialed share of the short side, the planes are the grid's size.
  const sigma = (scaleF * short) / cell

  if (mode === 'cast') {
    /* ---- MSRCR — per-channel comparison + the color-restoration term ----
     *  Each channel is judged against its own surroundings, so a scene that
     *  is blue everywhere loses the blue; the restoration term keeps the
     *  channel's own share of the light in the response. */
    msrInto(msrR!, avgR!, sw, sh, sigma)
    msrInto(msrG!, avgG!, sw, sh, sigma)
    msrInto(msrB!, avgB!, sw, sh, sigma)
    for (let i = 0; i < n; i++) {
      const sum = avgR![i]! + avgG![i]! + avgB![i]!
      resp![i * 3] =
        log1pT((RESTORE_GAIN * avgR![i]!) / (sum + RESTORE_EPS)) *
        (log1p255(avgR![i]!) - msrR![i]!)
      resp![i * 3 + 1] =
        log1pT((RESTORE_GAIN * avgG![i]!) / (sum + RESTORE_EPS)) *
        (log1p255(avgG![i]!) - msrG![i]!)
      resp![i * 3 + 2] =
        log1pT((RESTORE_GAIN * avgB![i]!) / (sum + RESTORE_EPS)) *
        (log1p255(avgB![i]!) - msrB![i]!)
    }
    const { mean, dev } = meanDev(resp!)
    const lo = mean - win * dev
    const span = 2 * win * dev

    for (let y = 0; y < H; y++) {
      const y0 = latY0![y]
      const y1 = latY1![y]
      const wy = latYF![y]
      const rowA = y0 * sw
      const rowB = y1 * sw
      let p = y * W * 4
      for (let x = 0; x < W; x++, p += 4) {
        if (!d[p + 3]) continue
        const x0 = latX0![x]
        const x1 = latX1![x]
        const wx = latXF![x]
        const sum = d[p] + d[p + 1] + d[p + 2]
        // Four-cell bilinear msr sample per channel, the restored response,
        // the window mapping, and the Strength mix back over the original.
        const wA = (1 - wx) * (1 - wy)
        const wB = wx * (1 - wy)
        const wC = (1 - wx) * wy
        const wD = wx * wy
        for (let ch = 0; ch < 3; ch++) {
          const m = ch === 0 ? msrR! : ch === 1 ? msrG! : msrB!
          const msr =
            m[rowA + x0]! * wA + m[rowA + x1]! * wB + m[rowB + x0]! * wC + m[rowB + x1]! * wD
          const o = d[p + ch]
          const v = crExact(o, sum) * (LOG1P_BYTE[o]! - msr)
          const out = Math.min(1, Math.max(0, (v - lo) / span)) * 255
          d[p + ch] = o + (out - o) * mix
        }
      }
    }
  } else {
    /* ---- MSRCP — intensity-only, one gain per pixel ----
     *  The comparison runs on the channel-average intensity and the gain is
     *  capped so no channel passes white (and never past GAIN_CAP), so hue
     *  and saturation survive. */
    for (let i = 0; i < n; i++) avgC![i] = (avgR![i]! + avgG![i]! + avgB![i]!) / 3
    msrInto(msrI!, avgC!, sw, sh, sigma)
    for (let i = 0; i < n; i++) keepT![i] = log1p255(avgC![i]!) - msrI![i]!
    const { mean, dev } = meanDev(keepT!)
    const lo = mean - win * dev
    const span = 2 * win * dev

    for (let y = 0; y < H; y++) {
      const y0 = latY0![y]
      const y1 = latY1![y]
      const wy = latYF![y]
      const rowA = y0 * sw
      const rowB = y1 * sw
      let p = y * W * 4
      for (let x = 0; x < W; x++, p += 4) {
        if (!d[p + 3]) continue
        const x0 = latX0![x]
        const x1 = latX1![x]
        const wx = latXF![x]
        const r = d[p]
        const g = d[p + 1]
        const b = d[p + 2]
        const sum = r + g + b
        const wA = (1 - wx) * (1 - wy)
        const wB = wx * (1 - wy)
        const wC = (1 - wx) * wy
        const wD = wx * wy
        const msr =
          msrI![rowA + x0]! * wA +
          msrI![rowA + x1]! * wB +
          msrI![rowB + x0]! * wC +
          msrI![rowB + x1]! * wD
        const v = LOG1P_SUM[sum]! - msr
        const out = Math.min(1, Math.max(0, (v - lo) / span)) * 255
        // One gain per pixel — capped at GAIN_CAP, capped so no channel
        // passes white, capped so the average lands at the mapped tone —
        // then the Strength mix pulls it back toward 1 (untouched).
        const gain =
          1 +
          (Math.min(GAIN_CAP, 255 / Math.max(r, g, b, 1), (out * 3) / Math.max(sum, 3)) - 1) * mix
        d[p] = r * gain
        d[p + 1] = g * gain
        d[p + 2] = b * gain
      }
    }
  }

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}
