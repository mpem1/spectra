/**
 * Harness — "Show only on color" (the Layout section's visualizer key).
 *
 * Drives the REAL `viz-color-key.ts` module (the exact code the render
 * loop runs): parseHexRGB, applyVizColorKey (the normal keyed draw's
 * per-pixel mask) and applyVizColorKeyRestore (the invert-overlap
 * stencil's restore pass), over synthetic RGBA buffers, asserting:
 *   K1  parseHexRGB — the picker's #rrggbb, short #rgb, alpha-carrying
 *       #rrggbbaa (alpha ignored), no-# forms, and the invalid shapes → null
 *   K2  exact key == backdrop → the layer is byte-identical (identity),
 *       partial alphas included (the m>=1 fast path never rescales)
 *   K3  miss past the feather band → alpha erased to 0
 *   K4  feather ramp midpoint → exactly half alpha (1 − 12/24 at dist
 *       tol+12), and the ramp endpoints are continuous
 *   K5  alpha-0 layer pixels skip the work (bytes untouched)
 *   K6  backdrop alpha holes never match (a hole is "no color") — even
 *       when the hole's RGB bytes equal the key exactly
 *   K7  the metric is MAX per-channel: one wildly-off channel misses
 *       while two close channels hit
 *   K8  high tolerance rides INTO the feather band partially, and lands
 *       at 0 past it
 *   K9  the tolerance clamps at 255
 *   K10 determinism — same inputs twice → identical bytes
 *   K11 restore path — non-matching pixels restore EXACTLY from the
 *       pre-stencil snapshot (all four channels), matching pixels keep
 *       the stencil bytes
 *   K12 restore path — backdrop alpha holes restore too
 *   K13 the feather constant is 24 (the documented ramp width)
 *   K14 REGRESSION — every opaque backdrop pixel matching the key leaves
 *       the layer byte-for-byte identical across a sweep of alphas
 *
 * Run: bun scripts/harness-viz-key.ts
 */
import {
  applyVizColorKey,
  applyVizColorKeyRestore,
  parseHexRGB,
  VIZ_KEY_FEATHER,
} from '../src/lib/visualizer/viz-color-key'

let pass = 0
let fail = 0
function check(name: string, cond: boolean, detail?: string): void {
  if (cond) {
    pass++
    console.log(`  ✓ ${name}`)
  } else {
    fail++
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** A synthetic full-frame buffer: w×h RGBA bytes, filled by px(x,y) → [r,g,b,a]. */
function makeBuffer(w: number, h: number, px: (x: number, y: number) => [number, number, number, number]): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = px(x, y)
      const i = (y * w + x) * 4
      buf[i] = r
      buf[i + 1] = g
      buf[i + 2] = b
      buf[i + 3] = a
    }
  }
  return buf
}

const eq = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/* ------------------------------- K1 parseHexRGB ------------------------------ */
console.log('K1 — parseHexRGB')
{
  const black = parseHexRGB('#000000')
  check('6-digit hex', !!black && black.r === 0 && black.g === 0 && black.b === 0)
  const white = parseHexRGB('ffffff')
  check('no-# hex', !!white && white.r === 255 && white.g === 255 && white.b === 255)
  const short = parseHexRGB('#abc')
  check('3-digit hex expands', !!short && short.r === 0xaa && short.g === 0xbb && short.b === 0xcc)
  const alpha8 = parseHexRGB('#ff00aa80')
  check('8-digit hex ignores alpha', !!alpha8 && alpha8.r === 255 && alpha8.g === 0 && alpha8.b === 170)
  const upper = parseHexRGB('#FF00AA')
  check('uppercase hex', !!upper && upper.r === 255 && upper.g === 0 && upper.b === 170)
  const spaced = parseHexRGB('  #ff00aa  ')
  check('whitespace trimmed', !!spaced && spaced.r === 255 && spaced.b === 170)
  check('empty → null', parseHexRGB('') === null)
  check('too short → null', parseHexRGB('#12') === null)
  check('non-hex → null', parseHexRGB('zzzzzz') === null)
  check('mixed non-hex → null', parseHexRGB('#0000g0') === null)
  check('double # → null', parseHexRGB('##ff') === null)
}

/* --------------------- K2 exact key == backdrop identity --------------------- */
console.log('K2 — exact match is the identity (partial alphas ride through)')
{
  const W = 8
  const H = 8
  const key = { r: 10, g: 20, b: 30 }
  const bg = makeBuffer(W, H, () => [10, 20, 30, 255])
  const viz = makeBuffer(W, H, (x, y) => [200, 100, 50, ((x + y) % 4) * 60 + 40])
  const before = new Uint8ClampedArray(viz)
  applyVizColorKey(viz, bg, key, 0)
  check('byte-identical after keying', eq(viz, before))
}

/* ------------------------- K3 miss past the feather -------------------------- */
console.log('K3 — miss past the feather erases to alpha 0')
{
  const W = 4
  const H = 4
  const key = { r: 0, g: 0, b: 0 }
  const bg = makeBuffer(W, H, () => [255, 255, 255, 255])
  const viz = makeBuffer(W, H, () => [200, 100, 50, 200])
  applyVizColorKey(viz, bg, key, 0)
  let allZero = true
  for (let i = 3; i < viz.length; i += 4) if (viz[i] !== 0) allZero = false
  check('dist 255 at tol 0 → all alpha 0', allZero)
}

/* --------------------------- K4 the feather ramp ----------------------------- */
console.log('K4 — the feather ramp (24 levels)')
{
  const key = { r: 0, g: 0, b: 0 }
  // dist = tol + 12 → factor 1 − 12/24 = 0.5 → alpha 200 × 0.5 = 100 exact.
  const bgMid = makeBuffer(2, 2, () => [12, 0, 0, 255])
  const vizMid = makeBuffer(2, 2, () => [200, 100, 50, 200])
  applyVizColorKey(vizMid, bgMid, key, 0)
  check('ramp midpoint halves the alpha', vizMid[3] === 100, `got ${vizMid[3]}`)
  // Just inside the tolerance → full alpha.
  const bgIn = makeBuffer(2, 2, () => [0, 0, 0, 255])
  const vizIn = makeBuffer(2, 2, () => [200, 100, 50, 200])
  applyVizColorKey(vizIn, bgIn, key, 0)
  check('tolerance edge keeps full alpha', vizIn[3] === 200)
  // One level past the tolerance → 1 − 1/24.
  const bgEdge = makeBuffer(2, 2, () => [1, 0, 0, 255])
  const vizEdge = makeBuffer(2, 2, () => [200, 100, 50, 240])
  applyVizColorKey(vizEdge, bgEdge, key, 0)
  const expected = Math.round(240 * (1 - 1 / 24))
  check('one level past tolerance starts the ramp', vizEdge[3] === expected, `got ${vizEdge[3]}, want ${expected}`)
}

/* --------------------- K5 alpha-0 layer pixels untouched --------------------- */
console.log('K5 — alpha-0 layer pixels skip the work')
{
  const W = 4
  const H = 4
  const key = { r: 255, g: 255, b: 255 }
  const bg = makeBuffer(W, H, () => [0, 0, 0, 255]) // total miss
  const viz = makeBuffer(W, H, (x, y) => [1, 2, 3, (x + y) % 2 === 0 ? 0 : 255])
  const before = new Uint8ClampedArray(viz)
  applyVizColorKey(viz, bg, key, 0)
  let untouched = true
  for (let i = 0; i < viz.length; i += 4) {
    if (before[i + 3] === 0) {
      // RGB bytes of untouched pixels must not have been written.
      if (viz[i] !== before[i] || viz[i + 1] !== before[i + 1] || viz[i + 2] !== before[i + 2]) untouched = false
    } else if (viz[i + 3] !== 0) {
      untouched = false
    }
  }
  check('transparent layer pixels keep their bytes, opaque ones erase', untouched)
}

/* ------------------------ K6 backdrop alpha holes ---------------------------- */
console.log('K6 — backdrop alpha holes never match')
{
  const W = 4
  const H = 4
  const key = { r: 10, g: 20, b: 30 }
  // The hole's RGB bytes equal the key EXACTLY, but alpha 128.
  const bg = makeBuffer(W, H, (x) => [10, 20, 30, x === 0 ? 128 : 255])
  const viz = makeBuffer(W, H, () => [200, 100, 50, 200])
  applyVizColorKey(viz, bg, key, 50)
  check('hole column erased, opaque column kept', viz[3] === 0 && viz[3 + 4] === 200)
}

/* --------------------------- K7 max-channel metric --------------------------- */
console.log('K7 — the metric is MAX per-channel')
{
  const key = { r: 0, g: 0, b: 0 }
  const bgWild = makeBuffer(2, 2, () => [10, 60, 10, 255])
  const vizWild = makeBuffer(2, 2, () => [200, 100, 50, 200])
  applyVizColorKey(vizWild, bgWild, key, 20)
  check('one wild channel misses (dist 60 > tol 20 + feather 24)', vizWild[3] === 0)
  const bgClose = makeBuffer(2, 2, () => [10, 20, 10, 255])
  const vizClose = makeBuffer(2, 2, () => [200, 100, 50, 200])
  applyVizColorKey(vizClose, bgClose, key, 20)
  check('all-close channels hit (dist 20 ≤ tol 20)', vizClose[3] === 200)
}

/* ---------------------- K8 high tolerance rides the band --------------------- */
console.log('K8 — high tolerance rides into the feather band')
{
  const key = { r: 0, g: 0, b: 0 }
  // dist 110 at tol 100 → factor 1 − 10/24 ≈ 0.583 → 240 × 0.583… = 140.
  const bgBand = makeBuffer(2, 2, () => [110, 0, 0, 255])
  const vizBand = makeBuffer(2, 2, () => [200, 100, 50, 240])
  applyVizColorKey(vizBand, bgBand, key, 100)
  const wantBand = Math.round(240 * (1 - 10 / 24))
  check('partial factor inside the band', vizBand[3] === wantBand, `got ${vizBand[3]}, want ${wantBand}`)
  // dist 130 at tol 100 → past the band → 0.
  const bgOut = makeBuffer(2, 2, () => [130, 0, 0, 255])
  const vizOut = makeBuffer(2, 2, () => [200, 100, 50, 240])
  applyVizColorKey(vizOut, bgOut, key, 100)
  check('past the band erases', vizOut[3] === 0)
}

/* ---------------------------- K9 tolerance clamp ----------------------------- */
console.log('K9 — the tolerance clamps at 255')
{
  const key = { r: 0, g: 0, b: 0 }
  const bg = makeBuffer(2, 2, () => [255, 255, 255, 255])
  const viz = makeBuffer(2, 2, () => [200, 100, 50, 200])
  applyVizColorKey(viz, bg, key, 300)
  check('tol 300 keeps everything (clamped to 255)', viz[3] === 200)
}

/* ------------------------------- K10 determinism ----------------------------- */
console.log('K10 — determinism')
{
  const W = 16
  const H = 16
  const key = { r: 128, g: 64, b: 32 }
  const bg = makeBuffer(W, H, (x, y) => [x * 8, y * 8, (x + y) * 4, 255])
  const viz = makeBuffer(W, H, (x, y) => [x * 16 % 256, y * 16 % 256, 99, (x * y) % 256])
  const a = new Uint8ClampedArray(viz)
  applyVizColorKey(a, bg, key, 30)
  const b = new Uint8ClampedArray(viz)
  applyVizColorKey(b, bg, key, 30)
  check('two runs byte-identical', eq(a, b))
}

/* --------------------------- K11/K12 the restore path ------------------------ */
console.log('K11/K12 — the invert-overlap restore pass')
{
  const W = 4
  const H = 1
  const key = { r: 0, g: 0, b: 0 }
  // Backdrop: px0 px1 black (match at tol 0), px2 white (miss), px3 alpha hole.
  const bg = makeBuffer(W, H, (x) => (x === 2 ? [255, 255, 255, 255] : x === 3 ? [0, 0, 0, 128] : [0, 0, 0, 255]))
  // Pre-stencil frame: the bare backdrop everywhere (plus a marker byte).
  const pre = makeBuffer(W, H, () => [111, 0, 0, 255])
  // Post-stencil frame: px0/px1 keep the stencil's inverted bytes,
  // px2/px3 also carry stencil bytes that MUST be restored away.
  const frame = makeBuffer(W, H, (x) => (x === 0 || x === 1 ? [255, 254, 253, 255] : [7, 7, 7, 255]))
  applyVizColorKeyRestore(frame, pre, bg, key, 0)
  check('matching px keeps the stencil', frame[0] === 255 && frame[1] === 254 && frame[2] === 253)
  check('missing px restores pre exactly (all four channels)', frame[8] === 111 && frame[9] === 0 && frame[10] === 0 && frame[11] === 255)
  check('alpha hole restores too', frame[12] === 111 && frame[15] === 255)
}

/* ----------------------------- K13 the feather constant ---------------------- */
console.log('K13 — the feather constant')
check('VIZ_KEY_FEATHER is 24', VIZ_KEY_FEATHER === 24)

/* ------------------------- K14 regression: full match ------------------------ */
console.log('K14 — REGRESSION: full match across an alpha sweep')
{
  const W = 64
  const H = 4
  const key = { r: 17, g: 34, b: 51 }
  const bg = makeBuffer(W, H, () => [17, 34, 51, 255])
  const viz = makeBuffer(W, H, (x, y) => [x * 4 % 256, y * 64, 9, (x * 4 + y * 16) % 256])
  const before = new Uint8ClampedArray(viz)
  applyVizColorKey(viz, bg, key, 0)
  check('every alpha value survives byte-exact', eq(viz, before))
}

console.log(`\n${pass} passed, ${fail} failed`)
if (fail > 0) process.exit(1)
