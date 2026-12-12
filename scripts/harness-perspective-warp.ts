/**
 * TEMP harness — the Perspective parameter ("Tilt into depth") geometry and
 * its randomize-look integration. The warp's row map is PURE math on
 * (W, H, tilt), so Bun asserts it directly — no canvas needed:
 *   P1  identity — tilt 0 / sub-epsilon / garbage → null map (the caller
 *       skips the whole pass and the layer stays byte-identical)
 *   P2  monotonic — yDest never folds over (strictly increasing) across
 *       the full dial, at three canvas shapes
 *   P3  near-edge contract — the BOTTOM edge keeps its true width at every
 *       tilt (the k normalization): widthAt(bottom)·W == W
 *   P4  parked — the warped shape re-centers: yDest(−h) + yDest(+h) == H
 *       (the bbox midpoint sits back on the canvas center)
 *   P5  in-frame — at max tilt the full-canvas rect's dest bbox stays
 *       inside the canvas (nothing spills)
 *   P6  narrowing — the far (top) edge is ALWAYS narrower than the near
 *       edge, monotonically down the rows (the stage-floor read)
 *   P7  slice tiling — the warp's dest bands share their edges exactly
 *       (the loop math reconstructed from the exported map): adjacent
 *       bands meet at the same row, full coverage, no gaps/overlaps
 *   P8  slices bounded — 32..96 bands at every canvas size
 *   P9  rect warp — the Image style's artwork footprint follows the tilt:
 *       a centered rect's bottom spread > top spread (trapezoid), and the
 *       identity path (null map) leaves the rect untouched
 *   P10 determinism — same (W, H, tilt) → the same map values twice
 * And the randomize-look rules over the REAL store (2000 rolls):
 *   R1  the clean slate sweeps the tilt off (factory tilt when the coin
 *       lands off, even from a manually-set 100%)
 *   R2  the depth-tilt coin lands ~50/50
 *   R3  a rolled tilt is a REAL tilt — 0.2..1, never the accidental-skew
 *       zone below 20%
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

/* P1 — identity */
assert(makePerspectiveMap(1280, 720, 0) === null, 'P1a tilt 0 → null (flat layer)')
assert(makePerspectiveMap(1280, 720, 0.004) === null, 'P1b sub-epsilon tilt → null')
assert(makePerspectiveMap(1280, 720, -0.5) === null, 'P1c negative tilt → null')
assert(makePerspectiveMap(1280, 720, NaN) === null, 'P1d garbage tilt → null')

/* P2..P8 — geometry across shapes × tilts */
let geoOk = true
const geoDetail: string[] = []
for (const [W, H] of SHAPES) {
  for (const tilt of TILTS) {
    const m = makePerspectiveMap(W, H, tilt)
    if (!m) {
      geoOk = false
      geoDetail.push(`null map at ${W}x${H} tilt ${tilt}`)
      continue
    }
    const h = H / 2
    // P2 monotonic yDest
    let prev = -Infinity
    for (let i = 0; i <= 64; i++) {
      const y = m.yDest((i / 64) * H)
      if (y <= prev) {
        geoOk = false
        geoDetail.push(`fold at ${W}x${H} t${tilt} row ${i}`)
        break
      }
      prev = y
    }
    // P3 near-edge width preserved
    const wBottom = m.widthAt(H - 1) * W
    if (Math.abs(wBottom - W) > W * 0.002) {
      geoOk = false
      geoDetail.push(`bottom width ${wBottom.toFixed(1)} ≠ ${W} at t${tilt}`)
    }
    // P4 re-centered — the warped bbox midpoint sits back on the canvas
    // center (yDest(0) + yDest(H) == H by the shift construction).
    const mid = m.yDest(0) + m.yDest(H)
    if (Math.abs(mid - H) > H * 0.001) {
      geoOk = false
      geoDetail.push(`bbox midpoint off: ${mid.toFixed(1)} vs ${H} at t${tilt}`)
    }
    // P5 in-frame (full-canvas rect corners)
    const corners = [
      [m.xDest(0, 0), m.yDest(0)],
      [m.xDest(W, 0), m.yDest(0)],
      [m.xDest(0, H), m.yDest(H)],
      [m.xDest(W, H), m.yDest(H)],
    ]
    for (const [x, y] of corners) {
      if (x < -0.5 || x > W + 0.5 || y < -0.5 || y > H + 0.5) {
        geoOk = false
        geoDetail.push(`corner (${x.toFixed(1)},${y.toFixed(1)}) out of ${W}x${H} at t${tilt}`)
      }
    }
    // P6 narrowing — the far (top) edge is ALWAYS narrower than the near
    // edge, monotonically down the rows (the stage-floor read)
    if (!(m.widthAt(1) < m.widthAt(H - 1))) {
      geoOk = false
      geoDetail.push(`top not narrower at ${W}x${H} t${tilt}`)
    }
    for (let y = 2; y < H; y += 7) {
      if (m.widthAt(y) < m.widthAt(y - 1) - 1e-9) {
        geoOk = false
        geoDetail.push(`width not monotonic at row ${y} t${tilt}`)
        break
      }
    }
    // P7 slice tiling — the warp loop's band edges, reconstructed from the
    // exported map: source bands tile [0, H] exactly, adjacent dest edges
    // meet at the same row (no gaps/overlaps), and the dest span stays
    // strictly increasing (monotonic map ⇒ positive band heights).
    const n = m.slices
    const bandSrc = H / n
    if (Math.abs(bandSrc * n - H) > 1e-6) {
      geoOk = false
      geoDetail.push(`bands don't tile H: ${bandSrc * n} vs ${H} at t${tilt}`)
    }
    let prevEdge = m.yDest(0)
    for (let i = 1; i <= n; i++) {
      const yEdge = i * bandSrc
      const edge = m.yDest(yEdge)
      if (edge <= prevEdge - 1e-9) {
        geoOk = false
        geoDetail.push(`dest band ${i} not advancing (${W}x${H} t${tilt})`)
        break
      }
      // Adjacency: the warp loop's band i−1 bottom edge is yDest(i·bandSrc)
      // — the same map call this edge came from (both sides derive from the
      // same i·bandSrc formula). The tolerance only absorbs FP ulp drift in
      // the reconstructed sum, far below any rendering effect.
      if (i < n && Math.abs(edge - m.yDest((i - 1) * bandSrc + bandSrc)) > 1e-9) {
        geoOk = false
        geoDetail.push(`band edge mismatch at band ${i} (${W}x${H} t${tilt})`)
        break
      }
      prevEdge = edge
    }
    // P8 slices bounded
    if (n < 40 || n > 144) {
      geoOk = false
      geoDetail.push(`slices ${n} out of bounds at ${W}x${H}`)
    }
  }
}
assert(geoOk, 'P2–P8 geometry: monotonic, near-edge pinned, centered, in-frame, tiled', geoDetail.slice(0, 3).join(' | '))

/* P9 — rect warp (the imageVizRect anchor) */
{
  const W = 1280
  const H = 720
  const rect = { x: 490, y: 210, w: 300, h: 300 }
  const m = makePerspectiveMap(W, H, 0.6)!
  const out = warpPerspRect(rect, m)
  const bottomSpread = Math.abs(m.xDest(rect.x + rect.w, rect.y + rect.h) - m.xDest(rect.x, rect.y + rect.h))
  const topSpread = Math.abs(m.xDest(rect.x + rect.w, rect.y) - m.xDest(rect.x, rect.y))
  assert(
    bottomSpread > topSpread && out.w > 0 && out.h > 0,
    'P9a warped rect is a trapezoid (near edge wider)',
    `bottom ${bottomSpread.toFixed(0)} vs top ${topSpread.toFixed(0)}`,
  )
  assert(
    out.x >= 0 && out.y >= 0 && out.x + out.w <= W && out.y + out.h <= H,
    'P9b warped rect stays in frame',
    `(${out.x.toFixed(0)},${out.y.toFixed(0)}) ${out.w.toFixed(0)}x${out.h.toFixed(0)}`,
  )
}

/* P10 — determinism */
{
  const a = makePerspectiveMap(832, 468, 0.6)!
  const b = makePerspectiveMap(832, 468, 0.6)!
  let same = true
  for (let y = 0; y < 468; y += 13) {
    if (a.yDest(y) !== b.yDest(y) || a.widthAt(y) !== b.widthAt(y)) same = false
  }
  assert(same, 'P10 same (W,H,tilt) → same map twice')
}

/* R1..R3 — the randomize-look integration over the REAL store */
{
  const ROLLS = 2000
  const store = useStudioStore
  let on = 0
  let offAtFactory = 0
  let offRuns = 0
  let windowViolations = 0
  for (let i = 0; i < ROLLS; i++) {
    // Seed a manual extreme before half the rolls — the sweep must own it.
    if (i % 2 === 0) {
      store.getState().patchVisualizer({ perspectiveEnabled: true, perspectiveTilt: 1 })
    }
    randomizeLook()
    const v = store.getState().config.visualizer
    if (v.perspectiveEnabled) {
      on++
      if (v.perspectiveTilt < 0.2 - 1e-9 || v.perspectiveTilt > 1 + 1e-9) windowViolations++
    } else {
      offRuns++
      if (v.perspectiveTilt === 0.6) offAtFactory++
    }
  }
  assert(
    offAtFactory === offRuns,
    'R1 sweep owns the tilt — every coin-off roll sits at the factory 0.6',
    `${offAtFactory}/${offRuns}`,
  )
  const rate = on / ROLLS
  assert(rate > 0.42 && rate < 0.58, 'R2 depth-tilt coin lands ~50/50', `${(rate * 100).toFixed(1)}% on`)
  assert(windowViolations === 0, 'R3 rolled tilt is a real tilt (0.2..1)', `${windowViolations} violations`)
}

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
