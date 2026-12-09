/**
 * Threshold — Vayce's "Image Threshold" picture tool (IMG-096), rebuilt as
 * a Spectra color stage.
 *
 * The frame reduces to a hard two-tone stencil: every pixel's luminance is
 * compared against ONE cutoff value — above it turns white, below it turns
 * black. It is the fastest route from a picture to a silhouette, a stencil
 * or a mask, and on a music visualizer it cuts every graded look beneath it
 * into stark graphic shapes.
 *
 * The comparison uses PERCEPTUAL luminance, exactly the site's own
 * pixelMath coefficient set (Rec.709: 0.2126 R + 0.7152 G + 0.0722 B, read
 * from Vayce's published pixelMath bundle) — a saturated color and a dark
 * gray of equal lightness land on the same side of the cut, which keeps
 * shapes coherent in colorful frames.
 *
 * Vayce publishes three controls (their tool page's own ranges, steps and
 * defaults):
 *   · Threshold 0..255, default 128 — "splits the tonal range in the
 *     middle"; the published FAQ's tuning rule: lower it if the result is
 *     mostly black, raise it if detail drowns in white.
 *   · Edge Softness 0..64, default 0 — a band of gray blended around the
 *     cutoff so outlines stay smooth instead of stair-stepping on diagonals
 *     (the published "tonal range blended around the cutoff"); the band is
 *     centered on the cutoff and runs level ± softness wide. At 0 the
 *     result is strictly binary — the published note for downstream stencil
 *     and engraving software.
 *   · Invert, default off — flips the mapping so dark areas become white.
 *
 * Spectra adds the two studio dials every filter card shares:
 *   · Mix 0..100% — how much of the stencil lands over the original
 *     (0 = untouched, byte-identical to the pass being skipped).
 *   · React to beat — the house gated additive punch. On every kick the
 *     cutoff sweeps toward the WHITE side of the cut: down from the dialed
 *     level normally, up when inverted (in both mappings the punch floods
 *     the frame white), so the stencil boundary breathes with the music and
 *     bright shapes bloom into the cut. Between kicks and with the switch
 *     off the cutoff rests exactly at the dialed level — beat 0, the
 *     effective cut IS the dial, the rest look bit-exact.
 *
 * Spectra adds a THIRD channel on top: beat the MIX — an independent
 * gated punch (its own switch and strength) that sweeps the Output Mix UP
 * from its dialed value on every kick, so more of the stencil floods the
 * frame on the beat and pulls back exactly to the dial between kicks. It
 * stacks with the cutoff punch (either alone, both together, both off);
 * with the dialed mix at 0 it turns the stage into a beat strobe — the
 * stencil exists only while the kick lasts. The early-return runs on the
 * EFFECTIVE mix: at bass 0 a dialed-0 + beat-mix frame is still the
 * byte-identical skip, on a kick it is a real transform.
 *
 * Cost: one full-frame snapshot pass with per-pixel arithmetic only — the
 * lightest of the color stages (no histograms, no blurs, no lattices).
 * Skipped on transparent backgrounds like every full-frame filter; pixels
 * with alpha 0 pass untouched (the site's own skip). Deterministic: same
 * (frame, config) → same pixels, preview and export agree frame-exactly.
 */
import type { AudioFrame, RenderContext, ThresholdFilterConfig } from './types'
import { beatAmount, getWork, resetWork } from './filter-utils'

/* ------------------------------- the spec -------------------------------- */

/** Beat punch cutoff sweep — how far a FULL kick (strength 1.0) sweeps the
 *  effective cutoff past the dialed level, in tonal units. The sweep always
 *  runs toward the white side of the cut (normal: the cutoff drops, more
 *  pixels land above it; inverted: it rises, more pixels land below it), so
 *  a kick floods the stencil white and the boundary visibly breathes — a
 *  single tonal dial is soft on its own, but moving THE CUT moves the
 *  boundary across whole shapes at once. */
const PUNCH = 96

/** Beat-the-mix sweep — how far a FULL kick (strength 1.0) pumps the
 *  effective Output Mix up past the dialed value, in mix points (half the
 *  0..100 track). Up only: more stencil on the beat, back to the dial
 *  between kicks — the mix pump makes the STENCIL ITSELF breathe, which
 *  reads even where the cutoff sweep does not (at mix 100 the cutoff punch
 *  saturates, the mix pump cannot — it clamps at full). */
const MIX_PUNCH = 50

/** Rec.709 perceptual luminance — Vayce's own pixelMath coefficients (the
 *  site's threshold compares against exactly these weights). */
function luma709(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/* --------------------------------- the pass -------------------------------- */

export function drawThresholdFilter(
  rc: RenderContext,
  cfg: ThresholdFilterConfig | undefined,
  frame: Pick<AudioFrame, 'bass'>,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  // Mix — how much of the stencil lands over the original, swept UP from
  // the dial on every kick by the independent beat-the-mix channel (the
  // same gated additive punch keyed on its own switch + strength; exactly
  // 0 with the switch off or at bass 0, so at rest the effective mix IS
  // the dial). Clamped to the full track both ends.
  const dialedMix = Math.min(100, Math.max(0, cfg.mix ?? 100))
  const mixPunch =
    beatAmount({ beatReactive: cfg.beatMix, beatStrength: cfg.beatMixStrength }, frame.bass) *
    MIX_PUNCH
  const mix = Math.min(100, Math.max(0, dialedMix + mixPunch)) / 100
  if (mix <= 0.001) return

  const invert = !!cfg.invert
  // Cutoff — the dialed level, swept toward the white side on every kick.
  const dialed = Math.min(255, Math.max(0, cfg.level ?? 128))
  // React to beat — the shared gated additive punch (exactly 0 with the
  // switch off, up to beatStrength × bass on a kick).
  const punch = beatAmount(cfg, frame.bass) * PUNCH
  const cut = dialed + (invert ? punch : -punch)
  // Edge softness — the gray band blended around the cutoff, level ± soft.
  const soft = Math.min(64, Math.max(0, cfg.softness ?? 0))
  const lo = cut - soft
  const span = 2 * soft

  // snapshot → threshold → draw back (the house work-canvas pattern)
  const work = getWork('threshold:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data

  for (let y = 0; y < H; y++) {
    let p = y * W * 4
    for (let x = 0; x < W; x++, p += 4) {
      if (!d[p + 3]) continue
      const r = d[p]!
      const g = d[p + 1]!
      const b = d[p + 2]!
      const luma = luma709(r, g, b)
      let out: number
      if (soft < 0.5) {
        // Strictly binary — the published behavior at softness 0.
        out = luma >= cut ? 255 : 0
      } else {
        // The gray band around the cutoff, clamped to the two tones at
        // both ends — outlines stay smooth, the result stays two-tone.
        const t = (luma - lo) / span
        out = t <= 0 ? 0 : t >= 1 ? 255 : t * 255
      }
      if (invert) out = 255 - out
      // Mix — the stencil lands over the original as a plain lerp.
      d[p] = r + (out - r) * mix
      d[p + 1] = g + (out - g) * mix
      d[p + 2] = b + (out - b) * mix
    }
  }

  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)
}
