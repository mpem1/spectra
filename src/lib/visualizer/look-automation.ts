/**
 * Look-timeline automation — numeric dials driven over song time by
 * keyframes. Each lane targets ONE numeric field of one config slice
 * (slice + key, e.g. visualizer.perspectiveTilt — the Perspective Depth
 * dial) and sweeps it between its keyframes while the song plays.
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
 * The registry below is the picker's menu: the Style tab's numeric dials
 * (the Perspective Direction / Depth pair first — the reason this feature
 * exists). Content / analysis fields (barCount, smoothing), toggles,
 * colors and enums are deliberately not automatable. Adding more dials
 * later is a data-only change: one entry here and the picker, the editor
 * and the engine all pick it up.
 */

import type { AutomationKeyframe, AutomationLane, StudioConfig } from './types'

/* ------------------------------ the registry --------------------------------- */

export interface AutomatableParam {
  /** The config slice the dial lives in ('visualizer' = the Style tab) */
  slice: string
  /** The numeric field inside the slice */
  key: string
  /** Picker / lane label */
  label: string
  /** Picker group heading */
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
const num2 = (v: number): string => v.toFixed(2)
const num1 = (v: number): string => v.toFixed(1)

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

/**
 * The automatable dials — the Style tab's numeric sliders. Perspective
 * Direction and Depth lead the list (the feature's headline act); the
 * rest follow grouped the way the Style tab arranges them. Every entry
 * carries its dial's exact range/step/format so the automation editor's
 * value slider matches the panel's one-for-one.
 */
export const AUTOMATABLE_PARAMS: readonly AutomatableParam[] = [
  /* Perspective — the depth tilt */
  {
    slice: 'visualizer',
    key: 'perspectiveDirection',
    label: 'Perspective · Direction',
    group: 'Perspective (tilt into depth)',
    hint: 'Which edge dives into depth — a 0..360° compass sweep around the layer',
    min: 0,
    max: 1,
    step: 0.01,
    format: formatTiltDirection,
  },
  {
    slice: 'visualizer',
    key: 'perspectiveTilt',
    label: 'Perspective · Depth',
    group: 'Perspective (tilt into depth)',
    hint: 'How far the layer tips — 0% flat to 100% the full keystone',
    min: 0,
    max: 1,
    step: 0.01,
    format: pct,
  },
  /* Layout */
  {
    slice: 'visualizer',
    key: 'positionX',
    label: 'Layout · Position X',
    group: 'Layout',
    hint: 'Where the layer parks horizontally',
    min: 0,
    max: 100,
    step: 1,
    format: (v) => `${Math.round(v)}%`,
  },
  {
    slice: 'visualizer',
    key: 'positionY',
    label: 'Layout · Position Y',
    group: 'Layout',
    hint: 'Where the layer parks vertically',
    min: 0,
    max: 100,
    step: 1,
    format: (v) => `${Math.round(v)}%`,
  },
  {
    slice: 'visualizer',
    key: 'scale',
    label: 'Layout · Size',
    group: 'Layout',
    hint: 'The layer\'s zoom — pans and grows the whole style',
    min: 0.1,
    max: 2.5,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'keyTolerance',
    label: 'Layout · Key tolerance',
    group: 'Layout',
    hint: 'How far a backdrop pixel may sit from the key color and still carry the layer',
    min: 0,
    max: 100,
    step: 1,
    format: (v) => (v <= 0.5 ? 'Exact match' : `±${Math.round(v)}`),
  },
  /* Shape & motion */
  {
    slice: 'visualizer',
    key: 'transparency',
    label: 'Transparency',
    group: 'Shape & motion',
    hint: 'Fades the whole visualizer layer into the background',
    min: 0,
    max: 1,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'sensitivity',
    label: 'Sensitivity',
    group: 'Shape & motion',
    hint: 'How hard the visualizer punches with the music',
    min: 0.1,
    max: 3,
    step: 0.1,
    format: num1,
  },
  {
    slice: 'visualizer',
    key: 'roundness',
    label: 'Roundness',
    group: 'Shape & motion',
    hint: 'Bars from square to pill',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'gap',
    label: 'Gap',
    group: 'Shape & motion',
    hint: 'The spacing between the bars / points',
    min: 0,
    max: 0.8,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'mirrorOffset',
    label: 'Horizon / mirror offset',
    group: 'Shape & motion',
    hint: 'The road\'s horizon line (perspective / terrain) or the mirror axis',
    min: 0,
    max: 1,
    step: 0.01,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'flowSpeed',
    label: 'Flow speed',
    group: 'Shape & motion',
    hint: 'How fast the 3D road streams past the camera (perspective / terrain)',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  /* Style-specific dressing */
  {
    slice: 'visualizer',
    key: 'perspTexture',
    label: 'LED texture',
    group: 'Style dressing',
    hint: 'The perspective road\'s ribbed LED pills',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'perspEcho',
    label: 'Echo trails',
    group: 'Style dressing',
    hint: 'The perspective road\'s ghost history past each bar',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'perspMirrorDrop',
    label: 'Road mirror offset',
    group: 'Style dressing',
    hint: 'Slides the perspective road\'s wet-street water line lower',
    min: 0,
    max: 1,
    step: 0.01,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'terrainFill',
    label: 'Terrain fill',
    group: 'Style dressing',
    hint: 'Wireframe glow to solid-earth hills',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'terrainMirrorDrop',
    label: 'Terrain water line',
    group: 'Style dressing',
    hint: 'Sinks / raises the terrain lake (−100% high water … +100% sliver)',
    min: -1,
    max: 1,
    step: 0.01,
    format: (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`,
  },
  {
    slice: 'visualizer',
    key: 'sphereSpin',
    label: 'Sphere spin',
    group: 'Style dressing',
    hint: 'How fast the 3D planet turns',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'sphereQuills',
    label: 'Sphere quills',
    group: 'Style dressing',
    hint: 'The audio spikes growing out of every dot',
    min: 0,
    max: 1,
    step: 0.05,
    format: num2,
  },
  {
    slice: 'visualizer',
    key: 'seratoWindow',
    label: 'Serato zoom',
    group: 'Style dressing',
    hint: 'How many seconds the deck-wave window shows',
    min: 4,
    max: 30,
    step: 1,
    format: (v) => `${Math.round(v)}s window`,
  },
  {
    slice: 'visualizer',
    key: 'seratoHeight',
    label: 'Serato strip height',
    group: 'Style dressing',
    hint: 'The deck wave\'s share of the canvas',
    min: 0.3,
    max: 1,
    step: 0.02,
    format: pct,
  },
  /* Image visualizer */
  {
    slice: 'visualizer',
    key: 'imgvizSize',
    label: 'Artwork size',
    group: 'Image visualizer',
    hint: 'Your PNG\'s share of the canvas',
    min: 15,
    max: 100,
    step: 1,
    format: (v) => `${Math.round(v)}%`,
  },
  {
    slice: 'visualizer',
    key: 'imgvizDim',
    label: 'Artwork dim',
    group: 'Image visualizer',
    hint: 'How much the artwork darkens under the music',
    min: 0,
    max: 1,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'imgvizMotionAmount',
    label: 'Motion amount',
    group: 'Image visualizer',
    hint: 'How far the artwork swells and drifts with the beat',
    min: 0,
    max: 1,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'imgvizInnerGain',
    label: 'Inner gain',
    group: 'Image visualizer',
    hint: 'The inner visualizer\'s punch',
    min: 0.2,
    max: 2,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'imgvizInnerX',
    label: 'Inner X',
    group: 'Image visualizer',
    hint: 'Where the inner visualizer parks horizontally inside the PNG',
    min: 0,
    max: 100,
    step: 1,
    format: (v) => `${Math.round(v)}%`,
  },
  {
    slice: 'visualizer',
    key: 'imgvizInnerY',
    label: 'Inner Y',
    group: 'Image visualizer',
    hint: 'Where the inner visualizer parks vertically inside the PNG',
    min: 0,
    max: 100,
    step: 1,
    format: (v) => `${Math.round(v)}%`,
  },
  {
    slice: 'visualizer',
    key: 'imgvizGlowStrength',
    label: 'Glow strength',
    group: 'Image visualizer',
    hint: 'The contour glow\'s intensity',
    min: 0,
    max: 1,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'imgvizBoltDensity',
    label: 'Bolt density',
    group: 'Image visualizer',
    hint: 'How many lightning branches crawl the edge',
    min: 0,
    max: 1,
    step: 0.05,
    format: pct,
  },
  {
    slice: 'visualizer',
    key: 'imgvizBoltLength',
    label: 'Bolt reach',
    group: 'Image visualizer',
    hint: 'How far the lightning reaches',
    min: 0.3,
    max: 2,
    step: 0.05,
    format: pct,
  },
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

/** The picker's group order (groups render in this order, entries in
 *  registry order inside each). */
export function automatableGroups(): string[] {
  const groups: string[] = []
  for (const p of AUTOMATABLE_PARAMS) {
    if (!groups.includes(p.group)) groups.push(p.group)
  }
  return groups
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
