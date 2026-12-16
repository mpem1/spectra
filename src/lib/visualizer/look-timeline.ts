/**
 * Look timeline — four independent element tracks (Style / Color /
 * Filters / Title card) whose sections switch the studio look by song time,
 * so one video changes its effects throughout the timeline and any ONE
 * element can transition alone while the others keep playing.
 *
 * The engine contract is DETERMINISM: the active section per track is a
 * pure function of song time, so the live preview and the offline exports
 * switch looks on the exact same frames. No clock, no randomness.
 *
 * The overlay runs INSIDE renderFrame (both the preview loop and every
 * export pipeline flow through it), and works like translucent sheets
 * over the panels' base look — one sheet per track:
 *
 *   · before a track's first section (and with the timeline off / all
 *     tracks empty) that element's base look plays untouched;
 *   · from a section's start time on, that section overrides its track's
 *     slices over the base: the visualizer style dials, the color tools,
 *     the filter chain (with the Layers switches) or the lyrics/title
 *     look. Each track resolves INDEPENDENTLY — the last section at or
 *     before the playhead on a track drives that element and nothing
 *     else, so a color change never disturbs the style and vice versa;
 *   · ANY section may end early (`end` set): past that moment the base
 *     look takes the element back until the NEXT section on the track
 *     starts (or the song finishes) — so holds can carry gaps (a filter
 *     on 0:10–0:20, base 0:20–0:30, another filter 0:30–0:40) and a
 *     section never has to ride to the very end of the song;
 *   · AUTOMATION LANES ride on top of all of it: numeric dials driven by
 *     keyframes over song time (the Perspective Direction / Depth sweep,
 *     and the rest of the Style tab's sliders — see look-automation.ts).
 *     They apply AFTER the sections, so an automated dial keeps sweeping
 *     even inside a section's hold, while everything else honors the
 *     captured look. They ride the same master switch: timeline off =
 *     the base look plays untouched, automations included;
 *   · content is never overridden: lyric lines/text, the title's own text
 *     and schedule, the analyser's bar count/smoothing and uploaded
 *     artwork always come from the base config, so a section is a LOOK,
 *     not a content or analysis change (dialing barCount in the panels
 *     keeps steering the engine mid-song, and your uploaded artwork stays
 *     put).
 */

import type { LookSection, LookTimelineConfig, StudioConfig, TimelineSection } from './types'
import { applyAutomations, sanitizeAutomations } from './look-automation'

/* ------------------------------ section groups ------------------------------- */

/**
 * The config keys each track owns, in capture order. The Filters track
 * carries the whole filter chain INCLUDING the Texture card and the
 * Layers switches (both cards live on the Filters tab; texture's custom
 * image is stripped at capture). The Title card track owns the lyrics +
 * title styling; the content fields are pinned at apply time.
 */
export const TIMELINE_SECTION_KEYS: Record<TimelineSection, readonly (keyof StudioConfig)[]> = {
  style: ['visualizer'],
  color: [
    'adaptiveEqFilter',
    'retinexFilter',
    'neonSplitFilter',
    'colorGradeFilter',
    'gradientMapFilter',
    'exposureFilter',
    'halationFilter',
    'thresholdFilter',
    'posterizeFilter',
    'sketchFilter',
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
    'fisheyeFilter',
    'waveWarpFilter',
    'textureFilter',
    'vignetteFilter',
    'shakeFilter',
    'strobeFilter',
    'thermalFilter',
    'layers',
  ],
  lyrics: ['lyrics', 'title'],
}

export const TIMELINE_SECTION_ORDER: TimelineSection[] = ['style', 'color', 'filters', 'lyrics']

/**
 * Display names for the four lanes. The 'lyrics' key keeps its config
 * key for saved projects, but the timeline calls the track "Title card" —
 * the lyric LINES themselves have their own timestamped editor on the
 * Lyrics tab, while this track switches the look that wraps them (the
 * lyric styling and the title card).
 */
export const TIMELINE_SECTION_LABELS: Record<TimelineSection, string> = {
  style: 'Style',
  color: 'Color',
  filters: 'Filters',
  lyrics: 'Title card',
}

/** Fresh, empty track record — the factory timeline shape. */
export function emptyTracks(): Record<TimelineSection, LookSection[]> {
  return { style: [], color: [], filters: [], lyrics: [] }
}

/* --------------------------------- capture ----------------------------------- */

/** Content/analysis/media fields stripped from a captured slice — a
 *  section is a LOOK, so these always stay with the base config (double
 *  safety with the apply-time pinning below). Media fields are also
 *  data-URL blobs a hundred sections would duplicate into the
 *  project/share payload. */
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

/** Capture just ONE track's slices from the current look. */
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

/** Capture the current look for ONE element: clones that track's slices
 *  out of the live config (content stripped) into a new track section.
 *  A fresh capture holds until the next section on its track (or the
 *  song's end, `end: null`) — trim its right edge or use the editor's
 *  Ends-at row to hand back to base early (a gap opens before whatever
 *  comes next on the lane). */
export function captureLookSection(
  config: StudioConfig,
  section: TimelineSection,
  name: string,
  time: number,
): LookSection {
  return {
    id: newSectionId(),
    time: Math.max(0, time),
    end: null,
    name,
    look: captureSectionSlices(config, section),
  }
}

/** Re-capture an existing section from the current look (its own track). */
export function refreshLookSection(
  config: StudioConfig,
  track: TimelineSection,
  section: LookSection,
): LookSection {
  return { ...section, look: captureSectionSlices(config, track) }
}

export function newSectionId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `cue_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/* ------------------------------ duplicate siting ----------------------------- */

/**
 * The landing time for a duplicated section within its track: `desired`
 * itself when it is free, otherwise the first free moment walking forward
 * in half-second snap slots before the song ends. Sections that share an
 * EXACT time tie-break by array order — the later entry silently wins and
 * the earlier one goes inert — so duplicates dodge whenever another
 * section on the SAME track sits within 0.4s of the target spot (the copy
 * itself is excluded via `ignoreId`, which lets an Alt-drag start from
 * its original's exact time and an unmoved drop walk to the first slot
 * just after it).
 */
export function freeSectionTime(
  sections: LookSection[],
  desired: number,
  duration: number,
  ignoreId?: string,
): number {
  const max = Math.max(0, duration - 0.1)
  let t = Math.min(max, Math.max(0, desired))
  for (let i = 0; i < 600 && t < max; i++) {
    if (!sections.some((c) => c.id !== ignoreId && Math.abs(c.time - t) < 0.4)) return t
    t = Math.min(max, t + 0.5)
  }
  return t
}

/* ---------------------------------- apply ------------------------------------ */

/**
 * The per-frame overlay: EACH track independently resolves its active
 * section (the LAST section on that track whose time has passed — tracks
 * are kept sorted; the scan tolerates unsorted input anyway) and overlays
 * that section's slices over the base look. A track's last section with
 * an explicit `end` hands the element back to the base look past that
 * moment. Pure and allocation-free when nothing is active (returns the
 * same reference).
 */
export function applyLookTimeline(config: StudioConfig, time: number): StudioConfig {
  const tl = config.timeline
  if (!tl?.enabled || !tl.tracks) return config
  // Automation lanes drive their dials even when NO section is active
  // (all tracks empty / past every hold) — the lanes sweep over the base
  // look exactly the same as over a captured one, so the check rides up
  // front and the early-out below still lets them through.
  const lanes = tl.automations
  const hasLanes = !!lanes && lanes.length > 0

  let out: StudioConfig | null = null
  for (const section of TIMELINE_SECTION_ORDER) {
    const list = tl.tracks[section]
    if (!list || list.length === 0) continue
    let active: LookSection | null = null
    for (let i = 0; i < list.length; i++) {
      const sec = list[i]
      if (sec.time <= time + 1e-6) {
        active = sec
      } else break
    }
    if (!active) continue
    // ANY section may end early: past its `end` the base look takes this
    // element back until the next section on the track starts (or the
    // song finishes) — the gap plays base. Overlapping data degrades
    // gracefully: the successor (a later start) simply wins mid-hold.
    if (active.end != null && time > active.end + 1e-6) continue
    for (const key of TIMELINE_SECTION_KEYS[section]) {
      const slice = (active.look as Record<string, unknown> | undefined)?.[key]
      if (slice && typeof slice === 'object') {
        out ??= { ...config }
        ;(out as Record<string, unknown>)[key] = {
          ...(config as Record<string, unknown>)[key],
          ...slice,
        }
      }
    }
  }
  if (!out) return hasLanes ? applyAutomations(config, time) : config

  // Pin the content/analysis/media fields back onto the base config — the
  // slices carry look state only (and older/hand-made sections may carry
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

  // Automation lanes ride LAST: each enabled lane writes its evaluated
  // dial value over whatever the base look and the sections pinned — so
  // an automated Perspective Direction / Depth (or any Style-tab slider)
  // keeps sweeping even inside a section's hold. Pure — untouched slices
  // keep their references, and the no-lane path hands the config back
  // with the sections' overrides only.
  return applyAutomations(out, time)
}

/* --------------------------------- sanitize ---------------------------------- */

/** True when a value looks like a usable track section. */
function looksLikeSection(value: unknown): value is LookSection {
  if (typeof value !== 'object' || value === null) return false
  const c = value as Record<string, unknown>
  return typeof c.id === 'string' && typeof c.time === 'number' && typeof c.look === 'object'
}

/** True when a legacy cue's look actually carries a usable slice set. */
function looksLikeCue(value: unknown): value is {
  id: string
  time: number
  name: string
  sections: Record<string, unknown>
  look: Record<string, unknown>
} {
  if (typeof value !== 'object' || value === null) return false
  const c = value as Record<string, unknown>
  return typeof c.id === 'string' && typeof c.time === 'number' && typeof c.look === 'object'
}

/** Coerce one raw section entry to type. A garbage / missing `end`
 *  collapses to null (hold to the next section / the song's end); a
 *  numeric one is clamped to at least 0.1s of hold past the section's
 *  own start. */
function toSection(item: Record<string, unknown>): LookSection {
  const time = Number.isFinite(item.time) ? Math.max(0, item.time as number) : 0
  const rawEnd = item.end
  return {
    id: item.id as string,
    time,
    end:
      typeof rawEnd === 'number' && Number.isFinite(rawEnd)
        ? Math.max(time + 0.1, rawEnd)
        : null,
    name: typeof item.name === 'string' ? item.name : 'Section',
    look: (typeof item.look === 'object' && item.look !== null
      ? item.look
      : {}) as Partial<StudioConfig>,
  }
}

/**
 * Defensive normalize for configs arriving from older saves / share links /
 * IndexedDB: every section field coerced to type, unknown tracks
 * defaulted, each track sorted ascending by time. LEGACY SHAPE MIGRATION:
 * the old model stored one flat cue list where every cue owned any subset
 * of the four groups — those cues expand into one per-track section per
 * owned group (same id roots, same times, slices split per group), so old
 * projects keep switching exactly the elements they used to.
 *
 * DEFAULT-ON MIGRATION: the timeline switch defaults to ON — an empty
 * timeline is a render no-op (the base look plays untouched), so nothing
 * changes until a section or an automation lane lands on it. Only an
 * explicit `false` keeps it off, and even one that arrives with ZERO
 * content (the old factory state, saved by projects that never touched
 * the timeline) graduates to the new default — visually identical, and it
 * spares those projects the pre-arming step before using automation. A
 * `false` that arrives WITH content stays off: that off paused live
 * sections/lanes on purpose.
 */
export function sanitizeTimeline(input: unknown): LookTimelineConfig {
  const raw = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : null
  const enabled = raw?.enabled !== false
  const linkTracks = raw?.linkTracks === true
  if (!raw) {
    return { enabled: true, linkTracks: false, tracks: emptyTracks(), automations: [] }
  }

  /** Empty-timeline graduation: an off timeline holding nothing plays the
   *  exact same frames as an on one — flip those to the default-on so old
   *  never-used projects inherit it. */
  const graduateEmptyOff = (out: LookTimelineConfig): LookTimelineConfig => {
    if (out.enabled) return out
    const empty =
      (out.automations?.length ?? 0) === 0 &&
      TIMELINE_SECTION_ORDER.every((s) => (out.tracks[s]?.length ?? 0) === 0)
    return empty ? { ...out, enabled: true } : out
  }

  // Automation lanes ride with whichever shape arrives (old saves predate
  // them — the field just reads as absent and lands as an empty list).
  const automations = sanitizeAutomations(raw.automations)

  // Current shape: four track arrays.
  if (raw.tracks && typeof raw.tracks === 'object') {
    const tracks = emptyTracks()
    const rawTracks = raw.tracks as Record<string, unknown>
    for (const section of TIMELINE_SECTION_ORDER) {
      const list = rawTracks[section]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (looksLikeSection(item)) tracks[section].push(toSection(item))
      }
      tracks[section].sort((a, b) => a.time - b.time)
    }
    return graduateEmptyOff({ enabled, linkTracks, tracks, automations })
  }

  // Legacy shape: one flat cue list with per-group ownership flags —
  // expand into per-track sections.
  if (Array.isArray(raw.cues)) {
    const tracks = emptyTracks()
    for (const item of raw.cues) {
      if (!looksLikeCue(item)) continue
      const owned = item.sections ?? {}
      const time = Number.isFinite(item.time) ? Math.max(0, item.time as number) : 0
      const name = typeof item.name === 'string' ? item.name : 'Cue'
      for (const section of TIMELINE_SECTION_ORDER) {
        if (owned[section] !== true) continue
        const look: Record<string, unknown> = {}
        for (const key of TIMELINE_SECTION_KEYS[section]) {
          const slice = item.look[key]
          if (slice && typeof slice === 'object') look[key] = slice
        }
        tracks[section].push({
          id: newSectionId(),
          time,
          end: null,
          name,
          look: look as Partial<StudioConfig>,
        })
      }
    }
    for (const section of TIMELINE_SECTION_ORDER) tracks[section].sort((a, b) => a.time - b.time)
    return graduateEmptyOff({ enabled, linkTracks, tracks, automations })
  }

  return graduateEmptyOff({ enabled, linkTracks: false, tracks: emptyTracks(), automations })
}
