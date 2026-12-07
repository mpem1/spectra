/**
 * Adaptive Equalizer — Vayce's "Adaptive Equalization" picture step (their
 * CLAHE video tool, VID-017 — the picture stage of the site's "Dive Footage
 * Fix" workflow preset), rebuilt as a Spectra color stage.
 *
 * CLAHE — Contrast Limited Adaptive Histogram Equalization — pulls detail
 * out of footage where it is present but buried: dark corners, hazy
 * distances, backlit subjects, crushed neon blacks. Global histogram
 * equalization uses ONE histogram for the whole frame, so it blows the
 * bright side out trying to lift the dark side; CLAHE instead:
 *   1. splits the frame into a grid of tiles (Vayce's Tile Grid, 1..16 per
 *      side — at 1 the whole frame shares a single histogram),
 *   2. equalizes each tile's brightness histogram on its own,
 *   3. caps how far any single tone may stretch — the Clip Limit is a
 *      multiple of the uniform histogram level (Vayce publishes it as a
 *      percentage, 100..800%); mass above the clip redistributes evenly
 *      across the other bins, which is what stops the stretch from
 *      amplifying noise the way plain equalization does,
 *   4. blends neighboring tiles' mappings bilinearly (lattice anchored at
 *      the tile centers, OpenCV's own interpolation geometry) so no seams
 *      show between tiles,
 *   5. rebuilds the color around the equalized brightness with the Chroma
 *      dial deciding how much chroma survives (100% keeps the original
 *      chroma untouched, 0 drains to grayscale, 200 doubles it).
 *
 * Parameter ranges, steps and defaults are the tool page's own (read off
 * its published inputs): Effect Strength 0..100% default 100, Tile Grid
 * 1..16 default 8, Clip Limit 100..800% step 10 default 250, Chroma
 * 0..200% default 100. Each frame equalizes from that frame's OWN
 * histograms — Vayce's "per-frame equalization" — which in Spectra means
 * the contrast pumps with the music: the visualizer's bright shapes
 * re-shape the mapping every frame, and a bright object crossing a tile
 * shifts that tile's look exactly as the site describes.
 *
 * Implementation: equalization runs on the luma channel (Rec.601 weights,
 * gamma-space 8-bit — the space every classic 8-bit CLAHE works in), and
 * the rebuild rides a YCbCr round trip: per pixel the chroma deltas are
 * recovered from the ORIGINAL color, scaled by the Chroma dial, and re-
 * combined with the equalized luma, so hue stays put while the brightness
 * re-stretches. Two full-frame passes per frame (histogram + rebuild) —
 * the same cost class as the other full-frame color stages; the per-tile
 * LUT build itself is at most 16×16×256 bin ops, negligible. Deterministic
 * (same frame in, same pixels out — preview and export agree frame-
 * exactly); the pass is skipped on transparent backgrounds like every
 * full-frame filter.
 *
 * React to beat (Spectra's shared filter-punch pattern, `beatAmount`):
 * when on, every kick pushes the effective Clip Limit PAST the dial —
 * less clamping while the low end hits, so the equalization stretches
 * harder on the beat and rests exactly at the dialed clip between kicks.
 * The swing is ADDITIVE (up to +400% of clip headroom on a full punch at
 * strength 1.0 — the published 250% rides to 650%, a gentle 100% to 500%),
 * so even a near-natural clip visibly pumps; the same clamp ceiling
 * (800%) still applies. With the switch off the beat term is exactly 0 —
 * pixel-identical to the filter without the feature.
 */
import type { AdaptiveEqFilterConfig, AudioFrame, RenderContext } from './types'
import { beatAmount, getWork, resetWork } from './filter-utils'

/* ------------------------------ geometry caches ------------------------------ */

/** Per-size scratch lattices — reallocated only when the frame size or the
 *  tile grid actually changes, never per frame. */
let geoW = 0
let geoH = 0
let geoG = 0
/** Histogram pass: which tile column / row each pixel x / y falls in. */
let tileOfX: Int16Array | null = null
let tileOfY: Int16Array | null = null
/** Rebuild pass: the bilinear lattice per axis — the two tile mappings a
 *  pixel blends between (anchored at the tile centers) and the weight. */
let latX0: Int16Array | null = null
let latX1: Int16Array | null = null
let latXF: Float32Array | null = null
let latY0: Int16Array | null = null
let latY1: Int16Array | null = null
let latYF: Float32Array | null = null

function ensureGeometry(W: number, H: number, G: number): void {
  if (geoW === W && geoH === H && geoG === G && tileOfX && tileOfY) return
  tileOfX = new Int16Array(W)
  tileOfY = new Int16Array(H)
  latX0 = new Int16Array(W)
  latX1 = new Int16Array(W)
  latXF = new Float32Array(W)
  latY0 = new Int16Array(H)
  latY1 = new Int16Array(H)
  latYF = new Float32Array(H)
  for (let x = 0; x < W; x++) {
    // Histogram pass — plain tile lookup.
    tileOfX[x] = Math.min(G - 1, ((x * G) / W) | 0)
    // Rebuild pass — lattice anchored at the tile centers: a pixel sitting
    // on tile i's center maps through tile i's LUT alone; positions left
    // of the first center clamp onto tile 0, right of the last onto G-1.
    const f = (x + 0.5) * (G / W) - 0.5
    let i = Math.floor(f)
    let w = f - i
    if (i < 0) {
      w = 0
      i = 0
    }
    if (i > G - 1) {
      w = 0
      i = G - 1
    }
    latX0[x] = i
    latX1[x] = Math.min(G - 1, i + 1)
    latXF[x] = w
  }
  for (let y = 0; y < H; y++) {
    tileOfY[y] = Math.min(G - 1, ((y * G) / H) | 0)
    const f = (y + 0.5) * (G / H) - 0.5
    let i = Math.floor(f)
    let w = f - i
    if (i < 0) {
      w = 0
      i = 0
    }
    if (i > G - 1) {
      w = 0
      i = G - 1
    }
    latY0[y] = i
    latY1[y] = Math.min(G - 1, i + 1)
    latYF[y] = w
  }
  geoW = W
  geoH = H
  geoG = G
}

/** Per-frame histogram store (per-tile × 256 bins, float so the clip's
 *  redistribution keeps fractions) and the per-tile mapping LUTs — both
 *  cached and grown as needed, zero-filled per frame. */
let histBuf: Float32Array | null = null
let lutBuf: Uint8Array | null = null

function ensureBins(G: number): { hist: Float32Array; luts: Uint8Array } {
  const need = G * G * 256
  if (!histBuf || histBuf.length < need) histBuf = new Float32Array(need)
  histBuf.fill(0, 0, need)
  if (!lutBuf || lutBuf.length < need) lutBuf = new Uint8Array(need)
  return { hist: histBuf, luts: lutBuf }
}

/* --------------------------------- the pass --------------------------------- */

/** Beat punch swing — the clip headroom a FULL kick at strength 1.0 rides
 *  past the dial, in Vayce percentage points (+400%: the published 250%
 *  clip peaks at 650%, a gentle 100% at 500%). Additive, so even a
 *  near-natural dial visibly pumps; the 1..8 clamp still ceilings it. */
const CLIP_PUNCH = 4

export function drawAdaptiveEqFilter(
  rc: RenderContext,
  cfg: AdaptiveEqFilterConfig | undefined,
  frame: Pick<AudioFrame, 'bass' | 'time' | 'styleTime'>,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  const strength = Math.min(100, Math.max(0, cfg.strength ?? 100)) / 100
  if (strength <= 0.001) return
  const G = Math.min(16, Math.max(1, Math.round(cfg.tiles ?? 8)))
  // Clip limit — dialed headroom, pushed PAST the dial on every kick when
  // React to beat is on (additive CLIP_PUNCH swing; exactly 0 with the
  // switch off). The 1..8 clamp (Vayce's 100..800%) still holds at both
  // ends, so a punch never carries the stretch past the published range.
  const clipFactor = Math.min(8, Math.max(1, (cfg.clip ?? 250) / 100 + beatAmount(cfg, frame.bass) * CLIP_PUNCH))
  const chroma = Math.min(2, Math.max(0, (cfg.chroma ?? 100) / 100))

  ensureGeometry(W, H, G)
  const { hist, luts } = ensureBins(G)

  // snapshot → equalize → draw back
  const work = getWork('adaptiveEq:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  /* ---- pass 1: per-tile luma histograms (Rec.601, gamma-space 8-bit —
            the space every classic 8-bit CLAHE implementation works in) */
  for (let y = 0; y < H; y++) {
    const trow = tileOfY![y]
    let p = y * W * 4
    for (let x = 0; x < W; x++, p += 4) {
      const luma = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2] + 0.5) | 0
      hist[(trow * G + tileOfX![x]) * 256 + luma]++
    }
  }

  /* ---- per tile: clip the stretch, redistribute the excess evenly across
          the other bins (the contrast-limiting move that keeps the boost
          from amplifying noise), then CDF → mapping LUT ---- */
  for (let t = 0; t < G * G; t++) {
    const off = t * 256
    let total = 0
    for (let v = 0; v < 256; v++) total += hist[off + v]
    const lut = off
    if (total <= 0) {
      // A degenerate sliver tile (grid finer than the frame) — identity.
      for (let v = 0; v < 256; v++) luts[lut + v] = v
      continue
    }
    const limit = (total / 256) * clipFactor
    let excess = 0
    for (let v = 0; v < 256; v++) {
      const c = hist[off + v]
      if (c > limit) {
        excess += c - limit
        hist[off + v] = limit
      }
    }
    if (excess > 0) {
      const spread = excess / 256
      for (let v = 0; v < 256; v++) hist[off + v] += spread
    }
    let cum = 0
    for (let v = 0; v < 256; v++) {
      cum += hist[off + v]
      luts[lut + v] = Math.round((cum / total) * 255)
    }
  }

  /* ---- pass 2: rebuild — bilinear mapping lookup across the four
          neighbor tiles, the Strength mix back over the original luma,
          and the YCbCr reconstruction with the Chroma dial's chroma
          deltas from the ORIGINAL color (so hue stays put while the
          brightness re-stretches) ---- */
  const mix = strength
  for (let y = 0; y < H; y++) {
    const y0 = latY0![y]
    const y1 = latY1![y]
    const wy = latYF![y]
    const row0 = y0 * G * 256
    const row1 = y1 * G * 256
    let p = y * W * 4
    for (let x = 0; x < W; x++, p += 4) {
      const r = d[p]
      const g = d[p + 1]
      const b = d[p + 2]
      const luma = (0.299 * r + 0.587 * g + 0.114 * b + 0.5) | 0

      // Four-tile bilinear mapping lookup at this luma.
      const x0 = latX0![x]
      const x1 = latX1![x]
      const wx = latXF![x]
      const a = row0 + x0 * 256 + luma
      const cIdx = row0 + x1 * 256 + luma
      const bIdx = row1 + x0 * 256 + luma
      const dIdx = row1 + x1 * 256 + luma
      const mapped =
        (luts[a] * (1 - wx) + luts[cIdx] * wx) * (1 - wy) +
        (luts[bIdx] * (1 - wx) + luts[dIdx] * wx) * wy

      // Strength — how much of the equalized brightness lands.
      const newY = luma + (mapped - luma) * mix

      // Chroma deltas from the ORIGINAL pixel (Rec.601 YCbCr, centered),
      // scaled by the Chroma dial, recombined with the equalized luma.
      const dCb = (-0.168736 * r - 0.331264 * g + 0.5 * b) * chroma
      const dCr = (0.5 * r - 0.418688 * g - 0.081312 * b) * chroma
      let rr = newY + 1.402 * dCr
      let gg = newY - 0.344136 * dCb - 0.714136 * dCr
      let bb = newY + 1.772 * dCb
      d[p] = rr < 0 ? 0 : rr > 255 ? 255 : (rr + 0.5) | 0
      d[p + 1] = gg < 0 ? 0 : gg > 255 ? 255 : (gg + 0.5) | 0
      d[p + 2] = bb < 0 ? 0 : bb > 255 ? 255 : (bb + 0.5) | 0
    }
  }

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}
