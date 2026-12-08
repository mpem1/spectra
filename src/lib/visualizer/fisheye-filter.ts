/**
 * Fish-eye — vayce's "Fisheye Video Effect" tool (VID-045, /tools/
 * fisheye-video-effect/) as a full-frame re-projection stage: the picture
 * shot through a fisheye lens, the center swelling toward the viewer while
 * straight lines bow outward — "the look of 1990s skate videos shot on a
 * VX1000 with a fisheye adapter", per the site's own copy.
 *
 * Published spec (the tool page's settings panel, read live):
 *   Curvature   0..100, factory 80 — "the strength of the bulge. Low values
 *               give a mild wide-angle bend; high values balloon the center
 *               and squeeze the edges toward the rim."
 *   Zoom        50..200, factory 100 — "scales the warped picture inside
 *               the frame: above 100% it crops in and hides the most
 *               stretched edge pixels, below 100% it pulls back and shows
 *               more of the curve."
 *   Circular Lens on/off, factory off — "everything outside a centered
 *               circle is black, like a circular fisheye on a full-frame
 *               sensor. With it off, the warp fills the rectangle and reads
 *               more like an action camera."
 *
 * The one house divergence (the user's ask: "if circle lens is used the
 * same background is still in the background"): where the site paints the
 * outside black, this stage keeps the SAME BACKGROUND there — the warp
 * lives inside the centered lens circle and the untouched frame stays
 * around it, with a 1.5px antialias feather on the rim. A Lens size dial
 * (30..100% of the smaller frame side) sets the circle's reach; at 100 it
 * inscribes the frame like the site's crop.
 *
 * The house extensions (the user's asks): the circle is no longer bolted
 * to the frame center — Position X/Y park the lens anywhere on the frame
 * (a share of the frame width/height; 50/50 is the site's centered
 * circle), and the picture inside it pans: Pan X/Y slide the source the
 * lens samples horizontally and vertically, ±100% of the lens radius.
 * The background around the moved circle still never moves — the same
 * untouched frame, just around a circle you placed. Full-frame mode (the
 * action-camera fill) ignores position and pan; the warp is radial about
 * the frame center there by design.
 *
 * The math — a per-pixel INVERSE map, radial about the frame center:
 * an output pixel at normalized lens radius t = d/R samples the source at
 * radius (t / zoom)^(1 + curvature/100) · R along the same direction. The
 * exponent is what bulges: at curvature 0 it collapses to the identity
 * (t maps to t); above 0 the center magnifies (a small source disc fills a
 * large output disc — "the center swells toward the viewer") while the rim
 * compresses ("straight lines near the border curve strongly"). Zoom
 * composes INSIDE the exponent — zooming the warped picture by z means the
 * output rim shows the warp at t/z — so above-100 zoom hides exactly the
 * stretched rim pixels the site describes. Full-frame mode runs the same
 * radial map with R = the half-diagonal, so the warp fills the rectangle
 * (corners bend hardest — the action-camera read). Sampling is bilinear
 * with clamped edges, so below-100 zoom's pull-back smears the frame edge
 * instead of wrapping.
 *
 * React to beat — the lens balloons on the song's low end: beatAmount adds
 * up to +40 curvature on a full kick (at 100% strength), ON TOP of the
 * dialed value, resting at exactly the dialed look between kicks. Additive
 * like every filter punch, so a parked-at-zero lens still bulges on the
 * beat, and the punch rides past the dial's 100 ceiling briefly — the kick
 * should read even on an already-maxed dial.
 *
 * Determinism: everything derives from the config and frame.bass (the same
 * deterministic AudioFrame field the background's beat features use) — no
 * clock, no hashing, no randomness. Same (frame, config) → same bytes, so
 * the preview and every export agree frame-exactly. The per-pixel distance
 * plane and the source-radius LUT are cached per size (the plane rebuilt
 * only when the lens center moves) / per (curvature, zoom) pair (zero
 * alloc after warm-up). Skipped on transparent backgrounds like every
 * full-frame filter, so alpha recordings stay clean.
 */
import type { AudioFrame, FisheyeFilterConfig, RenderContext } from './types'
import { beatAmount, clamp01, getWork, resetWork } from './filter-utils'

/** Beat punch ceiling — up to +40 curvature on a full low-end hit at 100%
 *  strength (the bulge visibly deepens; between kicks the dialed look). */
const PUNCH = 40

/** Source-radius LUT resolution over t ∈ [0, 1] — the curve is smooth, so
 *  1024 steps hold the position well under half a pixel at any preview or
 *  export size (and the table is deterministic, so every frame agrees). */
const LUT_SIZE = 1024

/** The rim feather, in pixels — a 1.5px antialias band blends the warp
 *  into the untouched background so the circle never jaggies. */
const RIM_FEATHER_PX = 1.5

/* ------------------------------- the scratch ------------------------------- */

/** Per-size planes — grown once, reused every frame (the house
 *  zero-alloc-after-warm-up rule). */
interface Scratch {
  w: number
  h: number
  /** Pixel distance from the lens center (px), per pixel — the sqrt is
   *  geometry work, hoisted out of the per-frame loop. The plane is
   *  rebuilt only when the lens center moves (the Position dials): a
   *  parked config builds exactly once per size, then the steady frame
   *  loop pays no sqrt at all. */
  dist: Float32Array
  /** The center the dist plane was built for (NaN until first build —
   *  NaN !== anything, so the first draw always fills it). */
  distCx: number
  distCy: number
  /** Source-radius table over normalized lens radius t (rebuilt only when
   *  the effective curvature or zoom moves — key-packed below). */
  lut: Float32Array
  lutKey: number
  /** The pristine frame snapshot (RGBA) — the warp samples from here, never
   *  from the output buffer it is writing (the resample must not read its
   *  own result). Same plane the sketch pass keeps. */
  orig: Uint8ClampedArray
}

const scratches = new Map<string, Scratch>()

function getScratch(w: number, h: number): Scratch {
  const key = `${w}x${h}`
  let s = scratches.get(key)
  if (!s) {
    const n = w * h
    s = {
      w,
      h,
      dist: new Float32Array(n),
      distCx: NaN,
      distCy: NaN,
      lut: new Float32Array(LUT_SIZE),
      lutKey: -1,
      orig: new Uint8ClampedArray(n * 4),
    }
    scratches.set(key, s)
  }
  return s
}

/* -------------------------------- the pass -------------------------------- */

export function drawFisheyeFilter(
  rc: RenderContext,
  cfg: FisheyeFilterConfig | undefined,
  frame: AudioFrame,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  // Beat punch — additive on kicks, resting at exactly the dialed look
  // between them (the house gated-additive contract).
  const beat = beatAmount(cfg, frame.bass)
  const curvature = Math.max(0, (cfg.curvature ?? 80) + beat * PUNCH)
  const k = curvature / 100
  const z = Math.min(200, Math.max(50, cfg.zoom ?? 100)) / 100

  // Lens geometry. Circular: lensSize × the inscribed diameter (100 = the
  // site's crop, touching the smaller frame side), centered wherever the
  // Position dials park it (50/50 = the site's own centered circle; the
  // background around the moved circle still never moves). Full frame: the
  // half-diagonal about the frame center, so the warp fills the rectangle
  // — position and pan are circular-lens dials by design.
  const circular = !!cfg.circularLens
  const lensSize = Math.min(100, Math.max(30, cfg.lensSize ?? 100)) / 100
  const R = circular
    ? Math.max(1, (lensSize * Math.min(W, H)) / 2)
    : Math.hypot(W / 2, H / 2)
  const invR = 1 / R
  const featherT = (RIM_FEATHER_PX / R) * (circular ? 1 : 0)
  const cx = circular ? (Math.min(100, Math.max(0, cfg.lensX ?? 50)) / 100) * W : W / 2
  const cy = circular ? (Math.min(100, Math.max(0, cfg.lensY ?? 50)) / 100) * H : H / 2
  // Pan — the picture inside the lens slides horizontally/vertically: the
  // warp samples the source with a shifted center, ±100 % of the lens
  // radius (the slide clamps at the frame edges like every sample — it
  // smears, it never wraps).
  const panX = circular ? (Math.min(100, Math.max(-100, cfg.panX ?? 0)) / 100) * R : 0
  const panY = circular ? (Math.min(100, Math.max(-100, cfg.panY ?? 0)) / 100) * R : 0

  // The exact identity (flat lens, no punch, no pan) — skip
  // byte-identically. Pan is 0 outside circular mode, so the full-frame
  // flat lens still qualifies.
  if (k <= 0.0005 && Math.abs(z - 1) <= 0.0005 && panX === 0 && panY === 0) return

  // Source-radius LUT over t: srcNorm(t) = (t / z)^(1 + k) — rebuilt only
  // when the effective dials move (beat punch moves them per frame when on,
  // which is 1024 pow calls — noise).
  const s = getScratch(W, H)
  // Distance plane — rebuilt only when the lens center moves (the Position
  // dials drag it; every parked config builds exactly once per size, the
  // sqrt pass stays out of the steady frame loop).
  if (s.distCx !== cx || s.distCy !== cy) {
    for (let y = 0, i = 0; y < H; y++) {
      const dy = y + 0.5 - cy
      for (let x = 0; x < W; x++, i++) {
        const dx = x + 0.5 - cx
        s.dist[i] = Math.sqrt(dx * dx + dy * dy)
      }
    }
    s.distCx = cx
    s.distCy = cy
  }
  const lutKey = ((k * 4096) | 0) * 16384 + ((z * 4096) | 0)
  if (s.lutKey !== lutKey) {
    for (let i = 0; i < LUT_SIZE; i++) {
      const t = i / (LUT_SIZE - 1)
      s.lut[i] = Math.pow(t / z, 1 + k)
    }
    s.lutKey = lutKey
  }
  const lut = s.lut
  const maxIdx = LUT_SIZE - 1

  // snapshot → warp → draw back (the house pattern). Unwritten pixels come
  // back exactly as painted — that IS the circular lens's same-background
  // guarantee, byte for byte.
  const work = getWork('fisheye:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  const dist = s.dist
  s.orig.set(d) // the pristine snapshot — the warp samples this, never its own output
  const orig = s.orig
  const w1 = W - 1
  const h1 = H - 1
  for (let y = 0; y < H; y++) {
    const dy = y + 0.5 - cy
    const row = y * W
    for (let x = 0; x < W; x++) {
      const p = (row + x) * 4
      const dx = x + 0.5 - cx
      const t = dist[row + x]! * invR
      // Circular: outside the feather band the pixel is not written — the
      // same background stays in the background, byte for byte.
      if (circular && t >= 1 + featherT) continue
      // Coverage: 1 inside the lens, a linear ramp across the rim band.
      let cov = 1
      if (t > 1) cov = 1 - (t - 1) / featherT
      // Inverse map: same direction about the lens center, source radius
      // from the LUT (t clamps to the rim across the feather band — the
      // warp's rim content blends into the untouched background) — then
      // the pan slides the sample: the picture inside the circle moves,
      // the circle itself does not.
      const tc = t > 1 ? 1 : t
      const sn = lut[tc <= 0 ? 0 : (tc * maxIdx) | 0]!
      const ratio = t > 1e-6 ? sn / t : 0
      const sx = cx + dx * ratio + panX
      const sy = cy + dy * ratio + panY
      // Bilinear sample, clamped to the frame (below-100 zoom pulls the
      // sample past the rim — the frame edge smears, it never wraps).
      let fx = sx < 0 ? 0 : sx > w1 ? w1 : sx
      let fy = sy < 0 ? 0 : sy > h1 ? h1 : sy
      const x0 = fx | 0
      const y0 = fy | 0
      const x1 = x0 < w1 ? x0 + 1 : w1
      const y1 = y0 < h1 ? y0 + 1 : h1
      fx -= x0
      fy -= y0
      const p00 = (y0 * W + x0) * 4
      const p10 = (y0 * W + x1) * 4
      const p01 = (y1 * W + x0) * 4
      const p11 = (y1 * W + x1) * 4
      const w00 = (1 - fx) * (1 - fy)
      const w10 = fx * (1 - fy)
      const w01 = (1 - fx) * fy
      const w11 = fx * fy
      const r = w00 * orig[p00]! + w10 * orig[p10]! + w01 * orig[p01]! + w11 * orig[p11]!
      const g =
        w00 * orig[p00 + 1]! + w10 * orig[p10 + 1]! + w01 * orig[p01 + 1]! + w11 * orig[p11 + 1]!
      const b =
        w00 * orig[p00 + 2]! + w10 * orig[p10 + 2]! + w01 * orig[p01 + 2]! + w11 * orig[p11 + 2]!
      const a =
        w00 * orig[p00 + 3]! + w10 * orig[p10 + 3]! + w01 * orig[p01 + 3]! + w11 * orig[p11 + 3]!
      // Rim feather — the warp fades into the untouched background across
      // the band (a plain lerp; the 8-bit write rounds like every blend).
      if (cov < 1) {
        d[p] = d[p]! + (r - d[p]!) * cov
        d[p + 1] = d[p + 1]! + (g - d[p + 1]!) * cov
        d[p + 2] = d[p + 2]! + (b - d[p + 2]!) * cov
        d[p + 3] = d[p + 3]! + (a - d[p + 3]!) * cov
      } else {
        d[p] = r
        d[p + 1] = g
        d[p + 2] = b
        d[p + 3] = a
      }
    }
  }

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}

/** Re-export for the harness — the lens geometry in one place (radius in
 *  px for a given config), so tests can assert against the same numbers. */
export function fisheyeLensRadius(
  cfg: Pick<FisheyeFilterConfig, 'circularLens' | 'lensSize'>,
  W: number,
  H: number,
): number {
  return cfg.circularLens
    ? Math.max(1, (Math.min(100, Math.max(30, cfg.lensSize ?? 100)) / 100) * Math.min(W, H)) / 2
    : Math.hypot(W / 2, H / 2)
}

/** Re-export for the harness — the lens center in one place (px for a
 *  given config): the Position dials across/down the frame when the
 *  circular lens is on, the frame center otherwise (full-frame mode's
 *  warp is radial about the frame center by design). */
export function fisheyeLensCenter(
  cfg: Pick<FisheyeFilterConfig, 'circularLens' | 'lensX' | 'lensY'>,
  W: number,
  H: number,
): { x: number; y: number } {
  return cfg.circularLens
    ? {
        x: (Math.min(100, Math.max(0, cfg.lensX ?? 50)) / 100) * W,
        y: (Math.min(100, Math.max(0, cfg.lensY ?? 50)) / 100) * H,
      }
    : { x: W / 2, y: H / 2 }
}

/** The beat-punched curvature — exported for the harness so tests can
 *  verify the punch contract without re-deriving the constant. */
export function fisheyeBeatCurvature(
  cfg: Pick<FisheyeFilterConfig, 'beatReactive' | 'beatStrength' | 'curvature'>,
  bass: number,
): number {
  return Math.max(0, (cfg.curvature ?? 80) + beatAmount(cfg, clamp01(bass)) * PUNCH)
}
