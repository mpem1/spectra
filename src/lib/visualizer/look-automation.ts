/**
 * Look-timeline automation — numeric dials driven over song time by
 * keyframes. Each lane targets ONE numeric field of one config slice
 * (slice + key, e.g. visualizer.perspectiveTilt — the Perspective Depth
 * dial, or pulseImage.size — the Pulse image's Size dial) and sweeps it
 * between its keyframes while the song plays.
 *
 * The engine contract is the SAME DETERMINISM as the look sections: the
 * automated value at any moment is a pure function of song time (linear
 * interpolation between the surrounding keyframes, the end values holding
 * past the first / last key), so the live preview and every offline
 * export sweep on the exact same frames. No clock, no randomness.
 *
 * Application order matters: automations ride INSIDE applyLookTimeline
 * and apply AFTER the four element tracks' sections, so an automated
 * dial sweeps even inside a section's hold — a captured look pins the
 * static dials while the automation lanes keep moving theirs. Muted
 * lanes (enabled: false) hand their dial back untouched.
 *
 * The registry below is the picker's menu, organized by the app's four
 * sections (Style / Color / Filters / Lyrics — the same split as the
 * look timeline's tracks). The Perspective Direction / Depth pair leads
 * the Style list (the reason this feature exists), the Pulse image dials
 * ride the Style section too, and every tab's numeric dials follow.
 * Content / analysis fields (barCount, smoothing, lyric lines, title
 * text), toggles, colors, enums and per-stop gradient handles are
 * deliberately not automatable. Adding more dials later is a data-only
 * change: one entry here and the picker, the editor and the engine all
 * pick it up.
 */

import type { AutomationKeyframe, AutomationLane, StudioConfig } from './types'

/* ------------------------------ the registry --------------------------------- */

/** The app section a dial belongs to — the picker's top-level split and
 *  the same four tracks the look timeline arranges. */
export type AutomationSectionId = 'style' | 'color' | 'filters' | 'lyrics'

export interface AutomatableParam {
  /** The config slice the dial lives in ('visualizer' = the Style tab's
   *  visualizer, 'pulseImage' = the Pulse image card, 'vhsFilter' = …) */
  slice: string
  /** The numeric field inside the slice */
  key: string
  /** Picker / lane label (card-prefixed, so look-alike names disambiguate) */
  label: string
  /** The app section the dial belongs to */
  section: AutomationSectionId
  /** Picker sub-group heading (the card's name on that section's tab) */
  group: string
  /** One-line description shown in the picker */
  hint: string
  /** The dial's own range + step (the editor's value slider reuses them) */
  min: number
  max: number
  step: number
  /** Value readout formatter (defaults to a plain number) */
  format?: (v: number) => string
}

const pct = (v: number): string => `${Math.round(v * 100)}%`
const pct100 = (v: number): string => `${Math.round(v)}%`
const pctSigned = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v)}%`
const num2 = (v: number): string => v.toFixed(2)
const num1 = (v: number): string => v.toFixed(1)
const int = (v: number): string => `${Math.round(v)}`
const px = (v: number): string => `${Math.round(v)}px`
const px1 = (v: number): string => `${v.toFixed(1)}px`
const deg = (v: number): string => `${Math.round(v)}°`
const deg2 = (v: number): string => `${v.toFixed(2)}°`
const sec1 = (v: number): string => `${v.toFixed(1)}s`
const sec2 = (v: number): string => `${v.toFixed(2)}s`
const ms = (v: number): string => `${Math.round(v * 1000)}ms`
const times1 = (v: number): string => `${v.toFixed(1)}×`
const times2 = (v: number): string => `${v.toFixed(2)}×`
/** Halation's diffusion dials read as a share of the frame width. */
const widthPct1 = (v: number): string => `${(v * 100).toFixed(1)}% of width`
/** The anaglyph / halftone flip-hold dial spans 0..2 s in its 0..1 track. */
const holdSec = (v: number): string => `${(v * 2).toFixed(1)}s`

/** The Perspective Direction dial's compass readout — the eight 45°
 *  sectors the style tab names (kept identical here so the automation
 *  editor reads the same language as the panel). */
const TILT_DIRECTION_NAMES = [
  'Into depth',
  'Top-right back',
  'Right side back',
  'Bottom-right back',
  'Toward you',
  'Bottom-left back',
  'Left side back',
  'Top-left back',
] as const

export function formatTiltDirection(v: number): string {
  const deg = (((Number.isFinite(v) ? v : 0) % 1) + 1) % 1
  return TILT_DIRECTION_NAMES[Math.round(deg * 8) % 8]
}

/* --------------------------- compact entry builders -------------------------- */

interface ParamSpec {
  key: string
  label: string
  hint: string
  min: number
  max: number
  step: number
  format?: (v: number) => string
}

/** One dial entry — positional to keep the ~230-row registry scannable:
 *  key, label, hint, min, max, step, format?. */
const p = (
  key: string,
  label: string,
  hint: string,
  min: number,
  max: number,
  step: number,
  format?: (v: number) => string,
): ParamSpec => ({ key, label, hint, min, max, step, format })

/** Stamps a batch of dial specs with their section / card / config slice. */
const d = (
  section: AutomationSectionId,
  group: string,
  slice: string,
  entries: readonly ParamSpec[],
): AutomatableParam[] =>
  entries.map((e) => ({ ...e, section, group, slice }))

/**
 * The automatable dials — every tab's numeric sliders, organized by the
 * app's four sections. Perspective Direction and Depth lead the Style
 * list (the feature's headline act) with the Pulse image riding the same
 * section; Color / Filters / Lyrics follow in each tab's own card order.
 * Every entry carries its dial's exact range/step so the automation
 * editor's value slider matches the panel's one-for-one. (A few of the
 * panel's wordier readouts — 'Preset', 'Slams only', signed midpoints —
 * read as plain numbers here: the keyframe editor wants the raw dial
 * value, and the range/step parity is what matters.)
 */
export const AUTOMATABLE_PARAMS: readonly AutomatableParam[] = [
  /* ============================== STYLE ============================== */
  /* Perspective — the depth tilt */
  ...d('style', 'Perspective (tilt into depth)', 'visualizer', [
    p('perspectiveDirection', 'Perspective · Direction', 'Which edge dives into depth — a 0..360° compass sweep around the layer', 0, 1, 0.01, formatTiltDirection),
    p('perspectiveTilt', 'Perspective · Depth', 'How far the layer tips — 0% flat to 100% the full keystone', 0, 1, 0.01, pct),
  ]),
  /* Vinyl & cover perspective — the album art layer's own depth tilt */
  ...d('style', 'Vinyl & cover perspective', 'disc', [
    p('coverPerspectiveDirection', 'Cover tilt · Direction', 'Which edge of the square cover dives into depth — the same compass as the visualizer', 0, 1, 0.01, formatTiltDirection),
    p('coverPerspectiveTilt', 'Cover tilt · Depth', 'How far the cover tips — 0% flat to 100% the full keystone', 0, 1, 0.01, pct),
    p('discPerspectiveDirection', 'Disc tilt · Direction', 'Which edge of the record dives into depth — the same compass as the visualizer', 0, 1, 0.01, formatTiltDirection),
    p('discPerspectiveTilt', 'Disc tilt · Depth', 'How far the record tips — 0% flat to 100% the full keystone', 0, 1, 0.01, pct),
  ]),
  /* Layout */
  ...d('style', 'Layout', 'visualizer', [
    p('positionX', 'Layout · Position X', 'Where the layer parks horizontally', 0, 100, 1, pct100),
    p('positionY', 'Layout · Position Y', 'Where the layer parks vertically', 0, 100, 1, pct100),
    p('scale', 'Layout · Size', "The layer's zoom — pans and grows the whole style", 0.1, 2.5, 0.05, pct),
    p('keyTolerance', 'Layout · Key tolerance', 'How far a backdrop pixel may sit from the key color and still carry the layer', 0, 100, 1, (v) => (v <= 0.5 ? 'Exact match' : `±${Math.round(v)}`)),
  ]),
  /* Shape & motion */
  ...d('style', 'Shape & motion', 'visualizer', [
    p('transparency', 'Transparency', 'Fades the whole visualizer layer into the background', 0, 1, 0.05, pct),
    p('sensitivity', 'Sensitivity', 'How hard the visualizer punches with the music', 0.1, 3, 0.1, num1),
    p('roundness', 'Roundness', 'Bars from square to pill', 0, 1, 0.05, num2),
    p('gap', 'Gap', 'The spacing between the bars / points', 0, 0.8, 0.05, num2),
    p('mirrorOffset', 'Horizon / mirror offset', "The road's horizon line (perspective / terrain) or the mirror axis", 0, 1, 0.01, pct),
    p('flowSpeed', 'Flow speed', 'How fast the 3D road streams past the camera (perspective / terrain)', 0, 1, 0.05, num2),
  ]),
  /* Style-specific dressing */
  ...d('style', 'Style dressing', 'visualizer', [
    p('perspTexture', 'LED texture', "The perspective road's ribbed LED pills", 0, 1, 0.05, num2),
    p('perspEcho', 'Echo trails', "The perspective road's ghost history past each bar", 0, 1, 0.05, num2),
    p('perspMirrorDrop', 'Road mirror offset', "Slides the perspective road's wet-street water line lower", 0, 1, 0.01, pct),
    p('terrainFill', 'Terrain fill', 'Wireframe glow to solid-earth hills', 0, 1, 0.05, num2),
    p('terrainMirrorDrop', 'Terrain water line', 'Sinks / raises the terrain lake (−100% high water … +100% sliver)', -1, 1, 0.01, (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`),
    p('sphereSpin', 'Sphere spin', 'How fast the 3D planet turns', 0, 1, 0.05, num2),
    p('sphereQuills', 'Sphere quills', 'The audio spikes growing out of every dot', 0, 1, 0.05, num2),
    p('seratoWindow', 'Serato zoom', 'How many seconds the deck-wave window shows', 4, 30, 1, (v) => `${Math.round(v)}s window`),
    p('seratoHeight', 'Serato strip height', "The deck wave's share of the canvas", 0.3, 1, 0.02, pct),
    p('veinSpeed', 'Vein Tunnel · Flight speed', 'How fast the vein web streams toward the camera', 0, 1, 0.05, num2),
    p('veinDensity', 'Vein Tunnel · Vein count', 'How many organic strands wrap the tunnel walls', 4, 44, 1, int),
    p('veinWobble', 'Vein Tunnel · Wall warp', 'How far the walls bend with the traveling wave (the low end boosts it)', 0, 1, 0.05, num2),
    p('veinTwist', 'Vein Tunnel · Coil', 'How much the veins twist around the axis with depth', 0, 1, 0.05, num2),
    p('veinThickness', 'Vein Tunnel · Thickness', "The strands' width multiplier", 0.4, 2.5, 0.05, num2),
    p('veinGlow', 'Vein Tunnel · Glow strength', "The bloom's intensity on every vein (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('veinCore', 'Vein Tunnel · Core glow', "The vanishing point's hot light", 0, 1, 0.05, num2),
    p('veinRings', 'Vein Tunnel · Rings', 'The faint structural rings streaming past', 0, 1, 0.05, num2),
    p('veinBackdrop', 'Vein Tunnel · Backdrop', "The tunnel's own dark space — 0% lets the background show", 0, 1, 0.05, pct),
    p('spectrumRows', 'Spectrum · Rows', 'How many gradient rows stack the stage', 3, 12, 1, int),
    p('spectrumGlow', 'Spectrum · Glow strength', "The bloom's intensity on every row (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('spectrumSway', 'Spectrum · Sway', 'How far the rows drift sideways with the slow sway', 0, 1, 0.05, num2),
    p('spectrumSpeed', 'Spectrum · Speed', 'How fast the sway breathes and the idle sculpt drifts', 0.05, 1, 0.05, num2),
    p('spectrumGrain', 'Spectrum · Grain', 'The film-grain overlay on the rows', 0, 0.5, 0.02, num2),
    p('prismStreaks', 'Prism · Streaks', 'How many light streaks spread across the stage', 12, 64, 1, int),
    p('prismGlow', 'Prism · Glow strength', "The bloom's intensity on every streak (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('prismSpeed', 'Prism · Speed', 'How fast the rainbow hue sweeps and the streaks flicker', 0.05, 1, 0.05, num2),
    p('prismScan', 'Prism · Scanlines', "The CRT scanline overlay's strength", 0, 1, 0.05, pct),
    p('prismGrain', 'Prism · Grain', 'The film-grain overlay on the streaks', 0, 0.5, 0.02, num2),
    p('signalDensity', 'Signal Map · Density', 'How many dot columns grid the stage', 32, 96, 1, int),
    p('signalGlow', 'Signal Map · Glow strength', "The glow ribbons' bloom (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('signalSpeed', 'Signal Map · Speed', 'How fast the signal curve drifts', 0.05, 1, 0.05, num2),
    p('signalGrain', 'Signal Map · Grain', 'The film-grain overlay on the map', 0, 0.5, 0.02, num2),
    p('tubeRays', 'Tube · Rays', 'How many dotted equalizer rays radiate around the neon ring', 24, 96, 1, int),
    p('tubeSize', 'Tube · Ring size', "The ring's rest radius as a share of the canvas' short edge", 0.55, 1.35, 0.01, pct),
    p('tubeThickness', 'Tube · Thickness', "The neon tube's width multiplier", 0.4, 2.2, 0.05, num2),
    p('tubeGlow', 'Tube · Glow strength', "The bloom's intensity on the ring and rays (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('tubeSpeed', 'Tube · Speed', 'How fast the arc splits drift and the tunnel echoes ripple', 0.05, 1, 0.05, num2),
    p('tubeGrain', 'Tube · Grain', 'The film-grain overlay on the ring', 0, 0.5, 0.02, num2),
    p('portalRows', 'Portal · Rows', 'How many fixed tick rows the spectrum combs ladder outward on', 12, 36, 1, int),
    p('portalSize', 'Portal · Ring size', "The neon ring's rest radius as a share of the canvas' short edge", 0.55, 1.35, 0.01, pct),
    p('portalThickness', 'Portal · Thickness', "The neon stroke's width multiplier (the ring and the combs' ticks)", 0.4, 2.2, 0.05, num2),
    p('portalGlow', 'Portal · Glow strength', "The bloom's intensity on the ring and ticks (needs the Glow switch on)", 0, 1, 0.05, num2),
    p('portalSpeed', 'Portal · Speed', 'How fast the combs breathe, the echo arcs drift and the ring gaps wander', 0.05, 1, 0.05, num2),
    p('portalGrain', 'Portal · Grain', 'The film-grain overlay on the stage', 0, 0.5, 0.02, num2),
  ]),
  /* Image visualizer */
  ...d('style', 'Image visualizer', 'visualizer', [
    p('imgvizSize', 'Artwork size', "Your PNG's share of the canvas", 15, 100, 1, pct100),
    p('imgvizDim', 'Artwork dim', 'How much the artwork darkens under the music', 0, 1, 0.05, pct),
    p('imgvizMotionAmount', 'Motion amount', 'How far the artwork swells and drifts with the beat', 0, 1, 0.05, pct),
    p('imgvizInnerGain', 'Inner gain', "The inner visualizer's punch", 0.2, 2, 0.05, pct),
    p('imgvizInnerX', 'Inner X', 'Where the inner visualizer parks horizontally inside the PNG', 0, 100, 1, pct100),
    p('imgvizInnerY', 'Inner Y', 'Where the inner visualizer parks vertically inside the PNG', 0, 100, 1, pct100),
    p('imgvizGlowStrength', 'Glow strength', "The contour glow's intensity", 0, 1, 0.05, pct),
    p('imgvizBoltDensity', 'Bolt density', 'How many lightning branches crawl the edge', 0, 1, 0.05, pct),
    p('imgvizBoltLength', 'Bolt reach', 'How far the lightning reaches', 0.3, 2, 0.05, pct),
  ]),
  /* Pulse image — the breathing logo on the Style tab */
  ...d('style', 'Pulse image', 'pulseImage', [
    p('x', 'Pulse image · Position X', 'Where the logo parks horizontally', 0, 100, 1, pct100),
    p('y', 'Pulse image · Position Y', 'Where the logo parks vertically', 0, 100, 1, pct100),
    p('size', 'Pulse image · Size', "The logo's rest size as a share of the canvas", 4, 100, 1, pct100),
    p('pulse', 'Pulse image · Pulse strength', 'How hard the logo swells on the loudest hit', 0, 1, 0.05, pct),
    p('spinSpeed', 'Pulse image · Spin speed', "The slow spin's pace (needs Slow spin on)", 0, 3, 0.05, pct),
    p('bevelDepth', 'Pulse image · Bevel depth', "The embossed facet's depth (needs Bevel on)", 0.05, 1, 0.05, pct),
    p('watermarkOpacity', 'Pulse image · Watermark opacity', 'How see-through the frosted pane is (needs Watermark on)', 0.05, 1, 0.05, pct),
    p('watermarkBlur', 'Pulse image · Watermark blur', 'How hard the backdrop melts behind the pane (needs Watermark on)', 0, 1, 0.05, pct),
    p('glowStrength', 'Pulse image · Glow strength', 'How hard the aura shines (needs Glow on)', 0, 1, 0.05, pct),
    p('outlineWidth', 'Pulse image · Outline width', 'The stroke traced around the artwork (needs Outline on)', 0.05, 1, 0.05, pct),
    p('tint', 'Pulse image · Beat tint', 'The beat-color wash over the image — quiet color to loud color', 0, 1, 0.05, pct),
    p('perspectiveDirection', 'Pulse image · Tilt direction', 'Which edge of the emblem dives into depth — the same compass as the visualizer (needs Perspective on)', 0, 1, 0.01, formatTiltDirection),
    p('perspectiveTilt', 'Pulse image · Tilt depth', 'How far the emblem tips — 0% flat to 100% the full keystone (needs Perspective on)', 0, 1, 0.01, pct),
  ]),

  /* ============================== COLOR ============================== */
  ...d('color', 'Adaptive EQ', 'adaptiveEqFilter', [
    p('strength', 'Adaptive EQ · Strength', 'How hard the per-tile brightness equalization pushes', 0, 100, 1, pct100),
    p('tiles', 'Adaptive EQ · Tile grid', 'The equalizer grid — 1 = whole frame, 16 = finest tiles', 1, 16, 1, int),
    p('clip', 'Adaptive EQ · Clip limit', 'How far a tile may overshoot its average brightness', 100, 800, 10, pct100),
    p('beatStrength', 'Adaptive EQ · Clip punch', 'Opens the clip toward its ceiling on every kick (needs React to beat)', 0, 1, 0.05, pct),
    p('chroma', 'Adaptive EQ · Chroma', 'Color saturation after the equalization', 0, 200, 1, pct100),
  ]),
  ...d('color', 'Retinex', 'retinexFilter', [
    p('strength', 'Retinex · Strength', 'How much of the lighting division mixes back', 0, 100, 1, pct100),
    p('scale', 'Retinex · Scale', 'The blur scale — small reads as texture, large as lighting', 2, 40, 1, pct100),
    p('contrast', 'Retinex · Contrast', 'Post-equalization contrast push', 0, 100, 1, pct100),
  ]),
  ...d('color', 'Neon Split', 'neonSplitFilter', [
    p('mapAmount', 'Neon · Opacity', 'The gradient map’s mix into the frame', 0, 1, 0.05, pct),
    p('mapShift', 'Neon · Gradient shift', 'Slides the gradient ramp sideways', -1, 1, 0.01, num2),
    p('mapRepeat', 'Neon · Gradient repeat', 'How many times the ramp tiles across the frame', 1, 8, 1, int),
    p('glow', 'Neon · Bloom intensity', 'The bloom pass’s intensity', 0, 1, 0.05, pct),
    p('bloomThreshold', 'Neon · Bloom threshold', 'How bright a pixel must be to bloom', 0, 1, 0.05, pct),
    p('bloomSoftness', 'Neon · Bloom softness', 'The bloom’s edge falloff', 0, 1, 0.05, pct),
    p('bloomMix', 'Neon · Bloom mix', 'The bloom’s blend into the frame', 0, 1, 0.05, pct),
    p('grain', 'Neon · Film grain', 'The grain pass’s amount', 0, 1, 0.05, pct),
    p('grainSpeed', 'Neon · Grain speed', 'How often the grain re-rolls', 0, 1, 0.05, (v) => `${Math.round(v * 24)} steps/s`),
    p('grainSize', 'Neon · Grain size', 'The grain clumps’ size', 0, 1, 0.05, pct),
    p('grainChroma', 'Neon · Grain color', 'How colorful the grain specks are', 0, 1, 0.05, pct),
    p('grainShadow', 'Neon · Shadow grain', 'Grain bias into the shadows', 0, 1, 0.05, pct),
    p('grainHighlight', 'Neon · Highlight grain', 'Grain bias into the highlights', 0, 1, 0.05, pct),
    p('contrast', 'Neon · Frame contrast', 'Frame contrast around the preset midpoint', 0, 1, 0.05, pct),
    p('split', 'Neon · Split', 'How much of the frame flips neon', 0, 1, 0.05, pct),
    p('strength', 'Neon · Frame mix', "The preset's mix into the frame", 0, 1, 0.05, pct),
  ]),
  ...d('color', 'Color grade', 'colorGradeFilter', [
    p('strength', 'Grade · Strength', 'The grade’s mix into the frame', 0, 1, 0.05, pct),
    p('contrast', 'Grade · Contrast', 'Contrast push around neutral', 0, 1, 0.05, pct),
    p('warmth', 'Grade · Warmth', 'The sepia tone’s depth (needs the Sepia look)', 0, 1, 0.05, pct),
  ]),
  ...d('color', 'Gradient map', 'gradientMapFilter', [
    p('opacity', 'Gradient map · Opacity', 'The mapped look’s mix into the frame', 0, 1, 0.01, pct),
    p('shift', 'Gradient map · Shift', 'Where the ramp sits — slides the window through the gradient', -1, 1, 0.01, pct),
    p('repeat', 'Gradient map · Repeat', 'How many times the ramp tiles', 1, 8, 1, int),
    p('shiftSpeed', 'Gradient map · Speed', 'Continuous drift speed (Continuous mode)', 0, 1, 0.05, pct),
    p('beatStep', 'Gradient map · Beat step', 'The window jump on every kick (Beat mode)', 0.05, 1, 0.05, pct),
    p('beatSens', 'Gradient map · Kick sensitivity', 'How hard a hit must land to step the window (Beat mode)', 0, 1, 0.05, pct),
    p('beatEase', 'Gradient map · Glide', 'The glide time to the next window (Beat mode)', 0.02, 0.6, 0.02, ms),
    p('randomStepMin', 'Gradient map · Min step', 'The smallest random jump (Random mode)', 0.01, 0.5, 0.01, pct),
    p('randomStepMax', 'Gradient map · Max step', 'The largest random jump (Random mode)', 0.01, 0.5, 0.01, pct),
    p('randomStepTime', 'Gradient map · Step time', 'Seconds between random jumps (Random mode)', 0.1, 3, 0.05, sec2),
  ]),
  ...d('color', 'Exposure', 'exposureFilter', [
    p('color', 'Exposure · Color', 'The film stock’s saturation', 0, 2, 0.01, pct),
    p('light', 'Exposure · Light', 'The film stock’s exposure push', 0, 2, 0.01, pct),
  ]),
  ...d('color', 'Halation', 'halationFilter', [
    p('threshold', 'Halation · Threshold', 'How bright a pixel must be to bleed glow', 0, 1, 0.01, pct),
    p('knee', 'Halation · Knee', 'The threshold’s soft shoulder', 0.01, 0.8, 0.01, pct),
    p('boost', 'Halation · Boost', 'A gain push on the glow pass', 0, 1, 0.01, pct),
    p('localDiffusion', 'Halation · Local glow', 'The tight glow’s radius as a share of the frame', 0.005, 0.2, 0.005, widthPct1),
    p('globalDiffusion', 'Halation · Global halo', 'The wide halo’s radius as a share of the frame', 0, 0.4, 0.005, widthPct1),
    p('intensity', 'Halation · Intensity', 'The bleed’s overall strength', 0, 1, 0.01, pct),
    p('backgroundGain', 'Halation · Background gain', 'How much the dark tones take the glow', 0, 1, 0.01, pct),
    p('blueComp', 'Halation · Compensation', 'The blue damping against the orange bleed', 0, 1, 0.01, pct),
    p('beatStrength', 'Halation · Beat flare', 'The halo flares on every kick (needs React to beat)', 0, 1, 0.05, pct),
    p('flipSensitivity', 'Halation · Kick sensitivity', 'How hard a hit flips the flare tint (needs Beat flip)', 0, 1, 0.05, pct),
    p('flipHold', 'Halation · Flip hold', 'How long the flipped flare holds (needs Beat flip)', 0, 1, 0.05, holdSec),
  ]),
  ...d('color', 'Threshold', 'thresholdFilter', [
    p('level', 'Threshold · Cutoff', 'The luminance cutoff that splits the two tones', 0, 255, 1, int),
    p('beatStrength', 'Threshold · Cut punch', 'Sweeps the cutoff toward white on every kick (needs React to beat)', 0, 1, 0.05, pct),
    p('softness', 'Threshold · Softness', 'The band around the cutoff that blends the tones', 0, 64, 1, int),
    p('mix', 'Threshold · Mix', 'The stenciled look’s mix into the frame', 0, 100, 1, pct100),
    p('beatMixStrength', 'Threshold · Mix punch', 'Pumps the output mix on every kick (needs Mix reacts to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('color', 'Posterize', 'posterizeFilter', [
    p('strength', 'Posterize · Strength', 'Photo to flat illustration', 0, 100, 1, pct100),
    p('texture', 'Posterize · Texture', 'Digital flats to pulp-print grain', 0, 100, 1, pct100),
  ]),
  ...d('color', 'Sketch', 'sketchFilter', [
    p('shading', 'Sketch · Shading', 'The graphite shading’s depth', 0, 100, 1, pct100),
    p('contours', 'Sketch · Contours', 'The contour lines’ strength', 0, 100, 1, pct100),
    p('softness', 'Sketch · Softness', 'Crisp ink to soft charcoal', 0, 12, 1, int),
    p('texture', 'Sketch · Texture', 'The paper grain', 0, 100, 1, pct100),
    p('brightness', 'Sketch · Brightness', 'The drawing’s brightness push', -50, 50, 1, pctSigned),
    p('contrast', 'Sketch · Contrast', 'The drawing’s contrast push', -50, 50, 1, pctSigned),
    p('paperMix', 'Sketch · Paper mix', 'Digital white to tinted paper', 0, 100, 1, pct100),
    p('mix', 'Sketch · Mix', "The sketch's mix into the frame", 0, 100, 1, pct100),
  ]),

  /* ============================= FILTERS ============================= */
  ...d('filters', 'Screen', 'screenFilter', [
    p('size', 'Screen · Mask size', 'The CRT mask cell size', 2, 8, 1, px),
    p('scanlines', 'Screen · Scanlines', 'The rolling scanline pattern', 0, 1, 0.05, pct),
    p('grille', 'Screen · Phosphor mask', 'The RGB grille over the frame', 0, 1, 0.05, pct),
    p('aberration', 'Screen · Color split', 'The RGB split at the edges', 0, 1, 0.05, pct),
    p('glow', 'Screen · Glow', 'The tube’s bloom', 0, 1, 0.05, pct),
    p('beatStrength', 'Screen · Beat pop', 'The tube jolts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'VHS', 'vhsFilter', [
    p('wobble', 'VHS · Wobble', 'The tape’s horizontal sway', 0, 1, 0.05, pct),
    p('tracking', 'VHS · Tracking', 'The tracking-error bands', 0, 1, 0.05, pct),
    p('trackingSpeed', 'VHS · Tracking speed', 'How often the bands crawl (decoupled from Tracking)', 0, 1, 0.05, pct),
    p('dust', 'VHS · Dust', 'Tape specks and dropouts', 0, 1, 0.05, pct),
    p('beatStrength', 'VHS · Beat pop', 'The tape jolts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Camcorder', 'camcorderFilter', [
    p('resolution', 'Camcorder · Resolution', 'The internal tape grid, px', 128, 1024, 1, px),
    p('distortion', 'Camcorder · Distortion', 'The lens barrel bend', 0, 2.5, 0.01, num2),
    p('colorFringing', 'Camcorder · Color fringing', 'The lens RGB fringe', 0, 2, 0.01, num2),
    p('wobble', 'Camcorder · Wobble', 'The handheld sway', 0, 2, 0.01, num2),
    p('tapeCrease', 'Camcorder · Tape crease', 'The tape’s crease bands', 0, 2, 0.01, num2),
    p('trackingNoise', 'Camcorder · Tracking noise', 'The tracking tear lines', 0, 2, 0.01, num2),
    p('verticalJump', 'Camcorder · Vertical jump', 'The 29.97fps frame skips', 0, 2, 0.01, num2),
    p('sparkle', 'Camcorder · Sparkle', 'The sensor glitter', 0, 2, 0.01, num2),
    p('flicker', 'Camcorder · Flicker', 'The exposure flicker', 0, 2, 0.01, num2),
    p('grain', 'Camcorder · Grain', 'The sensor noise', 0, 2, 0.01, num2),
    p('saturation', 'Camcorder · Saturation', 'The tape’s color level', 0, 2.5, 0.01, num2),
    p('colorShift', 'Camcorder · Color shift', 'The tape’s chroma bleed', 0, 2, 0.01, num2),
    p('colorBlend', 'Camcorder · Color blend', 'The chroma smear into luma', 0, 1, 0.01, pct),
    p('softness', 'Camcorder · Softness', 'The luma low-pass bandwidth', 0.4, 2, 0.01, num2),
    p('colorDelay', 'Camcorder · Color delay', 'The chroma lag in tape pixels', 0, 8, 0.1, num1),
    p('sharpening', 'Camcorder · Sharpening', 'The edge enhancement', 0, 2, 0.01, num2),
    p('blur', 'Camcorder · Blur', 'The gaussian haze radius', 0.3, 50, 0.01, num2),
    p('blurMix', 'Camcorder · Blur mix', 'The haze’s mix into the frame', 0, 1, 0.01, pct),
    p('gradeStrength', 'Camcorder · Grade strength', 'The baked zone grade’s strength', 0, 1, 0.01, pct),
    p('beatStrength', 'Camcorder · Tape jolt', 'Crease / tracking / jump punch on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Film', 'filmFilter', [
    p('scratches', 'Film · Scratches', 'The emulsion scratches', 0, 1, 0.05, pct),
    p('dust', 'Film · Dust & hair', 'The dust specks and hairs', 0, 1, 0.05, pct),
    p('speed', 'Film · Reel speed', 'How fast the damage wanders', 0, 1, 0.05, pct),
    p('flicker', 'Film · Flicker', 'The projector flicker', 0, 1, 0.05, pct),
    p('beatStrength', 'Film · Beat pop', 'The reel jolts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Texture', 'textureFilter', [
    p('amount', 'Texture · Amount', 'How hard the material warps the picture', 0, 1, 0.05, pct),
    p('scale', 'Texture · Scale', 'The material’s feature size (preset materials)', 0.4, 3, 0.1, times1),
    p('customSize', 'Texture · Size', 'The custom texture’s zoom', 0.2, 4, 0.1, times1),
    p('customX', 'Texture · Move X', 'The custom texture’s sideways nudge', -1, 1, 0.02, pct),
    p('customY', 'Texture · Move Y', 'The custom texture’s vertical nudge', -1, 1, 0.02, pct),
    p('customRotate', 'Texture · Rotate', 'The custom texture’s rotation', -180, 180, 1, deg),
    p('customContrast', 'Texture · Contrast', 'How selective the lighting response is', 0, 2, 0.05, pct),
    p('customHighlights', 'Texture · Highlights', 'The custom texture’s highlight push', 0, 2, 0.05, pct),
    p('customShadows', 'Texture · Shadows', 'The custom texture’s shadow push', 0, 2, 0.05, pct),
    p('customWarpStrength', 'Texture · Warp strength', 'The contour warp on the custom material (needs Warp on)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Halftone', 'halftoneFilter', [
    p('dotSize', 'Halftone · Dot size', 'The print dot cell size', 3, 14, 1, px),
    p('dotRange', 'Halftone · Shadow range', 'How dark a tone must sit before it dots', 0, 1, 0.05, pct),
    p('strength', 'Halftone · Ink strength', 'The print ink’s punch', 0, 1, 0.05, pct),
    p('contrast', 'Halftone · Contrast', 'The print’s contrast push', 0, 1, 0.05, pct),
    p('gradientMotion', 'Halftone · Ink gradient motion', 'The ink gradient’s drift (needs Gradient ink)', 0, 1, 0.05, pct),
    p('backdropMotion', 'Halftone · Backdrop gradient motion', 'The poster backdrop’s gradient drift (needs the poster + its gradient)', 0, 1, 0.05, pct),
    p('flipSensitivity', 'Halftone · Kick sensitivity', 'How hard a hit flips the gradient (needs Beat flip)', 0, 1, 0.05, pct),
    p('flipHold', 'Halftone · Flip hold', 'How long the flipped gradient holds (needs Beat flip)', 0, 1, 0.05, holdSec),
    p('beatStrength', 'Halftone · Beat pop', 'The print lifts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Glitch', 'glitchFilter', [
    p('blocks', 'Glitch · Blocks', 'The corruption block density', 0, 1, 0.05, pct),
    p('slices', 'Glitch · Slices', 'The slice-shift density', 0, 1, 0.05, pct),
    p('rate', 'Glitch · Burst rate', 'How often a corruption burst fires', 0, 1, 0.05, pct),
    p('randomStepMin', 'Glitch · Min step', 'The smallest random walk step (needs Randomize)', 0.01, 0.5, 0.01, pct),
    p('randomStepMax', 'Glitch · Max step', 'The largest random walk step (needs Randomize)', 0.01, 0.5, 0.01, pct),
    p('randomStepTime', 'Glitch · Step time', 'Seconds between walk steps (needs Randomize)', 0.1, 3, 0.1, sec1),
    p('beatStrength', 'Glitch · Beat pop', 'Every kick forces a burst (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', '3D Glasses', 'anaglyphFilter', [
    p('depth', '3D Glasses · Depth', 'The red / cyan separation — 100% is the classic glasses', 0, 5, 0.05, pct),
    p('strength', '3D Glasses · Mix', "The re-projection's mix into the frame", 0, 1, 0.05, pct),
    p('flipSensitivity', '3D Glasses · Kick sensitivity', 'How hard a hit flips the glasses (needs Beat flip)', 0, 1, 0.05, pct),
    p('flipHold', '3D Glasses · Flip hold', 'How long the flipped glasses hold (needs Beat flip)', 0, 1, 0.05, holdSec),
    p('popSensitivity', '3D Glasses · Hit sensitivity', 'How hard a hit pops the depth (needs Depth pop)', 0, 1, 0.05, pct),
    p('popHold', '3D Glasses · Flat hold', 'How long the flat rest holds between pops (needs Depth pop)', 0, 1, 0.05, holdSec),
    p('reactivity', '3D Glasses · Beat pop', 'The depth breathes with the music (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Water wave', 'waveWarpFilter', [
    p('amplitude', 'Water wave · Amplitude', 'The ripple height in px', 0, 120, 1, px),
    p('density', 'Water wave · Ripples', 'How many ripples cross the frame', 0.5, 8, 0.1, num1),
    p('speed', 'Water wave · Flow speed', 'How fast the ripples travel', 0, 3, 0.05, num2),
    p('blend', 'Water wave · Mix', "The ripple's mix into the frame", 0, 1, 0.05, pct),
    p('beatStrength', 'Water wave · Beat wobble', 'The water surges on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Kaleidoscope', 'kaleidoscopeFilter', [
    p('segments', 'Kaleidoscope · Segments', 'The mirror wedge count', 2, 24, 1, int),
    p('spin', 'Kaleidoscope · Spin', 'The rotation speed in revolutions per second', -0.5, 0.5, 0.01, num2),
    p('zoom', 'Kaleidoscope · Zoom', 'The lens zoom', 1, 4, 0.05, times2),
    p('centerX', 'Kaleidoscope · Center X', 'Where the mirror pivots horizontally', 0, 100, 1, pct100),
    p('centerY', 'Kaleidoscope · Center Y', 'Where the mirror pivots vertically', 0, 100, 1, pct100),
    p('blend', 'Kaleidoscope · Mix', "The mirror's mix into the frame", 0, 1, 0.05, pct),
    p('wander', 'Kaleidoscope · Wander', 'How far the source drifts', 0, 1, 0.05, pct),
    p('wanderSpeed', 'Kaleidoscope · Wander speed', 'How fast the source drifts', 0, 3, 0.05, num2),
    p('breathe', 'Kaleidoscope · Breathe', 'The slow zoom swell', 0, 1, 0.05, pct),
    p('beatStrength', 'Kaleidoscope · Beat kick', 'The wedges kick on every hit (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Fish-eye', 'fisheyeFilter', [
    p('curvature', 'Fish-eye · Curvature', 'The lens bulge strength', 0, 100, 1, pct100),
    p('zoom', 'Fish-eye · Zoom', 'The lens zoom', 50, 200, 1, pct100),
    p('lensSize', 'Fish-eye · Lens size', 'The circular lens’ diameter (needs Circular lens)', 30, 100, 1, pct100),
    p('lensX', 'Fish-eye · Position X', 'Where the circular lens parks horizontally (needs Circular lens)', 0, 100, 1, pct100),
    p('lensY', 'Fish-eye · Position Y', 'Where the circular lens parks vertically (needs Circular lens)', 0, 100, 1, pct100),
    p('panX', 'Fish-eye · Pan X', 'The lens content’s sideways pan (needs Circular lens)', -100, 100, 1, pctSigned),
    p('panY', 'Fish-eye · Pan Y', 'The lens content’s vertical pan (needs Circular lens)', -100, 100, 1, pctSigned),
    p('beatStrength', 'Fish-eye · Beat bulge', 'The lens bulges on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Phosphor', 'phosphorFilter', [
    p('cellSize', 'Phosphor · Line size', 'The dash column cell size', 3, 12, 1, px),
    p('gap', 'Phosphor · Spacing', 'The gap between the dash columns', 0, 0.6, 0.05, pct),
    p('contrast', 'Phosphor · Contrast', 'The monitor’s contrast push', 0, 1, 0.05, pct),
    p('strength', 'Phosphor · Strength', "The monitor's mix into the frame", 0, 1, 0.05, pct),
    p('glow', 'Phosphor · Glow', 'The phosphor bloom', 0, 1, 0.05, pct),
    p('beatStrength', 'Phosphor · Beat flare', 'The bloom flares on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Contour', 'contourFilter', [
    p('lines', 'Contour · Lines', 'The woven-thread waveform count', 24, 160, 2, int),
    p('warp', 'Contour · Warp', 'The line distortion', 0, 1, 0.05, pct),
    p('motion', 'Contour · Drift', 'How far the lines wander', 0, 1, 0.05, pct),
    p('reactivity', 'Contour · Reactivity', 'Per-line ripple with the frequency bins', 0, 1, 0.05, pct),
    p('glow', 'Contour · Glow', 'The thread bloom', 0, 1, 0.05, pct),
    p('stillness', 'Contour · Stillness', 'How much the lines hold their shape', 0, 1, 0.05, pct),
    p('waveSpread', 'Contour · Wave spread', 'How far the ripple travels along the lines', 0, 1, 0.05, pct),
    p('strength', 'Contour · Strength', "The waveform's mix into the frame", 0, 1, 0.05, pct),
    p('beatStrength', 'Contour · Beat swell', 'The lines swell on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Cubify', 'cubifyFilter', [
    p('gaps', 'Cubify · Tile gaps', 'The gap between the cube tiles', 0, 1, 0.05, pct),
    p('scale', 'Cubify · Cube size', 'The tile grid’s cube size', 0, 8, 0.01, num2),
    p('stretch', 'Cubify · Cube stretch', 'The cubes’ squash / stretch', -1, 1, 0.01, num2),
    p('depth', 'Cubify · Depth distortion', 'The fake-3D depth push', 0, 5, 0.01, num2),
    p('angle', 'Cubify · Rotation angle', 'The tile grid’s rotation', 0, 90, 1, deg),
    p('offsetX', 'Cubify · Position offset X', 'The grid’s sideways offset', -1, 1, 0.01, num2),
    p('offsetY', 'Cubify · Position offset Y', 'The grid’s vertical offset', -1, 1, 0.01, num2),
    p('speedX', 'Cubify · Animation speed X', 'The grid’s sideways crawl', -5, 5, 0.01, num2),
    p('speedY', 'Cubify · Animation speed Y', 'The grid’s vertical crawl', -5, 5, 0.01, num2),
    p('dispersion', 'Cubify · Dispersion', 'How far the cubes scatter off their grid', 0, 1, 0.001, (v) => `${(v * 100).toFixed(1)}%`),
    p('blend', 'Cubify · Mix', "The cubes' mix into the frame", 0, 1, 0.05, pct),
    p('beatStrength', 'Cubify · Beat lift', 'The cubes lift on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Pixelate', 'pixelateFilter', [
    p('pixelSize', 'Pixelate · Pixel size', 'The block grid size', 1, 32, 1, px),
    p('colorDepth', 'Pixelate · Color depth', 'The palette’s bit depth', 1, 8, 1, int),
    p('dither', 'Pixelate · Dither', 'The Bayer ordered dither', 0, 1, 0.05, pct),
    p('strength', 'Pixelate · Mix', "The pixel look's mix into the frame", 0, 1, 0.05, pct),
    p('beatStrength', 'Pixelate · Beat chunk', 'The blocks grow on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Dither', 'ditherFilter', [
    p('macBitmapWidth', 'Dither · Bitmap width', 'The MacPaint grid spanning the longer side', 32, 4096, 2, int),
    p('macThreshold', 'Dither · Threshold', 'The MacPaint luminance cutoff', 0, 1, 0.01, pct),
    p('macContrast', 'Dither · MacPaint contrast', 'The MacPaint input gain', 0.1, 4, 0.05, times2),
    p('macGrain', 'Dither · Grain', 'The MacPaint paper grain', 0, 1, 0.05, pct),
    p('macSmoothing', 'Dither · Smooth', 'The MacPaint pre-blur in cells', 0, 3, 1, int),
    p('macSharpen', 'Dither · Sharpen', 'Denoise below zero, crisp above it', -1, 2, 0.05, times2),
    p('macRadius', 'Dither · Radius', 'The sharpen / denoise radius in cells', 0.5, 5, 0.1, num1),
    p('macEdgeThreshold', 'Dither · Edge threshold', 'The edge detector’s cutoff (needs an Edge mode)', 0.01, 1, 0.01, pct),
    p('macEdgeWidth', 'Dither · Edge width', 'The traced edge’s width (needs an Edge mode)', 0.5, 3, 0.1, num1),
    p('cellSize', 'Dither · Dot size', 'The Bayer dot cell size', 2, 14, 1, px),
    p('contrast', 'Dither · Bayer contrast', 'The Bayer input gain', 0, 1, 0.05, pct),
    p('strength', 'Dither · Strength', "The dither's mix into the frame", 0, 1, 0.05, pct),
    p('glow', 'Dither · Glow', 'The retro bloom (Bayer modes)', 0, 1, 0.05, pct),
    p('beatStrength', 'Dither · Beat pop', 'The dither jolts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Vignette', 'vignetteFilter', [
    p('amount', 'Vignette · Amount', 'The lens falloff’s darkness', 0, 1, 0.05, pct),
    p('reach', 'Vignette · Reach', 'How far into the frame the falloff reaches', 0, 1, 0.05, pct),
    p('softness', 'Vignette · Softness', 'The falloff’s edge feather', 0, 1, 0.05, pct),
    p('beatStrength', 'Vignette · Beat pulse', 'The vignette breathes on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Camera shake', 'shakeFilter', [
    p('amount', 'Shake · Drift', 'The handheld wander in px', 0, 60, 1, px),
    p('speed', 'Shake · Drift speed', 'How fast the camera wanders', 0, 3, 0.05, num2),
    p('wobble', 'Shake · Roll wobble', 'The camera roll in degrees', 0, 2, 0.05, deg2),
    p('beatStrength', 'Shake · Beat jolt', 'The camera jolts on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Strobe', 'strobeFilter', [
    p('frequency', 'Strobe · Frequency', 'Random inversions per second (0 = beat only)', 0, 8, 0.1, num1),
    p('mix', 'Strobe · Mix', "The negative's mix into the frame", 0, 1, 0.05, pct),
    p('beatStrength', 'Strobe · Beat flash', 'Every kick fires the strobe (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Thermal', 'thermalFilter', [
    p('strength', 'Thermal · Strength', "The camera's mix into the frame", 0, 1, 0.05, pct),
    p('sensor', 'Thermal · Sensor', 'The sensor resolution / melt', 0, 1, 0.05, pct),
    p('contrast', 'Thermal · Contrast', 'The temperature ramp contrast', 0, 1, 0.05, pct),
    p('glow', 'Thermal · Glow', 'The hot-end bloom', 0, 1, 0.05, pct),
    p('beatStrength', 'Thermal · Beat surge', 'Temperatures surge on every kick (needs React to beat)', 0, 1, 0.05, pct),
  ]),
  ...d('filters', 'Layers', 'layers', [
    p('filterAlpha', 'Layers · Filter alpha', "The whole filter chain's transparency", 0, 1, 0.05, pct),
  ]),

  /* ============================== LYRICS ============================= */
  ...d('lyrics', 'Lyrics', 'lyrics', [
    p('size', 'Lyrics · Size', 'The lyric text size in px (720p reference)', 20, 96, 1, px),
    p('weight', 'Lyrics · Weight', 'The font weight', 300, 800, 100, int),
    p('positionY', 'Lyrics · Position Y', 'Where the lyric block parks vertically', 0, 100, 1, pct100),
    p('fade', 'Lyrics · Fade', 'The line fade duration', 0, 1.5, 0.05, sec2),
    p('holdTime', 'Lyrics · Auto-hide', 'How long an unreplaced line lingers before fading', 1, 12, 0.5, sec1),
    p('opacity', 'Lyrics · Opacity', 'The whole lyric layer’s transparency', 0, 1, 0.05, pct),
    p('outlineWidth', 'Lyrics · Outline width', 'The stroke around the words (needs Outline on)', 1, 12, 0.5, px1),
    p('glowStrength', 'Lyrics · Glow strength', 'The text halo (needs Glow on)', 0, 1, 0.05),
  ]),
  ...d('lyrics', 'Title card', 'title', [
    p('duration', 'Title · Hold for', 'How long the card holds before fading out', 1, 30, 0.5, sec1),
    p('fade', 'Title · Fade', 'The card’s fade in / out duration', 0, 3, 0.05, sec2),
    p('size', 'Title · Size', 'The title text size in px (720p reference)', 24, 140, 1, px),
    p('subtitleSize', 'Title · Subtitle size', 'The subtitle text size (needs a subtitle)', 10, 80, 1, px),
    p('spacing', 'Title · Spacing', 'The title ↔ subtitle gap (needs a subtitle)', 0, 200, 1, px),
    p('pulse', 'Title · Pulse with music', 'The card swells with the music', 0, 1, 0.05, pct),
    p('blur', 'Title · Blur with music', 'The card smears with the music', 0, 1, 0.05, pct),
    p('stretchX', 'Title · Stretch X', 'The card’s horizontal kick smear', 0, 1, 0.05, pct),
    p('perspective', 'Title · 3D perspective', 'The alternating kick swing in fake 3D', 0, 1, 0.05, pct),
    p('weight', 'Title · Weight', 'The font weight', 300, 800, 100, int),
    p('positionX', 'Title · Position X', 'Where the card parks horizontally', 0, 100, 1, pct100),
    p('positionY', 'Title · Position Y', 'Where the card parks vertically', 0, 100, 1, pct100),
    p('swivelRange', 'Title · Swing', 'The block swing amplitude in degrees (needs Swivel)', 2, 180, 1, deg),
    p('swivelSpeed', 'Title · Swivel speed', 'Full back-and-forth swings per second (needs Swivel)', 0.1, 2, 0.05, (v) => `${v.toFixed(2)}/s`),
    p('outlineWidth', 'Title · Outline width', 'The stroke around the title (needs Outline on)', 1, 12, 0.5, px1),
    p('glowStrength', 'Title · Glow strength', 'The text halo (needs Glow on)', 0, 1, 0.05),
  ]),
]

/** A lane's registry identity: slice + key. */
export function automationParamId(slice: string, key: string): string {
  return `${slice}.${key}`
}

const PARAMS_BY_ID = new Map<string, AutomatableParam>(
  AUTOMATABLE_PARAMS.map((p) => [automationParamId(p.slice, p.key), p]),
)

export function getAutomatableParam(slice: string, key: string): AutomatableParam | null {
  return PARAMS_BY_ID.get(automationParamId(slice, key)) ?? null
}

/** The picker's section metadata — display labels in track order. */
export const AUTOMATION_SECTIONS: readonly { id: AutomationSectionId; label: string }[] = [
  { id: 'style', label: 'Style' },
  { id: 'color', label: 'Color' },
  { id: 'filters', label: 'Filters' },
  { id: 'lyrics', label: 'Lyrics' },
]

/**
 * The picker's structure: every section in track order with its card
 * groups in registry order inside. Entries render in registry order
 * within each group.
 */
export function automatableSections(): { id: AutomationSectionId; label: string; groups: string[] }[] {
  return AUTOMATION_SECTIONS.map(({ id, label }) => {
    const groups: string[] = []
    for (const prm of AUTOMATABLE_PARAMS) {
      if (prm.section === id && !groups.includes(prm.group)) groups.push(prm.group)
    }
    return { id, label, groups }
  }).filter((s) => s.groups.length > 0)
}

/* ------------------------------- activity ------------------------------------ */

/**
 * The picker only lists dials that are ACTUALLY IN THE PROJECT — the
 * user's ask: "only show the ones that are active in the project … so
 * nothing is turned on or automated accidentally that isn't actually
 * being used". Two things make a dial active:
 *
 *   1. its feature is switched ON right now (the card's enabled switch,
 *      plus the panel's own "(needs X on)" sub-switches below), or
 *   2. a look parked on the look timeline holds it ON mid-song — a
 *      captured section replays the whole captured slice, so a filter
 *      the base look keeps off still plays inside its hold.
 *
 * The check walks every state the project can play through (the base
 * look + each section's captured look merged over the base, exactly the
 * way applyLookTimeline composes a frame) and a dial joins the list if
 * ANY of those states switches it on. Sections count whether or not the
 * timeline's master switch is on — they are part of the arrangement.
 */

/** One dial's EXTRA activity condition — beyond its card's enabled
 *  switch. Reads the dial's slice of one effective config state (the
 *  panel's own "(needs X on)" hints as predicates). A dial without an
 *  entry here is active whenever its card is on. */
type ParamGate = (slice: Record<string, unknown>) => boolean

const styleIs =
  (...styles: string[]) =>
  (slice: Record<string, unknown>) =>
    styles.includes(slice.style as string)

const beatGate: ParamGate = (s) => s.beatReactive === true
const flipGate: ParamGate = (s) => s.beatFlip === true
const subGate = (flag: string): ParamGate => (s) => s[flag] === true
const hasSubtitle: ParamGate = (s) => typeof s.subtitle === 'string' && s.subtitle.trim().length > 0

const PARAM_GATES: Record<string, ParamGate> = {
  /* Style — the visualizer layer is always in the project, but its
     dressing dials only matter for the style / sub-switch they dress. */
  'visualizer.perspectiveDirection': subGate('perspectiveEnabled'),
  'visualizer.perspectiveTilt': subGate('perspectiveEnabled'),
  'visualizer.keyTolerance': subGate('keyColorEnabled'),
  'visualizer.mirrorOffset': (s) => s.style === 'perspective' || s.style === 'terrain' || s.mirror !== 'none',
  'visualizer.flowSpeed': styleIs('perspective', 'terrain'),
  'visualizer.perspTexture': styleIs('perspective'),
  'visualizer.perspEcho': styleIs('perspective'),
  'visualizer.perspMirrorDrop': styleIs('perspective'),
  'visualizer.terrainFill': styleIs('terrain'),
  /* Roundness — only the styles that answer it (the same rule the Style
     tab's visibility uses: the prism's streaks are vertical gradients whose
     ends fade out and the signal map's field is built from dots, so the
     dial would sit dead in their automation lists). */
  'visualizer.roundness': (s) =>
    !['ribbon', 'terrain', 'sphere', 'dotsphere', 'veintunnel', 'prism', 'signal', 'tube', 'portal'].includes(s.style),
  'visualizer.terrainMirrorDrop': styleIs('terrain'),
  'visualizer.sphereSpin': styleIs('sphere'),
  'visualizer.sphereQuills': styleIs('sphere'),
  'visualizer.seratoWindow': styleIs('serato'),
  'visualizer.seratoHeight': styleIs('serato'),
  'visualizer.veinSpeed': styleIs('veintunnel'),
  'visualizer.veinDensity': styleIs('veintunnel'),
  'visualizer.veinWobble': styleIs('veintunnel'),
  'visualizer.veinTwist': styleIs('veintunnel'),
  'visualizer.veinThickness': styleIs('veintunnel'),
  'visualizer.veinGlow': (s) => s.style === 'veintunnel' && s.glow === true,
  'visualizer.veinCore': styleIs('veintunnel'),
  'visualizer.veinRings': styleIs('veintunnel'),
  'visualizer.veinBackdrop': styleIs('veintunnel'),
  'visualizer.spectrumRows': styleIs('spectrum'),
  'visualizer.spectrumGlow': (s) => s.style === 'spectrum' && s.glow === true,
  'visualizer.spectrumSway': styleIs('spectrum'),
  'visualizer.spectrumSpeed': styleIs('spectrum'),
  'visualizer.spectrumGrain': styleIs('spectrum'),
  'visualizer.prismStreaks': styleIs('prism'),
  'visualizer.prismGlow': (s) => s.style === 'prism' && s.glow === true,
  'visualizer.prismSpeed': styleIs('prism'),
  'visualizer.prismScan': styleIs('prism'),
  'visualizer.prismGrain': styleIs('prism'),
  'visualizer.signalDensity': styleIs('signal'),
  'visualizer.signalGlow': (s) => s.style === 'signal' && s.glow === true,
  'visualizer.signalSpeed': styleIs('signal'),
  'visualizer.signalGrain': styleIs('signal'),
  'visualizer.tubeRays': styleIs('tube'),
  'visualizer.tubeSize': styleIs('tube'),
  'visualizer.tubeThickness': styleIs('tube'),
  'visualizer.tubeGlow': (s) => s.style === 'tube' && s.glow === true,
  'visualizer.tubeSpeed': styleIs('tube'),
  'visualizer.tubeGrain': styleIs('tube'),
  'visualizer.portalRows': styleIs('portal'),
  'visualizer.portalSize': styleIs('portal'),
  'visualizer.portalThickness': styleIs('portal'),
  'visualizer.portalGlow': (s) => s.style === 'portal' && s.glow === true,
  'visualizer.portalSpeed': styleIs('portal'),
  'visualizer.portalGrain': styleIs('portal'),
  'visualizer.imgvizSize': styleIs('imgviz'),
  'visualizer.imgvizDim': styleIs('imgviz'),
  'visualizer.imgvizMotionAmount': styleIs('imgviz'),
  'visualizer.imgvizInnerGain': styleIs('imgviz'),
  'visualizer.imgvizInnerX': styleIs('imgviz'),
  'visualizer.imgvizInnerY': styleIs('imgviz'),
  'visualizer.imgvizGlowStrength': styleIs('imgviz'),
  'visualizer.imgvizBoltDensity': styleIs('imgviz'),
  'visualizer.imgvizBoltLength': styleIs('imgviz'),

  /* Vinyl & cover — each tilt follows its own switch. In 'sync' mode the
     cover's pair IS the shared angle (the panel mirrors it to the disc's
     fields, which the renderer ignores there), so only the cover dials
     automate; in 'visualizer' mode both elements ride the main tilt —
     automate the visualizer's perspective dials instead. */
  'disc.coverPerspectiveDirection': subGate('coverPerspectiveEnabled'),
  'disc.coverPerspectiveTilt': subGate('coverPerspectiveEnabled'),
  'disc.discPerspectiveDirection': (s) => s.discPerspectiveEnabled === true && s.perspectiveMode !== 'sync',
  'disc.discPerspectiveTilt': (s) => s.discPerspectiveEnabled === true && s.perspectiveMode !== 'sync',

  /* Pulse image — the sub-switch dials */
  'pulseImage.spinSpeed': subGate('spin'),
  'pulseImage.bevelDepth': subGate('bevel'),
  'pulseImage.watermarkOpacity': subGate('watermark'),
  'pulseImage.watermarkBlur': subGate('watermark'),
  'pulseImage.glowStrength': subGate('glow'),
  'pulseImage.outlineWidth': subGate('outline'),
  'pulseImage.perspectiveDirection': subGate('perspectiveEnabled'),
  'pulseImage.perspectiveTilt': subGate('perspectiveEnabled'),

  /* Color */
  'adaptiveEqFilter.beatStrength': beatGate,
  'colorGradeFilter.warmth': (s) => s.look === 'sepia',
  'gradientMapFilter.shiftSpeed': (s) => s.shiftMode === 'continuous',
  'gradientMapFilter.beatStep': (s) => s.shiftMode === 'beat',
  'gradientMapFilter.beatSens': (s) => s.shiftMode === 'beat',
  'gradientMapFilter.beatEase': (s) => s.shiftMode === 'beat',
  'gradientMapFilter.randomStepMin': (s) => s.shiftMode === 'random',
  'gradientMapFilter.randomStepMax': (s) => s.shiftMode === 'random',
  'gradientMapFilter.randomStepTime': (s) => s.shiftMode === 'random',
  'halationFilter.beatStrength': beatGate,
  'halationFilter.flipSensitivity': flipGate,
  'halationFilter.flipHold': flipGate,
  'thresholdFilter.beatStrength': beatGate,
  'thresholdFilter.beatMixStrength': subGate('beatMix'),

  /* Filters */
  'screenFilter.beatStrength': beatGate,
  'vhsFilter.beatStrength': beatGate,
  'camcorderFilter.beatStrength': beatGate,
  'filmFilter.beatStrength': beatGate,
  'textureFilter.customSize': (s) => s.type === 'custom',
  'textureFilter.customX': (s) => s.type === 'custom',
  'textureFilter.customY': (s) => s.type === 'custom',
  'textureFilter.customRotate': (s) => s.type === 'custom',
  'textureFilter.customContrast': (s) => s.type === 'custom',
  'textureFilter.customHighlights': (s) => s.type === 'custom',
  'textureFilter.customShadows': (s) => s.type === 'custom',
  'textureFilter.customWarpStrength': (s) => s.type === 'custom' && s.customWarp === true,
  'halftoneFilter.gradientMotion': subGate('gradient'),
  'halftoneFilter.backdropMotion': (s) =>
    (s.printOnly === true || s.imageFill === true || s.gradient === true) && s.backdropGradient === true,
  'halftoneFilter.flipSensitivity': flipGate,
  'halftoneFilter.flipHold': flipGate,
  'halftoneFilter.beatStrength': beatGate,
  'glitchFilter.randomStepMin': subGate('randomize'),
  'glitchFilter.randomStepMax': subGate('randomize'),
  'glitchFilter.randomStepTime': subGate('randomize'),
  'glitchFilter.beatStrength': beatGate,
  'anaglyphFilter.flipSensitivity': flipGate,
  'anaglyphFilter.flipHold': flipGate,
  'anaglyphFilter.popSensitivity': subGate('depthPop'),
  'anaglyphFilter.popHold': subGate('depthPop'),
  'anaglyphFilter.reactivity': beatGate,
  'waveWarpFilter.beatStrength': beatGate,
  'kaleidoscopeFilter.beatStrength': beatGate,
  'fisheyeFilter.lensSize': subGate('circularLens'),
  'fisheyeFilter.lensX': subGate('circularLens'),
  'fisheyeFilter.lensY': subGate('circularLens'),
  'fisheyeFilter.panX': subGate('circularLens'),
  'fisheyeFilter.panY': subGate('circularLens'),
  'fisheyeFilter.beatStrength': beatGate,
  'phosphorFilter.beatStrength': beatGate,
  'contourFilter.beatStrength': beatGate,
  'cubifyFilter.beatStrength': beatGate,
  'pixelateFilter.beatStrength': beatGate,
  'ditherFilter.macEdgeThreshold': (s) => s.mode === 'macpaint' && Number(s.macEdgeMode) > 0,
  'ditherFilter.macEdgeWidth': (s) => s.mode === 'macpaint' && Number(s.macEdgeMode) > 0,
  'ditherFilter.beatStrength': beatGate,
  'vignetteFilter.beatStrength': beatGate,
  'shakeFilter.beatStrength': beatGate,
  'strobeFilter.beatStrength': beatGate,
  'thermalFilter.beatStrength': beatGate,

  /* Lyrics */
  'lyrics.outlineWidth': subGate('outline'),
  'lyrics.glowStrength': subGate('glow'),
  'title.subtitleSize': hasSubtitle,
  'title.spacing': hasSubtitle,
  'title.swivelRange': subGate('swivel'),
  'title.swivelSpeed': subGate('swivel'),
  'title.outlineWidth': subGate('outline'),
  'title.glowStrength': subGate('glow'),
}

/**
 * Every state the project can play through: the base look plus each look
 * section's captured look merged over the base slice-by-slice (the same
 * composition applyLookTimeline renders). The visualizer and layers
 * slices carry no enabled switch — they ARE the project's layers.
 */
function activeConfigStates(config: StudioConfig): Record<string, unknown>[] {
  const base = config as unknown as Record<string, unknown>
  const states: Record<string, unknown>[] = [base]
  const tracks = config.timeline?.tracks
  if (tracks) {
    for (const list of Object.values(tracks)) {
      for (const section of list ?? []) {
        const look = section?.look as Record<string, unknown> | undefined
        if (!look || typeof look !== 'object') continue
        const merged: Record<string, unknown> = { ...base }
        for (const key of Object.keys(look)) {
          const slice = look[key]
          const baseSlice = base[key]
          if (slice && typeof slice === 'object' && !Array.isArray(slice)) {
            merged[key] =
              baseSlice && typeof baseSlice === 'object' && !Array.isArray(baseSlice)
                ? { ...(baseSlice as Record<string, unknown>), ...(slice as Record<string, unknown>) }
                : slice
          } else {
            merged[key] = slice
          }
        }
        states.push(merged)
      }
    }
  }
  return states
}

/**
 * The dial ids (`slice.key`) that are active somewhere in the project —
 * the picker's list. A feature is active in a state when its slice's
 * enabled switch is on (absent switch = the visualizer / layers, always
 * in) and the dial's own gate passes; any state passing is enough.
 */
export function activeAutomatableParamIds(config: StudioConfig): Set<string> {
  const states = activeConfigStates(config)
  const base = states[0]
  const ids = new Set<string>()
  for (const prm of AUTOMATABLE_PARAMS) {
    const gate = PARAM_GATES[automationParamId(prm.slice, prm.key)]
    const noSwitch = prm.slice === 'visualizer' || prm.slice === 'layers'
    for (const state of states) {
      const slice = (state[prm.slice] ?? base[prm.slice]) as Record<string, unknown> | undefined
      if (!slice || typeof slice !== 'object') continue
      if (!noSwitch && slice.enabled === false) continue
      if (gate && !gate(slice)) continue
      ids.add(automationParamId(prm.slice, prm.key))
      break
    }
  }
  return ids
}

/* -------------------------------- evaluation --------------------------------- */

const EPS = 1e-6

/**
 * The lane's value at song time `time` — the pure automation curve.
 * Linear interpolation between the two surrounding keyframes; before the
 * first key and after the last the END value holds (a one-key lane holds
 * that value everywhere). null when the lane carries no keyframes.
 */
export function evaluateLaneValue(lane: Pick<AutomationLane, 'keyframes'>, time: number): number | null {
  const kfs = lane.keyframes
  if (!kfs || kfs.length === 0) return null
  const first = kfs[0]
  if (time <= first.time + EPS) return first.value
  const last = kfs[kfs.length - 1]
  if (time >= last.time - EPS) return last.value
  for (let i = 1; i < kfs.length; i++) {
    const b = kfs[i]
    if (time <= b.time + EPS) {
      const a = kfs[i - 1]
      const span = b.time - a.time
      if (span <= EPS) return b.value
      const t = (time - a.time) / span
      return a.value + (b.value - a.value) * t
    }
  }
  return last.value
}

/* --------------------------------- apply ------------------------------------- */

/**
 * The per-frame automation overlay: every enabled lane writes its
 * evaluated value into its dial (clamped to the registered range). Runs
 * AFTER the look sections in applyLookTimeline, so automations win over
 * the captured/panel values while playing — and with two lanes on the
 * same dial, the later one in the list wins. Pure: the base config is
 * never mutated; untouched slices keep their references. Returns the
 * same object reference when nothing drives at this time.
 */
export function applyAutomations(config: StudioConfig, time: number): StudioConfig {
  const tl = config.timeline
  if (!tl?.enabled) return config
  const lanes = tl.automations
  if (!lanes || lanes.length === 0) return config

  // Collect the dial writes per slice (two lanes may drive two dials of
  // the same slice — one clone per slice carries both).
  let patches: Map<string, Record<string, unknown>> | null = null
  for (const lane of lanes) {
    if (lane.enabled === false) continue
    const raw = evaluateLaneValue(lane, time)
    if (raw == null) continue
    const param = getAutomatableParam(lane.slice, lane.key)
    const value = param ? Math.max(param.min, Math.min(param.max, raw)) : raw
    patches ??= new Map()
    const slicePatch = patches.get(lane.slice)
    if (slicePatch) {
      slicePatch[lane.key] = value
    } else {
      patches.set(lane.slice, { [lane.key]: value })
    }
  }
  if (!patches) return config

  const out: Record<string, unknown> = { ...config }
  let touched = false
  for (const [slice, patch] of patches) {
    const base = out[slice]
    if (!base || typeof base !== 'object') continue
    out[slice] = { ...(base as Record<string, unknown>), ...patch }
    touched = true
  }
  return touched ? (out as unknown as StudioConfig) : config
}

/* -------------------------------- sanitize ----------------------------------- */

const MAX_KEYFRAMES = 400

export function newAutomationLaneId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `auto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/** Sort + collapse keyframes: ascending by time, duplicates within 10ms
 *  collapse onto the later value (a drag can land two keys on the same
 *  spot — the last one written wins, never a NaN or a zero-width span). */
export function sortKeyframes(keyframes: AutomationKeyframe[]): AutomationKeyframe[] {
  const sorted = [...keyframes]
    .filter((k) => Number.isFinite(k.time) && Number.isFinite(k.value))
    .map((k) => ({ time: Math.max(0, k.time), value: k.value }))
    .sort((a, b) => a.time - b.time)
  const out: AutomationKeyframe[] = []
  for (const k of sorted) {
    const prev = out[out.length - 1]
    if (prev && k.time - prev.time < 0.01) {
      prev.value = k.value
      continue
    }
    out.push(k)
  }
  return out.slice(0, MAX_KEYFRAMES)
}

/** Coerce one raw lane from an older save / share link / IndexedDB to
 *  type. Garbage slices/keys or lanes with no usable keyframes are
 *  dropped; unknown slice/key pairs ride through (the apply step only
 *  writes fields that actually exist, and a future save re-opening in an
 *  older build must not lose its lanes). */
export function sanitizeAutomationLane(input: unknown): AutomationLane | null {
  if (typeof input !== 'object' || input === null) return null
  const r = input as Record<string, unknown>
  if (typeof r.slice !== 'string' || typeof r.key !== 'string' || !r.slice || !r.key) return null
  const rawKeys = Array.isArray(r.keyframes) ? r.keyframes : []
  const keyframes: AutomationKeyframe[] = []
  for (const k of rawKeys) {
    if (typeof k !== 'object' || k === null) continue
    const time = Number((k as Record<string, unknown>).time)
    const value = Number((k as Record<string, unknown>).value)
    if (Number.isFinite(time) && Number.isFinite(value)) {
      keyframes.push({ time: Math.max(0, time), value })
    }
  }
  const sorted = sortKeyframes(keyframes)
  if (sorted.length === 0) return null
  return {
    id: typeof r.id === 'string' && r.id ? r.id : newAutomationLaneId(),
    slice: r.slice,
    key: r.key,
    keyframes: sorted,
    enabled: r.enabled !== false,
  }
}

/** Defensive normalize for the whole automations list. */
export function sanitizeAutomations(input: unknown): AutomationLane[] {
  if (!Array.isArray(input)) return []
  const lanes: AutomationLane[] = []
  for (const raw of input) {
    const lane = sanitizeAutomationLane(raw)
    if (lane) lanes.push(lane)
  }
  return lanes
}
