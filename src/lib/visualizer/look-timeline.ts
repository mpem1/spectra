/**
 * Look timeline — cues that switch sections of the studio look by song
 * time, so one video changes its effects throughout the timeline.
 *
 * The engine contract is DETERMINISM: the active cue is a pure function of
 * song time, so the live preview and the offline exports switch looks on
 * the exact same frames. No clock, no randomness.
 *
 * The overlay runs INSIDE renderFrame (both the preview loop and every
 * export pipeline flow through it), and works like a translucent sheet
 * over the panels' base look:
 *
 *   · before the first cue (and with the timeline off / empty) the base
 *     look plays untouched — the function returns the SAME config object,
 *     so the no-timeline path costs nothing;
 *   · from a cue's start time on, every section the cue OWNS overrides
 *     the base: the visualizer style dials, the color tools, the filter
 *     chain (with the Layers switches) or the lyrics/title look — four
 *     independent groups, mixed freely per cue;
 *   · content is never overridden: lyric lines/text, the title's own text
 *     and schedule, the analyser's bar count/smoothing and uploaded
 *     artwork always come from the base config, so a cue is a LOOK, not a
 *     content or analysis change (dialing barCount in the panels keeps
 *     steering the engine mid-cue, and your uploaded artwork stays put).
 */

import type { CueSections, LookCue, LookTimelineConfig, StudioConfig } from './types'

/* ------------------------------ section groups ------------------------------- */

/**
 * The config keys each section group owns, in capture order. The Filters
 * group carries the whole filter chain INCLUDING the Layers switches (the
 * Layers card lives on the Filters tab). The Lyrics group owns the lyrics
 * + title styling; the content fields are pinned at apply time.
 */
export const TIMELINE_SECTION_KEYS = {
  style: ['visualizer'],
  color: [
    'neonSplitFilter',
    'colorGradeFilter',
    'gradientMapFilter',
    'exposureFilter',
    'halationFilter',
  ],
  filters: [
    'screenFilter',
    'vhsFilter',
    'camcorderFilter',
    'filmFilter',
    'halftoneFilter',
    'glitchFilter',
    'anaglyphFilter',
    'ditherFilter',
    'pixelateFilter',
    'phosphorFilter',
    'contourFilter',
    'cubifyFilter',
    'kaleidoscopeFilter',
    'waveWarpFilter',
    'vignetteFilter',
    'shakeFilter',
    'strobeFilter',
    'thermalFilter',
    'layers',
  ],
  lyrics: ['lyrics', 'title'],
} as const satisfies Record<keyof CueSections, readonly (keyof StudioConfig)[]>

export type TimelineSection = keyof CueSections

export const TIMELINE_SECTION_ORDER: TimelineSection[] = ['style', 'color', 'filters', 'lyrics']

export const TIMELINE_SECTION_LABELS: Record<TimelineSection, string> = {
  style: 'Style',
  color: 'Color',
  filters: 'Filters',
  lyrics: 'Lyrics',
}

/* --------------------------------- capture ----------------------------------- */

/** Content/analysis/media fields stripped from a captured slice — a cue is
 *  a LOOK, so these always stay with the base config (double safety with
 *  the apply-time pinning below). Media fields are also data-URL blobs a
 *  hundred cues would duplicate into the project/share payload. */
function stripSliceFields(key: keyof StudioConfig, slice: Record<string, unknown>): void {
  if (key === 'visualizer') {
    delete slice.barCount
    delete slice.smoothing
    delete slice.imgvizSrc
    delete slice.dotSphereFaceSrc
  } else if (key === 'lyrics') {
    delete slice.lines
  } else if (key === 'title') {
    delete slice.text
    delete slice.subtitle
    delete slice.startTime
    delete slice.duration
    delete slice.fullDuration
  } else if (key === 'textureFilter') {
    delete slice.customSrc
  }
}

/** Deep-clone one owned slice and strip its content/analysis/media fields. */
function captureSlice(config: StudioConfig, key: keyof StudioConfig): Record<string, unknown> {
  const slice = structuredClone(config[key]) as unknown as Record<string, unknown>
  stripSliceFields(key, slice)
  return slice
}

/** Capture the current look into a cue: every owned section's slices are
 *  cloned out of the live config (content stripped). */
export function captureLookCue(
  config: StudioConfig,
  sections: CueSections,
  name: string,
  time: number,
): LookCue {
  const look: Record<string, unknown> = {}
  for (const section of TIMELINE_SECTION_ORDER) {
    if (!sections[section]) continue
    for (const key of TIMELINE_SECTION_KEYS[section]) {
      look[key] = captureSlice(config, key)
    }
  }
  return {
    id: newCueId(),
    time: Math.max(0, time),
    name,
    sections: { ...sections },
    look: look as Partial<StudioConfig>,
  }
}

/** Re-capture the owned sections of an existing cue from the current look. */
export function refreshLookCue(config: StudioConfig, cue: LookCue): LookCue {
  const look: Record<string, unknown> = { ...cue.look }
  for (const section of TIMELINE_SECTION_ORDER) {
    if (!cue.sections[section]) continue
    for (const key of TIMELINE_SECTION_KEYS[section]) {
      look[key] = captureSlice(config, key)
    }
  }
  return { ...cue, look: look as Partial<StudioConfig> }
}

/** Capture just ONE section group's slices from the current look — used
 *  when a cue gains a section after the fact (the chip toggles on and the
 *  missing slices are cloned in from whatever the panels show right now). */
export function captureSectionSlices(
  config: StudioConfig,
  section: TimelineSection,
): Partial<StudioConfig> {
  const look: Record<string, unknown> = {}
  for (const key of TIMELINE_SECTION_KEYS[section]) {
    look[key] = captureSlice(config, key)
  }
  return look as Partial<StudioConfig>
}

export function newCueId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `cue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/* ------------------------------ duplicate siting ----------------------------- */

/**
 * The landing time for a duplicated cue: `desired` itself when it is free,
 * otherwise the first free moment walking forward in half-second snap
 * slots before the song ends. Cues that share an EXACT time tie-break by
 * array order — the later entry silently wins and the earlier one goes
 * inert — so duplicates dodge whenever another cue sits within 0.4s of the
 * target spot (the copy itself is excluded via `ignoreId`, which lets an
 * Alt-drag start from its original's exact time and an unmoved drop walk
 * to the first slot just after it).
 */
export function freeCueTime(
  cues: LookCue[],
  desired: number,
  duration: number,
  ignoreId?: string,
): number {
  const max = Math.max(0, duration - 0.1)
  let t = Math.min(max, Math.max(0, desired))
  for (let i = 0; i < 600 && t < max; i++) {
    if (!cues.some((c) => c.id !== ignoreId && Math.abs(c.time - t) < 0.4)) return t
    t = Math.min(max, t + 0.5)
  }
  return t
}

/* ---------------------------------- apply ------------------------------------ */

/**
 * The per-frame overlay: the active cue (the LAST cue whose time has
 * passed) overrides its owned sections over the base look. Pure and
 * allocation-free when nothing is active (returns the same reference).
 */
export function applyLookTimeline(config: StudioConfig, time: number): StudioConfig {
  const tl = config.timeline
  if (!tl?.enabled || tl.cues.length === 0) return config

  // The active cue is the last one at or before the playhead (cues are
  // kept sorted; the scan tolerates unsorted input anyway).
  let active: LookCue | null = null
  for (const cue of tl.cues) {
    if (cue.time <= time + 1e-6) active = cue
  }
  if (!active) return config

  const out: StudioConfig = { ...config }
  for (const section of TIMELINE_SECTION_ORDER) {
    if (!active.sections[section]) continue
    for (const key of TIMELINE_SECTION_KEYS[section]) {
      const slice = (active.look as Record<string, unknown> | undefined)?.[key]
      if (slice && typeof slice === 'object') {
        ;(out as Record<string, unknown>)[key] = {
          ...(config as Record<string, unknown>)[key],
          ...slice,
        }
      }
    }
  }

  // Pin the content/analysis/media fields back onto the base config — the
  // slices carry look state only (and older/hand-made cues may carry
  // anything), so the base always wins here.
  if (out.visualizer !== config.visualizer) {
    out.visualizer = {
      ...out.visualizer,
      barCount: config.visualizer.barCount,
      smoothing: config.visualizer.smoothing,
      imgvizSrc: config.visualizer.imgvizSrc,
      dotSphereFaceSrc: config.visualizer.dotSphereFaceSrc,
    }
  }
  if (out.lyrics !== config.lyrics) {
    out.lyrics = { ...out.lyrics, lines: config.lyrics.lines }
  }
  if (out.title !== config.title) {
    out.title = {
      ...out.title,
      text: config.title.text,
      subtitle: config.title.subtitle,
      startTime: config.title.startTime,
      duration: config.title.duration,
      fullDuration: config.title.fullDuration,
    }
  }
  if (out.textureFilter !== config.textureFilter) {
    out.textureFilter = { ...out.textureFilter, customSrc: config.textureFilter.customSrc }
  }

  return out
}

/* --------------------------------- sanitize ---------------------------------- */

/** True when a cue's look actually carries a usable slice set. */
function looksLikeCue(value: unknown): value is LookCue {
  if (typeof value !== 'object' || value === null) return false
  const c = value as Record<string, unknown>
  return typeof c.id === 'string' && typeof c.time === 'number' && typeof c.look === 'object'
}

/**
 * Defensive normalize for configs arriving from older saves / share links /
 * IndexedDB: every cue field coerced to type, unknown sections defaulted,
 * sorted ascending by time. Returns the factory timeline for garbage input.
 */
export function sanitizeTimeline(input: unknown): LookTimelineConfig {
  const fallback: LookTimelineConfig = { enabled: false, cues: [] }
  if (typeof input !== 'object' || input === null) return fallback
  const raw = input as Record<string, unknown>
  if (!Array.isArray(raw.cues)) return { enabled: raw.enabled === true, cues: [] }
  const cues: LookCue[] = []
  for (const item of raw.cues) {
    if (!looksLikeCue(item)) continue
    const s = (item.sections ?? {}) as Record<string, unknown>
    const time = Number.isFinite(item.time) ? Math.max(0, item.time as number) : 0
    cues.push({
      id: item.id,
      time,
      name: typeof item.name === 'string' ? item.name : 'Cue',
      sections: {
        style: s.style === true,
        color: s.color === true,
        filters: s.filters === true,
        lyrics: s.lyrics === true,
      },
      look: (typeof item.look === 'object' && item.look !== null ? item.look : {}) as Partial<StudioConfig>,
    })
  }
  cues.sort((a, b) => a.time - b.time)
  return { enabled: raw.enabled === true, cues }
}
