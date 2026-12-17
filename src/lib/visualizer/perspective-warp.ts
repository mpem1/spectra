/**
 * The Perspective parameter — the whole visualizer layer tipped into depth
 * along a choosable direction (the Style tab's "Tilt into depth": a
 * Direction dial plus the Depth dial).
 *
 * The geometry models the layer as a real 3D plane rotated about an
 * IN-PLANE axis through its center, projected through a pinhole camera.
 * The Direction dial aims that axis: 0 = the classic stage floor (top edge
 * receding), 0.5 = the mirror look (the bottom recedes — the layer swings
 * toward you), 0.25/0.75 = sideways turns about the vertical center line,
 * and everything between is a true slanted-axis rotation. For a plane
 * point (X, Y) measured from the center and rotation angle A about the
 * unit axis u = (cos ψ, sin ψ) (Rodrigues):
 *
 *   x'  = X·cosA + ux·(ux·X + uy·Y)·(1 − cosA)
 *   y'  = Y·cosA + uy·(ux·X + uy·Y)·(1 − cosA)
 *   z   = sinA·(ux·Y − uy·X)          (depth toward the camera)
 *   p   = d / (d − z)                 (pinhole scale)
 *   screen = center + (x', y')·p·k
 *
 * RASTER CONTRACT — every direction rasterizes as EXACT SLICES, and every
 * slice edge between abutting draws lands on a WHOLE PIXEL row/column.
 * The depth term z is constant along lines parallel to the tilt axis u,
 * so the warp is always a one-dimensional slice family (a thin band
 * perpendicular to u⊥ shares one depth factor — an exact drawImage
 * stretch, the same family the wave-warp and glitch filters use):
 *
 *   rows / cols — the cardinals slice the canvas directly; diagonals
 *   ("rotSlice") first rotate the stage by −ψ into a work canvas whose
 *   band axis IS the depth gradient, run the same ~1px band warp there,
 *   and rotate back by +ψ. Rotating is a SINGLE full-canvas draw each
 *   way — one uniform anti-aliased resample, no compositing of partial
 *   coverages — which replaces the old per-cell affine triangle mesh:
 *   the exact projection everywhere (no 4th-corner drift), no cell seams,
 *   no crosshatch.
 *
 *   The whole-pixel snapping is what makes the composite alpha-exact.
 *   Abutting fractional-height bands hand each boundary pixel to TWO
 *   draws at partial coverage, and source-over compositing multiplies
 *   the alphas (a = 1 − c1·c2 < 1): the squashed far region turned into
 *   a translucent mush that let the dark backdrop bleed through as
 *   banding stripes and a hard seam where the band scale crossed 1px —
 *   glaring on smooth gradient styles like the blob. With integer band
 *   edges every pixel row is owned by exactly ONE draw at full coverage;
 *   the only partial-alpha pixels left are each band's own silhouette
 *   ends, which is exactly the anti-aliased shape edge. Collapsed bands
 *   (round to the same pixel) skip — nearest-neighbor decimation, the
 *   honest look of a squashed plane at ~1px granularity.
 *
 * The plane is THE WHOLE CANVAS: the renderer draws the style FULL-BLEED
 * (the Layout Size/Position transform is NOT baked into the warp source),
 * tips the full-resolution stage through the keystone, and the Layout
 * transform then FRAMES the tilted stage (translate/scale on the blit).
 * That composition is what keeps the tilt artifact-free at every Layout
 * combination: a parked layer still warps the full-canvas-resolution
 * stage (a small frame of a sharp 3D scene — never a blown-up mosaic of
 * low-resolution content), and at the factory framing the stage fills
 * the display edge-to-edge exactly like the original full-bleed look.
 * The optional `plane` argument (the layout rect's image) survives for
 * geometry tests only — the live renderer no longer passes it; omitted
 * = the whole canvas, every number identical to the original formula.
 *
 * DISCRETE ELEMENTS (the vinyl & cover, the pulse image) run the 'inPlace'
 * fit instead: no fill normalization, no re-centering, no rescaling of any
 * kind — the element's own footprint is the plane, it pivots about its
 * own center, and it keeps its TRUE size at every park (a card pushed to
 * the workspace edge recedes/swells PAST the border honestly rather than
 * being shrunk back inside it). makeElementWarp gives those callers a
 * padded stage (the element's full drawn extent ∪ its projected bbox,
 * block-snapped) so the warp source always carries the whole artwork —
 * the border crops the final blit only, which is the honest off-workspace
 * look, and there is no box anywhere to chop a card mid-air.
 *
 * Normalization contract (all directions, any plane): the warp FILLS the
 * plane's displayed area. The projected PLANE is scaled (uniformly — the
 * perspective stays a true projection) until its bbox COVERS the canvas:
 * it touches the borders in the tilt-squashed dimension (the vertical
 * span for the into-depth/toward-you tilts, the horizontal span for the
 * sideways turns) and runs PAST the borders in the other (a real stage
 * floor's near edge runs off-screen). At the full-canvas plane the
 * tilted stage fills the display; Layout's framing then maps it into the
 * layer's own footprint. The far edge still recedes toward the vanishing
 * point (the convergence ratio is scale-free, ~49% of the near edge's
 * width at full tilt) and the bbox re-centers on the canvas middle. The
 * fill ramps out of the toggle: at the smallest live tilt the projection
 * already pins the borders (k → 1 — Depth only shapes the keystone).
 * The maps are strictly monotonic (no fold-over — p's denominator stays
 * positive by construction).
 *
 * Everything here is pure math on (W, H, tilt, direction, plane):
 * deterministic in the live preview and every offline export, and
 * testable without a canvas. applyPerspectiveWarp is the only
 * canvas-touching piece (plus its two reused rot work canvases).
 */

/** The full-tilt plane angle (tilt dial = 1). ~63° — a deep, dramatic
 *  stage floor that FILLS the displayed area (the far edge at ~49% of the
 *  near edge's width, measured at θ = 1.1 with the 2.6 camera; the fill
 *  normalization pushes the near edge past the screen borders). */
const MAX_ANGLE = 1.1

/** Camera distance as a multiple of the tilt axis' half-span (the canvas
 *  half-height for the into-depth/toward-you tilts, the half-width for the
 *  sideways turns, their slanted sum for diagonals) — sets how
 *  aggressively depth foreshortens. */
const CAMERA_D = 2.6

/** Below this the tilt reads as nothing — treat the warp as off. */
const EPS = 0.004

/** A direction within this angle of a cardinal (0 / 90 / 180 / 270°) snaps
 *  to that axis' exact slice raster. The trig of an "exact" cardinal is
 *  only ~1e-16 off zero, but the exact paths need the true zero (and the
 *  UI's 0.01 step lands the cardinals exactly). */
const CARDINAL_EPS = 1e-9

export type PerspectiveMode = 'rows' | 'cols' | 'rotSlice'

/** The layer footprint the tilt models as the 3D plane — canvas pixels.
 *  The renderer passes the layout transform's image of the canvas rect
 *  (clipped to the canvas); the warp intersects it with the canvas again
 *  defensively and falls back to the whole canvas when degenerate. */
export interface PerspectivePlane {
  x: number
  y: number
  w: number
  h: number
}

/** How the projection is framed. 'fill' (the default — the full-bleed
 *  visualizer stage) scales the projected plane to COVER the canvas and
 *  re-centers its bbox on the canvas middle, so the stage pins the borders
 *  and the near edge runs past them like a real stage floor. 'inPlace' —
 *  the model for DISCRETE elements (the vinyl & cover, the pulse image) —
 *  applies no fill scaling and no re-centering and NO rescaling of any
 *  kind: the plane pivots about its OWN center (the center point is on
 *  the tilt axis and projects to itself), so the element tilts exactly
 *  where it was drawn and keeps its TRUE size everywhere — a card parked
 *  at the workspace edge runs past the border honestly instead of being
 *  shrunk back into it. The caller (makeElementWarp) provides a padded
 *  stage that holds the whole element plus everything its warp can land
 *  on the canvas, so the border crops the FINAL blit only — never the
 *  artwork, never the keystone. */
export interface PerspectiveMapOptions {
  fit?: 'fill' | 'inPlace'
}

export interface PerspectiveMap {
  mode: PerspectiveMode
  /** Dest x for a source point (CANVAS px coords, x 0..W, y 0..H). Rows:
   *  y picks the row's scale; cols: y is ignored; rotSlice: both matter. */
  projX: (x: number, y: number) => number
  /** Dest y for a source point. Rows: x is ignored; cols: x picks the
   *  column's scale; rotSlice: both matter. */
  projY: (x: number, y: number) => number
  /** Row path — the per-row width factor (p·k); the trapezoid's local
   *  width share (1 at the near edge). */
  widthAt?: (y: number) => number
  /** Col path — the per-column height factor (p·k; 1 at the near edge). */
  heightAt?: (x: number) => number
  /** rotSlice raster — the diagonal directions' rotated-frame params.
   *  psi: the tilt-axis angle (the raster rotates the stage in by −psi,
   *  runs the band warp in the rotated frame, and rotates back by +psi).
   *  rotW/rotH: the rotated canvas' bounding box (the work canvases).
   *  rotYAt: dest y (rot-canvas px) for a rotated-frame source row — the
   *  band edges. rotXAt: dest x for a rotated-frame point — the band's
   *  along-axis span. */
  psi?: number
  rotW?: number
  rotH?: number
  rotYAt?: (yRot: number) => number
  rotXAt?: (xRot: number, yRot: number) => number
  /** drawImage call count per frame (bands). */
  slices: number
}

/**
 * The perspective map for a layer canvas W×H at tilt 0..1 pointing along
 * direction 0..1 (0 = top edge receding), with the 3D plane taken as the
 * layer's own footprint `plane` (canvas pixels — the layout transform's
 * image of the canvas rect; omitted → the whole canvas), or null when
 * the tilt is the identity (the caller skips the whole pass). `opts.fit`
 * picks the framing — 'fill' (default) for the full-bleed stage, 'inPlace'
 * for discrete elements pivoting about their own center. With 'inPlace'
 * the plane rect is used AS GIVEN (an element's true footprint — it may
 * extend past the canvas; the tilt pivots about the element's real
 * center and the element is never rescaled), while 'fill' intersects the
 * rect with the canvas defensively and fills the display. All
 * coordinates in and out are CANVAS pixels — the centered-axis math
 * lives inside.
 */
export function makePerspectiveMap(
  W: number,
  H: number,
  tilt: number,
  direction = 0,
  plane?: PerspectivePlane,
  opts?: PerspectiveMapOptions,
): PerspectiveMap | null {
  const t = Number.isFinite(tilt) ? Math.min(1, Math.max(0, tilt)) : 0
  if (t <= EPS || W <= 0 || H <= 0) return null
  const dir = Number.isFinite(direction) ? ((direction % 1) + 1) % 1 : 0
  const psi = dir * 2 * Math.PI
  const sinPsi = Math.sin(psi)
  const cosPsi = Math.cos(psi)
  const sinA = Math.sin(t * MAX_ANGLE)
  const cosA = Math.cos(t * MAX_ANGLE)
  // The plane: intersect the caller's footprint with the canvas (the
  // composed draw clips to the canvas, so the visible content lives in
  // the intersection), falling back to the whole canvas when the rect is
  // garbage or degenerate — EXCEPT in-place fit, which takes the rect as
  // given (a discrete element's own card: it pivots about its true center
  // even when that center sits outside the canvas or the element runs
  // past the borders, exactly like a real card held there).
  let px0 = 0
  let py0 = 0
  let pw = W
  let ph = H
  const inPlace = opts?.fit === 'inPlace'
  if (
    plane &&
    Number.isFinite(plane.x) &&
    Number.isFinite(plane.y) &&
    Number.isFinite(plane.w) &&
    Number.isFinite(plane.h) &&
    plane.w > 0 &&
    plane.h > 0
  ) {
    if (inPlace) {
      px0 = plane.x
      py0 = plane.y
      pw = plane.w
      ph = plane.h
    } else {
      const ax0 = Math.max(0, Math.min(plane.x, W))
      const ay0 = Math.max(0, Math.min(plane.y, H))
      const ax1 = Math.max(ax0, Math.min(plane.x + plane.w, W))
      const ay1 = Math.max(ay0, Math.min(plane.y + plane.h, H))
      if (ax1 - ax0 > 1 && ay1 - ay0 > 1) {
        px0 = ax0
        py0 = ay0
        pw = ax1 - ax0
        ph = ay1 - ay0
      }
    }
  }
  // Canvas center — the fill's re-center anchor: the projected plane's
  // bbox always lands back here, covering the displayed area.
  const cx = W / 2
  const cy = H / 2
  // Plane center — the tilt pivots about the LAYER's own center line and
  // the depth spans the layer, so a parked layer reads the full keystone.
  const rx = px0 + pw / 2
  const ry = py0 + ph / 2

  // Horizontal-axis family — the plane tips about its horizontal center
  // line (direction 0: bottom near, top receding — the classic stage
  // floor; 0.5: top near, the layer swinging toward you). One depth
  // factor per row → exact horizontal slices.
  if (Math.abs(sinPsi) < CARDINAL_EPS) {
    const nearBottom = cosPsi > 0
    const s = nearBottom ? 1 : -1
    const d = CAMERA_D * (ph / 2)
    const p = (y: number): number => d / (d - (y - ry) * s * sinA)
    // FILL normalization on the PLANE: the tilt squashes the plane's
    // vertical span (cosA foreshortening), so the vertical is the binding
    // dimension — k pins the PLANE's projected span to the canvas
    // top-to-bottom EXACTLY (wherever Layout parked the layer, its
    // footprint touches the borders), and the near edge (whose pinhole
    // factor is the plane's largest) runs past the left/right borders
    // like a real stage floor. The width term is belt-and-suspenders for
    // clipped planes whose aspect no longer matches the canvas (a layer
    // parked half off-screen): it forces the near edge to cover W even
    // when the vertical pin alone wouldn't. On the full-canvas plane the
    // width term never binds (1/p(near) ≤ 1 ≤ H/span, since p(near) ≥
    // cosA·(p0+p1)/2), so k reduces to the shipped fill exactly; span →
    // ph as tilt → 0, so k → H/ph (= 1/zoom for the layout plane — the
    // toggle lands straight on the full-screen stage and Depth only
    // shapes the keystone). Same formula for both aims (the span is
    // aim-symmetric; only the s sign flips inside p).
    // The in-place framing: no fill scaling, no re-centering, and NO
    // containment — the plane pivots about its own center line (the center
    // point sits on the tilt axis, depth zero, and projects to itself), so
    // the element tilts exactly where it was drawn and keeps its TRUE size:
    // a card parked at the workspace edge recedes/swells past the border
    // honestly instead of being shrunk back inside it. The caller's padded
    // stage (makeElementWarp) holds the whole artwork, so nothing is ever
    // chopped at a box and nothing ever changes size.
    if (inPlace) {
      return {
        mode: 'rows',
        projX: (x, y) => rx + (x - rx) * p(y),
        projY: (x, y) => ry + (y - ry) * cosA * p(y),
        widthAt: (y) => p(y),
        slices: Math.min(1080, Math.max(160, Math.round(H))),
      }
    }
    const span = (ph / 2) * cosA * (p(py0) + p(py0 + ph))
    const nearRow = nearBottom ? py0 + ph : py0
    const k = Math.max(H / span, W / (pw * p(nearRow)))
    const yRaw = (y: number): number => (y - ry) * cosA * p(y) * k
    // Re-center the warped plane bbox on the canvas center (span·k ≥ H
    // with equality on the full-canvas plane — kept for float robustness
    // and symmetry with the diagonal family).
    const shift = cy - (yRaw(py0) + yRaw(py0 + ph)) / 2
    return {
      mode: 'rows',
      projX: (x, y) => cx + (x - rx) * p(y) * k,
      projY: (x, y) => yRaw(y) + shift,
      widthAt: (y) => p(y) * k,
      // ~1px source bands (capped for huge canvases): the band-to-band
      // width jog that draws the tilt's silhouette staircase shrinks with
      // the band size — at ≤2px dest bands the staircase hides inside the
      // canvas' own anti-aliasing noise at ANY depth.
      slices: Math.min(1080, Math.max(160, Math.round(H))),
    }
  }

  // Vertical-axis family — the plane turns about its vertical center line
  // like a door (0.25: left edge near, right receding; 0.75: mirrored).
  // One depth factor per column → exact vertical slices; the columns stay
  // vertically centered (the rotation axis is vertical) and the warped
  // bbox re-centers horizontally.
  if (Math.abs(cosPsi) < CARDINAL_EPS) {
    const nearLeft = sinPsi > 0
    const s = nearLeft ? -1 : 1
    const d = CAMERA_D * (pw / 2)
    const p = (x: number): number => d / (d - (x - rx) * s * sinA)
    // FILL normalization, sideways mirror of the rows family: the door
    // turn squashes the HORIZONTAL span, so k pins the PLANE's projected
    // span to the left/right borders exactly and the near edge runs past
    // the top/bottom ones (the height term covers clipped planes).
    // In-place (the rows family's mirror): pivot about the plane's own
    // vertical center line, no fill scaling, no re-centering, NO
    // containment — true size, honest off-edge park (see the rows
    // in-place note).
    if (inPlace) {
      return {
        mode: 'cols',
        projX: (x, y) => rx + (x - rx) * cosA * p(x),
        projY: (x, y) => ry + (y - ry) * p(x),
        heightAt: (x) => p(x),
        slices: Math.min(1080, Math.max(160, Math.round(W))),
      }
    }
    const hspan = (pw / 2) * cosA * (p(px0) + p(px0 + pw))
    const nearCol = nearLeft ? px0 : px0 + pw
    const k = Math.max(W / hspan, H / (ph * p(nearCol)))
    const xRaw = (x: number): number => (x - rx) * cosA * p(x) * k
    const shift = cx - (xRaw(px0) + xRaw(px0 + pw)) / 2
    return {
      mode: 'cols',
      projX: (x, y) => xRaw(x) + shift,
      projY: (x, y) => cy + (y - ry) * p(x) * k,
      heightAt: (x) => p(x) * k,
      slices: Math.min(1080, Math.max(160, Math.round(W))),
    }
  }

  // Diagonal directions — the true slanted-axis rotation. The camera sits
  // at the shared ratio times the depth term's own half-span: exactly the
  // cardinal cameras at ψ = 0/90/180/270, and fold-safe everywhere (the
  // depth never reaches the camera: z_max = sinA·span ≤ sin(MAX_ANGLE)·
  // d / CAMERA_D < d).
  const ux = cosPsi
  const uy = sinPsi
  const span = (ph / 2) * Math.abs(ux) + (pw / 2) * Math.abs(uy)
  const d = CAMERA_D * span
  const oneMinus = 1 - cosA
  const depth = (x: number, y: number): number => {
    const X = x - rx
    const Y = y - ry
    return sinA * (ux * Y - uy * X)
  }
  const rawX = (x: number, y: number): number => {
    const X = x - rx
    const Y = y - ry
    const u = ux * X + uy * Y
    const xp = X * cosA + ux * u * oneMinus
    return rx + xp * (d / (d - depth(x, y)))
  }
  const rawY = (x: number, y: number): number => {
    const X = x - rx
    const Y = y - ry
    const u = ux * X + uy * Y
    const yp = Y * cosA + uy * u * oneMinus
    return ry + yp * (d / (d - depth(x, y)))
  }
  // Fill + re-center on the PLANE: scale k so the projected PLANE-corner
  // bbox COVERS the canvas — k = the larger of the two cover ratios, so
  // the bbox touches the borders in its binding dimension and runs past
  // them in the other (the same fill the slice families reach
  // analytically) — then slide the bbox midpoint back onto the canvas
  // center. The projected edges are monotonic, so the plane's four
  // corners bound the whole shape. At the cardinal boundaries this
  // reduces EXACTLY to the slice families' fill k (the squashed-span
  // ratio is the binding constraint there) — no seam when the dial
  // crosses a cardinal.
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const [x, y] of [
    [px0, py0],
    [px0 + pw, py0],
    [px0, py0 + ph],
    [px0 + pw, py0 + ph],
  ]) {
    const qx = rawX(x, y)
    const qy = rawY(x, y)
    if (qx < minX) minX = qx
    if (qx > maxX) maxX = qx
    if (qy < minY) minY = qy
    if (qy > maxY) maxY = qy
  }
  const k = Math.max(W / (maxX - minX), H / (maxY - minY))
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2

  // ---- the rotSlice raster frame ----
  // Rotate the stage by −ψ into a work canvas whose band axis IS the
  // depth gradient u⊥ = (−sinψ, cosψ): a source point P (from the canvas
  // center) lands at rotated coords (a, b) = (P·u, P·u⊥) — canvas rotate
  // by −ψ does exactly that. The depth term is sinA·b, so the rotated
  // frame's horizontal bands are the exact slice family; run the same
  // snapped ~1px band warp there and rotate back by +ψ. The raster below
  // reproduces the map's projection EXACTLY: the map's screen displacement
  // k·(raw − mid) decomposes along (u, u⊥) as
  //   along: k·(aRel·p(bRel) − MA')   perp: k·(bRel·cosA·p(bRel) − MB')
  // with aRel/bRel measured from the plane center and MA'/MB' the plane-
  // relative bbox midpoint's components — both constant shifts plus the
  // same per-band pinhole factor p, which is precisely a rows-family warp
  // in the rotated frame.
  const absCos = Math.abs(cosPsi)
  const absSin = Math.abs(sinPsi)
  const rotW = Math.ceil(W * absCos + H * absSin)
  const rotH = Math.ceil(W * absSin + H * absCos)
  // The plane center and the raw bbox midpoint, expressed in rotated
  // coords (relative offsets from the canvas center / plane center).
  const dcx = rx - W / 2
  const dcy = ry - H / 2
  const aP = dcx * cosPsi + dcy * sinPsi
  const bP = -dcx * sinPsi + dcy * cosPsi
  const mdx = midX - rx
  const mdy = midY - ry
  const MA = k * (mdx * cosPsi + mdy * sinPsi)
  const MB = k * (-mdx * sinPsi + mdy * cosPsi)
  const pAt = (bRel: number): number => d / (d - bRel * sinA)
  // In-place: the plane center lands at its own rotated position (aP, bP)
  // — no bbox re-centering, no fill scaling, NO containment — and every
  // other point displaces by its plane-relative projected offset (with k
  // gone the displacement IS the raw Rodrigues+pinhole result, so projX/
  // projY reduce to rawX/rawY). True size, honest off-edge park (see the
  // rows in-place note).
  if (inPlace) {
    return {
      mode: 'rotSlice',
      projX: rawX,
      projY: rawY,
      psi,
      rotW,
      rotH,
      rotYAt: (yRot: number): number => {
        const bRel = yRot - rotH / 2 - bP
        return rotH / 2 + bP + bRel * cosA * pAt(bRel)
      },
      rotXAt: (xRot: number, yRot: number): number => {
        const bRel = yRot - rotH / 2 - bP
        const aRel = xRot - rotW / 2 - aP
        return rotW / 2 + aP + aRel * pAt(bRel)
      },
      slices: Math.min(1080, Math.max(160, Math.round(rotH))),
    }
  }
  const rotYAt = (yRot: number): number => {
    const bRel = yRot - rotH / 2 - bP
    return rotH / 2 + bRel * cosA * pAt(bRel) * k - MB
  }
  const rotXAt = (xRot: number, yRot: number): number => {
    const bRel = yRot - rotH / 2 - bP
    const aRel = xRot - rotW / 2 - aP
    return rotW / 2 + aRel * pAt(bRel) * k - MA
  }
  return {
    mode: 'rotSlice',
    projX: (x, y) => cx + (rawX(x, y) - midX) * k,
    projY: (x, y) => cy + (rawY(x, y) - midY) * k,
    psi,
    rotW,
    rotH,
    rotYAt,
    rotXAt,
    // ~1px source bands over the ROTATED canvas' band axis (capped for
    // huge canvases) — the same density the cardinals run at.
    slices: Math.min(1080, Math.max(160, Math.round(rotH))),
  }
}

/** The on-screen bbox of a source rect under the warp — the Image style's
 *  artwork footprint (imageVizRect) rides the tilt so the camcorder's
 *  tape-frame anchor follows the tilted picture (which the fill
 *  normalization may push past the canvas borders — the caller clips).
 *  The rect maps to a quad; the anchor only needs its bounds. */
export function warpPerspRect(
  rect: { x: number; y: number; w: number; h: number },
  map: PerspectiveMap,
): { x: number; y: number; w: number; h: number } {
  const corners = [
    [rect.x, rect.y],
    [rect.x + rect.w, rect.y],
    [rect.x, rect.y + rect.h],
    [rect.x + rect.w, rect.y + rect.h],
  ]
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of corners) {
    const px = map.projX(x, y)
    const py = map.projY(x, y)
    if (px < minX) minX = px
    if (py < minY) minY = py
    if (px > maxX) maxX = px
    if (py > maxY) maxY = py
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

/* ------------------------- the discrete-element stage ------------------------- */

/** A padded warp stage for a discrete element: an offscreen rect (canvas
 *  coords, quantized to whole blocks) big enough to hold the element's
 *  FULL drawn extent plus everything its tilt can land on the canvas —
 *  and the map to rasterize it. The caller draws the element into a
 *  w×h work canvas translated by (−ox, −oy), warps with applyPerspective
 *  Warp(stage.w, stage.h, map), and blits the result back at (−ox, −oy):
 *  the workspace border then crops the FINAL blit only — the element
 *  itself never shrinks and never gets chopped at a box, however large
 *  it is or wherever it is parked. */
export interface ElementWarpStage {
  ox: number
  oy: number
  w: number
  h: number
  map: PerspectiveMap
}

/** The outcome for one element pass: 'off' — the tilt is the identity
 *  (or the degenerate guard tripped) → draw flat; 'hidden' — neither the
 *  element nor anything its warp produces reaches the canvas → skip the
 *  pass entirely; 'warp' — draw through the padded stage. */
export type ElementWarpResult =
  | { kind: 'off' }
  | { kind: 'hidden' }
  | { kind: 'warp'; stage: ElementWarpStage }

/** Stage rects snap to this block grid so slow drifts (park dials, the
 *  audio pulse swelling a card) reuse the same work canvases instead of
 *  reallocating them every frame. */
const STAGE_BLOCK = 256

/** Hard cap on one stage's dimensions (defensive — a sane config stays
 *  under ~4k; beyond it the flat fallback is kinder than a failed canvas). */
const STAGE_MAX = 8192

/**
 * Build the padded warp stage for one discrete-element pass.
 *
 * `plane` — the element's 3D card (its tilt footprint; the pivot is its
 * center). `content` — everything the pass can DRAW (the plane plus
 * shadows, halo reach, frost pane...); the tilt warps content outside the
 * plane too, by the same map. `margin` — extra padding around the union
 * (anti-aliasing slop).
 *
 * The stage rect = the union of `content` and its PROJECTED bbox (the
 * near-edge swell and the far-edge pull-in can both carry off-rect pixels
 * toward the canvas), floored/ceiled, padded, and snapped to the block
 * grid. The map is rebuilt from the stage dims with the SAME plane
 * (translated into stage coords) — for the in-place fit the projection is
 * plane-relative only, so the provisional map (used to measure the
 * projected bbox) and the final map agree EXACTLY.
 */
export function makeElementWarp(
  W: number,
  H: number,
  tilt: number,
  direction: number,
  plane: PerspectivePlane,
  content: PerspectivePlane,
  margin = 4,
): ElementWarpResult {
  // Provisional map from the canvas rect — its projection is used purely
  // as a measuring device (plane-relative, identical for any stage size).
  const measure = makePerspectiveMap(W, H, tilt, direction, plane, { fit: 'inPlace' })
  if (!measure) return { kind: 'off' }
  const q = warpPerspRect(content, measure)
  let x0 = Math.floor(Math.min(content.x, q.x) - margin)
  let y0 = Math.floor(Math.min(content.y, q.y) - margin)
  let x1 = Math.ceil(Math.max(content.x + content.w, q.x + q.w) + margin)
  let y1 = Math.ceil(Math.max(content.y + content.h, q.y + q.h) + margin)
  // Nothing this pass can draw reaches the canvas — skip it honestly
  // (the same cull a flat draw gets from the canvas clip, but without
  // paying for a huge off-screen stage).
  if (x1 <= 0 || y1 <= 0 || x0 >= W || y0 >= H) return { kind: 'hidden' }
  if (x1 - x0 > STAGE_MAX || y1 - y0 > STAGE_MAX) return { kind: 'off' }
  // Snap the rect outward onto the block grid (stable canvas sizes).
  x0 = Math.floor(x0 / STAGE_BLOCK) * STAGE_BLOCK
  y0 = Math.floor(y0 / STAGE_BLOCK) * STAGE_BLOCK
  x1 = Math.ceil(x1 / STAGE_BLOCK) * STAGE_BLOCK
  y1 = Math.ceil(y1 / STAGE_BLOCK) * STAGE_BLOCK
  const w = x1 - x0
  const h = y1 - y0
  const map = makePerspectiveMap(
    w,
    h,
    tilt,
    direction,
    { x: plane.x - x0, y: plane.y - y0, w: plane.w, h: plane.h },
    { fit: 'inPlace' },
  )
  if (!map) return { kind: 'off' }
  return { kind: 'warp', stage: { ox: x0, oy: y0, w, h, map } }
}

/**
 * The SHARED-SURFACE stage: element passes riding ONE angle (the synced
 * vinyl & cover, Separate-mode elements with matching dials, 'W/
 * visualizer' followers) tilt on the WORKSPACE's own plane — the exact map
 * the visualizer's stage tilt builds (makePerspectiveMap on the full
 * canvas, fill framing) — so everything sharing an angle sits on ONE
 * continuous 3D surface and turns together, the way a real sleeve+record
 * photographed at an angle reads: the record's foreshortening follows its
 * POSITION ON THE PLANE (its far side pulls back harder than the sleeve's
 * near edge), which per-element pivots can never produce. This is also the
 * geometry the per-element tilts SHIPPED with, so the direction/depth
 * dials map to the same looks they always did — no angle was lost, the
 * framing under them was.
 *
 * The stage holds the pass's FULL content (`content` — everything the
 * group can draw: artwork rects, shadow throw, halo reach) plus its
 * projected bbox under the canvas-anchored map, so oversized cards and
 * edge parks draw whole at their TRUE size and the workspace border crops
 * the FINAL blit only — no box chop anywhere, and no containment rescale
 * (the map never folds a park-dependent factor into the projection; a card
 * pushed off the workspace runs past the border at constant size, exactly
 * like the in-place stage does).
 *
 * RASTER PRECISION — the canvas map's projection is anchored to the
 * workspace (the fill k pins the plane's span to the canvas dims, the
 * projected bbox re-centers on the canvas middle), so it CANNOT be rebuilt
 * at stage dims: the returned map wraps the canvas map into stage
 * coordinates (translatePerspectiveMap), which reproduces the canvas
 * projection exactly — the stage raster and the full-frame raster agree to
 * float noise at every stage pixel.
 */
export function makeSharedElementWarp(
  W: number,
  H: number,
  tilt: number,
  direction: number,
  content: PerspectivePlane,
  margin = 4,
): ElementWarpResult {
  // The canvas-anchored map — the exact call the visualizer's stage tilt
  // makes, so a shared angle IS one surface with the bars in 'W/
  // visualizer' mode (at the factory framing) and one rigid object in sync
  // mode.
  const canvasMap = makePerspectiveMap(W, H, tilt, direction)
  if (!canvasMap) return { kind: 'off' }
  const q = warpPerspRect(content, canvasMap)
  let x0 = Math.floor(Math.min(content.x, q.x) - margin)
  let y0 = Math.floor(Math.min(content.y, q.y) - margin)
  let x1 = Math.ceil(Math.max(content.x + content.w, q.x + q.w) + margin)
  let y1 = Math.ceil(Math.max(content.y + content.h, q.y + q.h) + margin)
  // Nothing this pass can draw reaches the canvas — skip it honestly
  // (the same cull a flat draw gets from the canvas clip).
  if (x1 <= 0 || y1 <= 0 || x0 >= W || y0 >= H) return { kind: 'hidden' }
  if (x1 - x0 > STAGE_MAX || y1 - y0 > STAGE_MAX) return { kind: 'off' }
  // Snap the rect outward onto the block grid (stable canvas sizes across
  // slow drifts).
  x0 = Math.floor(x0 / STAGE_BLOCK) * STAGE_BLOCK
  y0 = Math.floor(y0 / STAGE_BLOCK) * STAGE_BLOCK
  x1 = Math.ceil(x1 / STAGE_BLOCK) * STAGE_BLOCK
  y1 = Math.ceil(y1 / STAGE_BLOCK) * STAGE_BLOCK
  const w = x1 - x0
  const h = y1 - y0
  const map = translatePerspectiveMap(canvasMap, W, H, x0, y0, w, h)
  if (!map) return { kind: 'off' }
  return { kind: 'warp', stage: { ox: x0, oy: y0, w, h, map } }
}

/**
 * Wrap a canvas-anchored map into stage coordinates. The stage pixel
 * (sx, sy) holds the canvas pixel (sx + ox, sy + oy) — the caller draws
 * with translate(−ox, −oy) — and the warped stage blits back at (ox, oy),
 * so every projection input shifts by (+ox, +oy) and every output by
 * (−ox, −oy):
 *
 *   proj_stage(x, y) = proj_canvas(x + ox, y + oy) − (ox, oy)
 *
 * rows / cols — exact by substitution: the projections are affine along
 * each band axis at fixed depth, and the band raster only ever evaluates
 * them at stage-coordinate inputs, so the wrapped closures rasterize the
 * canvas projection of the stage content exactly.
 *
 * rotSlice — the rotated frame needs one more constant. The canvas map's
 * band warp rotates around the CANVAS center C_c into the rotated canvas
 * M_c = (rotW_c/2, rotH_c/2); the stage raster rotates around the STAGE
 * center C_s into M_s = (rotW_s/2, rotH_s/2) (the wrapped rotW/rotH grow
 * to bound the rotated stage). With P = S + O (the canvas point behind a
 * stage point), both frames relate by the constant
 *
 *   D = R(−ψ)·(C_c − C_s − O) + M_s − M_c
 *
 * so rotated-stage coords = rotated-canvas coords + D in BOTH the band
 * source (ra) and the band dest (rb) — substituting b_c = b_s − D_y into
 * the canvas map's rotYAt/rotXAt and shifting their outputs back by D
 * reproduces the canvas raster identity at every stage pixel. Sanity: at
 * O = 0, C_s = C_c, M_s = M_c (the stage IS the canvas) D = 0 and the
 * wrap reduces to the identity.
 */
function translatePerspectiveMap(
  map: PerspectiveMap,
  canvasW: number,
  canvasH: number,
  ox: number,
  oy: number,
  w: number,
  h: number,
): PerspectiveMap | null {
  const projX = (x: number, y: number): number => map.projX(x + ox, y + oy) - ox
  const projY = (x: number, y: number): number => map.projY(x + ox, y + oy) - oy
  if (map.mode === 'rows') {
    return {
      mode: 'rows',
      projX,
      projY,
      widthAt: map.widthAt ? (y: number) => map.widthAt!(y + oy) : undefined,
      slices: Math.min(1080, Math.max(160, Math.round(h))),
    }
  }
  if (map.mode === 'cols') {
    return {
      mode: 'cols',
      projX,
      projY,
      heightAt: map.heightAt ? (x: number) => map.heightAt!(x + ox) : undefined,
      slices: Math.min(1080, Math.max(160, Math.round(w))),
    }
  }
  if (map.mode === 'rotSlice') {
    const psi = map.psi!
    const cos = Math.cos(psi)
    const sin = Math.sin(psi)
    const rotW = Math.ceil(w * Math.abs(cos) + h * Math.abs(sin))
    const rotH = Math.ceil(w * Math.abs(sin) + h * Math.abs(cos))
    const dcx = canvasW / 2 - ox - w / 2
    const dcy = canvasH / 2 - oy - h / 2
    const dx = dcx * cos + dcy * sin + (rotW - map.rotW!) / 2
    const dy = -dcx * sin + dcy * cos + (rotH - map.rotH!) / 2
    return {
      mode: 'rotSlice',
      projX,
      projY,
      psi,
      rotW,
      rotH,
      rotYAt: (yRot: number): number => map.rotYAt!(yRot - dy) + dy,
      rotXAt: (xRot: number, yRot: number): number =>
        map.rotXAt!(xRot - dx, yRot - dy) + dx,
      slices: Math.min(1080, Math.max(160, Math.round(rotH))),
    }
  }
  return null
}

/** The two reused rotated-frame work canvases (module-level — the warp
 *  runs synchronously per layer draw, so two slots never collide; they
 *  resize on demand and every use overwrites them completely, which keeps
 *  the raster deterministic in the live preview and every export). */
let rotCanvasA: HTMLCanvasElement | null = null
let rotCanvasB: HTMLCanvasElement | null = null
function rotWork(slot: 'a' | 'b', w: number, h: number): HTMLCanvasElement {
  let c = slot === 'a' ? rotCanvasA : rotCanvasB
  if (!c) {
    c = document.createElement('canvas')
    if (slot === 'a') rotCanvasA = c
    else rotCanvasB = c
  }
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  return c
}

/**
 * The warp itself: rasterize the source layer onto dstCtx through the
 * map. dstCtx must be identity-transformed and cleared — the source and
 * dest are both W×H canvas-space pictures (the stage draws full-bleed;
 * the caller frames the warped result through the Layout transform).
 *
 * rows / cols — the exact slice families: a stack of thin horizontal (or
 * vertical) bands, each stretched by its own depth factor, with the
 * abutting dest edges ROUNDED TO WHOLE PIXELS. Adjacent bands share
 * their rounded edge by construction (both come from the same
 * Math.round(map edge) at the same source coordinate), so the raster is
 * seam-free and — the point of the snapping — ALPHA-EXACT: every pixel
 * row is drawn by exactly one call at full coverage. Fractional band
 * edges would hand each boundary pixel to two partial coverages whose
 * source-over composite loses alpha (1 − c1·c2 < 1), letting the dark
 * backdrop bleed through as banding stripes and a hard seam in the
 * squashed far region. A band whose rounded edges collapse skips — the
 * honest ~1px nearest-neighbor decimation of a squashed plane. Each
 * band's own left/right (rows) or top/bottom (cols) ends stay fractional:
 * they are the silhouette, and their anti-aliasing is the shape edge.
 *
 * rotSlice — the diagonal directions: rotate the stage by −psi into a
 * reused work canvas (ONE uniform anti-aliased resample — no compositing
 * of partial coverages, so no seams and no alpha loss), run the same
 * snapped band warp over the rotated frame's band axis (which IS the
 * depth gradient), and rotate back by +psi. The composed raster
 * reproduces the map's projection exactly (see makePerspectiveMap) —
 * with none of the old affine-mesh's per-cell corner drift or clip
 * crosshatch.
 */
export function applyPerspectiveWarp(
  src: HTMLCanvasElement,
  dstCtx: CanvasRenderingContext2D,
  W: number,
  H: number,
  map: PerspectiveMap,
): void {
  if (map.mode === 'rows') {
    const n = map.slices
    const bandSrc = H / n
    for (let i = 0; i < n; i++) {
      // Source band edges in canvas coords — both derived from the same
      // i·bandSrc formula, so adjacent bands share their edge exactly.
      const y0 = i * bandSrc
      const y1 = (i + 1) * bandSrc
      // Dest edges straight off the map, rounded to WHOLE PIXEL rows —
      // the alpha-exact tiling (see the doc block). projX is affine in x
      // at fixed y, so the stretch matches the projection exactly —
      // including planes parked off the canvas center, where the band is
      // NOT canvas-centered.
      const dy0 = Math.round(map.projY(0, y0))
      const dy1 = Math.round(map.projY(0, y1))
      if (dy1 <= dy0) continue
      const yMid = (y0 + y1) / 2
      const dx = map.projX(0, yMid)
      const width = map.projX(W, yMid) - dx
      dstCtx.drawImage(src, 0, y0, W, bandSrc, dx, dy0, width, dy1 - dy0)
    }
    return
  }

  if (map.mode === 'cols') {
    const n = map.slices
    const bandSrc = W / n
    for (let i = 0; i < n; i++) {
      const x0 = i * bandSrc
      const x1 = (i + 1) * bandSrc
      const dx0 = Math.round(map.projX(x0, 0))
      const dx1 = Math.round(map.projX(x1, 0))
      if (dx1 <= dx0) continue
      // The column's vertical span — both edges from the same x0 (the
      // columns stay centered on the canvas middle; the height carries
      // the column's depth factor). Fractional: the column's own
      // top/bottom silhouette, correctly anti-aliased.
      const dy0 = map.projY(x0, 0)
      const dy1 = map.projY(x0, H)
      dstCtx.drawImage(
        src,
        x0,
        0,
        bandSrc,
        H,
        dx0,
        dy0,
        Math.max(0.01, dx1 - dx0),
        Math.max(0.01, dy1 - dy0),
      )
    }
    return
  }

  // rotSlice — the diagonal raster: rotate in, snapped band warp, rotate
  // back. Three compositing-safe stages (single draws + alpha-exact
  // tiling) — no partial-coverage stacking anywhere.
  const psi = map.psi!
  const rotW = map.rotW!
  const rotH = map.rotH!
  const rotYAt = map.rotYAt!
  const rotXAt = map.rotXAt!
  // 1 — the stage rotated by −psi (the rotated frame's band axis is the
  //     depth gradient; canvas rotate(−psi) maps a source offset P to
  //     (P·u, P·u⊥) exactly).
  const ra = rotWork('a', rotW, rotH)
  const raCtx = ra.getContext('2d')!
  raCtx.setTransform(1, 0, 0, 1, 0, 0)
  raCtx.clearRect(0, 0, rotW, rotH)
  raCtx.save()
  raCtx.translate(rotW / 2, rotH / 2)
  raCtx.rotate(-psi)
  raCtx.translate(-W / 2, -H / 2)
  raCtx.drawImage(src, 0, 0)
  raCtx.restore()
  // 2 — the snapped band warp over the rotated frame (the rows family
  //     with the near side at the rotated canvas' bottom).
  const rb = rotWork('b', rotW, rotH)
  const rbCtx = rb.getContext('2d')!
  rbCtx.setTransform(1, 0, 0, 1, 0, 0)
  rbCtx.clearRect(0, 0, rotW, rotH)
  const n = map.slices
  const bandSrc = rotH / n
  for (let i = 0; i < n; i++) {
    const y0 = i * bandSrc
    const y1 = (i + 1) * bandSrc
    const dy0 = Math.round(rotYAt(y0))
    const dy1 = Math.round(rotYAt(y1))
    if (dy1 <= dy0) continue
    const yMid = (y0 + y1) / 2
    const xL = rotXAt(0, yMid)
    const xR = rotXAt(rotW, yMid)
    rbCtx.drawImage(ra, 0, y0, rotW, bandSrc, xL, dy0, xR - xL, dy1 - dy0)
  }
  // 3 — rotate the warped stage back by +psi (one uniform resample).
  dstCtx.save()
  dstCtx.translate(W / 2, H / 2)
  dstCtx.rotate(psi)
  dstCtx.translate(-rotW / 2, -rotH / 2)
  dstCtx.drawImage(rb, 0, 0)
  dstCtx.restore()
}
