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
 * The depth term is a PLANE over the canvas — which is why the two
 * cardinal families rasterize EXACTLY as thin slices (a whole row or
 * column shares one depth factor, so a thin slice is an exact stretch —
 * the same drawImage-slicing family the wave-warp and glitch filters
 * already use; canvas 2D has no per-pixel perspective). Diagonal
 * directions vary depth across rows AND columns, so they rasterize as an
 * affine mesh: small cells, each mapped by its own corner-fitted
 * transform.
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
 * testable without a canvas.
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

/** The half-pixel bleed shared by the mesh raster: every cell's source rect
 *  grows half a pixel into its right/bottom neighbor and every triangle's
 *  clip inflates half a pixel outward from its centroid, so rasterizer
 *  rounding can never open a hairline seam (the neighbor redraws the shared
 *  edge with its own exact projection). */
const MESH_BLEED = 0.5

export type PerspectiveMode = 'rows' | 'cols' | 'mesh'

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

export interface PerspectiveMap {
  mode: PerspectiveMode
  /** Dest x for a source point (CANVAS px coords, x 0..W, y 0..H). Rows:
   *  y picks the row's scale; cols: y is ignored; mesh: both matter. */
  projX: (x: number, y: number) => number
  /** Dest y for a source point. Rows: x is ignored; cols: x picks the
   *  column's scale; mesh: both matter. */
  projY: (x: number, y: number) => number
  /** Row path — the per-row width factor (p·k); the trapezoid's local
   *  width share (1 at the near edge). */
  widthAt?: (y: number) => number
  /** Col path — the per-column height factor (p·k; 1 at the near edge). */
  heightAt?: (x: number) => number
  /** Mesh path — the cell grid the raster loop tiles with. */
  meshCols?: number
  meshRows?: number
  /** drawImage call count per frame (bands or cells). */
  slices: number
}

/** The perspective map for a layer canvas W×H at tilt 0..1 pointing along
 *  direction 0..1 (0 = top edge receding), with the 3D plane taken as the
 *  layer's own footprint `plane` (canvas pixels — the layout transform's
 *  image of the canvas rect; omitted → the whole canvas), or null when
 *  the tilt is the identity (the caller skips the whole pass). All
 *  coordinates in and out are CANVAS pixels — the centered-axis math
 *  lives inside. */
export function makePerspectiveMap(
  W: number,
  H: number,
  tilt: number,
  direction = 0,
  plane?: PerspectivePlane,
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
  // garbage or degenerate.
  let px0 = 0
  let py0 = 0
  let pw = W
  let ph = H
  if (
    plane &&
    Number.isFinite(plane.x) &&
    Number.isFinite(plane.y) &&
    Number.isFinite(plane.w) &&
    Number.isFinite(plane.h) &&
    plane.w > 0 &&
    plane.h > 0
  ) {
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
    const span = (ph / 2) * cosA * (p(py0) + p(py0 + ph))
    const nearRow = nearBottom ? py0 + ph : py0
    const k = Math.max(H / span, W / (pw * p(nearRow)))
    const yRaw = (y: number): number => (y - ry) * cosA * p(y) * k
    // Re-center the warped plane bbox on the canvas center (span·k ≥ H
    // with equality on the full-canvas plane — kept for float robustness
    // and symmetry with the mesh family).
    const shift = cy - (yRaw(py0) + yRaw(py0 + ph)) / 2
    return {
      mode: 'rows',
      projX: (x, y) => cx + (x - rx) * p(y) * k,
      projY: (x, y) => yRaw(y) + shift,
      widthAt: (y) => p(y) * k,
      // ~1px source bands (capped for huge canvases): the band-to-band
      // width jog that draws the tilt's silhouette staircase shrinks with
      // the band size — at ≤2px dest bands the staircase hides inside the
      // canvas' own anti-aliasing noise at ANY depth (the old 144 cap
      // left visible blocky steps at deep tilts on large layers).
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
  const meshCols = Math.min(28, Math.max(10, Math.round(W / 36)))
  const meshRows = Math.min(20, Math.max(8, Math.round(H / 36)))
  return {
    mode: 'mesh',
    projX: (x, y) => cx + (rawX(x, y) - midX) * k,
    projY: (x, y) => cy + (rawY(x, y) - midY) * k,
    meshCols,
    meshRows,
    slices: meshCols * meshRows,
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

/**
 * The warp itself: rasterize the source layer onto dstCtx through the
 * map. dstCtx must be identity-transformed and cleared — the source and
 * dest are both W×H canvas-space pictures (the stage draws full-bleed;
 * the caller frames the warped result through the Layout transform).
 *
 * rows / cols — the exact slice families: a stack of thin horizontal (or
 * vertical) bands, each stretched by its own depth factor. Adjacent bands
 * share their dest edge by construction (both come from the same
 * i·bandSrc formula), so the raster is seam-free; within a band the
 * across-scale is the band-mid value, which at ~1px band sizes keeps the
 * silhouette's staircase inside the canvas' own anti-aliasing noise at
 * every depth.
 *
 * mesh — the diagonal raster: a grid of small cells, each drawn as TWO
 * clipped triangles (the standard texture-mapping decomposition — a
 * perspective quad is not an affine image, so one affine per cell pins
 * only three corners and the fourth drifts by several pixels at deep
 * tilts, drawing visible blocky seam lines along the cell grid). Each
 * triangle pins ITS OWN three corners exactly, so the affine along a
 * shared edge is the linear interpolation between the same two projected
 * points on both sides — neighboring cells meet EXACTLY and no seam can
 * open (each triangle's clip is inflated half a pixel outward so
 * rasterizer rounding never leaves a hairline gap either).
 */
export function applyPerspectiveWarp(
  src: HTMLCanvasElement,
  dstCtx: CanvasRenderingContext2D,
  W: number,
  H: number,
  map: PerspectiveMap,
): void {
  if (map.mode === 'rows') {
    const widthAt = map.widthAt!
    const n = map.slices
    const bandSrc = H / n
    for (let i = 0; i < n; i++) {
      // Source band edges in canvas coords — both derived from the same
      // i·bandSrc formula, so adjacent bands share their edge exactly.
      const y0 = i * bandSrc
      const y1 = (i + 1) * bandSrc
      // Dest edges straight off the map (projX is affine in x at fixed y,
      // so the stretch matches the projection exactly — including planes
      // parked off the canvas center, where the band is NOT canvas-
      // centered).
      const yMid = (y0 + y1) / 2
      const dx = map.projX(0, yMid)
      const width = map.projX(W, yMid) - dx
      const dy0 = map.projY(0, y0)
      const dy1 = map.projY(0, y1)
      dstCtx.drawImage(
        src,
        0,
        y0,
        W,
        bandSrc,
        dx,
        dy0,
        width,
        Math.max(0.01, dy1 - dy0),
      )
    }
    return
  }

  if (map.mode === 'cols') {
    const n = map.slices
    const bandSrc = W / n
    for (let i = 0; i < n; i++) {
      const x0 = i * bandSrc
      const x1 = (i + 1) * bandSrc
      const dx0 = map.projX(x0, 0)
      const dx1 = map.projX(x1, 0)
      // The column's vertical span — both edges from the same x0 (the
      // columns stay centered on the canvas middle; the height carries
      // the column's depth factor).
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

  // Mesh — the diagonal raster, two exact triangles per cell.
  const MC = map.meshCols!
  const MR = map.meshRows!
  const cw = W / MC
  const ch = H / MR
  dstCtx.save()
  for (let j = 0; j < MR; j++) {
    const y0 = j * ch
    const sh = j < MR - 1 ? ch + MESH_BLEED : ch
    for (let i = 0; i < MC; i++) {
      const x0 = i * cw
      const sw = i < MC - 1 ? cw + MESH_BLEED : cw
      // The cell's four projected corners — shared exactly with the
      // neighboring cells (every cell reads the same projection at the
      // same source point).
      const q00x = map.projX(x0, y0)
      const q00y = map.projY(x0, y0)
      const q10x = map.projX(x0 + cw, y0)
      const q10y = map.projY(x0 + cw, y0)
      const q01x = map.projX(x0, y0 + ch)
      const q01y = map.projY(x0, y0 + ch)
      const q11x = map.projX(x0 + cw, y0 + ch)
      const q11y = map.projY(x0 + cw, y0 + ch)
      drawProjTri(dstCtx, src, x0, y0, sw, sh, x0, y0, x0 + cw, y0, x0, y0 + ch, q00x, q00y, q10x, q10y, q01x, q01y)
      drawProjTri(dstCtx, src, x0, y0, sw, sh, x0 + cw, y0, x0 + cw, y0 + ch, x0, y0 + ch, q10x, q10y, q11x, q11y, q01x, q01y)
    }
  }
  dstCtx.restore()
}

/** One clipped affine triangle: pin the source triangle (ax..cy) to its
 *  projected image (qa..qc) through the affine that maps its three
 *  corners exactly, clip to the triangle (inflated half a pixel outward
 *  from its centroid so rasterizer rounding never opens a hairline gap
 *  against the neighbor), and draw the bleed-enlarged source rect. The
 *  affine along an edge shared with the neighboring triangle interpolates
 *  between the same two projected points on both sides — the cells meet
 *  exactly. */
function drawProjTri(
  dstCtx: CanvasRenderingContext2D,
  src: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  qax: number,
  qay: number,
  qbx: number,
  qby: number,
  qcx: number,
  qcy: number,
): void {
  const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return
  const a = ((qbx - qax) * (cy - ay) - (qcx - qax) * (by - ay)) / det
  const c = ((qcx - qax) * (bx - ax) - (qbx - qax) * (cx - ax)) / det
  const b = ((qby - qay) * (cy - ay) - (qcy - qay) * (by - ay)) / det
  const d = ((qcy - qay) * (bx - ax) - (qby - qay) * (cx - ax)) / det
  if (![a, b, c, d].every(Number.isFinite)) return
  const e = qax - a * ax - c * ay
  const f = qay - b * ax - d * ay
  // The clip triangle, inflated half a pixel outward from its centroid
  // (the affine stays pinned to the EXACT corners — only the clip
  // fringe grows, sampling the bleed the enlarged source rect carries).
  const gx = (ax + bx + cx) / 3
  const gy = (ay + by + cy) / 3
  const grow = (x: number, y: number): [number, number] => {
    const dx = x - gx
    const dy = y - gy
    const len = Math.hypot(dx, dy) || 1
    return [x + (dx / len) * MESH_BLEED, y + (dy / len) * MESH_BLEED]
  }
  const [iax, iay] = grow(ax, ay)
  const [ibx, iby] = grow(bx, by)
  const [icx, icy] = grow(cx, cy)
  dstCtx.save()
  dstCtx.setTransform(a, b, c, d, e, f)
  dstCtx.beginPath()
  dstCtx.moveTo(iax, iay)
  dstCtx.lineTo(ibx, iby)
  dstCtx.lineTo(icx, icy)
  dstCtx.closePath()
  dstCtx.clip()
  dstCtx.drawImage(src, sx, sy, sw, sh, sx, sy, sw, sh)
  dstCtx.restore()
}
