/**
 * "Show only on color" — the Style tab Layout section's visualizer key
 * (the user's ask: "in the layout section can we have a color picker to
 * select a background color where the visualizer will only show on that
 * specific color").
 *
 * The key reads the PRISTINE background (the frame right after the
 * backdrop paints, before any layer or filter touches it — the renderer
 * snapshots it), so animated filters (film grain, VHS noise, strobe)
 * never flicker the mask per frame and the preview and exports stay
 * deterministic.
 *
 * The match metric is the MAX per-channel RGB distance — a cube around
 * the key color, so one wildly-off channel misses even when the other
 * two sit close (a red-tinted black never keys as pure black). A fixed
 * feather band beyond the tolerance ramps the layer's alpha linearly to
 * zero, so image edges, compression noise and anti-aliased boundaries
 * fade instead of hard-cutting.
 *
 * Pure per-pixel math on raw RGBA byte buffers — mutated in place, no
 * allocation, no clock, no randomness: same (viz, bg, key, tol) → same
 * bytes, which is what keeps the offline export frame-exact.
 */

/** Alpha ramp width beyond the tolerance (8-bit levels) — the soft-edge
 *  band every mask boundary fades through. */
export const VIZ_KEY_FEATHER = 24

/**
 * Parses a key color hex string into its RGB triplet. Accepts the
 * picker's #rrggbb plus the short #rgb and the alpha-carrying #rgba /
 * #rrggbbaa forms (alpha ignored — the key matches color, not opacity),
 * with or without the leading '#'. Returns null when the string is not
 * a parseable hex color (the caller then paints the layer unkeyed
 * rather than erasing the whole style).
 */
export function parseHexRGB(hex: string): { r: number; g: number; b: number } | null {
  const h = hex.trim().replace(/^#/, '')
  const byte = (s: string): number => {
    const v = parseInt(s, 16)
    return Number.isNaN(v) ? -1 : v
  }
  if (h.length === 3 || h.length === 4) {
    const r = byte(h[0]! + h[0]!)
    const g = byte(h[1]! + h[1]!)
    const b = byte(h[2]! + h[2]!)
    return r < 0 || g < 0 || b < 0 ? null : { r, g, b }
  }
  if (h.length === 6 || h.length === 8) {
    const r = byte(h.slice(0, 2))
    const g = byte(h.slice(2, 4))
    const b = byte(h.slice(4, 6))
    return r < 0 || g < 0 || b < 0 ? null : { r, g, b }
  }
  return null
}

/** The layer's alpha multiplier at a backdrop distance `dist` from the
 *  key: 1 inside the tolerance, a linear ramp to 0 across the feather
 *  band, 0 beyond it. */
function keyMatchFactor(dist: number, tolerance: number): number {
  const tol = Math.max(0, Math.min(255, tolerance))
  if (dist <= tol) return 1
  if (dist >= tol + VIZ_KEY_FEATHER) return 0
  return 1 - (dist - tol) / VIZ_KEY_FEATHER
}

/**
 * The normal keyed draw: `viz` is the full-frame RGBA buffer of the
 * transparent work canvas holding the visualizer layer, `bg` the same-
 * size pristine background snapshot. Every layer pixel is scaled by the
 * match factor of the backdrop pixel BENEATH it (same coordinates —
 * both buffers are full-frame): matches keep the layer's alpha (soft
 * partial alphas — glow halos, fade-outs — ride through untouched), the
 * tolerance/feather band scales it down, and everything past the band
 * erases to alpha 0. Layer pixels the style never touched (alpha 0)
 * skip the work. Backdrop pixels with alpha < 255 (a PNG backdrop's
 * transparent holes) never match — a hole is "no color", not the key.
 */
export function applyVizColorKey(
  viz: Uint8ClampedArray,
  bg: Uint8ClampedArray,
  key: { r: number; g: number; b: number },
  tolerance: number,
): void {
  for (let i = 0; i < viz.length; i += 4) {
    const a = viz[i + 3]!
    if (a === 0) continue
    if ((bg[i + 3] ?? 0) < 255) {
      viz[i + 3] = 0
      continue
    }
    const dist = Math.max(
      Math.abs((bg[i] ?? 0) - key.r),
      Math.abs((bg[i + 1] ?? 0) - key.g),
      Math.abs((bg[i + 2] ?? 0) - key.b),
    )
    const m = keyMatchFactor(dist, tolerance)
    if (m >= 1) continue
    viz[i + 3] = a * m
  }
}

/**
 * The invert-overlap sibling: `frame` is the live frame's RGBA buffer
 * AFTER the difference stencil landed, `pre` the pre-stencil snapshot of
 * the same frame, `bg` the pristine backdrop snapshot. The stencil must
 * composite against the LIVE frame (a difference blend over a transparent
 * canvas is a silent no-op — see drawVisualizer), so the key runs as a
 * restore pass here: every pixel whose backdrop does NOT match the key is
 * written back from `pre` (the stencil never happened there), and the
 * matching pixels keep the inverted stencil. Backdrop alpha holes restore
 * too — a hole carries no color, so the stencil never lives there.
 */
export function applyVizColorKeyRestore(
  frame: Uint8ClampedArray,
  pre: Uint8ClampedArray,
  bg: Uint8ClampedArray,
  key: { r: number; g: number; b: number },
  tolerance: number,
): void {
  for (let i = 0; i < frame.length; i += 4) {
    let miss = (bg[i + 3] ?? 0) < 255
    if (!miss) {
      const dist = Math.max(
        Math.abs((bg[i] ?? 0) - key.r),
        Math.abs((bg[i + 1] ?? 0) - key.g),
        Math.abs((bg[i + 2] ?? 0) - key.b),
      )
      miss = keyMatchFactor(dist, tolerance) < 1
    }
    if (!miss) continue
    frame[i] = pre[i] ?? 0
    frame[i + 1] = pre[i + 1] ?? 0
    frame[i + 2] = pre[i + 2] ?? 0
    frame[i + 3] = pre[i + 3] ?? 0
  }
}
