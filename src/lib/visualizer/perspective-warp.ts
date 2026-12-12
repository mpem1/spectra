/**
 * The Perspective parameter — the whole visualizer layer tipped back into
 * depth (the Style tab's "Tilt into depth").
 *
 * The geometry is a classic stage-floor tilt modeled as a real 3D plane
 * rotation projected through a pinhole camera, then rasterized as a
 * piecewise-sliced keystone (the same drawImage-slicing family the
 * wave-warp and glitch filters already use — canvas 2D has no per-pixel
 * perspective, but a plane rotated about the horizontal axis scales BOTH
 * the row height and the row width by ONE depth factor p(y), so a thin
 * enough horizontal slice is an EXACT stretch of that slice):
 *
 *   plane point (x, y) rotated about the horizontal center axis by θ:
 *     y3 = y·cosθ        z3 = y·sinθ
 *   pinhole camera at distance d:
 *     p(y) = d / (d − z3) = d / (d − y·sinθ)
 *     screen x' = cx + (x − cx)·p(y)·k        (per-row horizontal scale)
 *     screen y' = y·cosθ·p(y)·k               (per-row vertical pull)
 *
 * With k = 1/p(+h) the NEAR (bottom) edge keeps its true width — the tilt
 * compresses and narrows the far (top) edge toward the vanishing point and
 * the whole shape re-centers vertically, so nothing drifts off its parked
 * Position. The map is strictly monotonic in y (no fold-over at any tilt)
 * and tilt 0 is the exact identity — the renderer skips the whole pass and
 * the layer stays byte-identical to the classic draw.
 *
 * Everything here is pure math on (W, H, tilt): deterministic in the live
 * preview and every offline export, and testable without a canvas.
 */

/** The full-tilt plane angle (tilt dial = 1). ~38° — a strong, readable
 *  stage floor that still keeps the layer fully in frame. */
const MAX_ANGLE = 0.66

/** Camera distance as a multiple of the canvas half-height — sets how
 *  aggressively depth foreshortens. 2.6 keeps the far edge at ~62% of the
 *  near edge's width at full tilt (measured: p(−h)/p(+h) at θ = 0.66). */
const CAMERA_D = 2.6

/** Below this the tilt reads as nothing — treat the warp as off. */
const EPS = 0.004

export interface PerspectiveMap {
  /** Dest x for a source point (CANVAS px coords, y 0..H) — the row's
   *  horizontal scale about the canvas center, times the near-edge
   *  normalization. */
  xDest: (x: number, y: number) => number
  /** Dest y for a source row (canvas px coords, 0..H). */
  yDest: (y: number) => number
  /** The per-row width factor (p·k) — the trapezoid's local width share. */
  widthAt: (y: number) => number
  /** The sliced warp's band count (drawImage calls per frame). */
  slices: number
}

/** The perspective row map for a layer canvas W×H at tilt 0..1, or null
 *  when the tilt is the identity (the caller skips the whole pass). All
 *  coordinates in and out are CANVAS pixels (y 0..H) — the centered-plane
 *  math lives inside. */
export function makePerspectiveMap(W: number, H: number, tilt: number): PerspectiveMap | null {
  const t = Number.isFinite(tilt) ? Math.min(1, Math.max(0, tilt)) : 0
  if (t <= EPS || W <= 0 || H <= 0) return null
  const theta = t * MAX_ANGLE
  const sin = Math.sin(theta)
  const cos = Math.cos(theta)
  const h = H / 2
  const cx = W / 2
  const d = CAMERA_D * h
  // Depth factor for a canvas row: the plane rotation measures y from the
  // horizontal center axis, so canvas rows convert inside.
  const p = (y: number): number => d / (d - (y - h) * sin)
  // The near (bottom) edge keeps its true width.
  const k = 1 / p(H)
  // Dest rows, then re-center the warped bbox on the canvas center so the
  // tilted shape stays parked where Position put it.
  const yRaw = (y: number): number => (y - h) * cos * p(y) * k
  const top = yRaw(0)
  const bottom = yRaw(H)
  const shift = h - (top + bottom) / 2
  return {
    xDest: (x, y) => cx + (x - cx) * p(y) * k,
    yDest: (y) => yRaw(y) + shift,
    widthAt: (y) => p(y) * k,
    // Thin enough bands that the per-band width step hides inside the
    // canvas' own anti-aliasing (H/4 ≈ 5px at the preview backing store);
    // 144 drawImage calls is well inside the wave-warp/glitch family's
    // per-frame budget.
    slices: Math.min(144, Math.max(40, Math.round(H / 4))),
  }
}

/** The on-screen bbox of a source rect under the warp — the Image style's
 *  artwork footprint (imageVizRect) rides the tilt so the camcorder's
 *  tape-frame anchor follows the tilted picture. The rect maps to a
 *  trapezoid; the anchor only needs its bounds. */
export function warpPerspRect(
  rect: { x: number; y: number; w: number; h: number },
  map: PerspectiveMap,
): { x: number; y: number; w: number; h: number } {
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x, y: rect.y + rect.h },
    { x: rect.x + rect.w, y: rect.y + rect.h },
  ]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const c of corners) {
    const x = map.xDest(c.x, c.y)
    const y = map.yDest(c.y)
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/**
 * The warp itself: draw the source layer onto dstCtx as a stack of thin
 * horizontal slices, each stretched by its own depth factor. Adjacent
 * slices share their dest edge by construction (both come from the same
 * row map), so the raster is seam-free; within a slice the scale is the
 * row-mid value, which at ≤ H/32 slice heights keeps the silhouette's
 * staircase inside the canvas' own anti-aliasing noise. dstCtx must be
 * identity-transformed and cleared — the source and dest are both W×H
 * canvas-space pictures (the caller's layout transform is already baked
 * into the source pixels).
 */
export function applyPerspectiveWarp(
  src: HTMLCanvasElement,
  dstCtx: CanvasRenderingContext2D,
  W: number,
  H: number,
  map: PerspectiveMap,
): void {
  const n = map.slices
  const bandSrc = H / n
  for (let i = 0; i < n; i++) {
    // Source band edges in canvas coords — both derived from the same
    // i·bandSrc formula, so adjacent bands share their edge exactly.
    const y0 = i * bandSrc
    const y1 = (i + 1) * bandSrc
    const width = W * map.widthAt((y0 + y1) / 2)
    const dy0 = map.yDest(y0)
    const dy1 = map.yDest(y1)
    dstCtx.drawImage(
      src,
      0,
      y0,
      W,
      bandSrc,
      (W - width) / 2,
      dy0,
      width,
      Math.max(0.01, dy1 - dy0),
    )
  }
}
