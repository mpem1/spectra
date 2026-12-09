/**
 * TEMP harness — the Neon Split noise-dial roll rules (the user's ask):
 * in randomize look, Neon Split's film grain lands at the published Preset
 * level or LIGHTER (dial 0..0.5, the '+5%'-and-above zone past the preset
 * tick never lands), while the bloom Intensity rolls anywhere on its full
 * slider track. Bun drives the REAL randomizeLook + the REAL store over
 * 6000 fresh rolls and asserts, per roll where Neon Split landed:
 *   N1  grain ∈ [0, 0.5] — never above the Preset tick (0.5)
 *   N2  grain actually spreads across the window (not pinned to one end):
 *       both a near-clean pick (≤ 0.15) and a near-preset pick (≥ 0.4)
 *       occur over the run
 *   N3  glow (the UI's Intensity) spreads across the FULL track — observed
 *       min ≤ 0.1 and max ≥ 0.9 (no hidden window)
 *   N4  every other rolled neon dial stays on its slider (sanity)
 */
import { useStudioStore } from '../src/store/studio'
import { randomizeLook } from '../src/lib/visualizer/randomizer'

const ROLLS = 6000

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}

const store = useStudioStore
let neonOn = 0
let grainViolations = 0
let grainMin = Infinity
let grainMax = -Infinity
let glowMin = Infinity
let glowMax = -Infinity
let otherViolations: string[] = []

const inRange = (v: number, lo: number, hi: number) => v >= lo - 1e-9 && v <= hi + 1e-9

for (let i = 0; i < ROLLS; i++) {
  randomizeLook()
  const c = store.getState().config
  const n = c.neonSplitFilter

  if (!n.enabled) continue
  neonOn++

  // N1 — film grain at Preset or lighter, never past the tick
  if (!inRange(n.grain, 0, 0.5)) grainViolations++
  grainMin = Math.min(grainMin, n.grain)
  grainMax = Math.max(grainMax, n.grain)

  // N3 — Intensity observed spread (full-track check happens after the loop)
  glowMin = Math.min(glowMin, n.glow)
  glowMax = Math.max(glowMax, n.glow)

  // N4 — the rest of the rolled dials stay on their sliders
  const ok =
    inRange(n.mapAmount, 0, 1) &&
    inRange(n.mapShift ?? 0, -0.11, 0.11) &&
    (n.mapRepeat ?? 1) === 1 ||
    (n.mapRepeat ?? 1) === 2
  if (!ok || !inRange(n.glow, 0, 1) || !inRange(n.bloomThreshold ?? 0.5, 0, 1) || !inRange(n.bloomSoftness ?? 0.5, 0, 1) || !inRange(n.bloomMix ?? 0.5, 0, 1) || !inRange(n.grainSpeed ?? 0.5, 0, 1) || !inRange(n.grainSize ?? 0.5, 0.5, 0.6) || !inRange(n.grainChroma ?? 0.69, 0, 1) || !inRange(n.grainShadow ?? 0.5, 0, 1) || !inRange(n.grainHighlight ?? 0.5, 0, 1) || !inRange(n.contrast, 0, 1) || !inRange(n.split, 0, 1) || !inRange(n.strength, 0, 1))
    otherViolations.push(
      `map=${n.mapAmount} shift=${n.mapShift} rep=${n.mapRepeat} glow=${n.glow} bt=${n.bloomThreshold} bs=${n.bloomSoftness} bm=${n.bloomMix} gs=${n.grainSpeed} gsize=${n.grainSize} gc=${n.grainChroma} gsh=${n.grainShadow} gh=${n.grainHighlight} con=${n.contrast} split=${n.split} str=${n.strength}`,
    )
}

const pct = (n: number) => `${((n / ROLLS) * 100).toFixed(2)}%`
console.log(`rolls: ${ROLLS}, Neon Split landed: ${neonOn} (${pct(neonOn)})`)
console.log(`grain observed: ${grainMin} .. ${grainMax}`)
console.log(`glow (Intensity) observed: ${glowMin} .. ${glowMax}`)

assert(
  neonOn > ROLLS * 0.05 && neonOn < ROLLS * 0.15,
  'N0 Neon Split lands at the plain pick rate (~10%)',
  `${pct(neonOn)}`,
)
assert(
  grainViolations === 0,
  'N1 film grain never above the Preset tick (≤ 0.5)',
  `${grainViolations} violations`,
)
assert(
  grainMin <= 0.15 && grainMax >= 0.4,
  'N2 grain spreads across Clean..Preset (both ends occur)',
  `${grainMin} .. ${grainMax}`,
)
assert(
  glowMin <= 0.1 && glowMax >= 0.9,
  'N3 Intensity spreads across the FULL track (0..1)',
  `${glowMin} .. ${glowMax}`,
)
assert(
  otherViolations.length === 0,
  'N4 every other rolled neon dial inside its window',
  otherViolations.slice(0, 3).join(' | '),
)

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
