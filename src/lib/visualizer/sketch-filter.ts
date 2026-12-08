/**
 * Sketch — Vayce's "Sketch Effect" picture tool (IMG-155), rebuilt as a
 * Spectra color stage.
 *
 * The picture re-draws itself as a pencil sketch, the site's own pipeline
 * (transcribed 1:1 from its published algorithm bundle):
 *
 *   1. Graphite shading — the Rec.601 gamma luma (0.299/0.587/0.114)
 *      inverts, a separable box blur (moving-window sums, clamped edges,
 *      integer division) smooths it at the Softness radius (the site's own
 *      max(1, softness) floor), and a color-dodge turns the pair into the
 *      pencil tones: blurred === 255 → white, else min(255, 256·tone /
 *      (255 − blurred)). Dark surroundings dodge their contents up toward
 *      white — the classic graphite look, drawn the site's way.
 *   2. Contour lines — the luma box-blurred at radius 1 minus radius 4
 *      (a cheap local edge detector), scaled by contours/100·15 and
 *      inverted into a 0..255 line map; the difference multiplies the
 *      shading so lines ink over the drawing.
 *   3. Hatching grain — a seeded mulberry32 noise field (every byte
 *      prng()·255), averaged along the 45° diagonal over a radius-8
 *      window (the site's directional stroke pass) — pencil strokes laid
 *      across the paper. The hatch blends toward white proportionally to
 *      how dark each pixel already is × texture/100, so the pencil
 *      "catches" in the shading and the highlights stay clean.
 *   4. Combine — paper-white lerped to the dodge tones by shading/100,
 *      multiplied by the contour map.
 *   5. Tone — the site's own final pass: brightness (clamped −50..50,
 *      ×2.55) and contrast (clamped −50..50, ×2, the 259/(259−2·contrast)
 *      curve) around 128.
 *   6. Paper — the tone lerps toward the paper tint scaled by itself
 *      (tint·tone/255) by paperMix/100 — the paper colors the drawing
 *      without darkening it — and the alpha returns untouched.
 *
 * Vayce publishes the dials with the tool page's own ranges and defaults
 * (Shading 75, Contours 85, Softness 3, Texture 60, Brightness 10,
 * Contrast 20, Paper Tint #f7f3e8, Paper Mix 30); the texture seed the
 * site re-rolls per session ("New texture seed") is pinned at the site's
 * own factory 1, so preview and export agree pixel-exactly — the house
 * determinism rule.
 *
 * Spectra adds the studio output dial every filter card shares:
 *   · Mix 0..100% — how much of the finished drawing lands over the
 *     original picture (0 = untouched, byte-identical to the pass being
 *     skipped). The factory 100 is the published look.
 *
 * Position: directly after the Posterize print, the last color stage —
 * the pencil draws over the finished print (and every look beneath);
 * the texture / phosphor / contour / dither layers that follow stay the
 * outermost print. Skipped on transparent backgrounds like every
 * full-frame filter; alpha-0 pixels pass untouched (their tone still
 * feeds the blur neighborhoods, but nothing is written over them);
 * deterministic: same (frame, config) → same pixels.
 *
 * Cost & exactness notes:
 *   · Every plane is an exact integer port of the site's: the box blurs
 *     sum small integers (≤ 17×255) in order and divide with |0 —
 *     bit-identical to the site's loop for every pixel.
 *   · The 45° diagonal offsets are precomputed per pass — for integer
 *     pixel coordinates Math.round(x + l·cosθ) === x + Math.round(l·cosθ)
 *     exactly here (the fractional parts l·cos45° sit ≥ 0.036 from any
 *     half-integer boundary, vastly beyond the float64 sum's ≤ 2⁻⁴¹
 *     error), so the sample positions are bit-identical to the site's
 *     per-pixel Math.round while the hot loop stays integer.
 *   · The noise + hatch fields depend only on (x, y) and the pinned seed
 *     — built once per size into Uint8 planes (bit-identical to
 *     per-frame recomputation).
 *   · The brightness/contrast pass is a 256-entry table over the tone
 *     byte (the site's formula evaluated at each byte — identical since
 *     the tone is an integer there), rebuilt only when the dials move.
 */
import type { RenderContext, SketchFilterConfig } from './types'
import { getWork, resetWork } from './filter-utils'

/* -------------------------------- the spec -------------------------------- */

/** The site's own code default when no paper tint parses — its fallback. */
const FALLBACK_PAPER = { r: 244, g: 239, b: 230 } // '#f4efe6'
/** The site's own factory texture seed ("New texture seed" re-rolls it). */
const SEED = 1
/** The site's directional stroke pass: 45°, radius 8. */
const HATCH_ANGLE_DEG = 45
const HATCH_RADIUS = 8
/** The site's contour detector blur pair. */
const CONTOUR_BLURS = [1, 4] as const

const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v

/** The site's tint parser — 6-hex or the '#f4efe6' fallback. */
function parsePaper(color: string): { r: number; g: number; b: number } {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    const body = color.slice(1)
    const r = parseInt(body.slice(0, 2), 16)
    const g = parseInt(body.slice(2, 4), 16)
    const b = parseInt(body.slice(4, 6), 16)
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return { r, g, b }
  }
  return FALLBACK_PAPER
}

/* --------------------------- the site's own math --------------------------- */

/** The site's seeded PRNG — mulberry32, verbatim expressions. */
function makePrng(seed: number): () => number {
  let t = seed >>> 0
  return () => {
    t += 1831565813
    let e = t
    e = Math.imul(e ^ (e >>> 15), e | 1)
    e ^= e + Math.imul(e ^ (e >>> 7), e | 61)
    return ((e ^ (e >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The site's separable integer box blur — one moving-window sum per row
 * (clamped edges, integer division), then the same down the columns.
 * Requires radius ≥ 1 (every call site's own floor). Writes into `out`;
 * `tmp` is scratch of the same size.
 */
function boxBlur(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
  out: Uint8Array,
  tmp: Uint8Array,
): void {
  const win = 2 * radius + 1
  // horizontal pass, row by row
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let i = -radius; i <= radius; i++) {
      const x = i < 0 ? 0 : i > w - 1 ? w - 1 : i
      sum += src[row + x]!
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = (sum / win) | 0
      const add = x + radius + 1 > w - 1 ? w - 1 : x + radius + 1
      const sub = x - radius < 0 ? 0 : x - radius
      sum += src[row + add]! - src[row + sub]!
    }
  }
  // vertical pass, column by column
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let i = -radius; i <= radius; i++) {
      const y = i < 0 ? 0 : i > h - 1 ? h - 1 : i
      sum += tmp[y * w + x]!
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = (sum / win) | 0
      const add = y + radius + 1 > h - 1 ? h - 1 : y + radius + 1
      const sub = y - radius < 0 ? 0 : y - radius
      sum += tmp[add * w + x]! - tmp[sub * w + x]!
    }
  }
}

/** Per-size cached 45° sample offsets — see the exactness note above. */
interface HatchOffsets {
  xs: Int32Array // 2·radius+1 entries — Math.round(l·cos θ)
  ys: Int32Array // Math.round(l·sin θ)
}
let hatchOffsets: HatchOffsets | null = null

function getHatchOffsets(): HatchOffsets {
  if (hatchOffsets) return hatchOffsets
  const rad = (HATCH_ANGLE_DEG * Math.PI) / 180
  const cs = Math.cos(rad)
  const sn = Math.sin(rad)
  const n = 2 * HATCH_RADIUS + 1
  const xs = new Int32Array(n)
  const ys = new Int32Array(n)
  for (let l = -HATCH_RADIUS; l <= HATCH_RADIUS; l++) {
    xs[l + HATCH_RADIUS] = Math.round(l * cs)
    ys[l + HATCH_RADIUS] = Math.round(l * sn)
  }
  hatchOffsets = { xs, ys }
  return hatchOffsets
}

/**
 * The site's directional stroke pass — every pixel averages the noise
 * along the 45° diagonal (clamped to the frame), integer division.
 * The frame interior takes the branch-free fast path: every one of the
 * 17 samples is in-bounds there, so the site's sample count is the
 * constant 17 and the (sum/17)|0 write is bit-identical; the border
 * ring keeps the site's own checked loop.
 */
function lineIntegral(
  src: Uint8Array,
  w: number,
  h: number,
  out: Uint8Array,
): void {
  const { xs, ys } = getHatchOffsets()
  const n = xs.length
  const rowOff = new Int32Array(n)
  for (let j = 0; j < n; j++) rowOff[j] = ys[j]! * w
  const x0 = HATCH_REACH
  const x1 = w - HATCH_REACH
  const y0 = HATCH_REACH
  const y1 = h - HATCH_REACH
  for (let y = 0; y < h; y++) {
    const row = y * w
    const interior = y >= y0 && y < y1
    for (let x = 0; x < w; x++) {
      if (interior && x >= x0 && x < x1) {
        let sum = 0
        for (let j = 0; j < n; j++) sum += src[row + rowOff[j]! + x + xs[j]!]!
        out[row + x] = (sum / n) | 0
      } else {
        let sum = 0
        let count = 0
        for (let j = 0; j < n; j++) {
          const sx = x + xs[j]!
          const sy = y + ys[j]!
          if (sx >= 0 && sx < w && sy >= 0 && sy < h) {
            sum += src[sy * w + sx]!
            count++
          }
        }
        out[row + x] = (sum / count) | 0
      }
    }
  }
}

/* ------------------------------ the scratch -------------------------------- */

/** Per-size planes — grown once, reused every frame (the house
 *  zero-alloc-after-warm-up rule). */
interface Scratch {
  luma: Uint8Array // the site's S — Rec.601 gamma luma
  alpha: Uint8Array // the site's C — the alpha channel copy
  inv: Uint8Array // the site's w — 255 − luma
  blurTmp: Uint8Array // box-blur scratch plane
  dodge: Uint8Array // the site's E — the color-dodge tones (→ the tone)
  blur1: Uint8Array // the site's D — radius-1 luma blur (→ the contour map)
  blur4: Uint8Array // the site's O — radius-4 luma blur
  noise: Uint8Array // the site's seeded noise field
  hatch: Uint8Array // the site's j — the noise averaged along the diagonal
  fieldsReady: boolean // noise + hatch built for this size + seed
  orig: Uint8Array // the untouched snapshot (RGBA) — the Mix lerp's source
  toneLut: Uint8Array // brightness/contrast table
  lutKey: number // (contrast + 50)·101 + (brightness + 50) when built
  combineLut: Float64Array // 255 + (e−255)·shading, per dodge byte
  combineKey: number // the shading byte pattern (shading·1000|0) when built
  paperR: Float64Array // paper tint · tone / 255, per tone byte (float64 —
  paperG: Float64Array //   the site's own i values, same expression)
  paperB: Float64Array
  paperKey: number // packed (tint rgb + mix) when built
}

const scratches = new Map<string, Scratch>()

function getScratch(w: number, h: number): Scratch {
  const key = `${w}x${h}`
  let s = scratches.get(key)
  if (!s) {
    const n = w * h
    s = {
      luma: new Uint8Array(n),
      alpha: new Uint8Array(n),
      inv: new Uint8Array(n),
      blurTmp: new Uint8Array(n),
      dodge: new Uint8Array(n),
      blur1: new Uint8Array(n),
      blur4: new Uint8Array(n),
      noise: new Uint8Array(n),
      hatch: new Uint8Array(n),
      fieldsReady: false,
      orig: new Uint8Array(n * 4),
      toneLut: new Uint8Array(256),
      lutKey: -1,
      combineLut: new Float64Array(256),
      combineKey: -1,
      paperR: new Float64Array(256),
      paperG: new Float64Array(256),
      paperB: new Float64Array(256),
      paperKey: -1,
    }
    scratches.set(key, s)
  }
  return s
}

/** Build the hatching fields once per size (SEED is pinned — the values
 *  are bit-identical to per-frame recomputation). */
function buildFields(s: Scratch, w: number, h: number): void {
  const prng = makePrng(SEED)
  const { noise } = s
  for (let i = 0; i < noise.length; i++) noise[i] = prng() * 255 | 0
  lineIntegral(noise, w, h, s.hatch)
  s.fieldsReady = true
}

/** The hatch diameter's rounded reach — the interior fast path is valid
 *  wherever x ± maxOffset and y ± maxOffset stay in-frame. */
const HATCH_REACH = Math.max(
  Math.abs(Math.round(-HATCH_RADIUS * Math.cos((HATCH_ANGLE_DEG * Math.PI) / 180))),
  Math.abs(Math.round(HATCH_RADIUS * Math.cos((HATCH_ANGLE_DEG * Math.PI) / 180))),
  Math.abs(Math.round(-HATCH_RADIUS * Math.sin((HATCH_ANGLE_DEG * Math.PI) / 180))),
  Math.abs(Math.round(HATCH_RADIUS * Math.sin((HATCH_ANGLE_DEG * Math.PI) / 180))),
)

/** The brightness/contrast table — the site's formula evaluated at each
 *  tone byte (rebuilt only when the dials move; the key packs both). */
function getToneLut(s: Scratch, brightness: number, contrast: number): Uint8Array {
  const key = (contrast + 50) * 101 + (brightness + 50)
  if (s.lutKey !== key) {
    const f = clamp(brightness, -50, 50) * 2.55
    const c = clamp(contrast, -50, 50) * 2
    const l = (259 * (c + 255)) / (255 * (259 - c))
    for (let p = 0; p < 256; p++) {
      s.toneLut[p] = clamp((l * (p - 128) + 128 + f) | 0, 0, 255)
    }
    s.lutKey = key
  }
  return s.toneLut
}

/** The combine lerp term per dodge byte — 255 + (e−255)·shading, the
 *  site's own expression at each byte (rebuilt when the dial moves). */
function getCombineLut(s: Scratch, shading: number): Float64Array {
  const key = (shading * 1000) | 0
  if (s.combineKey !== key) {
    for (let e = 0; e < 256; e++) s.combineLut[e] = 255 + (e - 255) * shading
    s.combineKey = key
  }
  return s.combineLut
}

/** The paper tint term per tone byte — tint·tone/255, the site's own i
 *  values at each byte, per channel (rebuilt when tint or mix moves). */
function getPaperLut(
  s: Scratch,
  paper: { r: number; g: number; b: number },
): void {
  const key = (paper.r << 16) | (paper.g << 8) | paper.b
  if (s.paperKey !== key) {
    for (let v = 0; v < 256; v++) {
      s.paperR[v] = (paper.r * v) / 255
      s.paperG[v] = (paper.g * v) / 255
      s.paperB[v] = (paper.b * v) / 255
    }
    s.paperKey = key
  }
}

/* -------------------------------- the pass -------------------------------- */

export function drawSketchFilter(
  rc: RenderContext,
  cfg: SketchFilterConfig | undefined,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  const shading = clamp(cfg.shading ?? 75, 0, 100) / 100
  const contours = clamp(cfg.contours ?? 85, 0, 100)
  const softness = Math.max(1, cfg.softness ?? 3) // the site's own floor
  const texture = clamp(cfg.texture ?? 60, 0, 100) / 100
  const paperMix = clamp(cfg.paperMix ?? 30, 0, 100) / 100
  const paper = parsePaper(cfg.paperColor ?? '#f7f3e8')

  // Mix — how much of the finished drawing lands over the original.
  // 0 = untouched, byte-identical to the pass being skipped.
  const mix = Math.min(100, Math.max(0, cfg.mix ?? 100)) / 100
  if (mix <= 0.001) return

  // snapshot → sketch → draw back (the house pattern)
  const work = getWork('sketch:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  const s = getScratch(W, H)
  const { luma, alpha, inv, blurTmp, dodge, blur1, blur4, orig } = s
  orig.set(d) // the untouched picture — the Mix lerp's source
  const n = W * H

  // 1. luma + alpha — the site's Rec.601 gamma coefficients, |0 per byte
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    alpha[i] = d[p + 3]!
    luma[i] = (0.299 * d[p]! + 0.587 * d[p + 1]! + 0.114 * d[p + 2]!) | 0
    inv[i] = 255 - luma[i]!
  }

  // 2. graphite shading — the inverted tones blur at the Softness radius,
  //    then color-dodge into the pencil tones
  boxBlur(inv, W, H, softness, dodge, blurTmp)
  for (let i = 0; i < n; i++) {
    const b = dodge[i]!
    dodge[i] = b === 255 ? 255 : Math.min(255, ((luma[i]! << 8) / (255 - b)) | 0)
  }

  // 3. contour lines — the radius-1 minus radius-4 blur difference,
  //    scaled by the dial and inverted into the line map (in place of D)
  boxBlur(luma, W, H, CONTOUR_BLURS[0], blur1, blurTmp)
  boxBlur(luma, W, H, CONTOUR_BLURS[1], blur4, blurTmp)
  const a = (contours / 100) * 15
  for (let i = 0; i < n; i++) {
    const diff = (blur1[i]! - blur4[i]!) * a
    blur1[i] = clamp(255 - (diff > 0 ? diff : 0), 0, 255)
  }

  // 4. hatching grain — the cached seeded field (built on first use)
  if (texture > 0 && !s.fieldsReady) buildFields(s, W, H)
  const hatch = texture > 0 ? s.hatch : null

  // 5. combine + tone + paper — one loop, writing the finished drawing
  const lut = getToneLut(s, cfg.brightness ?? 10, cfg.contrast ?? 20)
  const combineLut = getCombineLut(s, shading)
  getPaperLut(s, paper)
  const paperR = s.paperR
  const paperG = s.paperG
  const paperB = s.paperB
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (alpha[i]! < 10) continue // alpha-0 pixels pass untouched
    // paper-white lerped to the dodge tones by the shading dial,
    // multiplied by the contour map — the site's combine line
    let tone = (combineLut[dodge[i]!]! * blur1[i]!) / 255
    if (hatch) {
      const dark = (255 - tone) / 255
      tone = (tone * (255 + (hatch[i]! - 255) * (dark * texture))) / 255
    }
    tone = lut[tone | 0]! // the tone pass at the byte (the site's |0)
    // the paper tint scaled by the tone, blended in by the mix dial —
    // the site's float lerp truncated to the byte
    const r = (tone + (paperR[tone]! - tone) * paperMix) | 0
    const g = (tone + (paperG[tone]! - tone) * paperMix) | 0
    const b = (tone + (paperB[tone]! - tone) * paperMix) | 0
    // Mix — the finished drawing lands over the original as a plain lerp
    // (the house output dial; at the factory 100 the bytes are unchanged)
    d[p] = orig[p]! + (r - orig[p]!) * mix
    d[p + 1] = orig[p + 1]! + (g - orig[p + 1]!) * mix
    d[p + 2] = orig[p + 2]! + (b - orig[p + 2]!) * mix
    d[p + 3] = alpha[i]!
  }

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}
