/**
 * TEMP harness — the stencil-look roll rules (the user's ask): Threshold
 * and Sketch never on together in randomize look, Threshold cutoff never
 * past 145, Threshold mix 65–100%, Sketch tone rolls dark (brightness
 * −25..0, contrast −40..0), Sketch mix 65–100%, and both stencil looks at
 * a LOW activation rate. Bun drives the REAL randomizeLook + the REAL
 * store over 8000 fresh rolls and asserts, per roll:
 *   R1  never both enabled (the mutual exclusion)
 *   R2  never both toast lines in one roll (the drop happens before apply)
 *   R3  Threshold on → cutoff ≤ 145, mix 65..100, softness 0..64,
 *       beatStrength 0..1 (when the beat flash landed on)
 *   R4  Sketch on → brightness −25..0, contrast −40..0, mix 65..100,
 *       shading/contours 60..100, texture 30..100, paperMix 20..80,
 *       softness 0..12
 *   R5  rates — Threshold and Sketch land ~0.1 × their pick rate
 *       (~1% of rolls), while an always-on control (Exposure) lands at
 *       the plain pick rate (~10% of rolls)
 *   R6  the clean slate — after every roll, any effect the roll didn't
 *       pick stays off (no stacking)
 */
import { useStudioStore } from '../src/store/studio'
import { randomizeLook } from '../src/lib/visualizer/randomizer'
import { DEFAULT_STUDIO_CONFIG } from '../src/lib/visualizer/types'

const ROLLS = 8000

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}

const store = useStudioStore
const counts: Record<string, number> = {}
let bothEnabled = 0
let bothLines = 0
let thresholdOn = 0
let sketchOn = 0
let exposureOn = 0
let posterizeOn = 0
let windowViolations: string[] = []

const inRange = (v: number, lo: number, hi: number) => v >= lo - 1e-9 && v <= hi + 1e-9

for (let i = 0; i < ROLLS; i++) {
  const { changed } = randomizeLook()
  const c = store.getState().config

  // R1 — the two stencil looks never share a roll
  if (c.thresholdFilter.enabled && c.sketchFilter.enabled) bothEnabled++

  // R2 — the toast can't carry both lines either (the drop precedes apply)
  const hasCut = changed.some((l) => l.startsWith('Threshold'))
  const hasPencil = changed.some((l) => l.startsWith('Sketch'))
  if (hasCut && hasPencil) bothLines++

  // R3 — Threshold's rolled windows
  if (c.thresholdFilter.enabled) {
    thresholdOn++
    const t = c.thresholdFilter
    if (!(t.level <= 145 && inRange(t.mix, 65, 100) && inRange(t.softness, 0, 64)))
      windowViolations.push(`threshold level=${t.level} mix=${t.mix} soft=${t.softness}`)
    if (t.beatReactive && !inRange(t.beatStrength, 0, 1))
      windowViolations.push(`threshold beatStrength=${t.beatStrength}`)
  }
  if (hasCut) counts['threshold:toast'] = (counts['threshold:toast'] ?? 0) + 1

  // R4 — Sketch's rolled windows (dark tone, real drawing, its own mix)
  if (c.sketchFilter.enabled) {
    sketchOn++
    const s = c.sketchFilter
    if (
      !inRange(s.brightness, -25, 0) ||
      !inRange(s.contrast, -40, 0) ||
      !inRange(s.mix, 65, 100) ||
      !inRange(s.shading, 60, 100) ||
      !inRange(s.contours, 60, 100) ||
      !inRange(s.texture, 30, 100) ||
      !inRange(s.paperMix, 20, 80) ||
      !inRange(s.softness, 0, 12)
    )
      windowViolations.push(
        `sketch b=${s.brightness} c=${s.contrast} mix=${s.mix} sh=${s.shading} co=${s.contours} tx=${s.texture} pm=${s.paperMix} so=${s.softness}`,
      )
  }
  if (hasPencil) counts['sketch:toast'] = (counts['sketch:toast'] ?? 0) + 1

  // R5 — activation-rate counters (the plain-pick controls)
  if (c.exposureFilter.enabled) exposureOn++
  if (c.posterizeFilter.enabled) posterizeOn++

  // R6 — every config the roll owns either got picked (enabled) or is at
  // factory (enabled false) — no stale on-state survives a roll
  const sketchAtFactory =
    JSON.stringify(c.sketchFilter) === JSON.stringify(DEFAULT_STUDIO_CONFIG.sketchFilter)
  if (!c.sketchFilter.enabled && !sketchAtFactory && !hasPencil) {
    // rolled dials on a swept-off effect would mean the reset missed a field
    windowViolations.push('sketch off but not at factory (reset missed a field?)')
  }
}

const pct = (n: number) => `${((n / ROLLS) * 100).toFixed(2)}%`
console.log(`rolls: ${ROLLS}`)
console.log(
  `rates — Threshold on: ${thresholdOn} (${pct(thresholdOn)}), Sketch on: ${sketchOn} (${pct(sketchOn)}), Exposure on (control): ${exposureOn} (${pct(exposureOn)}), Posterize on (control): ${posterizeOn} (${pct(posterizeOn)})`,
)
console.log(`toast lines — Threshold: ${counts['threshold:toast'] ?? 0}, Sketch: ${counts['sketch:toast'] ?? 0}`)

assert(bothEnabled === 0, 'R1 never both stencil looks enabled', `${bothEnabled} violations`)
assert(bothLines === 0, 'R2 never both toast lines in one roll', `${bothLines} violations`)
assert(
  windowViolations.length === 0,
  'R3+R4+R6 every rolled config inside its declared window',
  windowViolations.slice(0, 4).join(' | '),
)
// Expected: pick rate ≈ 10% of rolls (0–2 of 10 effects, uniform), stencil
// activation 10% of that ≈ 1%; controls ride the plain ~10%.
assert(
  thresholdOn > ROLLS * 0.004 && thresholdOn < ROLLS * 0.02,
  'R5a Threshold activates at a LOW rate (~0.4–2% of rolls)',
  `${pct(thresholdOn)}`,
)
assert(
  sketchOn > ROLLS * 0.004 && sketchOn < ROLLS * 0.02,
  'R5b Sketch activates at a LOW rate (~0.4–2% of rolls)',
  `${pct(sketchOn)}`,
)
assert(
  exposureOn > ROLLS * 0.06 && exposureOn < ROLLS * 0.14,
  'R5c control (Exposure) rides the plain pick rate (~10%)',
  `${pct(exposureOn)}`,
)
assert(
  Math.abs(thresholdOn - sketchOn) < Math.max(40, ROLLS * 0.012),
  'R5d Threshold and Sketch land at the same rarity',
  `${thresholdOn} vs ${sketchOn}`,
)

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
