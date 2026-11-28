/**
 * Thermal camera — four SENSOR simulations over the whole composed frame.
 *
 * The core idea the pass is built around: a sensor does NOT see the
 * photograph's colors — it sees its own physical quantity, and the
 * picture's visible luminance is only one weak input among several. So
 * the pass never maps "pixel brightness → palette color" (that is a
 * gradient map, i.e. a color filter wearing a costume); it builds a
 * TEMPERATURE FIELD on the sensor's own low-resolution grid from the
 * mode's physics, diffuses it like heat/optics do, and maps THAT through
 * the recolorable palette ramp:
 *
 *   1. THE SENSOR READ — the frame lands on the sensor's own (low)
 *      resolution, and every cell reads as a temperature from cues that
 *      depend on the mode's physics (below).
 *   2. THE DIFFUSION — the temperature field blurs at sensor resolution
 *      (heat spreads across materials, the low-res core melts fine
 *      texture — the trait that makes thermal footage read "camera" and
 *      not "colorized photo"), then bilinear-upsamples back to full res.
 *   3. THE MAP — per full-res pixel: temperature + the mode's sensor
 *      artifacts (grain, tube speckle, edge falloff) → the palette LUT →
 *      Strength mixes the print back over the untouched picture.
 *
 * The four simulations and their physics:
 *
 *   · Thermal — the heat-map camera (ironbow). Temperature is EMITTED
 *     heat, so the reading barely trusts visible brightness: people (skin
 *     tones) read hot no matter how they're lit — a body always outruns
 *     the scene — light sources flare toward white-hot (emissive surfaces
 *     and sun-warmed material), open sky sinks toward cold (a
 *     desaturated blue-dominant patch reads as the cold sky it is, not as
 *     "bright blue = hot"), and everything else rides a weak brightness
 *     baseline. The palette: deep violet → magenta → crimson → gold →
 *     white-hot (the ironbow's cold end is the purple, not black).
 *   · Infrared — the near-IR film (the Wood effect): the sensor is still
 *     looking at REFLECTED light, just at a wavelength chlorophyll
 *     reflects like snow — so foliage flashes white, blue sky drops to
 *     black (NIR sky is dark), skin glows smooth and pale. The reading
 *     weights green hard and blue barely at all. White-hot ramp.
 *   · UV light — the blacklight: it sees FLUORESCENCE, not brightness —
 *     whites and bright neon pop hardest (whiteness reads hottest, so
 *     white fabrics and bright artwork fluoresce on the violet wash),
 *     dark fabrics stay dark, and the tube's floor lift keeps black from
 *     ever showing true black.
 *   · Night vision — the image-intensifier tube: gain lifts the dark
 *     into the green phosphor range (a gamma below 1 — the amplified
 *     tube never shows true black), highlights bloom, the tube shows
 *     heavy speckle grain and rare scintillation sparks, and the gain
 *     falls off toward the frame edges (vignette).
 *
 * The palette is three picked colors — the ramp's dark end, mid and hot
 * end — expanded into five stops (a darker toe, the low color, the mid,
 * the high, and a hot cap blended toward white) and baked into a cached
 * 256-entry LUT, so recoloring is free. Dials:
 *
 *   - Strength — how much of the sensor print takes over (below 1 the
 *     untouched picture fades back through).
 *   - Sensor — the sensor's resolution/melt: low melts fine detail and
 *     spreads the heat like a cheap thermal core; high keeps photo-sharp
 *     detail. The physics cues (skin/lamps/sky/fluorescence) stay on
 *     either way — they are the reading, not the look.
 *   - Contrast — the temperature gain around the middle: higher snaps
 *     the tones harder toward the ramp's ends (the heat-map punch).
 *   - Glow — a two-pass additive bloom over the hot end (a tight and a
 *     wide blurred copy of the mapped frame, crushed so only the bright
 *     regions survive), tinted by the palette automatically because the
 *     bloom sources are the mapped pixels themselves.
 *   - React to beat — the whole frame's temperature surges on the song's
 *     low end (the heat flares toward the hot end) and the glow swells
 *     with it; between kicks the look rests exactly where it was dialed.
 *
 * Deterministic (no randomness — the grain hashes from the pixel index
 * and the song time, so the same frame in → the same pixels out), and
 * skipped on transparent backgrounds like every full-frame filter.
 */
import type { AudioFrame, RenderContext, ThermalFilterConfig, ThermalModeId } from './types'
import { beatAmount, beatBoost, clamp01, frameSeed, getWork, hash01, resetWork } from './filter-utils'
import { gradientLutPixelsFromStops, type RampStop } from './neon-split-data'

/* --------------------------------- modes ---------------------------------- */

/** The four simulations — each with its own sensor behavior: the reading
 *  weights (channel bias), the physics cues (how hard skin/lamps/sky/
 *  whiteness pull the temperature), the tube artifacts (grain, speckle,
 *  vignette, gain gamma) and its factory palette (low / mid / high). */
interface ThermalMode {
  id: ThermalModeId
  label: string
  sub: string
  /** Reading weights — the channel bias of the base temperature read. */
  weights: [number, number, number]
  /** Dark-floor lift 0..1 — even black maps into the ramp's low wash. */
  floor: number
  /** Factory palette as '#rrggbb' — the recolorable ramp ends. */
  palette: { low: string; mid: string; high: string }
  /** How hard the Sensor dial's melt lands (1 = full low-res core). */
  sensorScale: number
  /** Skin tones read hot — people outrun the scene (the heat map). */
  skinBoost: number
  /** Bright/emissive surfaces flare toward the hot end (damped on
   *  saturated colors — a bright blue sky is not a lamp). */
  emissiveBoost: number
  /** Desaturated blue-dominant areas read colder (open sky — bright blue
   *  does NOT mean hot; the trait a color filter gets wrong). */
  skyCut: number
  /** Green-dominant areas read hotter (the Wood effect — foliage reflects
   *  near-infrared like snow). */
  foliageBoost: number
  /** Whiteness fluoresces (the blacklight reads glow, not brightness). */
  whiteBoost: number
  /** The reading's gain curve — < 1 lifts the dark (intensifier tube). */
  gamma: number
  /** Sensor grain amplitude (temperature units). */
  noise: number
  /** Rare bright scintillation sparks (the amplification tube). */
  speckle: boolean
  /** Edge gain falloff (the tube's fiber-optic taper). */
  vignette: number
}

export const THERMAL_MODES: ThermalMode[] = [
  {
    id: 'thermal',
    label: 'Thermal',
    sub: 'heat map · ironbow',
    weights: [0.2126, 0.7152, 0.0722],
    floor: 0,
    palette: { low: '#36006a', mid: '#b02240', high: '#ffc233' },
    sensorScale: 1,
    skinBoost: 0.38,
    emissiveBoost: 0.42,
    skyCut: 0.5,
    foliageBoost: 0,
    whiteBoost: 0,
    gamma: 1,
    noise: 0.035,
    speckle: false,
    vignette: 0,
  },
  {
    id: 'infrared',
    label: 'Infrared',
    sub: 'near-IR film',
    weights: [0.2126, 0.7152, 0.0722],
    floor: 0,
    palette: { low: '#0d0402', mid: '#c33b12', high: '#ffd9b8' },
    sensorScale: 0.7,
    skinBoost: 0,
    emissiveBoost: 0.2,
    skyCut: 0.55,
    foliageBoost: 0.9,
    whiteBoost: 0,
    gamma: 1,
    noise: 0.02,
    speckle: false,
    vignette: 0,
  },
  {
    id: 'uv',
    label: 'UV light',
    sub: 'blacklight',
    weights: [0.18, 0.26, 0.56],
    floor: 0.09,
    palette: { low: '#050318', mid: '#7a2fe0', high: '#bff1ff' },
    sensorScale: 0.7,
    skinBoost: 0,
    emissiveBoost: 0.15,
    skyCut: 0,
    foliageBoost: 0,
    whiteBoost: 0.5,
    gamma: 1,
    noise: 0.02,
    speckle: false,
    vignette: 0,
  },
  {
    id: 'nightvision',
    label: 'Night vision',
    sub: 'green phosphor tube',
    weights: [0.21, 0.7, 0.09],
    floor: 0.13,
    palette: { low: '#010700', mid: '#3a9e2f', high: '#ccff8f' },
    sensorScale: 0.8,
    skinBoost: 0,
    emissiveBoost: 0.3,
    skyCut: 0,
    foliageBoost: 0,
    whiteBoost: 0,
    gamma: 0.62,
    noise: 0.07,
    speckle: true,
    vignette: 0.4,
  },
]

const modeFor = (id: string): ThermalMode => THERMAL_MODES.find((m) => m.id === id) ?? THERMAL_MODES[0]

/** The palette pickers' labels per mode — the simulation's own vocabulary
 *  (Cold/Warm/Hot on the heat map, Dark/Ember/White on the IR film…). */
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

/** Smoothstep 0..1 between edges a and b (the cue soft-knees). */
function ss(a: number, b: number, x: number): number {
  const k = x < a ? 0 : x > b ? 1 : (x - a) / (b - a)
  return k * k * (3 - 2 * k)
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

/* ------------------------------ temperature field ----------------------------- */

/** In-place separable box blur over a scalar field — two horizontal +
 *  vertical passes with a running sum, the cheap gaussian stand-in that
 *  diffuses the heat across the sensor grid. Deterministic. */
function diffuseField(field: Float32Array, w: number, h: number, r: number): void {
  if (r < 1) return
  const tmp = new Float32Array(field.length)
  const width = 2 * r + 1
  for (let pass = 0; pass < 2; pass++) {
    // horizontal: field → tmp
    for (let y = 0; y < h; y++) {
      const row = y * w
      let sum = field[row] * (r + 1)
      for (let x = 1; x <= r; x++) sum += field[row + Math.min(x, w - 1)]
      for (let x = 0; x < w; x++) {
        tmp[row + x] = sum / width
        sum += field[row + Math.min(x + r + 1, w - 1)] - field[row + Math.max(x - r, 0)]
      }
    }
    // vertical: tmp → field
    for (let x = 0; x < w; x++) {
      let sum = tmp[x] * (r + 1)
      for (let y = 1; y <= r; y++) sum += tmp[Math.min(y, h - 1) * w + x]
      for (let y = 0; y < h; y++) {
        field[y * w + x] = sum / width
        sum += tmp[Math.min(y + r + 1, h - 1) * w + x] - tmp[Math.max(y - r, 0) * w + x]
      }
    }
  }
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

  /* ---- stage 1 · the sensor read: the frame lands on the sensor's own
   * (low) resolution and every cell reads as a temperature from the mode's
   * physics — the picture's visible brightness is only the baseline. */
  const melt = clamp01(cfg.sensor ?? 0.6) * mode.sensorScale
  const scale = Math.max(0.08, 1 - 0.85 * melt)
  const sw = Math.max(8, Math.round(W * scale))
  const sh = Math.max(8, Math.round(H * scale))
  const sensor = getWork('thermal:sensor', sw, sh)
  const sctx = resetWork(sensor.getContext('2d', { willReadFrequently: true })!)
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(ctx.canvas, 0, 0, sw, sh)
  const cells = sctx.getImageData(0, 0, sw, sh).data
  const field = new Float32Array(sw * sh)
  const [wr, wg, wb] = mode.weights
  const hasCues =
    mode.skinBoost > 0 || mode.emissiveBoost > 0 || mode.skyCut > 0 || mode.whiteBoost > 0 || mode.foliageBoost > 0
  const gamma = mode.gamma
  for (let i = 0, cell = 0; i < cells.length; i += 4, cell++) {
    const r = cells[i] / 255
    const g = cells[i + 1] / 255
    const b = cells[i + 2] / 255
    let t = wr * r + wg * g + wb * b
    if (hasCues) {
      const mx = Math.max(r, g, b)
      const mn = Math.min(r, g, b)
      const sat = mx > 0.001 ? (mx - mn) / mx : 0
      if (mode.skinBoost > 0) {
        // skin: red over green over blue, warm mid-tones — a body reads
        // hot no matter how the visible light falls on it
        const rb = r - b
        const rg = r - g
        if (r > 0.2 && rg > 0.015 && rb > 0.06 && sat < 0.8) {
          t += mode.skinBoost * Math.min(1, rb * 3.5 + rg * 3.5)
        }
      }
      if (mode.emissiveBoost > 0) {
        // lamps and sun-warmed material flare — damped on saturated colors,
        // because a bright blue sky is bright, not hot
        t += mode.emissiveBoost * ss(0.72, 0.97, mx) * (1 - sat * 0.7)
      }
      if (mode.skyCut > 0 && b > r) {
        // open sky sinks cold — bright blue does NOT mean hot (the trait a
        // color filter gets wrong); near-neon blues keep their warmth
        const skyish = ss(0.08, 0.3, b - r) * (1 - ss(0.8, 0.95, sat))
        t -= mode.skyCut * skyish
      }
      if (mode.foliageBoost > 0) {
        // the Wood effect: chlorophyll reflects near-infrared like snow —
        // green-dominant areas flash white, whatever their visible tone
        const gDom = g - Math.max(r, b)
        if (gDom > 0.02) t += mode.foliageBoost * Math.min(1, gDom * 2.5)
      }
      if (mode.whiteBoost > 0) {
        // fluorescence: whiteness pops hardest on the blacklight — white
        // fabrics and bright artwork fluoresce, dark fabrics stay dark
        t += mode.whiteBoost * mn
      }
    }
    if (gamma !== 1) t = Math.pow(t < 0 ? 0 : t > 1 ? 1 : t, gamma)
    field[cell] = t < 0 ? 0 : t > 1 ? 1 : t
  }

  /* ---- stage 2 · the optics: heat diffuses across the grid and the
   * core's resolution melts fine texture — the field blurs at sensor
   * resolution (cheap), and the map samples it bilinearly back up. */
  diffuseField(field, sw, sh, Math.round(melt * 3))

  /* ---- stage 3 · the full-res map: snapshot the untouched frame, then
   * per pixel: the field's temperature + the sensor artifacts (grain,
   * tube speckle, edge falloff) → the palette LUT → Strength mix back. */
  const base = getWork('thermal:base', W, H)
  const bctx = resetWork(base.getContext('2d', { willReadFrequently: true })!)
  bctx.drawImage(ctx.canvas, 0, 0)
  const img = bctx.getImageData(0, 0, W, H)
  const d = img.data
  // sensor grain: hashed from the pixel index and the song time (24 fps),
  // so the same frame in renders the exact same noise — preview and export
  // agree frame-exactly while the tube visibly shimmers
  const seed = frameSeed(frame.time, 24)
  const noise = mode.noise
  const speckle = mode.speckle
  const vig = mode.vignette
  // bilinear sample tables — the sensor grid back onto the full frame
  const x0tab = new Int32Array(W)
  const x1tab = new Int32Array(W)
  const fxtab = new Float32Array(W)
  const sx = W / sw
  const sy = H / sh
  for (let x = 0; x < W; x++) {
    const gx = (x + 0.5) / sx - 0.5
    let x0 = Math.floor(gx)
    const fx = gx - x0
    if (x0 < 0) x0 = 0
    if (x0 > sw - 1) x0 = sw - 1
    x0tab[x] = x0
    x1tab[x] = x0 + 1 > sw - 1 ? sw - 1 : x0 + 1
    fxtab[x] = fx
  }
  for (let y = 0, i = 0; y < H; y++) {
    const gy = (y + 0.5) / sy - 0.5
    let y0 = Math.floor(gy)
    const fy = gy - y0
    if (y0 < 0) y0 = 0
    if (y0 > sh - 1) y0 = sh - 1
    const y1 = y0 + 1 > sh - 1 ? sh - 1 : y0 + 1
    const row0 = y0 * sw
    const row1 = y1 * sw
    const vignY = (y + 0.5) / H - 0.5
    const vigRow = vig > 0 ? vignY * vignY * 2.6 : 0
    for (let x = 0; x < W; x++, i += 4) {
      const x0 = x0tab[x]
      const x1 = x1tab[x]
      const fx = fxtab[x]
      const a = field[row0 + x0]
      const b = field[row0 + x1]
      const c = field[row1 + x0]
      const e = field[row1 + x1]
      let t = (a + (b - a) * fx) * (1 - fy) + (c + (e - c) * fx) * fy
      if (noise > 0) {
        t += (hash01(i, seed) - 0.5) * 2 * noise
        if (speckle && hash01(i ^ 0x5bf03635, seed ^ 0x1e35a7bd) > 0.9987) t += 0.3
      }
      if (vig > 0) {
        const dx = (x + 0.5) / W - 0.5
        t *= 1 - vig * Math.min(1, (dx * dx + vigRow) * 1.9)
      }
      t = floor + (1 - floor) * (t < 0 ? 0 : t > 1 ? 1 : t)
      t = (t - 0.5) * gain + 0.5
      t = t < 0 ? 0 : t > 1 ? 1 : t
      if (flare > 0) t = Math.min(1, t + flare)
      const gi = ((t * 255) + 0.5) | 0
      const mr = lut[gi * 3]
      const mg = lut[gi * 3 + 1]
      const mb = lut[gi * 3 + 2]
      if (mix < 0.999) {
        d[i] = (d[i] * (1 - mix) + mr * mix + 0.5) | 0
        d[i + 1] = (d[i + 1] * (1 - mix) + mg * mix + 0.5) | 0
        d[i + 2] = (d[i + 2] * (1 - mix) + mb * mix + 0.5) | 0
        // alpha preserved — the pass is skipped on transparent backgrounds
        // anyway, so this only ever sees opaque frames
      } else {
        d[i] = mr
        d[i + 1] = mg
        d[i + 2] = mb
      }
    }
  }
  bctx.putImageData(img, 0, 0)
  ctx.drawImage(base, 0, 0)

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
    actx.drawImage(base, 0, 0, halfW, halfH)
    actx.filter = 'none'
    const bcv = getWork('thermal:glowB', halfW, halfH)
    const bctx2 = resetWork(bcv.getContext('2d')!)
    bctx2.filter = 'brightness(1.6) contrast(3) blur(6px)'
    bctx2.drawImage(base, 0, 0, halfW, halfH)
    bctx2.filter = 'none'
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
