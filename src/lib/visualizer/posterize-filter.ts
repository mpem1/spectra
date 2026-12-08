/**
 * Posterize — Vayce's "Comic Book Effect" picture tool (IMG-022), rebuilt
 * as a Spectra color stage under the name the user gave it.
 *
 * The frame reads as a printed comic page, built the site's own way:
 *
 *   1. Kuwahara smooth (radius 2, the site's variance-minimizing
 *      quadrant filter) — regions flatten into cel-shaded blocks while
 *      edges stay put, the "painted" base of the look.
 *   2. Contrast + color punch — the site's own contrast curve
 *      ((c−128)·(1+contrast/100·1.6)) and a chroma expansion around the
 *      Rec.601 luma (saturation ×(1+punch/100·1.55)).
 *   3. Palette grade — the look's own tint: pulp warms the print,
 *      pop pushes channels away from the darkest, manga maps to
 *      paper/gray tones, neon tints by luminance band.
 *   4. Posterize — every channel snaps to the look's level count
 *      (round(v/255·(levels−1))·255/(levels−1), levels 2..10).
 *   5. Ink outlines — Sobel magnitude of the box-blurred (radius 2)
 *      luma, dilated one pixel, thresholded with a 25-unit soft ramp;
 *      near-black regions ink over too (luma <0.15 full, <0.25 ramp).
 *      The ink strength quantizes to 0 / ½ / 1 (the site's own
 *      quantization) times the ink amount, and lerps toward the look's
 *      ink color.
 *   6. Halftone dots — the site's rotated-grid screen printed with
 *      MULTIPLY-composited circles: CMYK layers at 15°/75°/0°/45° with
 *      the site's own ink colors and misregistration offsets, or a
 *      single 45° ink screen. Dot radius follows the sampled channel
 *      darkness (v^0.82 · max radius) so the dots shade the picture.
 *   7. Paper texture — the site's seeded grain: 2px-block grain, a
 *      sine paper weave, 16px blotches, a radial print darkening and
 *      rare ink flecks; manga/pulp palettes get the extra yellow shift.
 *
 * Vayce publishes three controls (their tool page's own ranges and
 * defaults) — the Comic look select (six presets, each carrying its own
 * poster levels / ink / dots / palette / print feel), Effect Strength
 * 0..100 default 86 ("Lower keeps more of the photo. Higher makes it
 * more illustrated.") and Printed Texture 0..100 default 58 ("Controls
 * halftone dots, paper grain, and slight print offset."). Every internal
 * dial derives from those three by the site's own scaling memo — poster
 * levels lerp from 9 at strength 0 down to the preset's count at 100,
 * ink amount rides 35%..108% of the preset, sensitivity lerps 18..preset,
 * punch and contrast scale by strength, halftone/dots/texture by the
 * texture dial (≤2% prints no dots or grain at all). The texture seed
 * the site re-rolls per session ("Refresh texture") is pinned, so
 * preview and export agree frame-exactly — the house determinism rule.
 *
 * Position: directly after the Threshold stencil in the color stage —
 * the ink lines, poster color and halftone dots re-materialize the
 * stencil print (and every graded look beneath) into a printed comic
 * page; the texture / phosphor / contour / dither layers that follow
 * stay the outermost print. Skipped on transparent backgrounds like
 * every full-frame filter; the comic pass skips alpha-0 pixels and the
 * halftone/texture passes skip alpha <10 (the site's own skips).
 * Deterministic: same (frame, config) → same pixels.
 *
 * Cost & exactness notes (this is the heaviest color stage):
 *   · The Kuwahara runs as a window-sum dynamic program instead of the
 *     site's 36-sample-per-pixel loop: every window sum here is a sum of
 *     small integers (≤9×255 per channel, ≤9×65025 per square), and such
 *     sums are EXACT in float64/int32 regardless of association order —
 *     so the means, variances, quadrant choices and output bytes are
 *     bit-identical to the site's own loop, at a fraction of the work
 *     (each 3×3 window is summed once and read by up to four pixels).
 *   · The paper weave, grain, blotch and fleck fields depend only on
 *     (x, y) and the pinned seed — computed once per size into float64
 *     planes (bit-identical to per-frame recomputation).
 *   · The dot radius factor v^0.82 is a 256-entry table over the sampled
 *     byte (pow of the exact same float), and fully-inside dot pixels
 *     skip the coverage sqrt (coverage is clamped to 1 there anyway).
 *   · The ONE deliberate divergence from the site's pixels: the halftone
 *     circles rasterize in-buffer with a canvas-style coverage falloff
 *     instead of Skia's arc fill — same multiply composite, same radii,
 *     the AA ring may differ by a subpixel. Everything else is verified
 *     byte-exact against the site's own transcribed algorithm.
 */
import type { PosterizeFilterConfig, PosterizeLook, RenderContext } from './types'
import { getWork, resetWork } from './filter-utils'

/* ------------------------------- the spec -------------------------------- */

/** One Vayce look preset — the site's own P table, verbatim. */
interface LookSpec {
  posterLevels: number
  inkAmount: number
  edgeSensitivity: number
  colorPunch: number
  contrast: number
  halftone: number
  dotScale: number
  printOffset: number
  paperTexture: number
  palette: 'original' | 'pop' | 'manga' | 'pulp' | 'neon'
  dotMode: 'shadow' | 'cmyk'
  inkColor: string
}

const LOOKS: Record<PosterizeLook, LookSpec> = {
  'classic-comic': {
    posterLevels: 5,
    inkAmount: 78,
    edgeSensitivity: 38,
    colorPunch: 55,
    contrast: 18,
    halftone: 42,
    dotScale: 34,
    printOffset: 8,
    paperTexture: 24,
    palette: 'original',
    dotMode: 'shadow',
    inkColor: '#111827',
  },
  'pop-art': {
    posterLevels: 4,
    inkAmount: 65,
    edgeSensitivity: 45,
    colorPunch: 88,
    contrast: 30,
    halftone: 62,
    dotScale: 40,
    printOffset: 14,
    paperTexture: 18,
    palette: 'pop',
    dotMode: 'cmyk',
    inkColor: '#0f172a',
  },
  'manga-ink': {
    posterLevels: 3,
    inkAmount: 92,
    edgeSensitivity: 30,
    colorPunch: 0,
    contrast: 42,
    halftone: 58,
    dotScale: 30,
    printOffset: 0,
    paperTexture: 28,
    palette: 'manga',
    dotMode: 'shadow',
    inkColor: '#09090b',
  },
  'sunday-print': {
    posterLevels: 6,
    inkAmount: 58,
    edgeSensitivity: 52,
    colorPunch: 38,
    contrast: 8,
    halftone: 48,
    dotScale: 48,
    printOffset: 26,
    paperTexture: 52,
    palette: 'pulp',
    dotMode: 'cmyk',
    inkColor: '#2a1e16',
  },
  'noir-pulp': {
    posterLevels: 4,
    inkAmount: 88,
    edgeSensitivity: 34,
    colorPunch: 25,
    contrast: 50,
    halftone: 34,
    dotScale: 28,
    printOffset: 5,
    paperTexture: 40,
    palette: 'pulp',
    dotMode: 'shadow',
    inkColor: '#0b0b0b',
  },
  'neon-hero': {
    posterLevels: 5,
    inkAmount: 70,
    edgeSensitivity: 42,
    colorPunch: 94,
    contrast: 26,
    halftone: 38,
    dotScale: 32,
    printOffset: 10,
    paperTexture: 10,
    palette: 'neon',
    dotMode: 'cmyk',
    inkColor: '#16051f',
  },
}

/** Texture seed — the site rolls a fresh one per session and its Refresh
 *  texture button re-rolls it; the port pins one constant so the grain,
 *  blotches and flecks sit at the same place every frame and every render. */
const SEED = 305441741

/** Dot radius table — radiusFactor(byte) = (1 − byte/255)^0.82, the site's
 *  exact expression precomputed per byte (the sampled channel value is
 *  always 1 − byte/255, so the table is bit-identical to recomputing). */
const RADIUS_LUT: Float64Array = (() => {
  const lut = new Float64Array(256)
  for (let b = 0; b < 256; b++) lut[b] = Math.pow(1 - b / 255, 0.82)
  return lut
})()

/** The site's own strength/texture scaling memo, resolved to the internal
 *  dial set the passes consume (their exact clamps and lerp anchors). */
interface Resolved {
  posterLevels: number
  inkAmount: number
  edgeSensitivity: number
  colorPunch: number
  contrast: number
  halftone: number
  dotScale: number
  printOffset: number
  paperTexture: number
  dotMode: 'none' | 'shadow' | 'cmyk'
  palette: LookSpec['palette']
  inkColor: string
}

function resolveParams(cfg: PosterizeFilterConfig): Resolved {
  const look = LOOKS[cfg.look] ?? LOOKS['classic-comic']
  const t = Math.min(100, Math.max(0, cfg.strength ?? 86)) / 100
  const n = Math.min(100, Math.max(0, cfg.texture ?? 58)) / 100
  const lerp = (a: number, b: number, k: number) => a + (b - a) * k
  const cl = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
  const round = Math.round
  return {
    posterLevels: cl(round(lerp(9, look.posterLevels, t)), 2, 10),
    inkAmount: cl(round(look.inkAmount * lerp(0.35, 1.08, t)), 0, 100),
    edgeSensitivity: cl(round(lerp(18, look.edgeSensitivity, t)), 0, 100),
    colorPunch: cl(round(look.colorPunch * t), 0, 100),
    contrast: cl(round(look.contrast * t), -50, 60),
    halftone: cl(round(look.halftone * n * Math.max(0.45, t)), 0, 100),
    dotScale: look.dotScale,
    printOffset: cl(round(look.printOffset * n), 0, 100),
    paperTexture: cl(round(look.paperTexture * n), 0, 100),
    dotMode: n <= 0.02 ? 'none' : look.dotMode,
    palette: look.palette,
    inkColor: look.inkColor || '#111827',
  }
}

/* --------------------------- the site's own math --------------------------- */

/** The site's integer hash — three-input, pure imul mixing. */
function hash3(a: number, b: number, c: number): number {
  let r = (c >>> 0) ^ Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263)
  r = Math.imul(r ^ (r >>> 13), 1274126177)
  r = (r ^ (r >>> 16)) >>> 0
  return r / 4294967295
}

/** The site's smoothstep (clamped, cubic). */
function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / Math.max(1e-5, e1 - e0)))
  return t * t * (3 - 2 * t)
}

function hexRgb(hex: string): { r: number; g: number; b: number } {
  let s = String(hex || '').trim()
  const fallback = { r: 17, g: 24, b: 39 }
  if (!s) return fallback
  if (s[0] !== '#') s = `#${s}`
  if (s.length === 4) s = `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`
  const body = s.slice(1)
  if (body.length !== 6) return fallback
  const r = parseInt(body.slice(0, 2), 16)
  const g = parseInt(body.slice(2, 4), 16)
  const b = parseInt(body.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return fallback
  return { r, g, b }
}

const luma601 = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v)

/* ------------------------------ the passes -------------------------------- */

/** Per-size scratch planes — grown once, reused every frame (the house
 *  zero-alloc-after-warm-up rule). */
interface Scratch {
  copy: Uint8ClampedArray
  kuw: Uint8ClampedArray
  snap: Uint8ClampedArray
  luma: Float32Array
  tmp: Float32Array
  out: Float32Array
  edges: Float32Array
  // Kuwahara window-sum DP: int32 exact sums (≤ 9×255 per channel,
  // ≤ 9×65025 per square — both fit int32 comfortably).
  segRows: Int32Array[] // ring of 5, row % 5 — per-row 3-px segment sums (w anchors × 6)
  planes: Int32Array[] // ring of 3, row % 3 — 3×3 window sums anchored at (row, col)
  // Texture fields — depend only on (x, y) and the pinned SEED, built once.
  weave: Float64Array // full res
  grain: Float64Array // half res (x>>1, y>>1)
  blotch: Float64Array // 1/16 res (x>>4, y>>4)
  speck: Float64Array // full res
  fieldsReady: boolean
}

const scratches = new Map<string, Scratch>()

function getScratch(w: number, h: number): Scratch {
  const key = `${w}x${h}`
  let s = scratches.get(key)
  if (!s) {
    const n = w * h
    const anchors = Math.max(0, w - 2)
    s = {
      copy: new Uint8ClampedArray(n * 4),
      kuw: new Uint8ClampedArray(n * 4),
      snap: new Uint8ClampedArray(n * 4),
      luma: new Float32Array(n),
      tmp: new Float32Array(n),
      out: new Float32Array(n),
      edges: new Float32Array(n),
      segRows: [0, 1, 2, 3, 4].map(() => new Int32Array(anchors * 6)),
      planes: [0, 1, 2].map(() => new Int32Array(anchors * 6)),
      weave: new Float64Array(n),
      grain: new Float64Array((((w - 1) >> 1) + 1) * (((h - 1) >> 1) + 1)),
      blotch: new Float64Array((((w - 1) >> 4) + 1) * (((h - 1) >> 4) + 1)),
      speck: new Float64Array(n),
      fieldsReady: false,
    }
    scratches.set(key, s)
  }
  return s
}

/** Build the texture fields once per size (SEED is pinned — the values are
 *  bit-identical to per-frame recomputation). */
function buildFields(s: Scratch, w: number, h: number): void {
  const { weave, grain, blotch, speck } = s
  const hw = ((w - 1) >> 1) + 1
  const bw = ((w - 1) >> 4) + 1
  const blotchSeed = SEED ^ 2654435769
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p++) {
      weave[p] = Math.sin(x * 0.15 + y * 0.05 + SEED) * Math.cos(x * 0.05 - y * 0.15)
      speck[p] = hash3(x, y, SEED ^ 2246822507)
    }
  }
  for (let gy = 0; gy < ((h - 1) >> 1) + 1; gy++) {
    for (let gx = 0; gx < hw; gx++) {
      grain[gy * hw + gx] = hash3(gx, gy, SEED) - 0.5
    }
  }
  for (let by = 0; by < ((h - 1) >> 4) + 1; by++) {
    for (let bx = 0; bx < bw; bx++) {
      blotch[by * bw + bx] = hash3(bx, by, blotchSeed) - 0.5
    }
  }
  s.fieldsReady = true
}

/** The site's separable box blur with clamped edges (duplicates counted). */
function boxBlur(src: Float32Array, tmp: Float32Array, out: Float32Array, w: number, h: number, r: number): void {
  // horizontal: src → tmp
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let k = -r; k <= r; k++) sum += src[row + Math.min(w - 1, Math.max(0, k))]!
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / (2 * r + 1)
      const add = Math.min(w - 1, Math.max(0, x + r + 1))
      const sub = Math.min(w - 1, Math.max(0, x - r))
      sum += src[row + add]! - src[row + sub]!
    }
  }
  // vertical: tmp → out
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let k = -r; k <= r; k++) sum += tmp[Math.min(h - 1, Math.max(0, k)) * w + x]!
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * r + 1)
      const add = Math.min(h - 1, Math.max(0, y + r + 1))
      const sub = Math.min(h - 1, Math.max(0, y - r))
      sum += tmp[add * w + x]! - tmp[sub * w + x]!
    }
  }
}

/** The site's Sobel magnitude on the blurred luma (border stays 0). */
function sobel(src: Float32Array, out: Float32Array, w: number, h: number): void {
  for (let y = 1; y < h - 1; y++) {
    const row = y * w
    for (let x = 1; x < w - 1; x++) {
      const a = row + x
      const tl = src[a - w - 1]!
      const tc = src[a - w]!
      const tr = src[a - w + 1]!
      const ml = src[a - 1]!
      const mr = src[a + 1]!
      const bl = src[a + w - 1]!
      const bc = src[a + w]!
      const br = src[a + w + 1]!
      const gx = -tl - 2 * ml - bl + tr + 2 * mr + br
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br
      out[a] = Math.sqrt(gx * gx + gy * gy)
    }
  }
}

/** The site's one-pixel max dilation (border stays 0 — the site dilates
 *  into a fresh zeroed plane; the scratch plane it lands in here is
 *  reused, so the border is zeroed explicitly). */
function dilate(src: Float32Array, out: Float32Array, w: number, h: number): void {
  for (let x = 0; x < w; x++) {
    out[x] = 0
    out[(h - 1) * w + x] = 0
  }
  for (let y = 0; y < h; y++) {
    out[y * w] = 0
    out[y * w + w - 1] = 0
  }
  for (let y = 1; y < h - 1; y++) {
    const row = y * w
    for (let x = 1; x < w - 1; x++) {
      const a = row + x
      let m = src[a]!
      const l = src[a - 1]!
      if (l > m) m = l
      const r = src[a + 1]!
      if (r > m) m = r
      const t = src[a - w]!
      if (t > m) m = t
      const b = src[a + w]!
      if (b > m) m = b
      const tl = src[a - w - 1]!
      if (tl > m) m = tl
      const tr = src[a - w + 1]!
      if (tr > m) m = tr
      const bl = src[a + w - 1]!
      if (bl > m) m = bl
      const br = src[a + w + 1]!
      if (br > m) m = br
      out[a] = m
    }
  }
}

/**
 * The site's Kuwahara as a window-sum dynamic program — byte-exact.
 *
 * Every 3×3 window's six sums (r, g, b, r², g², b²) are small-integer sums,
 * EXACT in int32 regardless of association order, so the per-window means
 * (sum/9 — the same float division the site does) and variances
 * (|Σx²/9 − mean²| summed R+G+B in the site's order) are bit-identical to
 * the site's own 36-sample loop, and the strict `<` tie-break keeps the
 * same quadrant order (top-left, top-right, bottom-left, bottom-right).
 * Each window is summed once and read by up to four pixels: two rolling
 * row-segment rings feed two rolling window planes per pixel row.
 * The border band (within r=2 of any edge) copies the original — the
 * site's own edge handling.
 */
function kuwahara(src: Uint8ClampedArray, out: Uint8ClampedArray, w: number, h: number, s: Scratch): void {
  const { segRows, planes } = s
  const maxAnchor = w - 3 // window column anchors run 0..w-3 (cols i..i+2)

  // One seg row = per-column 3-px segment sums of the six accumulators.
  const buildSegRow = (row: number): void => {
    const seg = segRows[row % 5]!
    const base = row * w * 4
    let sr = 0
    let sg = 0
    let sb = 0
    let ssr = 0
    let ssg = 0
    let ssb = 0
    for (let x = 0; x < 3; x++) {
      const p = base + x * 4
      const r = src[p]!
      const g = src[p + 1]!
      const b = src[p + 2]!
      sr += r
      sg += g
      sb += b
      ssr += r * r
      ssg += g * g
      ssb += b * b
    }
    seg[0] = sr
    seg[1] = sg
    seg[2] = sb
    seg[3] = ssr
    seg[4] = ssg
    seg[5] = ssb
    for (let i = 1; i <= maxAnchor; i++) {
      const pAdd = base + (i + 2) * 4
      const pSub = base + (i - 1) * 4
      const ra = src[pAdd]!
      const ga = src[pAdd + 1]!
      const ba = src[pAdd + 2]!
      const rs = src[pSub]!
      const gs = src[pSub + 1]!
      const bs = src[pSub + 2]!
      sr += ra - rs
      sg += ga - gs
      sb += ba - bs
      ssr += ra * ra - rs * rs
      ssg += ga * ga - gs * gs
      ssb += ba * ba - bs * bs
      const k = i * 6
      seg[k] = sr
      seg[k + 1] = sg
      seg[k + 2] = sb
      seg[k + 3] = ssr
      seg[k + 4] = ssg
      seg[k + 5] = ssb
    }
  }

  // One window plane = per-anchor-column 3-row window sums from three seg rows.
  const buildPlane = (anchorRow: number, plane: Int32Array): void => {
    const a = segRows[anchorRow % 5]!
    const b = segRows[(anchorRow + 1) % 5]!
    const c = segRows[(anchorRow + 2) % 5]!
    for (let i = 0; i <= maxAnchor; i++) {
      const k = i * 6
      plane[k] = a[k] + b[k] + c[k]
      plane[k + 1] = a[k + 1] + b[k + 1] + c[k + 1]
      plane[k + 2] = a[k + 2] + b[k + 2] + c[k + 2]
      plane[k + 3] = a[k + 3] + b[k + 3] + c[k + 3]
      plane[k + 4] = a[k + 4] + b[k + 4] + c[k + 4]
      plane[k + 5] = a[k + 5] + b[k + 5] + c[k + 5]
    }
  }

  if (w < 5 || h < 5) {
    // No interior — every pixel is border; copy through (the site's own
    // edge handling degenerates to identity on tiny frames).
    out.set(src)
    return
  }

  // Warm-up: pixel row y=2 needs seg rows 0..4, planeBot(0) and planeBot(1)
  // (they serve as planeTop for pixel rows 2 and 3).
  for (let row = 0; row <= 4 && row < h; row++) buildSegRow(row)
  buildPlane(0, planes[0]!)
  if (h > 3) buildPlane(1, planes[1]!)

  for (let y = 2; y <= h - 3; y++) {
    const top = planes[(y + 1) % 3]! // == planeBot(y-2)
    const bot = planes[y % 3]!
    buildPlane(y, bot)
    if (y + 3 < h) buildSegRow(y + 3) // next row's planeBot needs seg(y+3)

    const outRow = y * w
    for (let x = 2; x <= w - 3; x++) {
      const iA = (x - 2) * 6 // anchor col x-2
      const iB = x * 6 // anchor col x
      // four windows in the site's tie-break order
      let bestVar = Infinity
      let bestR = 0
      let bestG = 0
      let bestB = 0
      // q0 — top-left: plane top, anchor col x-2
      {
        const mR = top[iA] / 9
        const mG = top[iA + 1] / 9
        const mB = top[iA + 2] / 9
        const v =
          Math.abs(top[iA + 3] / 9 - mR * mR) +
          Math.abs(top[iA + 4] / 9 - mG * mG) +
          Math.abs(top[iA + 5] / 9 - mB * mB)
        if (v < bestVar) {
          bestVar = v
          bestR = mR
          bestG = mG
          bestB = mB
        }
      }
      // q1 — top-right: plane top, anchor col x
      {
        const mR = top[iB] / 9
        const mG = top[iB + 1] / 9
        const mB = top[iB + 2] / 9
        const v =
          Math.abs(top[iB + 3] / 9 - mR * mR) +
          Math.abs(top[iB + 4] / 9 - mG * mG) +
          Math.abs(top[iB + 5] / 9 - mB * mB)
        if (v < bestVar) {
          bestVar = v
          bestR = mR
          bestG = mG
          bestB = mB
        }
      }
      // q2 — bottom-left: plane bot, anchor col x-2
      {
        const mR = bot[iA] / 9
        const mG = bot[iA + 1] / 9
        const mB = bot[iA + 2] / 9
        const v =
          Math.abs(bot[iA + 3] / 9 - mR * mR) +
          Math.abs(bot[iA + 4] / 9 - mG * mG) +
          Math.abs(bot[iA + 5] / 9 - mB * mB)
        if (v < bestVar) {
          bestVar = v
          bestR = mR
          bestG = mG
          bestB = mB
        }
      }
      // q3 — bottom-right: plane bot, anchor col x
      {
        const mR = bot[iB] / 9
        const mG = bot[iB + 1] / 9
        const mB = bot[iB + 2] / 9
        const v =
          Math.abs(bot[iB + 3] / 9 - mR * mR) +
          Math.abs(bot[iB + 4] / 9 - mG * mG) +
          Math.abs(bot[iB + 5] / 9 - mB * mB)
        if (v < bestVar) {
          bestVar = v
          bestR = mR
          bestG = mG
          bestB = mB
        }
      }
      const p = (outRow + x) * 4
      out[p] = bestR
      out[p + 1] = bestG
      out[p + 2] = bestB
      out[p + 3] = src[(outRow + x) * 4 + 3]!
    }
  }

  // Border band — copy the original (the site's own edge handling).
  for (let y = 0; y < h; y++) {
    const edgeTop = y < 2
    const edgeBot = y >= h - 2
    if (!edgeTop && !edgeBot) continue
    const row = y * w * 4
    for (let x = 0; x < w; x++) {
      const p = row + x * 4
      out[p] = src[p]!
      out[p + 1] = src[p + 1]!
      out[p + 2] = src[p + 2]!
      out[p + 3] = src[p + 3]!
    }
  }
  for (let y = 2; y < h - 2; y++) {
    const row = y * w * 4
    for (const x of [0, 1, w - 2, w - 1]) {
      const p = row + x * 4
      out[p] = src[p]!
      out[p + 1] = src[p + 1]!
      out[p + 2] = src[p + 2]!
      out[p + 3] = src[p + 3]!
    }
  }
}

/** The site's palette grade — pulp warms, pop pushes away from the darkest,
 *  manga maps to paper/gray tones with ink swallowing the deepest quarter,
 *  neon tints by luminance band. Written into `out` (allocation-free). */
function paletteGrade(
  out: Float64Array,
  r: number,
  g: number,
  b: number,
  palette: LookSpec['palette'],
  lumaT: number,
  ink: { r: number; g: number; b: number },
): void {
  if (palette === 'manga') {
    const tone = lumaT > 0.72 ? 0 : lumaT > 0.42 ? 0.34 : 0.72
    // paper (246,241,226) → gray (142,142,142), then ink over the deepest
    const mr = 246 + (142 - 246) * tone
    const mg = 241 + (142 - 241) * tone
    const mb = 226 + (142 - 226) * tone
    const k = lumaT < 0.24 ? 0.55 : 0
    out[0] = mr + (ink.r - mr) * k
    out[1] = mg + (ink.g - mg) * k
    out[2] = mb + (ink.b - mb) * k
    return
  }
  if (palette === 'pulp') {
    out[0] = clamp255(r * 1.08 + 8)
    out[1] = clamp255(g * 0.98 + 4)
    out[2] = clamp255(b * 0.84)
    return
  }
  if (palette === 'pop') {
    const mx = Math.max(r, g, b)
    const mn = Math.min(r, g, b)
    const span = Math.max(1, mx - mn)
    out[0] = clamp255(r + ((r - mn) / span) * 34 - 8)
    out[1] = clamp255(g + ((g - mn) / span) * 34 - 8)
    out[2] = clamp255(b + ((b - mn) / span) * 34 - 8)
    return
  }
  if (palette === 'neon') {
    const mix = (v: number, t: number, k: number) => v + (t - v) * k
    if (lumaT < 0.36) {
      out[0] = mix(r, 255, 0.18)
      out[1] = mix(g, 54, 0.18)
      out[2] = mix(b, 168, 0.18)
      return
    }
    if (lumaT > 0.72) {
      out[0] = mix(r, 255, 0.22)
      out[1] = mix(g, 198, 0.22)
      out[2] = mix(b, 75, 0.22)
      return
    }
    out[0] = mix(r, 38, 0.14)
    out[1] = mix(g, 216, 0.14)
    out[2] = mix(b, 255, 0.14)
    return
  }
  out[0] = r
  out[1] = g
  out[2] = b
}

/** The comic pass — smooth, grade, posterize, ink (the site's main pass). */
function comicPass(d: Uint8ClampedArray, w: number, h: number, P: Resolved, s: Scratch): void {
  const { copy, kuw, luma, tmp, out, edges } = s
  copy.set(d)

  // Rec.601 luma plane → box blur radius 2 → Sobel → dilate.
  for (let i = 0, n = 0; i < copy.length; i += 4, n++) {
    luma[n] = 0.299 * copy[i]! + 0.587 * copy[i + 1]! + 0.114 * copy[i + 2]!
  }
  boxBlur(luma, tmp, out, w, h, 2)
  sobel(out, edges, w, h)
  dilate(edges, tmp, w, h)
  const edgeMag = tmp
  kuwahara(copy, kuw, w, h, s)

  const ink = hexRgb(P.inkColor)
  const levels = P.posterLevels
  const denom = 255 / (levels - 1)
  const levelsMinus = levels - 1
  const edgeThresh = 160 + (35 - 160) * (P.edgeSensitivity / 100)
  const inkAmt = P.inkAmount / 100
  const contrastK = 1 + (P.contrast / 100) * 1.6
  const punchK = 1 + (P.colorPunch / 100) * 1.55
  const palette = P.palette
  const grade = new Float64Array(3) // scratch for the palette grade
  const inkR = ink.r
  const inkG = ink.g
  const inkB = ink.b

  for (let a = 0, p = 0; a < w * h; a++, p += 4) {
    if (!d[p + 3]) continue
    // contrast on the smoothed color
    let r = clamp255((kuw[p]! - 128) * contrastK + 128)
    let g = clamp255((kuw[p + 1]! - 128) * contrastK + 128)
    let b = clamp255((kuw[p + 2]! - 128) * contrastK + 128)
    // color punch — chroma expansion around the Rec.601 luma
    const lu = luma601(r, g, b)
    r = clamp255(lu + (r - lu) * punchK)
    g = clamp255(lu + (g - lu) * punchK)
    b = clamp255(lu + (b - lu) * punchK)
    // the site reads the tone AFTER the punch, BEFORE the palette grade
    const lumaT = Math.min(1, Math.max(0, luma601(r, g, b) / 255))
    paletteGrade(grade, r, g, b, palette, lumaT, ink)
    // posterize each channel
    r = Math.round(grade[0]! / 255 * levelsMinus) * denom
    g = Math.round(grade[1]! / 255 * levelsMinus) * denom
    b = Math.round(grade[2]! / 255 * levelsMinus) * denom
    // ink outlines — Sobel edges over a 25-unit soft ramp, near-black
    // regions inked over, strength quantized to 0 / ½ / 1
    const e = edgeMag[a]!
    let k = 0
    if (e > edgeThresh + 25) k = 1
    else if (e > edgeThresh) k = (e - edgeThresh) / 25
    const dark = lumaT < 0.15 ? 1 : lumaT < 0.25 ? (0.25 - lumaT) / 0.1 : 0
    k += dark
    k = k > 0.5 ? 1 : k > 0.2 ? 0.5 : 0
    k *= inkAmt
    if (k > 0) {
      r += (inkR - r) * k
      g += (inkG - g) * k
      b += (inkB - b) * k
    }
    d[p] = clamp255(r)
    d[p + 1] = clamp255(g)
    d[p + 2] = clamp255(b)
  }
}

/** One rotated-grid dot screen multiplied into the live buffer — the
 *  in-buffer twin of the site's canvas multiply arc fill (same composite
 *  math, canvas-style coverage falloff on the AA ring; fully-inside
 *  pixels skip the coverage sqrt — the falloff clamps to 1 there). */
function dotScreen(
  d: Uint8ClampedArray,
  w: number,
  h: number,
  snap: Uint8ClampedArray,
  angleDeg: number,
  channel: 0 | 1 | 2 | 3, // c, m, y, k
  color: { r: number; g: number; b: number },
  alpha: number,
  spacing: number,
  maxRadius: number,
  offsetX: number,
  offsetY: number,
): void {
  const rad = (angleDeg * Math.PI) / 180
  const sin = Math.sin(rad)
  const cos = Math.cos(rad)
  const diag = Math.sqrt(w * w + h * h)
  const fr = color.r / 255
  const fg = color.g / 255
  const fb = color.b / 255
  for (let t = -diag; t <= diag; t += spacing) {
    for (let i = -diag; i <= diag; i += spacing) {
      const x = i * cos - t * sin + offsetX
      const y = i * sin + t * cos + offsetY
      if (x < -spacing || x > w + spacing || y < -spacing || y > h + spacing) continue
      // sample the channel darkness from the post-comic snapshot
      const px = Math.min(w - 1, Math.max(0, Math.round(x)))
      const py = Math.min(h - 1, Math.max(0, Math.round(y)))
      const sp = (py * w + px) * 4
      if (snap[sp + 3]! < 10) continue
      const sr = snap[sp]!
      const sg = snap[sp + 1]!
      const sb = snap[sp + 2]!
      const byte =
        channel === 0
          ? sr
          : channel === 1
            ? sg
            : channel === 2
              ? sb
              : Math.max(sr, sg, sb)
      // v = 1 − byte/255 — the table holds pow of that exact float
      const v = RADIUS_LUT[byte]!
      if (v <= 0.02) continue
      const rr = v * maxRadius
      if (rr < 0.1) continue
      // rasterize the circle with a canvas-style coverage falloff
      const rrIn2 = (rr - 0.5) * (rr - 0.5)
      const rrOut2 = (rr + 0.5) * (rr + 0.5)
      const yy0 = Math.max(0, Math.floor(y - rr))
      const yy1 = Math.min(h - 1, Math.ceil(y + rr))
      const xx0 = Math.max(0, Math.floor(x - rr))
      const xx1 = Math.min(w - 1, Math.ceil(x + rr))
      for (let yy = yy0; yy <= yy1; yy++) {
        const dy = yy - y
        const dy2 = dy * dy
        if (dy2 >= rrOut2) continue
        const row = yy * w
        for (let xx = xx0; xx <= xx1; xx++) {
          const dx = xx - x
          const d2 = dx * dx + dy2
          if (d2 > rrOut2) continue
          let a: number
          if (d2 <= rrIn2) {
            a = alpha
          } else {
            const cov = Math.min(1, Math.max(0, rr - Math.sqrt(d2) + 0.5))
            if (cov <= 0) continue
            a = alpha * cov
          }
          const p = (row + xx) * 4
          // multiply composite: dst·(1−a) + (dst·src)·a = dst·(1 − a·(1−src))
          d[p] = d[p]! * (1 - a * (1 - fr))
          d[p + 1] = d[p + 1]! * (1 - a * (1 - fg))
          d[p + 2] = d[p + 2]! * (1 - a * (1 - fb))
        }
      }
    }
  }
}

/** The halftone pass — the site's screen: spacing from the dot scale as a
 *  share of the short side, radius from the halftone dial, CMYK layers at
 *  15°/75°/0°/45° with misregistration offsets or a single 45° ink screen.
 *  Every layer samples the SAME post-comic snapshot (the site captures one
 *  getImageData for all its layers). */
function halftonePass(d: Uint8ClampedArray, w: number, h: number, P: Resolved, s: Scratch): void {
  if (P.halftone <= 0 || P.dotMode === 'none') return
  const minDim = Math.min(w, h)
  const ds = Math.min(100, Math.max(1, P.dotScale)) / 100
  const spacing = Math.max(4, Math.round(minDim * 0.006 + (minDim * 0.065 - minDim * 0.006) * (ds * ds)))
  const maxRadius = spacing * (0.15 + (0.75 - 0.15) * (Math.min(100, Math.max(0, P.halftone)) / 100))
  const dAlpha = Math.min(1, (P.halftone / 100) * 1.25)
  const off = (P.printOffset / 100) * spacing * 0.58
  const ink = hexRgb(P.inkColor)
  const { snap } = s
  snap.set(d)

  if (P.dotMode === 'cmyk' && P.palette !== 'manga') {
    dotScreen(d, w, h, snap, 15, 0, { r: 0, g: 174, b: 239 }, 0.7 * dAlpha, spacing, maxRadius, -off, off * 0.2)
    dotScreen(d, w, h, snap, 75, 1, { r: 236, g: 0, b: 140 }, 0.7 * dAlpha, spacing, maxRadius, off, -off * 0.25)
    dotScreen(d, w, h, snap, 0, 2, { r: 255, g: 221, b: 0 }, 0.65 * dAlpha, spacing, maxRadius, off * 0.35, off)
    dotScreen(d, w, h, snap, 45, 3, ink, 0.9 * dAlpha, spacing, maxRadius, 0, 0)
  } else {
    dotScreen(d, w, h, snap, 45, 3, ink, 0.95 * dAlpha, spacing, maxRadius, 0, 0)
  }
}

/** The paper texture pass — the site's seeded grain: 2px-block grain, a
 *  sine paper weave, 16px blotches, a radial print darkening and rare ink
 *  flecks; manga/pulp palettes get the extra yellow print shift. The
 *  (x, y)-only fields come from the per-size caches (bit-identical). */
function texturePass(d: Uint8ClampedArray, w: number, h: number, P: Resolved, s: Scratch): void {
  const u = Math.min(100, Math.max(0, P.paperTexture)) / 100
  if (u <= 0) return
  if (!s.fieldsReady) buildFields(s, w, h)
  const { weave, grain, blotch, speck } = s
  const hw = ((w - 1) >> 1) + 1
  const bw = ((w - 1) >> 4) + 1
  const halfW = w / 2
  const halfH = h / 2
  const halfDiag = Math.sqrt(halfW * halfW + halfH * halfH)
  const warmShift = P.palette === 'manga' || P.palette === 'pulp'
  const fleckThreshold = 0.998 - u * 0.002
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p += 4) {
      if (d[p + 3]! < 10) continue
      const i = y * w + x
      const grainV = grain[(y >> 1) * hw + (x >> 1)]!
      const blotchV = blotch[(y >> 4) * bw + (x >> 4)]!
      const g = (grainV * 15 + weave[i]! * 12 + blotchV * 18) * u
      const v = blotchV * 12 * u
      const dx = x - halfW
      const dy = y - halfH
      const dist = Math.sqrt(dx * dx + dy * dy)
      const shade = smoothstep(halfDiag * 0.6, halfDiag, dist) * (40 * u)
      d[p] = clamp255(d[p]! + g + (warmShift ? v + 4 * u : 0) - shade)
      d[p + 1] = clamp255(d[p + 1]! + g + (warmShift ? v + 2 * u : 0) - shade)
      d[p + 2] = clamp255(d[p + 2]! + g - (warmShift ? 8 * u : 0) - shade * 1.5)
      if (speck[i]! > fleckThreshold) {
        const fleck = 45 * u
        d[p] = clamp255(d[p]! - fleck)
        d[p + 1] = clamp255(d[p + 1]! - fleck)
        d[p + 2] = clamp255(d[p + 2]! - fleck)
      }
    }
  }
}

/* -------------------------------- the pass -------------------------------- */

export function drawPosterizeFilter(
  rc: RenderContext,
  cfg: PosterizeFilterConfig | undefined,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  const P = resolveParams(cfg)

  // snapshot → comic → halftone → texture → draw back (the house pattern)
  const work = getWork('posterize:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  const s = getScratch(W, H)
  comicPass(d, W, H, P, s)
  halftonePass(d, W, H, P, s)
  texturePass(d, W, H, P, s)

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}
