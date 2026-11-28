/**
 * Thermal camera — four sensor simulations over the whole composed frame.
 * Every pixel's color reads as a "temperature" through the mode's sensor
 * weights, then lands on a recolorable palette ramp:
 *
 *   · Thermal — the heat-map camera: standard Rec.709 brightness reads as
 *     temperature on the classic ironbow ramp (deep violet → magenta →
 *     crimson → gold → white-hot). The ironbow's cold end is the purple,
 *     not black — real sensors paint their coldest areas a dark violet-blue
 *     and the tones rush through magenta and red on the way to orange.
 *   · Infrared — the white-hot IR sensor: a warm-biased reading (red is
 *     read hard, blue barely at all — skin and warm surfaces flare, foliage
 *     sinks) on a maroon → burnt-orange → pale-peach ramp capped toward
 *     white, the way real white-hot thermal cameras paint.
 *   · UV light — the blacklight: a cool-biased reading (blue and violet
 *     fluoresce) over a deep-indigo → electric-violet → pale-cyan ramp,
 *     with a lifted dark floor — blacklight never shows true black, the
 *     whole frame takes the violet wash.
 *   · Night vision — the green phosphor tube: a green-biased reading on a
 *     black-green → tube-green → pale-lime ramp, darkness lifted so the
 *     amplified tube never shows pure black either.
 *
 * The palette is three picked colors — the ramp's dark end, mid and hot
 * end — expanded into five stops (a darker toe, the low color, the mid,
 * the high, and a hot cap blended toward white) and baked into a cached
 * 256-entry LUT, so recoloring is free and the per-frame work is one
 * weighted luma + one LUT lookup per pixel (the same cost class as the
 * Gradient Map pass). Dials:
 *
 *   - Strength — how much of the sensor print takes over (below 1 the
 *     untouched picture fades back through).
 *   - Contrast — the temperature gain around the middle: higher snaps the
 *     tones harder toward the ramp's ends (the heat-map punch).
 *   - Glow — a two-pass additive bloom over the hot end (a tight and a
 *     wide blurred copy of the mapped frame, crushed so only the bright
 *     regions survive), tinted by the palette automatically because the
 *     bloom sources are the mapped pixels themselves.
 *   - React to beat — the whole frame's temperature surges on the song's
 *     low end (the heat flares toward the hot end) and the glow swells
 *     with it; between kicks the look rests exactly where it was dialed.
 *
 * Deterministic (no randomness — same frame in, same pixels out), so
 * exports match the preview frame-exactly. Skipped on transparent
 * backgrounds like every full-frame filter.
 */
import type { AudioFrame, RenderContext, ThermalFilterConfig, ThermalModeId } from './types'
import { beatAmount, beatBoost, clamp01, getWork, resetWork } from './filter-utils'
import { gradientLutPixelsFromStops, type RampStop } from './neon-split-data'

/* --------------------------------- modes ---------------------------------- */

/** The four simulations — each with its own sensor weights (how hard each
 *  RGB channel counts toward "temperature"), its dark-floor lift (the
 *  amplified sensors never show true black; the dark end takes the low
 *  color's wash) and its factory palette (low / mid / high). */
interface ThermalMode {
  id: ThermalModeId
  label: string
  sub: string
  /** Sensor weights — how hard each channel drives the temperature. */
  weights: [number, number, number]
  /** Dark-floor lift 0..1 — even black maps into the ramp's low wash. */
  floor: number
  /** Factory palette as '#rrggbb' — the recolorable ramp ends. */
  palette: { low: string; mid: string; high: string }
}

export const THERMAL_MODES: ThermalMode[] = [
  {
    id: 'thermal',
    label: 'Thermal',
    sub: 'heat map · ironbow',
    weights: [0.2126, 0.7152, 0.0722],
    floor: 0,
    palette: { low: '#36006a', mid: '#b02240', high: '#ffc233' },
  },
  {
    id: 'infrared',
    label: 'Infrared',
    sub: 'white-hot sensor',
    weights: [0.58, 0.33, 0.09],
    floor: 0,
    palette: { low: '#0d0402', mid: '#c33b12', high: '#ffd9b8' },
  },
  {
    id: 'uv',
    label: 'UV light',
    sub: 'blacklight',
    weights: [0.18, 0.26, 0.56],
    floor: 0.09,
    palette: { low: '#050318', mid: '#7a2fe0', high: '#bff1ff' },
  },
  {
    id: 'nightvision',
    label: 'Night vision',
    sub: 'green phosphor tube',
    weights: [0.21, 0.7, 0.09],
    floor: 0.13,
    palette: { low: '#010700', mid: '#3a9e2f', high: '#ccff8f' },
  },
]

const modeFor = (id: string): ThermalMode => THERMAL_MODES.find((m) => m.id === id) ?? THERMAL_MODES[0]

/** The palette pickers' labels per mode — the simulation's own vocabulary
 *  (Cold/Warm/Hot on the heat map, Dark/Ember/White on the IR sensor…). */
export const THERMAL_COLOR_LABELS: Record<ThermalModeId, [string, string, string]> = {
  thermal: ['Cold', 'Warm', 'Hot'],
  infrared: ['Dark', 'Ember', 'White'],
  uv: ['Dark', 'UV', 'Glow'],
  nightvision: ['Dark', 'Tube', 'Bright'],
}

/* ------------------------------- color utils ------------------------------- */

const HEX6 = /^#[0-9a-fA-F]{6}$/

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbHex(r: number, g: number, b: number): string {
  const c = (v: number) =>
    Math.round(Math.min(255, Math.max(0, v)))
      .toString(16)
      .padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

/** A color scaled toward black by `k` (0 = untouched, 1 = black). */
function shade(hex: string, k: number): string {
  const [r, g, b] = hexRgb(hex)
  return rgbHex(r * (1 - k), g * (1 - k), b * (1 - k))
}

/** A color blended toward white by `k` (0 = untouched, 1 = white). */
function tint(hex: string, k: number): string {
  const [r, g, b] = hexRgb(hex)
  return rgbHex(r + (255 - r) * k, g + (255 - g) * k, b + (255 - b) * k)
}

/** Garbage-proof a palette color: anything that isn't #rrggbb falls back
 *  to the mode's factory pick, so a corrupted save can never crash the
 *  pass or render NaN colors. */
function safeColor(raw: unknown, fallback: string): string {
  return typeof raw === 'string' && HEX6.test(raw) ? raw.toLowerCase() : fallback
}

/** The ramp's five stops from the three picked colors: a darker toe so the
 *  shadows keep body, the low color, the mid, the high, and a hot cap
 *  blended toward white (the "white-hot" end every sensor paints). */
export function thermalRampStops(cfg: Pick<ThermalFilterConfig, 'mode' | 'colorLow' | 'colorMid' | 'colorHigh'>): RampStop[] {
  const m = modeFor(cfg.mode)
  const low = safeColor(cfg.colorLow, m.palette.low)
  const mid = safeColor(cfg.colorMid, m.palette.mid)
  const high = safeColor(cfg.colorHigh, m.palette.high)
  return [
    { t: 0, c: shade(low, 0.42) },
    { t: 0.28, c: low },
    { t: 0.56, c: mid },
    { t: 0.84, c: high },
    { t: 1, c: tint(high, 0.55) },
  ]
}

/** Ramp CSS for the UI's live preview strip (the palette's five stops). */
export function thermalRampCss(cfg: Pick<ThermalFilterConfig, 'mode' | 'colorLow' | 'colorMid' | 'colorHigh'>): string {
  const stops = thermalRampStops(cfg)
  return `linear-gradient(90deg,${stops.map((s) => `${s.c} ${Math.round(s.t * 100)}%`).join(',')})`
}

/* --------------------------------- LUT cache -------------------------------- */

/** 256-entry sRGB ramp LUTs, cached per (mode + picked colors) — palette
 *  edits are free; the per-pixel loop reads three bytes per sample. */
const luts = new Map<string, Uint8ClampedArray>()

function paletteLut(cfg: Pick<ThermalFilterConfig, 'mode' | 'colorLow' | 'colorMid' | 'colorHigh'>): Uint8ClampedArray {
  const key = `${cfg.mode}|${safeColor(cfg.colorLow, '')}|${safeColor(cfg.colorMid, '')}|${safeColor(cfg.colorHigh, '')}`
  const hit = luts.get(key)
  if (hit) return hit
  const px = gradientLutPixelsFromStops(thermalRampStops(cfg))
  const lut = new Uint8ClampedArray(256 * 3)
  for (let i = 0; i < 256; i++) {
    lut[i * 3] = px[i * 4]
    lut[i * 3 + 1] = px[i * 4 + 1]
    lut[i * 3 + 2] = px[i * 4 + 2]
  }
  // Every color drag builds a fresh 768-byte entry; cap the cache so a
  // long editing session can't grow it without bound.
  if (luts.size > 96) luts.clear()
  luts.set(key, lut)
  return lut
}

/* ---------------------------------- the pass --------------------------------- */

export function drawThermalFilter(
  rc: RenderContext,
  cfg: ThermalFilterConfig | undefined,
  frame: Pick<AudioFrame, 'time' | 'styleTime' | 'bass'>,
  transparent: boolean,
): void {
  if (!cfg?.enabled || transparent) return
  const { ctx, width: W, height: H } = rc
  if (W < 8 || H < 8) return

  const mode = modeFor(cfg.mode)
  const mix = clamp01(cfg.strength ?? 1)
  if (mix <= 0.001) return // strength 0 = the untouched picture
  const gain = 1 + clamp01(cfg.contrast ?? 0.4) * 2.5
  const floor = mode.floor
  const lut = paletteLut(cfg)
  const bass = clamp01(frame.bass ?? 0)
  // Beat flare: the temperature surges toward the hot end on the low end,
  // and the glow swells with it (rests exactly at the dialed look between
  // kicks — the same deterministic beat inputs every filter shares).
  const flare = beatAmount(cfg, bass) * 0.3
  const glowAmt = clamp01(cfg.glow ?? 0) * beatBoost(cfg, bass, 1.2)

  // snapshot → re-read every pixel as a temperature → draw back
  const work = getWork('thermal:base', W, H)
  const wctx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  wctx.drawImage(ctx.canvas, 0, 0)
  const img = wctx.getImageData(0, 0, W, H)
  const d = img.data
  const [wr, wg, wb] = mode.weights

  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    // the sensor reading — the mode's channel bias, the floor lift, the
    // contrast gain around the middle, clamped into the ramp
    let t = (wr * r + wg * g + wb * b) / 255
    t = floor + (1 - floor) * t
    t = (t - 0.5) * gain + 0.5
    t = t < 0 ? 0 : t > 1 ? 1 : t
    if (flare > 0) t = Math.min(1, t + flare)
    const gi = ((t * 255) + 0.5) | 0
    const mr = lut[gi * 3]
    const mg = lut[gi * 3 + 1]
    const mb = lut[gi * 3 + 2]
    if (mix < 0.999) {
      d[i] = (r * (1 - mix) + mr * mix + 0.5) | 0
      d[i + 1] = (g * (1 - mix) + mg * mix + 0.5) | 0
      d[i + 2] = (b * (1 - mix) + mb * mix + 0.5) | 0
      // alpha preserved — the pass is skipped on transparent backgrounds
      // anyway, so this only ever sees opaque frames
    } else {
      d[i] = mr
      d[i + 1] = mg
      d[i + 2] = mb
    }
  }
  wctx.putImageData(img, 0, 0)
  ctx.drawImage(work, 0, 0)

  // Glow bake — two blurred, contrast-crushed copies of the MAPPED frame:
  // only the hot regions survive the crush, and the tight + wide blur
  // radii bloom into soft halos stretched back over the frame, tinted by
  // the palette (the sources are the mapped pixels themselves).
  if (glowAmt > 0.004) {
    const halfW = Math.max(2, W >> 1)
    const halfH = Math.max(2, H >> 1)
    const a = getWork('thermal:glowA', halfW, halfH)
    const actx = resetWork(a.getContext('2d')!)
    actx.filter = 'brightness(1.4) contrast(2.6) blur(2px)'
    actx.drawImage(work, 0, 0, halfW, halfH)
    actx.filter = 'none'
    const bcv = getWork('thermal:glowB', halfW, halfH)
    const bctx = resetWork(bcv.getContext('2d')!)
    bctx.filter = 'brightness(1.6) contrast(3) blur(6px)'
    bctx.drawImage(work, 0, 0, halfW, halfH)
    bctx.filter = 'none'
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = glowAmt * 0.55
    ctx.drawImage(a, 0, 0, W, H)
    ctx.globalAlpha = glowAmt * 0.38
    ctx.drawImage(bcv, 0, 0, W, H)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }
}

/** The factory palette of a mode (used by the UI's untouched-color check
 *  and the factory default). */
export function thermalFactoryPalette(id: ThermalModeId): { low: string; mid: string; high: string } {
  const m = modeFor(id)
  return { ...m.palette }
}

/** Whether a palette triple is any mode's factory set — the UI resets the
 *  picks to the new mode's factory colors when the user hasn't customized
 *  them, and keeps the user's own colors when they have. */
export function isThermalFactoryPalette(low: string, mid: string, high: string): boolean {
  return THERMAL_MODES.some(
    (m) => m.palette.low === low && m.palette.mid === mid && m.palette.high === high,
  )
}

/** The pre-rendered palette of a mode for share/preview consumers. */
export function thermalModePaletteCss(id: ThermalModeId): string {
  const m = modeFor(id)
  return thermalRampCss({ mode: id, colorLow: m.palette.low, colorMid: m.palette.mid, colorHigh: m.palette.high })
}
