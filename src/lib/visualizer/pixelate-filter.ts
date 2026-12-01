/**
 * Pixelate filter — the retro game-console post-pass over the whole
 * composed frame.
 *
 * Two stages, the exact recipe the old consoles' displays ran:
 *
 *   1. RESAMPLE onto a chunky block grid — the frame is downscaled to one
 *      sample per block (the browser's mipmapped average, so every block
 *      reads the MEAN of the picture it covers, no aliasing sparkle) and
 *      redrawn nearest-neighbor at full size: the classic big-pixel look.
 *   2. QUANTIZE every block's color to a reduced bit-depth palette — each
 *      R/G/B channel snaps to 2^bits levels. The Color depth dial IS the
 *      console generation: 3–4 bits/ch ≈ the 8-bit era (NES-ish palettes),
 *      5–6 ≈ the 16-bit consoles (RGB555/565 territory), 8 = untouched
 *      color. An optional 8×8 Bayer ordered dither steers borderline
 *      blocks up/down their ramp so the limited palette fakes in-between
 *      shades — the checkerboard texture the old hardware itself printed.
 *
 * Cost: the whole quantize pass runs on the TINY low-res canvas (one
 * sample per block — a few hundred × few hundred at most), so a frame is
 * two GPU blits plus a handful of thousand pixel writes — far below the
 * per-pixel full-frame work of the other re-materializers, and the live
 * preview stays smooth with the filter parked on.
 *
 * Beat chunk (opt-in): on a detected low-end hit the block grid grows
 * coarser — multiplicative on the block size through the shared
 * `beatBoost` gate, resting EXACTLY at the dialed size between kicks —
 * the picture crunches harder on the beat and relaxes back.
 *
 * Deterministic: no randomness, no clock — same frame in, same pixels
 * out, so the live preview and offline exports agree frame-exactly.
 */
import type { AudioFrame, RenderContext, PixelateFilterConfig } from './types'
import { beatBoost, clamp01, getWork, resetWork } from './filter-utils'

/** The standard 8×8 Bayer threshold matrix (raw 0..63 ranks). */
const BAYER_RAW = [
  0, 32, 8, 40, 2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
]

/** The same ranks normalized to [0, 1) — the ordered-dither thresholds the
 *  old hardware tiled across the screen. */
const BAYER = new Float32Array(BAYER_RAW.map((m) => (m + 0.5) / 64))

export function drawPixelateFilter(
  rc: RenderContext,
  cfg: PixelateFilterConfig | undefined,
  frame: Pick<AudioFrame, 'bass'>,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 16 || H < 16) return

  const strength = clamp01(cfg.strength ?? 1)
  if (strength <= 0.001) return

  // The two dials: block size on the 720p reference canvas, palette depth
  // in bits per channel (1..8 — 8 means the colors stay untouched).
  const bits = Math.max(1, Math.min(8, Math.round(cfg.colorDepth ?? 4)))
  const S = H / 720
  // Beat chunk: the blocks grow coarser on the low-end hits (resting
  // exactly at the dialed size between kicks).
  const px = Math.max(1, Math.round(Math.max(1, Math.min(32, cfg.pixelSize ?? 6)) * S * beatBoost(cfg, frame.bass, 0.9)))

  // Both stages idle → the frame passes through untouched.
  if (px <= 1 && bits >= 8) return

  const levels = 2 ** bits
  const cols = Math.max(1, Math.ceil(W / px))
  const rows = Math.max(1, Math.ceil(H / px))

  // Stage 1 — the low-res print: one averaged sample per block. The mip-
  // mapped downscale is the box average (each block reads the mean of the
  // picture it covers, the way the consoles' framebuffer really worked).
  const low = getWork('pixelate:low', cols, rows)
  const lctx = resetWork(low.getContext('2d')!)
  lctx.imageSmoothingEnabled = true
  lctx.imageSmoothingQuality = 'high'
  lctx.drawImage(ctx.canvas, 0, 0, cols, rows)

  // Stage 2 — the palette: every sample's channel snaps to 2^bits levels,
  // the Bayer threshold steering borderline values so the ramps carry the
  // classic checkerboard instead of flat bands. Runs whenever the palette
  // actually limits anything (bits < 8); skipped at full color.
  if (bits < 8) {
    const img = lctx.getImageData(0, 0, cols, rows)
    const data = img.data
    const dither = clamp01(cfg.dither ?? 0.3)
    const maxIdx = levels - 1
    const inv = maxIdx / 255 // channel byte → palette index scale
    const step = 255 / maxIdx // palette index → channel byte scale
    for (let y = 0; y < rows; y++) {
      const brow = (y & 7) * 8
      for (let x = 0; x < cols; x++) {
        // The dither threshold: at 0 the pivot sits dead-center (plain
        // rounding), at 1 it rides the full Bayer ramp — the classic
        // ordered form `floor(value + threshold)` with threshold ∈ [0,1),
        // which keeps TRUE black and white pinned (a centered threshold
        // would flip pure black into a half-white checkerboard).
        const t = (1 - dither) * 0.5 + BAYER[brow + (x & 7)] * dither
        const i = (y * cols + x) * 4
        for (let c = 0; c < 3; c++) {
          const q = Math.min(maxIdx, Math.floor(data[i + c] * inv + t))
          data[i + c] = q * step
        }
      }
    }
    lctx.putImageData(img, 0, 0)
  }

  // Composite: the print lands over the frame nearest-neighbor — the
  // blocks stay hard-edged (a smoothed upscale would melt the look away).
  // Below full mix the untouched frame fades back through.
  ctx.save()
  ctx.globalAlpha = strength
  ctx.globalCompositeOperation = 'source-over'
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(low, 0, 0, cols, rows, 0, 0, W, H)
  ctx.restore()
}
