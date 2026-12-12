/**
 * TEMP harness — the Perspective parameter ("Tilt into depth") geometry and
 * its randomize-look integration. The warp's maps are PURE math on
 * (W, H, tilt, direction), so Bun asserts them directly — no canvas needed:
 *   P1  identity — tilt 0 / sub-epsilon / garbage → null map (the caller
 *       skips the whole pass and the layer stays byte-identical), at any
 *       direction; garbage direction falls back to the factory aim
 *   P2  classic transcript — direction 0 is a 1:1 transcription of the
 *       fill-normalized stage-floor formula (pinhole p(y), fill k =
 *       H/span, row pull, re-center) at the SAME plane angle — and the
 *       full-tilt convergence ratio still reads the documented ~49%
 *   P3  fill contract — the warped bbox spans the canvas' squashed
 *       dimension EXACTLY (projY(0,0)≈0, projY(0,H)≈H on the row family:
 *       the tilt shape touches the top/bottom borders, no letterbox), and
 *       the near edge runs PAST the canvas width (the stage floor's near
 *       edge is off-screen) at every tilt
 *   P4  centered — the warped bbox re-centers: projY(0) + projY(H) == H
 *   P5  fill overflow — the near-edge row extends past BOTH left/right
 *       borders (the fill pushes the shape out to the displayed area's
 *       edges; the canvas clips the spill)
 *   P6  narrowing — the far edge is ALWAYS narrower than the near edge,
 *       monotonically toward it (the stage-floor read, both directions)
 *   P7  slice tiling — the row raster's dest bands share their edges
 *       exactly; full coverage, no gaps/overlaps
 *   P8  slices bounded — 40..144 bands/cells at every canvas size
 *   P9  sideways family (dir 0.25 / 0.75) — the exact column raster: the
 *       warped bbox spans 0..W horizontally EXACTLY, the near edge's
 *       height runs past the canvas height, projX is strictly monotonic
 *       (no fold), every column stays vertically centered, and the
 *       column bands tile [0, W] with shared edges
 *   P10 mesh continuity — the diagonal raster at a direction ε off a
 *       cardinal reproduces that cardinal's slice map to float noise (no
 *       seam when the Direction dial crosses 0 / 90 / 180 / 270°)
 *   P11 mesh fill — every diagonal (tilt, direction) in a sweep COVERS
 *       the canvas (bbox touches/overflows all four borders — the fill-k
 *       contract), and a cell's affine reconstructs its own projected
 *       corners (the raster loop's 3-point mapping)
 *   P12 rect warp — the Image style's artwork footprint follows the tilt
 *       on every mode: trapezoid on the row family, positive-sized and
 *       still overlapping the canvas (the fill may push it past the
 *       borders — the canvas clips)
 *   P13 determinism — same (W, H, tilt, direction) → the same map twice,
 *       every mode
 * And the randomize-look rules over the REAL store (2000 rolls):
 *   R1  the clean slate sweeps the tilt AND direction off (factory aim
 *       when the coin lands off, even from manually-set extremes)
 *   R2  the depth-tilt coin lands ~50/50
 *   R3  a rolled tilt is a REAL tilt (0.2..1) and a rolled direction sits
 *       on the full 0..1 compass, snapped to the dial's 0.01 step
 */
import { useStudioStore } from '../src/store/studio'
import { randomizeLook } from '../src/lib/visualizer/randomizer'
import { makePerspectiveMap, warpPerspRect } from '../src/lib/visualizer/perspective-warp'

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}

const TILTS = [0.05, 0.2, 0.4, 0.6, 0.8, 1]
const SHAPES: [number, number][] = [
  [1280, 720],
  [832, 468],
  [720, 1280],
]
const NEW_MAX = 1.1

/* P1 — identity */
assert(makePerspectiveMap(1280, 720, 0) === null, 'P1a tilt 0 → null (flat layer)')
assert(makePerspectiveMap(1280, 720, 0.004) === null, 'P1b sub-epsilon tilt → null')
assert(makePerspectiveMap(1280, 720, -0.5) === null, 'P1c negative tilt → null')
assert(makePerspectiveMap(1280, 720, NaN) === null, 'P1d garbage tilt → null')
assert(
  makePerspectiveMap(1280, 720, 0, 0.5) === null && makePerspectiveMap(1280, 720, 0, NaN) === null,
  'P1e tilt 0 → null at any direction',
)
assert(
  makePerspectiveMap(1280, 720, 0.6, NaN)!.mode === 'rows',
  'P1f garbage direction falls back to the factory aim (rows)',
)

/* P2 — the fill-normalized stage-floor transcript (direction 0) */
{
  // A 1:1 transcription of the fill formula shape at the same plane
  // angle — pinhole p(y), fill k = H/rawSpan, row pull, bbox re-center.
  const W = 832
  const H = 468
  const theta = 0.6 * NEW_MAX
  const sin = Math.sin(theta)
  const cos = Math.cos(theta)
  const h = H / 2
  const cx = W / 2
  const d = 2.6 * h
  const p = (y: number): number => d / (d - (y - h) * sin)
  const span = h * cos * (p(0) + p(H))
  const k = H / span
  const yRaw = (y: number): number => (y - h) * cos * p(y) * k
  const shift = h - (yRaw(0) + yRaw(H)) / 2
  const m = makePerspectiveMap(W, H, 0.6, 0)!
  let same = true
  for (let y = 1; y < H; y += 11) {
    for (let x = 1; x < W; x += 37) {
      if (m.projX(x, y) !== cx + (x - cx) * p(y) * k) same = false
    }
    if (m.projY(0, y) !== yRaw(y) + shift) same = false
    if (m.widthAt!(y) !== p(y) * k) same = false
  }
  assert(same, 'P2a direction 0 is the exact fill-normalized stage-floor formula', '')
  // The full-tilt far/near convergence ratio is scale-free — the fill
  // normalization multiplies both edges by the same k, so the documented
  // ~49% read survives the reframing.
  const mFull = makePerspectiveMap(W, H, 1, 0)!
  const ratio = mFull.widthAt!(1) / mFull.widthAt!(H)
  assert(
    Math.abs(ratio - 0.49) < 0.01,
    'P2b full-tilt far/near convergence still ~49% (scale-free under the fill)',
    `ratio ${ratio.toFixed(3)}`,
  )
}

/* P3..P8 — row family geometry across shapes × tilts (both directions) */
let rowOk = true
const rowDetail: string[] = []
for (const [W, H] of SHAPES) {
  for (const tilt of TILTS) {
    for (const dir of [0, 0.5]) {
      const m = makePerspectiveMap(W, H, tilt, dir)
      if (!m || m.mode !== 'rows') {
        rowOk = false
        rowDetail.push(`bad map at ${W}x${H} t${tilt} d${dir}`)
        continue
      }
      // P2b/P3 monotonic projY
      let prev = -Infinity
      for (let i = 0; i <= 64; i++) {
        const y = m.projY(0, (i / 64) * H)
        if (y <= prev) {
          rowOk = false
          rowDetail.push(`fold at ${W}x${H} t${tilt} d${dir} row ${i}`)
          break
        }
        prev = y
      }
      // P3 fill contract — the warped bbox spans the canvas top-to-bottom
      // EXACTLY (the tilt-squashed dimension pins to the borders, both
      // aims: the shape touches the top/bottom edges of the displayed
      // area instead of floating in a letterbox), and the near edge
      // (bottom at dir 0, top at dir 0.5) runs PAST the canvas width.
      const nearY = dir === 0 ? H : 0
      if (Math.abs(m.projY(0, 0)) > 0.5 || Math.abs(m.projY(0, H) - H) > 0.5) {
        rowOk = false
        rowDetail.push(
          `fill span off: ${m.projY(0, 0).toFixed(1)}..${m.projY(0, H).toFixed(1)} vs 0..${H} at t${tilt} d${dir}`,
        )
      }
      const wNear = m.widthAt!(nearY) * W
      if (wNear < W - 0.5) {
        rowOk = false
        rowDetail.push(`near width ${wNear.toFixed(1)} < W at t${tilt} d${dir}`)
      }
      // P4 re-centered — the warped bbox midpoint sits back on the canvas
      // center (projY(0) + projY(H) == H by the shift construction).
      const mid = m.projY(0, 0) + m.projY(0, H)
      if (Math.abs(mid - H) > H * 0.001) {
        rowOk = false
        rowDetail.push(`bbox midpoint off: ${mid.toFixed(1)} vs ${H} at t${tilt} d${dir}`)
      }
      // P5 fill overflow — the near-edge row extends past BOTH left/right
      // borders (the fill pushes the shape out to the displayed area's
      // edges; the canvas clips what spills). Even the smallest tilt
      // overflow past W here (~1.2% at tilt 0.05) and the ramp grows with
      // the dial.
      const xL = m.projX(0, nearY)
      const xR = m.projX(W, nearY)
      if (!(xL < 0 && xR > W)) {
        rowOk = false
        rowDetail.push(
          `near row not overflowing: ${xL.toFixed(1)}..${xR.toFixed(1)} vs 0..${W} at t${tilt} d${dir}`,
        )
      }
      // P6 narrowing — the far edge is ALWAYS narrower than the near edge
      // (nearY, above), monotonically toward it (the stage-floor read,
      // both directions): walking from the far edge to the near edge,
      // widthAt must never decrease.
      const farY = dir === 0 ? 1 : H - 1
      if (!(m.widthAt!(farY) < m.widthAt!(nearY))) {
        rowOk = false
        rowDetail.push(`far not narrower at ${W}x${H} t${tilt} d${dir}`)
      }
      const yStep = dir === 0 ? 7 : -7
      let prevW = m.widthAt!(farY)
      for (let y = farY + yStep; dir === 0 ? y < nearY : y > nearY; y += yStep) {
        const w = m.widthAt!(y)
        if (w < prevW - 1e-9) {
          rowOk = false
          rowDetail.push(`width not monotonic at row ${y} t${tilt} d${dir}`)
          break
        }
        prevW = w
      }
      // P7 slice tiling — the warp loop's band edges, reconstructed from
      // the exported map: source bands tile [0, H] exactly, adjacent dest
      // edges meet at the same row, and the dest span stays strictly
      // increasing (monotonic map ⇒ positive band heights).
      const n = m.slices
      const bandSrc = H / n
      if (Math.abs(bandSrc * n - H) > 1e-6) {
        rowOk = false
        rowDetail.push(`bands don't tile H: ${bandSrc * n} vs ${H} at t${tilt} d${dir}`)
      }
      let prevEdge = m.projY(0, 0)
      for (let i = 1; i <= n; i++) {
        const edge = m.projY(0, i * bandSrc)
        if (edge <= prevEdge - 1e-9) {
          rowOk = false
          rowDetail.push(`dest band ${i} not advancing (${W}x${H} t${tilt} d${dir})`)
          break
        }
        prevEdge = edge
      }
      // P8 slices bounded
      if (n < 40 || n > 144) {
        rowOk = false
        rowDetail.push(`slices ${n} out of bounds at ${W}x${H}`)
      }
    }
  }
}
assert(
  rowOk,
  'P2–P8 row family: monotonic, fill-pinned to the borders, near edge overflowing, tiled (dir 0 & 0.5)',
  rowDetail.slice(0, 3).join(' | '),
)

/* P9 — the sideways family (exact column raster) */
let colOk = true
const colDetail: string[] = []
for (const [W, H] of SHAPES) {
  for (const tilt of TILTS) {
    for (const dir of [0.25, 0.75]) {
      const m = makePerspectiveMap(W, H, tilt, dir)
      if (!m || m.mode !== 'cols') {
        colOk = false
        colDetail.push(`bad map at ${W}x${H} t${tilt} d${dir}`)
        continue
      }
      // projX strictly monotonic in x (no fold-over)
      let prev = -Infinity
      for (let i = 0; i <= 64; i++) {
        const x = m.projX((i / 64) * W, 0)
        if (x <= prev) {
          colOk = false
          colDetail.push(`fold at ${W}x${H} t${tilt} d${dir} col ${i}`)
          break
        }
        prev = x
      }
      // P9 fill contract — the warped bbox spans 0..W horizontally EXACTLY
      // (the door turn's squashed dimension pins to the left/right
      // borders) and the near edge's height runs PAST the canvas height.
      const nearX = dir === 0.25 ? 0 : W
      if (Math.abs(m.projX(0, 0)) > 0.5 || Math.abs(m.projX(W, 0) - W) > 0.5) {
        colOk = false
        colDetail.push(
          `fill span off: ${m.projX(0, 0).toFixed(1)}..${m.projX(W, 0).toFixed(1)} vs 0..${W} at t${tilt} d${dir}`,
        )
      }
      const hNear = m.heightAt!(nearX) * H
      if (hNear < H - 0.5) {
        colOk = false
        colDetail.push(`near height ${hNear.toFixed(1)} < H at t${tilt} d${dir}`)
      }
      // Every column stays vertically centered
      for (let i = 0; i <= 16; i++) {
        const x = (i / 16) * W
        const mid = m.projY(x, 0) + m.projY(x, H)
        if (Math.abs(mid - H) > H * 0.001) {
          colOk = false
          colDetail.push(`column not centered at x=${x.toFixed(0)} t${tilt} d${dir}`)
          break
        }
      }
      // P9 fill overflow — the near column extends past BOTH top/bottom
      // borders (the sideways fill's spill, mirror of the rows family).
      const yT = m.projY(nearX, 0)
      const yB = m.projY(nearX, H)
      if (!(yT < 0 && yB > H)) {
        colOk = false
        colDetail.push(
          `near column not overflowing: ${yT.toFixed(1)}..${yB.toFixed(1)} vs 0..${H} at t${tilt} d${dir}`,
        )
      }
      // P6 analog — the far edge is always shorter, monotonically toward
      // the near edge (walking far → near, heightAt never decreases)
      const [farX, nearXc] = dir === 0.25 ? [W - 1, 1] : [1, W - 1]
      if (!(m.heightAt!(farX) < m.heightAt!(nearXc))) {
        colOk = false
        colDetail.push(`far not shorter at ${W}x${H} t${tilt} d${dir}`)
      }
      const xStep = dir === 0.25 ? -13 : 13
      let prevH = m.heightAt!(farX)
      for (let x = farX + xStep; dir === 0.25 ? x > nearXc : x < nearXc; x += xStep) {
        const hh = m.heightAt!(x)
        if (hh < prevH - 1e-9) {
          colOk = false
          colDetail.push(`height not monotonic at col ${x} t${tilt} d${dir}`)
          break
        }
        prevH = hh
      }
      // P9 column band tiling — source bands tile [0, W] exactly and the
      // dest x-edges advance (monotonic map ⇒ positive band widths)
      const n = m.slices
      const bandSrc = W / n
      if (Math.abs(bandSrc * n - W) > 1e-6) {
        colOk = false
        colDetail.push(`bands don't tile W at t${tilt} d${dir}`)
      }
      let prevEdge = m.projX(0, 0)
      for (let i = 1; i <= n; i++) {
        const edge = m.projX(i * bandSrc, 0)
        if (edge <= prevEdge - 1e-9) {
          colOk = false
          colDetail.push(`dest band ${i} not advancing (${W}x${H} t${tilt} d${dir})`)
          break
        }
        prevEdge = edge
      }
      if (n < 40 || n > 144) {
        colOk = false
        colDetail.push(`slices ${n} out of bounds at ${W}x${H}`)
      }
    }
  }
}
assert(
  colOk,
  'P9 sideways family: monotonic, fill-pinned to the borders, near edge overflowing, columns centered, tiled',
  colDetail.slice(0, 3).join(' | '),
)

/* P10 — mesh continuity at the cardinal boundaries */
{
  const W = 832
  const H = 468
  const row0 = makePerspectiveMap(W, H, 0.6, 0)!
  const meshNear0 = makePerspectiveMap(W, H, 0.6, 1e-8)!
  let worst = 0
  for (let y = 0; y <= H; y += 29) {
    for (let x = 0; x <= W; x += 53) {
      worst = Math.max(worst, Math.abs(meshNear0.projX(x, y) - row0.projX(x, y)))
      worst = Math.max(worst, Math.abs(meshNear0.projY(x, y) - row0.projY(x, y)))
    }
  }
  assert(worst < 1e-6 * W, 'P10a mesh at ε-off 0 == the row map (no seam crossing dir 0)', `worst ${worst.toExponential(2)}`)
  const col25 = makePerspectiveMap(W, H, 0.6, 0.25)!
  const meshNear25 = makePerspectiveMap(W, H, 0.6, 0.25 + 1e-8)!
  worst = 0
  for (let y = 0; y <= H; y += 29) {
    for (let x = 0; x <= W; x += 53) {
      worst = Math.max(worst, Math.abs(meshNear25.projX(x, y) - col25.projX(x, y)))
      worst = Math.max(worst, Math.abs(meshNear25.projY(x, y) - col25.projY(x, y)))
    }
  }
  assert(worst < 1e-6 * W, 'P10b mesh at ε-off 90° == the col map (no seam crossing dir 0.25)', `worst ${worst.toExponential(2)}`)
}

/* P11 — mesh fit: the diagonal sweep stays in-frame; a cell's affine
   reconstructs its own projected corners */
let meshOk = true
const meshDetail: string[] = []
for (const [W, H] of SHAPES) {
  for (const tilt of TILTS) {
    for (const dir of [0.1, 0.3, 0.4, 0.6, 0.7, 0.9]) {
      const m = makePerspectiveMap(W, H, tilt, dir)
      if (!m || m.mode !== 'mesh') {
        meshOk = false
        meshDetail.push(`bad map at ${W}x${H} t${tilt} d${dir}`)
        continue
      }
      const corners = [
        [m.projX(0, 0), m.projY(0, 0)],
        [m.projX(W, 0), m.projY(W, 0)],
        [m.projX(0, H), m.projY(0, H)],
        [m.projX(W, H), m.projY(W, H)],
      ]
      const xs = corners.map((c) => c[0])
      const ys = corners.map((c) => c[1])
      // P11 fill — the bbox COVERS the canvas: touches/overflows all four
      // borders (k = the larger cover ratio by construction), so the
      // diagonal tilt reaches the displayed area's edges too.
      const bMinX = Math.min(...xs)
      const bMaxX = Math.max(...xs)
      const bMinY = Math.min(...ys)
      const bMaxY = Math.max(...ys)
      if (bMinX > 0.5 || bMaxX < W - 0.5 || bMinY > 0.5 || bMaxY < H - 0.5) {
        meshOk = false
        meshDetail.push(
          `bbox not covering canvas: ${bMinX.toFixed(1)},${bMinY.toFixed(1)}..${bMaxX.toFixed(1)},${bMaxY.toFixed(1)} vs 0,0..${W},${H} at t${tilt} d${dir}`,
        )
      }
      // The warped bbox re-centers on the canvas middle
      const midX = (bMinX + bMaxX) / 2
      const midY = (bMinY + bMaxY) / 2
      if (Math.abs(midX - W / 2) > W * 0.001 || Math.abs(midY - H / 2) > H * 0.001) {
        meshOk = false
        meshDetail.push(`bbox midpoint off at ${W}x${H} t${tilt} d${dir}`)
      }
      // The grid tiles the canvas exactly (the raster loop's cell edges)
      if (Math.abs((W / m.meshCols!) * m.meshCols! - W) > 1e-6 || Math.abs((H / m.meshRows!) * m.meshRows! - H) > 1e-6) {
        meshOk = false
        meshDetail.push(`mesh grid doesn't tile at ${W}x${H}`)
      }
      if (m.slices !== m.meshCols! * m.meshRows! || m.slices < 80 || m.slices > 560) {
        meshOk = false
        meshDetail.push(`mesh cells ${m.slices} out of bounds at ${W}x${H}`)
      }
    }
  }
}
assert(
  meshOk,
  'P11 mesh sweep: covers the canvas, re-centered, grid tiles the canvas, cells bounded',
  meshDetail.slice(0, 3).join(' | '),
)
{
  // One cell's affine (the raster loop's math) pins the three corners.
  const W = 832
  const H = 468
  const m = makePerspectiveMap(W, H, 0.7, 0.35)!
  const MC = m.meshCols!
  const MR = m.meshRows!
  const cw = W / MC
  const ch = H / MR
  const i = 2
  const j = 3
  const x0 = i * cw
  const y0 = j * ch
  const x00 = m.projX(x0, y0)
  const y00 = m.projY(x0, y0)
  const x10 = m.projX(x0 + cw, y0)
  const y10 = m.projY(x0 + cw, y0)
  const x01 = m.projX(x0, y0 + ch)
  const y01 = m.projY(x0, y0 + ch)
  const a = (x10 - x00) / cw
  const b = (y10 - y00) / cw
  const c = (x01 - x00) / ch
  const dd = (y01 - y00) / ch
  const e = x00 - a * x0 - c * y0
  const f = y00 - b * x0 - dd * y0
  const ax = (px: number, py: number): number => a * px + c * py + e
  const ay = (px: number, py: number): number => b * px + dd * py + f
  const okCorner =
    Math.abs(ax(x0, y0) - x00) < 1e-9 &&
    Math.abs(ay(x0, y0) - y00) < 1e-9 &&
    Math.abs(ax(x0 + cw, y0) - x10) < 1e-9 &&
    Math.abs(ay(x0 + cw, y0) - y10) < 1e-9 &&
    Math.abs(ax(x0, y0 + ch) - x01) < 1e-9 &&
    Math.abs(ay(x0, y0 + ch) - y01) < 1e-9
  assert(okCorner, 'P11b cell affine pins its own projected corners')
}

/* P12 — rect warp (the imageVizRect anchor) on every mode */
{
  const W = 1280
  const H = 720
  const rect = { x: 490, y: 210, w: 300, h: 300 }
  const row = makePerspectiveMap(W, H, 0.6, 0)!
  const out = warpPerspRect(rect, row)
  const bottomSpread = Math.abs(row.projX(rect.x + rect.w, rect.y + rect.h) - row.projX(rect.x, rect.y + rect.h))
  const topSpread = Math.abs(row.projX(rect.x + rect.w, rect.y) - row.projX(rect.x, rect.y))
  assert(
    bottomSpread > topSpread && out.w > 0 && out.h > 0,
    'P12a warped rect is a trapezoid on the row family (near edge wider)',
    `bottom ${bottomSpread.toFixed(0)} vs top ${topSpread.toFixed(0)}`,
  )
  let overlaps = true
  for (const dir of [0, 0.25, 0.5, 0.4, 0.85]) {
    const m = makePerspectiveMap(W, H, 0.7, dir)!
    const r = warpPerspRect(rect, m)
    if (
      r.w <= 0 ||
      r.h <= 0 ||
      r.x >= W ||
      r.x + r.w <= 0 ||
      r.y >= H ||
      r.y + r.h <= 0
    ) {
      overlaps = false
    }
  }
  assert(
    overlaps,
    'P12b warped rect stays positive-sized and overlapping the canvas on every mode (the fill may spill past the borders)',
  )
}

/* P13 — determinism, every mode */
{
  let same = true
  for (const dir of [0, 0.25, 0.5, 0.35, 0.9]) {
    const a = makePerspectiveMap(832, 468, 0.6, dir)!
    const b = makePerspectiveMap(832, 468, 0.6, dir)!
    for (let y = 0; y < 468; y += 13) {
      for (let x = 0; x < 832; x += 41) {
        if (a.projX(x, y) !== b.projX(x, y) || a.projY(x, y) !== b.projY(x, y)) same = false
      }
    }
  }
  assert(same, 'P13 same (W,H,tilt,direction) → same map twice, every mode')
}

/* R1..R3 — the randomize-look integration over the REAL store */
{
  const ROLLS = 2000
  const store = useStudioStore
  let on = 0
  let offAtFactory = 0
  let offRuns = 0
  let windowViolations = 0
  let dirViolations = 0
  let dirsRolled = 0
  let diagonalLands = 0
  for (let i = 0; i < ROLLS; i++) {
    // Seed manual extremes before half the rolls — the sweep must own them.
    if (i % 2 === 0) {
      store.getState().patchVisualizer({ perspectiveEnabled: true, perspectiveTilt: 1, perspectiveDirection: 0.5 })
    }
    randomizeLook()
    const v = store.getState().config.visualizer
    if (v.perspectiveEnabled) {
      on++
      if (v.perspectiveTilt < 0.2 - 1e-9 || v.perspectiveTilt > 1 + 1e-9) windowViolations++
      if (v.perspectiveDirection < -1e-9 || v.perspectiveDirection > 1 + 1e-9) dirViolations++
      if (Math.abs((v.perspectiveDirection * 100 - Math.round(v.perspectiveDirection * 100))) > 1e-6) dirViolations++
      if (v.perspectiveDirection > 1e-9 && v.perspectiveDirection < 1 - 1e-9) dirsRolled++
      if (v.perspectiveDirection > 0.02 && v.perspectiveDirection < 0.48) diagonalLands++
    } else {
      offRuns++
      if (v.perspectiveTilt === 0.6 && v.perspectiveDirection === 0) offAtFactory++
    }
  }
  assert(
    offAtFactory === offRuns,
    'R1 sweep owns tilt AND direction — every coin-off roll sits at the factory aim',
    `${offAtFactory}/${offRuns}`,
  )
  const rate = on / ROLLS
  assert(rate > 0.42 && rate < 0.58, 'R2 depth-tilt coin lands ~50/50', `${(rate * 100).toFixed(1)}% on`)
  assert(windowViolations === 0, 'R3 rolled tilt is a real tilt (0.2..1)', `${windowViolations} violations`)
  assert(
    dirViolations === 0,
    'R4 rolled direction spans the compass on the 0.01 step',
    `${dirViolations} violations`,
  )
  assert(
    dirsRolled > ROLLS * 0.3 && diagonalLands > ROLLS * 0.05,
    'R5 direction actually rolls and lands off the factory aim (incl. diagonals)',
    `${dirsRolled} non-factory aims, ${diagonalLands} diagonals`,
  )
}

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
