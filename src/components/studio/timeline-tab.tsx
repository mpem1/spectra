'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CalendarClock,
  Copy,
  Crosshair,
  ImagePlus,
  Images,
  Link2,
  Link2Off,
  Maximize2,
  Pause,
  PencilLine,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scan,
  Trash2,
  Waypoints,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { toast } from 'sonner'
import type {
  AutomationKeyframe,
  AutomationLane,
  BackgroundImageChange,
  BackgroundImageTransition,
  LookSection,
  TimelineSection,
} from '@/lib/visualizer/types'
import {
  applyLookTimeline,
  captureLookSection,
  freeSectionTime,
  newSectionId,
  refreshLookSection,
  TIMELINE_SECTION_LABELS,
  TIMELINE_SECTION_ORDER,
} from '@/lib/visualizer/look-timeline'
import {
  AUTOMATABLE_PARAMS,
  activeAutomatableParamIds,
  automatableSections,
  automationParamId,
  evaluateLaneValue,
  getAutomatableParam,
  newAutomationLaneId,
  sortKeyframes,
  type AutomationSectionId,
  type AutomatableParam,
} from '@/lib/visualizer/look-automation'
import { useStudioStore } from '@/store/studio'
import { getPreviewControls } from '@/components/studio/engine-registry'
import { BgCueFraming } from '@/components/studio/bg-cue-framing'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { MicroLabel, formatTime, sectionShell, ImageDropzone, SliderRow } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

/**
 * Bring one of the expanded dialog's below-the-fold editors into view.
 * The selected-section editor and the background cue editor render beneath
 * the strip, and the dialog's fixed height pushes them off-screen whenever
 * the window runs short — so the strip's Editing badge (and a block's
 * Enter key) scroll their editor to the top of the dialog instead of the
 * tap landing on nothing. No-ops while the editor is already fully
 * visible, so quick selections never fight the scroll.
 */
function revealEditor(kind: 'bg' | 'section'): void {
  const el = document.querySelector(`[data-editor-surface="${kind}-expanded"]`)
  if (!el) return
  const host = el.closest('[data-slot="dialog-content"]')
  const hr = host?.getBoundingClientRect()
  const r = el.getBoundingClientRect()
  if (hr && r.top >= hr.top + 8 && r.bottom <= hr.bottom - 8) return
  el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** Demo fallback while no track is loaded — matches the preview's clock. */
const FALLBACK_DURATION = 60

/** Grid the drag-snapping lands on (seconds). */
const SNAP_STEP = 0.5

/** The section dot colors (one per element track). */
const SECTION_DOT: Record<TimelineSection, string> = {
  style: 'bg-emerald-400',
  color: 'bg-pink-400',
  filters: 'bg-cyan-400',
  lyrics: 'bg-amber-400',
}

/** The same colors as raw hex — the trim-handle bars are inline styles. */
const SECTION_HEX: Record<TimelineSection, string> = {
  style: '#34d399',
  color: '#f472b6',
  filters: '#22d3ee',
  lyrics: '#fbbf24',
}

/** Lane block palettes — Tailwind can't build class names dynamically. */
const SECTION_BLOCK: Record<TimelineSection, { base: string; selected: string; liveRing: string }> = {
  style: {
    base: 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100/90 hover:border-emerald-300/70',
    selected: 'border-emerald-300 bg-emerald-400/25 text-emerald-50 shadow-[0_0_0_2px_rgba(52,211,153,0.4)]',
    liveRing: 'ring-2 ring-emerald-300/70',
  },
  color: {
    base: 'border-pink-400/40 bg-pink-500/10 text-pink-100/90 hover:border-pink-300/70',
    selected: 'border-pink-300 bg-pink-400/25 text-pink-50 shadow-[0_0_0_2px_rgba(244,114,182,0.4)]',
    liveRing: 'ring-2 ring-pink-300/70',
  },
  filters: {
    base: 'border-cyan-400/40 bg-cyan-500/10 text-cyan-100/90 hover:border-cyan-300/70',
    selected: 'border-cyan-300 bg-cyan-400/25 text-cyan-50 shadow-[0_0_0_2px_rgba(34,211,238,0.4)]',
    liveRing: 'ring-2 ring-cyan-300/70',
  },
  lyrics: {
    base: 'border-amber-400/40 bg-amber-500/10 text-amber-100/90 hover:border-amber-300/70',
    selected: 'border-amber-300 bg-amber-400/25 text-amber-50 shadow-[0_0_0_2px_rgba(251,191,36,0.4)]',
    liveRing: 'ring-2 ring-amber-300/70',
  },
}

/** Lane geometry (px): ruler strip then five lanes of blocks (the four
 *  element tracks + the Background lane). */
const LANE_COUNT = 5
const LANE_GEOMETRY = {
  compact: { ruler: 14, laneH: 22, gap: 2 },
  expanded: { ruler: 20, laneH: 48, gap: 4 },
} as const

function laneTop(variant: 'compact' | 'expanded', index: number): number {
  const g = LANE_GEOMETRY[variant]
  return g.ruler + index * (g.laneH + g.gap)
}

/** Ruler step that keeps tick labels ~76px apart at any zoom level. */
function pickTickStep(pxPerSec: number): number {
  for (const step of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) {
    if (step * pxPerSec >= 76) return step
  }
  return 600
}

/** Formats seconds as m:ss.d — tenths matter when placing sections. */
function formatTimeFine(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0'
  const s = Math.floor(seconds)
  const d = Math.floor((seconds - s) * 10)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${d}`
}

/** The Background lane's own identity — rose, matching the Background
 *  section's accent everywhere else in the editor. */
const BG_DOT = 'bg-rose-400'
const BG_HEX = '#fb7185'
const BG_BLOCK = {
  base: 'border-rose-400/40 bg-rose-500/10 text-rose-100/90 hover:border-rose-300/70',
  selected: 'border-rose-300 bg-rose-400/25 text-rose-50 shadow-[0_0_0_2px_rgba(251,113,133,0.4)]',
  liveRing: 'ring-2 ring-rose-300/70',
}

/** The transitions a Background cue can ride in on — the same set the
 *  renderer implements (one easing, song-time pure). */
const BG_TRANSITIONS: { id: BackgroundImageTransition; label: string; hint: string }[] = [
  { id: 'fade', label: 'Fade', hint: 'crossfade' },
  { id: 'slide-left', label: 'Slide left', hint: 'pushes out left' },
  { id: 'slide-right', label: 'Slide right', hint: 'pushes out right' },
  { id: 'slide-up', label: 'Slide up', hint: 'pushes out upward' },
  { id: 'slide-down', label: 'Slide down', hint: 'pushes out downward' },
  { id: 'zoom', label: 'Zoom in', hint: 'settles from a push' },
  { id: 'blur', label: 'Focus', hint: 'pulls into focus' },
]

/** Read a File into a data URL (for the canvas + project persistence). */
function fileToDataUrl(file: File, kind = 'image'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(`Could not read the ${kind} file`))
    reader.readAsDataURL(file)
  })
}

function clampTime(t: number, duration: number): number {
  return Math.max(0, Math.min(duration - 0.01, t))
}

/** The section holding `t` on one lane — the engine's exact rule (the last
 *  start at or before t, voided once past an explicit early end; ties go
 *  to the later array entry). Names a capture's provenance: the look
 *  PLAYING at the playhead is this block's look when one is live here. */
function liveSectionAt(list: LookSection[], t: number): LookSection | null {
  let live: LookSection | null = null
  for (let i = 0; i < list.length; i++) {
    const sec = list[i]
    if (sec.time > t + 1e-6) break
    live = sec.end != null && t > sec.end + 1e-6 ? null : sec
  }
  return live
}

/** A picked section: which lane + the section id inside it. */
interface SectionRef {
  track: TimelineSection
  id: string
}

const EMPTY_ACTIVE: Record<TimelineSection, string | null> = {
  style: null,
  color: null,
  filters: null,
  lyrics: null,
}

function sameActive(a: Record<TimelineSection, string | null>, b: Record<TimelineSection, string | null>): boolean {
  return TIMELINE_SECTION_ORDER.every((s) => a[s] === b[s])
}

/** Live-chip palette per lane — the readout names what's playing NOW. */
const SECTION_NOW_CHIP: Record<TimelineSection, string> = {
  style: 'border-emerald-400/60 bg-emerald-500/10 text-emerald-100 hover:border-emerald-300',
  color: 'border-pink-400/60 bg-pink-500/10 text-pink-100 hover:border-pink-300',
  filters: 'border-cyan-400/60 bg-cyan-500/10 text-cyan-100 hover:border-cyan-300',
  lyrics: 'border-amber-400/60 bg-amber-500/10 text-amber-100 hover:border-amber-300',
}
const BG_NOW_CHIP = 'border-rose-400/60 bg-rose-500/10 text-rose-100 hover:border-rose-300'

/**
 * What the preview is playing THIS SECOND, one chip per lane. The strip
 * shows the arrangement; this row answers the question the strip makes
 * you squint at — "which block is live under the playhead right now?" —
 * including the answer the strip can't draw: a lane sitting in a gap or
 * before its first block is playing the BASE look. Clicking a chip
 * selects that block (the same pick as clicking the block itself, minus
 * the squint); a base chip is informational only — there's nothing to
 * select. The Background chip follows the lane's own rule: it rests
 * unless the background mode is Image.
 */
function NowPlayingRow({
  tracks,
  active,
  bgCues,
  bgActiveId,
  bgModeOn,
  timelineOn,
  onSelect,
  onSelectBg,
}: {
  tracks: Record<TimelineSection, LookSection[]>
  active: Record<TimelineSection, string | null>
  bgCues: BackgroundImageChange[]
  bgActiveId: string | null
  bgModeOn: boolean
  timelineOn: boolean
  onSelect: (ref: SectionRef) => void
  onSelectBg: (id: string) => void
}) {
  return (
    <div
      className="space-y-1"
      role="group"
      aria-label="Now playing — what each lane is showing under the playhead right now"
    >
      <div className="flex items-center gap-1.5">
        <span className="relative flex size-2" aria-hidden>
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-50" />
          <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
        </span>
        <MicroLabel className="text-zinc-400">Now playing</MicroLabel>
        {!timelineOn ? (
          <span className="text-[10px] leading-none text-amber-300/80">
            timeline off — the base look plays all the way through
          </span>
        ) : null}
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {TIMELINE_SECTION_ORDER.map((section) => {
          const liveId = timelineOn ? active[section] : null
          const sec = liveId ? tracks[section].find((c) => c.id === liveId) ?? null : null
          return (
            <button
              key={section}
              type="button"
              aria-label={
                sec
                  ? `Now playing on the ${TIMELINE_SECTION_LABELS[section]} lane: ${sec.name} — click to select it`
                  : `The ${TIMELINE_SECTION_LABELS[section]} lane is playing the base look under the playhead`
              }
              title={
                sec
                  ? `Now playing: ${sec.name} — click to select this block`
                  : 'Base look under the playhead — no block holds this lane at this moment'
              }
              onClick={sec ? () => onSelect({ track: section, id: sec.id }) : undefined}
              disabled={!sec}
              className={cn(
                'flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-center transition-colors',
                sec ? SECTION_NOW_CHIP[section] : 'border-dashed border-zinc-800 bg-zinc-950/50 text-zinc-500',
                !sec && 'disabled:pointer-events-none',
              )}
            >
              <span className="flex items-center gap-1 text-[8px] uppercase tracking-wide text-zinc-500">
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    sec ? SECTION_DOT[section] : 'border border-zinc-600',
                  )}
                  aria-hidden
                />
                {TIMELINE_SECTION_LABELS[section]}
              </span>
              <span className="w-full truncate text-[10px] font-medium leading-none">
                {sec ? sec.name : 'Base look'}
              </span>
            </button>
          )
        })}
        {(() => {
          const cue = bgModeOn && bgActiveId ? bgCues.find((c) => c.id === bgActiveId) ?? null : null
          const resting = !bgModeOn
          const label = resting ? 'Resting' : cue ? cue.name : 'Base image'
          return (
            <button
              type="button"
              aria-label={
                resting
                  ? 'The Background lane rests — it only plays when the background mode is Image'
                  : cue
                    ? `Now playing on the Background lane: ${cue.name} — click to select it`
                    : 'The Background lane is showing the base image under the playhead'
              }
              title={
                resting
                  ? 'The Background lane rests unless the background mode is Image'
                  : cue
                    ? `Now playing: ${cue.name} — click to select this cue`
                    : 'Base image under the playhead — no cue holds this lane at this moment'
              }
              onClick={cue ? () => onSelectBg(cue.id) : undefined}
              disabled={!cue}
              className={cn(
                'flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg border px-1 text-center transition-colors',
                cue ? BG_NOW_CHIP : 'border-dashed border-zinc-800 bg-zinc-950/50 text-zinc-500',
                !cue && 'disabled:pointer-events-none',
              )}
            >
              <span className="flex items-center gap-1 text-[8px] uppercase tracking-wide text-zinc-500">
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    cue ? BG_DOT : 'border border-zinc-600',
                  )}
                  aria-hidden
                />
                Background
              </span>
              <span className="w-full truncate text-[10px] font-medium leading-none">{label}</span>
            </button>
          )
        })()}
      </div>
    </div>
  )
}

/**
 * The selected-block status box: answers "is THAT what's changing when I
 * make adjustments?" in place. A section is a CAPTURED look — the panel
 * dials always tune the base config, and a block only plays what was
 * captured into it, so the bridge from "tweaked the dials" to "the block
 * changed" is the editor's Refresh. The box names which side of that
 * bridge the playhead is on right now.
 */
function SelectionLiveStatus({
  isLive,
  laneLiveName,
  laneLabel,
}: {
  isLive: boolean
  laneLiveName: string | null
  laneLabel: string
}) {
  return (
    <p
      role="status"
      className={cn(
        'rounded-lg border px-2.5 py-2 text-[10px] leading-snug',
        isLive
          ? 'border-emerald-500/30 bg-emerald-500/[0.07] text-emerald-200/90'
          : 'border-amber-500/30 bg-amber-500/[0.06] text-amber-200/80',
      )}
    >
      {isLive
        ? `Under the playhead — the preview is playing THIS block's look right now. Dial changes on the ${laneLabel} tab tune the base look, not this block: hit Refresh to pull your latest look into it.`
        : `Not under the playhead — the preview is showing ${laneLiveName ? `\u201c${laneLiveName}\u201d` : 'the base look'} on this lane. Panel dials tune the base look, never this block: Refresh pulls your latest look into it, Jump moves the playhead here.`}
    </p>
  )
}

/* -------------------------------------------------------------------------- */
/*                              the shared strip                              */
/* -------------------------------------------------------------------------- */

interface StripProps {
  duration: number
  tracks: Record<TimelineSection, LookSection[]>
  selected: SectionRef | null
  /** The section currently playing per track (the last one at/before the playhead). */
  active: Record<TimelineSection, string | null>
  variant: 'compact' | 'expanded'
  /** Horizontal zoom multiplier (expanded only; 1 = fit the whole song). */
  zoom: number
  snap: boolean
  liveRing: boolean
  /** Bumped by the parent after every programmatic seek so the strip can re-center. */
  seekSignal: number
  onSeek: (t: number) => void
  onSelect: (ref: SectionRef | null) => void
  /** Patches one section (start time, hold end, both at once, …) — the
   *  strip's single write channel to the store. */
  onSectionPatch: (track: TimelineSection, id: string, partial: Partial<Omit<LookSection, 'id'>>) => void
  /** LINKED MOVE: slide one section — and with it every section on all
   *  four tracks — to a new time; the whole arrangement moves together. */
  onShiftAll: (track: TimelineSection, id: string, targetTime: number) => void
  /** True while the lanes are linked — blocks move together. */
  linked: boolean
  onActiveChange: (map: Record<TimelineSection, string | null>) => void
  /** Duplicate a section (optional `at` pins the copy's start) — returns the copy's id. */
  onDuplicate: (track: TimelineSection, section: LookSection, at?: number) => string | null
  /** Delete a section by track + id (the corner trash button on blocks). */
  onDelete: (track: TimelineSection, id: string) => void
  /* ---- the Background lane (scheduled image changes) ---- */
  bgCues: BackgroundImageChange[]
  bgSelectedId: string | null
  /** The cue whose picture is on screen right now (last cue at/before the playhead). */
  bgActiveId: string | null
  /** True while the Background mode is 'image' — the lane's cues render
   *  dimmed otherwise (the renderer leaves them dormant). */
  bgModeOn: boolean
  onSelectBg: (id: string | null) => void
  onBgPatch: (id: string, partial: Partial<Omit<BackgroundImageChange, 'id'>>) => void
  onBgDelete: (id: string) => void
  onBgActiveChange: (id: string | null) => void
}

/** One block gesture in flight. */
interface DragState {
  track: TimelineSection
  id: string
  startTime: number
  startX: number
  /** The time window the gesture cannot leave. */
  min: number
  max: number
  lastT: number
  /** An Alt-drag copy: on drop it dodges to the first free slot. */
  altCopy: boolean
  /** What the gesture writes: the section's start ('time'), the
   *  section's early end ('end' — the moment the base look returns,
   *  on ANY block), or the whole linked arrangement ('shift'). */
  mode: 'time' | 'end' | 'shift'
  /** The section's hold end at gesture start — set for an end-carrying
   *  block so a body drag moves the WHOLE block (the end rides the same
   *  delta). Null = the end does not move with this gesture. */
  endAtStart: number | null
}

/** One Background-cue gesture in flight: retime the cue ('time') or
 *  stretch its transition window ('dur'). */
interface BgDragState {
  id: string
  mode: 'time' | 'dur'
  startX: number
  startTime: number
  startDur: number
}

/** How far the WHOLE arrangement may slide before something leaves the
 *  song: the earliest start on any lane (nothing below 0) and the
 *  furthest hold (a last section's explicit `end` binds; everything else
 *  binds at its own start). Snapshot values — under a uniform shift the
 *  geometry is preserved, so they hold for the whole gesture. */
function arrangementBounds(tracks: Record<TimelineSection, LookSection[]>): {
  minStart: number
  maxEnd: number
} {
  let minStart = Infinity
  let maxEnd = -Infinity
  for (const key of TIMELINE_SECTION_ORDER) {
    const list = tracks[key]
    for (let i = 0; i < list.length; i++) {
      const sec = list[i]
      if (sec.time < minStart) minStart = sec.time
      const effEnd = i === list.length - 1 && sec.end != null ? sec.end : sec.time
      if (effEnd > maxEnd) maxEnd = effEnd
    }
  }
  if (minStart === Infinity) return { minStart: 0, maxEnd: 0 }
  return { minStart, maxEnd: Math.max(maxEnd, minStart) }
}

/**
 * The arrangement strip — four lanes, one per element track. One component
 * at two sizes: compact lives in the sidebar card; expanded fills a large
 * dialog with zoom, scroll and auto-follow. Click/drag the background to
 * scrub. Blocks drag by their BODY to move within their lane (Alt starts a
 * copy), by their EDGES to trim in place, and carry a corner button that
 * duplicates them. The playhead rides the preview clock via direct DOM
 * writes so the rAF loop never re-renders the panel.
 */
function TimelineStrip({
  duration,
  tracks,
  selected,
  active,
  variant,
  zoom,
  snap,
  liveRing,
  seekSignal,
  onSeek,
  onSelect,
  onSectionPatch,
  onShiftAll,
  linked,
  onActiveChange,
  onDuplicate,
  onDelete,
  bgCues,
  bgSelectedId,
  bgActiveId,
  bgModeOn,
  onSelectBg,
  onBgPatch,
  onBgDelete,
  onBgActiveChange,
}: StripProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const bgDragRef = useRef<BgDragState | null>(null)
  const [viewW, setViewW] = useState(320)

  const expanded = variant === 'expanded'
  const geom = LANE_GEOMETRY[variant]
  const contentH = geom.ruler + LANE_COUNT * (geom.laneH + geom.gap) - geom.gap
  const contentW = expanded ? Math.max(viewW, viewW * zoom) : viewW
  const pxPerSec = contentW / Math.max(0.1, duration)
  const pxPerSecRef = useRef(pxPerSec)
  useEffect(() => {
    pxPerSecRef.current = pxPerSec
  }, [pxPerSec])

  const tracksRef = useRef(tracks)
  useEffect(() => {
    tracksRef.current = tracks
  }, [tracks])
  const activeRef = useRef(active)
  useEffect(() => {
    activeRef.current = active
  }, [active])
  const bgCuesRef = useRef(bgCues)
  useEffect(() => {
    bgCuesRef.current = bgCues
  }, [bgCues])
  const bgActiveRef = useRef(bgActiveId)
  useEffect(() => {
    bgActiveRef.current = bgActiveId
  }, [bgActiveId])

  /* ------------------------- measurement + rAF clock ----------------------- */

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setViewW(Math.max(1, entry.contentRect.width))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const ctl = getPreviewControls()
      const t = ctl?.getTime() ?? 0
      const px = t * pxPerSecRef.current
      if (playheadRef.current) playheadRef.current.style.left = `${px}px`
      if (bubbleRef.current) bubbleRef.current.textContent = formatTimeFine(t)
      // Track which section is live per lane: the last one at or before
      // the playhead — unless THAT section ends early, in which case the
      // base look takes over past its end until the next section starts
      // (the engine applies the same rule frame-exactly). State only
      // changes on section boundaries — a few times per song per lane.
      const act: Record<TimelineSection, string | null> = { ...EMPTY_ACTIVE }
      for (const section of TIMELINE_SECTION_ORDER) {
        const list = tracksRef.current[section]
        for (let i = 0; i < list.length; i++) {
          const sec = list[i]
          if (sec.time > t + 1e-6) break
          act[section] = sec.end != null && t > sec.end + 1e-6 ? null : sec.id
        }
      }
      if (!sameActive(act, activeRef.current)) {
        activeRef.current = act
        onActiveChange(act)
      }
      // The Background lane's live cue: the last image change at or before
      // the playhead — its picture is the one on screen (state only changes
      // when the playhead crosses a cue time).
      const cues = bgCuesRef.current
      let bgAct: string | null = null
      for (let i = 0; i < cues.length; i++) {
        if (cues[i].time <= t + 1e-6) bgAct = cues[i].id
      }
      if (bgAct !== bgActiveRef.current) {
        bgActiveRef.current = bgAct
        onBgActiveChange(bgAct)
      }
      // While playing, keep the playhead inside the visible viewport.
      if (expanded && ctl?.isPlaying() && scrollRef.current) {
        const el = scrollRef.current
        const view = el.clientWidth
        if (px < el.scrollLeft + 20) el.scrollLeft = Math.max(0, px - 56)
        else if (px > el.scrollLeft + view - 20) el.scrollLeft = px - view + 56
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [expanded, onActiveChange, onBgActiveChange])

  // Zoom changes re-anchor at the playhead, so zooming dives into where you
  // are. viewW rides along so the anchor also re-runs once the container has
  // actually been measured (mount order: effect fires before the
  // ResizeObserver's first report) and on genuine container resizes.
  const centerOnPlayhead = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    // At Fit zoom the whole song is on screen — centering would only clamp
    // a few pixels of scroll and clip the start edge, so the origin is the
    // only anchor that makes sense there.
    if (!expanded || zoom <= 1) {
      el.scrollLeft = 0
      return
    }
    const t = getPreviewControls()?.getTime() ?? 0
    el.scrollLeft = Math.max(0, t * pxPerSecRef.current - el.clientWidth / 2)
  }, [expanded, zoom])

  useEffect(() => {
    if (!expanded) return
    centerOnPlayhead()
  }, [zoom, viewW, expanded, centerOnPlayhead])

  // Programmatic seeks (jump, capture, list click) re-center too.
  useEffect(() => {
    if (!expanded || seekSignal === 0) return
    centerOnPlayhead()
  }, [seekSignal, expanded, centerOnPlayhead])

  // Selecting a section from the list (or anywhere off-strip) scrolls its
  // block into view — only when it is actually off-screen, so manual
  // scrolling is never fought.
  const selectedId = selected?.id ?? null
  const selectedIdRef = useRef(selectedId)
  useEffect(() => {
    if (!expanded || selectedId === selectedIdRef.current) return
    selectedIdRef.current = selectedId
    if (!selectedId) return
    const el = scrollRef.current
    if (!el) return
    let px: number | null = null
    for (const section of TIMELINE_SECTION_ORDER) {
      const sec = tracksRef.current[section].find((c) => c.id === selectedId)
      if (sec) {
        px = sec.time * pxPerSecRef.current
        break
      }
    }
    if (px === null) return
    if (px < el.scrollLeft + 40 || px > el.scrollLeft + el.clientWidth - 40) {
      el.scrollLeft = Math.max(0, px - el.clientWidth / 2)
    }
  }, [selectedId, expanded])

  // Vertical wheel scrolls the strip sideways (the NLE convention).
  useEffect(() => {
    const el = scrollRef.current
    if (!el || !expanded) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [expanded])

  /* ------------------------------ interaction ------------------------------ */

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const rect = contentRef.current?.getBoundingClientRect()
      if (!rect) return
      onSeek((clientX - rect.left) / pxPerSecRef.current)
    },
    [onSeek],
  )

  // Clicking / dragging the strip background scrubs the preview to that moment.
  const onStripPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-cue-chip]')) return
    seekFromClientX(e.clientX)
    const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX)
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // One window-listener drag loop shared by every block gesture. Listens on
  // the WINDOW (not the block + pointer capture): the pointer keeps
  // reporting while it roams anywhere over the page, touch included, and
  // no capture step can fail — a block drag always drags.
  const beginDrag = (state: DragState) => {
    dragRef.current = state
    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const dx = ev.clientX - drag.startX
      let t = drag.startTime + dx / pxPerSecRef.current
      if (snap) t = Math.round(t / SNAP_STEP) * SNAP_STEP
      t = Math.max(drag.min, Math.min(drag.max, t))
      drag.lastT = t
      if (drag.mode === 'end') {
        // Trimming this section's EARLY END — the moment the base look
        // takes the element back (a gap opens before the next block).
        // Dragged fully out to the natural boundary (the next block's
        // start or the song's end) the early end clears and the hold
        // rides to that boundary again.
        onSectionPatch(drag.track, drag.id, { end: t > drag.max - 0.026 ? null : t })
      } else if (drag.mode === 'shift') {
        // Linked lanes: this section — and every other block on all four
        // lanes — slides to t. The store shifts the whole arrangement by
        // the same delta, geometry preserved.
        onShiftAll(drag.track, drag.id, t)
      } else if (drag.endAtStart != null) {
        // Body drag of a last-with-end block: the block keeps its length,
        // the end rides the same delta (clamped inside the song).
        const end = Math.min(duration, Math.max(t + 0.1, drag.endAtStart + (t - drag.startTime)))
        onSectionPatch(drag.track, drag.id, { time: t, end })
      } else {
        onSectionPatch(drag.track, drag.id, { time: t })
      }
    }
    const onUp = () => {
      const drag = dragRef.current
      // An Alt-drag copy must never REST on another section's exact time —
      // a tie silently makes the earlier section inert — so the final time
      // is nudged to the first free slot from wherever it landed (free
      // spots pass through untouched; an unmoved drop walks just past its
      // own original). A copied last-with-end block keeps its length: the
      // end rides the dodge delta too.
      if (drag?.altCopy) {
        const freeT = freeSectionTime(tracksRef.current[drag.track], drag.lastT, duration, drag.id)
        onSectionPatch(
          drag.track,
          drag.id,
          drag.endAtStart != null
            ? {
                time: freeT,
                end: Math.min(duration, Math.max(freeT + 0.1, drag.endAtStart + (freeT - drag.startTime))),
              }
            : { time: freeT },
        )
      }
      dragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // The Background lane's gestures — the same window-listener pattern, two
  // modes: the chip's BODY retimes the cue (snapped like every block), its
  // RIGHT edge stretches the transition window (0.1–6 s, the colored span
  // the chip draws). Neither gesture touches the look tracks.
  const beginBgDrag = (state: BgDragState) => {
    bgDragRef.current = state
    const onMove = (ev: PointerEvent) => {
      const drag = bgDragRef.current
      if (!drag) return
      const dx = (ev.clientX - drag.startX) / pxPerSecRef.current
      if (drag.mode === 'time') {
        let t = drag.startTime + dx
        if (snap) t = Math.round(t / SNAP_STEP) * SNAP_STEP
        onBgPatch(drag.id, { time: clampTime(t, duration) })
      } else {
        onBgPatch(drag.id, { duration: Math.min(6, Math.max(0.1, drag.startDur + dx)) })
      }
    }
    const onUp = () => {
      bgDragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onBgChipPointerDown = (e: React.PointerEvent, cue: BackgroundImageChange) => {
    e.stopPropagation()
    onSelectBg(cue.id)
    beginBgDrag({ id: cue.id, mode: 'time', startX: e.clientX, startTime: cue.time, startDur: cue.duration })
  }

  const onBgEdgePointerDown = (e: React.PointerEvent, cue: BackgroundImageChange) => {
    e.stopPropagation()
    e.preventDefault()
    onSelectBg(cue.id)
    beginBgDrag({ id: cue.id, mode: 'dur', startX: e.clientX, startTime: cue.time, startDur: cue.duration })
  }

  // Dragging the block's BODY moves the section along its whole lane —
  // crossing a neighbor re-sorts, so this is the reorder gesture too.
  // With the lanes LINKED, dragging any block slides the whole four-lane
  // arrangement instead (Alt is a plain move while linked — unlink to
  // copy a single element). Alt starts a drag of a fresh copy otherwise:
  // the copy is created at the original's own time (an identical look, so
  // nothing visibly jumps), rides the pointer, and the original pops back
  // underneath. The classic option-drag duplicate.
  const onBlockPointerDown = (
    e: React.PointerEvent,
    track: TimelineSection,
    sections: LookSection[],
    index: number,
  ) => {
    e.stopPropagation()
    const section = sections[index]
    if (!section) return
    onSelect({ track, id: section.id })
    // ANY block may carry an explicit early end: it rides the body drag
    // (the block keeps its length) and cannot be pushed past the next
    // block's start — a gap stays a gap. Overlaps that DO arise from
    // reordering render engine-consistently (later start wins, drawn on
    // top), so nothing can go silently wrong.
    const next = index < sections.length - 1 ? sections[index + 1] : null
    const endAtStart = section.end
    const blockLen = endAtStart != null ? endAtStart - section.time : 0
    if (e.altKey && !linked) {
      const copyId = onDuplicate(track, section, section.time)
      if (copyId) {
        beginDrag({
          track,
          id: copyId,
          startTime: section.time,
          startX: e.clientX,
          min: 0,
          max: Math.max(section.time, duration - 0.01 - blockLen),
          lastT: section.time,
          altCopy: true,
          mode: 'time',
          endAtStart,
        })
      }
      return
    }
    if (linked) {
      // LINKED LANES: the bounds freeze at gesture start — uniform shifts
      // preserve geometry, so the earliest start / furthest hold travel
      // with the group and nothing can leave the song.
      const { minStart, maxEnd } = arrangementBounds(tracksRef.current)
      const min = section.time - minStart
      const max = Math.max(min, Math.min(section.time + duration - maxEnd, duration - 0.01))
      beginDrag({
        track,
        id: section.id,
        startTime: section.time,
        startX: e.clientX,
        min,
        max,
        lastT: section.time,
        altCopy: false,
        mode: 'shift',
        endAtStart: null,
      })
      return
    }
    // A plain move within the lane: an end-carrying block stops where its
    // end would hit the next block's start (or the song's end).
    const max =
      endAtStart != null
        ? Math.max(
            section.time,
            Math.min(next ? next.time - blockLen : duration - 0.01, duration - 0.01 - blockLen),
          )
        : Math.max(section.time, duration - 0.01)
    beginDrag({
      track,
      id: section.id,
      startTime: section.time,
      startX: e.clientX,
      min: 0,
      max,
      lastT: section.time,
      altCopy: false,
      mode: 'time',
      endAtStart,
    })
  }

  // The block's EDGE handles trim the section IN PLACE within its lane.
  // The left edge moves this section's own start (the base zone or the
  // previous section hands over territory — when the previous block ends
  // early, its end is the floor, so a trim can never start INSIDE the
  // previous hold). The right edge — on EVERY block, last or not — sets
  // the section's EARLY END: drag it in and the base look takes the
  // element back from that moment, opening a gap before the next block
  // (or before the song's end); drag it fully out to the natural
  // boundary and the early end clears again. Trims clamp between the
  // lane's neighbors — they never reorder, and they never touch another
  // track's timing.
  const onTrimPointerDown = (
    e: React.PointerEvent,
    track: TimelineSection,
    sections: LookSection[],
    index: number,
    side: 'left' | 'right',
  ) => {
    e.stopPropagation()
    e.preventDefault()
    const section = sections[index]
    if (!section) return
    onSelect({ track, id: section.id })
    const dur = Math.max(0.1, duration)
    const prev = index > 0 ? sections[index - 1] : null
    const next = sections[index + 1]
    if (side === 'left') {
      // A section cannot drag its start across its own early end — that
      // boundary is the lane's hand-back to base — nor inside the
      // previous block's hold when that one ends early.
      const nextBound = next ? next.time - 0.1 : dur - 0.01
      const rightBound = section.end != null ? Math.min(nextBound, section.end) : nextBound
      const min =
        index === 0
          ? 0
          : prev && prev.end != null
            ? Math.max(prev.end, prev.time + 0.1)
            : (prev?.time ?? 0) + 0.1
      beginDrag({
        track,
        id: section.id,
        startTime: section.time,
        startX: e.clientX,
        min,
        max: Math.max(min, Math.min(rightBound, dur - 0.01)),
        lastT: section.time,
        altCopy: false,
        mode: 'time',
        endAtStart: null,
      })
      return
    }
    // RIGHT edge — this section's OWN early end, on every block. The
    // boundary starts wherever the hold ends today (the next block's
    // start for a contiguous hold, the song's end for the last one) and
    // follows the pointer; the base look returns from there.
    const naturalEnd = next ? next.time : dur
    const endStart = section.end != null ? Math.min(section.end, naturalEnd) : naturalEnd
    beginDrag({
      track,
      id: section.id,
      startTime: endStart,
      startX: e.clientX,
      min: Math.min(section.time + 0.1, endStart),
      max: naturalEnd,
      lastT: endStart,
      altCopy: false,
      mode: 'end',
      endAtStart: null,
    })
  }

  /* --------------------------------- view ---------------------------------- */

  // The Background lane's live state for its sticky label — a cue's
  // picture is actually on screen (the lane rests otherwise).
  const bgLaneLive = bgModeOn && !!bgActiveId && bgCues.some((c) => c.id === bgActiveId)
  const tickStep = pickTickStep(pxPerSec)
  const tickCount = Math.floor(duration / tickStep)
  const ticks: number[] = []
  for (let i = 0; i <= tickCount; i++) ticks.push(i * tickStep)

  return (
    <div
      ref={scrollRef}
      role="group"
      aria-label="Look timeline lanes — four element tracks plus the Background image lane. Click or drag to scrub, drag a block to move it (all lanes together while linked), drag a block's left edge to retime it and its right edge to end the hold early — the base look returns and a gap opens until the next block or the song's end. Background cues drag to retime, their right edge stretches the transition. Alt-drag or the corner buttons duplicate or delete"
      onPointerDown={onStripPointerDown}
      className={cn(
        'cursor-crosshair select-none rounded-lg border border-zinc-800 bg-zinc-950/70',
        expanded
          ? 'slim-scrollbar shrink-0 overflow-x-auto overflow-y-hidden sm:flex-1'
          : 'relative overflow-hidden',
      )}
      style={expanded ? { minHeight: contentH + 16 } : { height: `${contentH + 2}px` }}
    >
      <div
        ref={contentRef}
        className="relative"
        style={{ width: expanded ? `${contentW}px` : undefined, height: `${contentH}px` }}
      >
        {/* Ruler */}
        {ticks.map((t) => (
          <div key={t} className="absolute top-0 h-full" style={{ left: `${t * pxPerSec}px` }} aria-hidden>
            <div className="h-3 w-px bg-zinc-800" />
            <span
              className={cn(
                'absolute left-1 top-0.5 tabular-nums text-zinc-600',
                expanded ? 'text-[10px]' : 'text-[9px]',
              )}
            >
              {formatTime(t)}
            </span>
          </div>
        ))}

        {/* One lane per element track */}
        {TIMELINE_SECTION_ORDER.map((section, laneIdx) => {
          const list = tracks[section]
          // The lane's live state, straight from the active map (already
          // gated by the master switch via liveRing): a held block lights
          // the label's dot; a gap / pre-first-block / disabled timeline
          // reads as base — hollow dot, muted text.
          const laneLiveId = liveRing ? active[section] : null
          const laneLive = !!laneLiveId && list.some((c) => c.id === laneLiveId)
          const laneLabel = (
            <span
              aria-hidden
              /* Sticky, not absolute — but ONLY in the expanded dialog: at
                 zoom the lanes scroll sideways and a scrolled-off label
                 can't tell you anything, so there the chip rides the
                 strip's left edge. The compact strip never scrolls
                 horizontally, and the mobile shell pins the preview +
                 player as a sticky z-30 page header — a sticky label here
                 would tie with that layer and paint OVER the pinned
                 player, so compact keeps the plain absolute label (which
                 the strip's own overflow-hidden clips). */
              className={cn(
                'pointer-events-none ml-1 inline-block whitespace-nowrap rounded px-1 text-[9px] font-medium uppercase tracking-wide',
                expanded ? 'sticky left-1 top-0 z-30 bg-zinc-950/90' : 'absolute left-1 top-0.5 z-[25] bg-zinc-950/80',
                laneLive ? 'text-zinc-100' : 'text-zinc-400',
              )}
            >
              <span
                className={cn(
                  'mr-1 inline-block size-1.5 rounded-full align-middle',
                  laneLive ? cn('animate-pulse', SECTION_DOT[section]) : 'border border-zinc-600',
                )}
              />
              {TIMELINE_SECTION_LABELS[section]}
            </span>
          )
          return (
            <div
              key={section}
              className="absolute left-0"
              style={{
                top: `${laneTop(variant, laneIdx)}px`,
                height: `${geom.laneH}px`,
                width: '100%',
              }}
            >
              {/* Base zone: everything before this lane's first section.
                  Rendered in BOTH strip sizes — a base gap at the very
                  start (a block dropped at 0:00.5 with nothing at 0:00) is
                  exactly the "underlying default" a glance can't explain. */}
              {list.length > 0 && list[0].time > 0.01 ? (
                <div
                  className="absolute bottom-0 top-0 rounded-md border border-dashed border-zinc-700/80 bg-zinc-900/50"
                  style={{ left: '2px', width: `${Math.max(0, list[0].time * pxPerSec - 4)}px` }}
                >
                  {expanded ? (
                    <span className="absolute bottom-0.5 left-1.5 text-[9px] uppercase tracking-wide text-zinc-500">
                      Base
                    </span>
                  ) : null}
                </div>
              ) : null}

              {/* Base zones in the GAPS: after any early-ended block the
                  element hands back to the base look until the next block
                  (or the song's end) — the leftover territory gets a base
                  zone too, so a gap is visible at a glance. Both strip
                  sizes; the label rides the expanded strip only. */}
              {list.map((gapSec, gi) => {
                const gapNaturalEnd =
                  gi === list.length - 1 ? duration : list[gi + 1].time
                const gapEnd =
                  gapSec.end != null ? Math.min(gapSec.end, gapNaturalEnd) : gapNaturalEnd
                if (gapEnd >= gapNaturalEnd - 0.01) return null
                return (
                  <div
                    key={`base-${gapSec.id}`}
                    className="absolute bottom-0 top-0 rounded-md border border-dashed border-zinc-700/80 bg-zinc-900/50"
                    style={{
                      left: `${gapEnd * pxPerSec + 2}px`,
                      width: `${Math.max(0, (gapNaturalEnd - gapEnd) * pxPerSec - 4)}px`,
                    }}
                  >
                    {expanded ? (
                      <span
                        className={cn(
                          'absolute bottom-0.5 text-[9px] uppercase tracking-wide text-zinc-500',
                          gi === list.length - 1 ? 'right-1.5' : 'left-1.5',
                        )}
                      >
                        Base
                      </span>
                    ) : null}
                  </div>
                )
              })}

              {/* Blocks — drag the body to move (Alt drags a copy), drag an
                  edge to trim the hold within this lane, corner buttons
                  duplicate and delete. */}
              {list.map((sec, i) => {
                const isLast = i === list.length - 1
                // Where this block's hold actually ends: its own early end
                // when set, otherwise the next block's start (or the song's
                // end for the last one). Past it the base look plays — the
                // strip shows that as a dashed right edge plus a Base zone.
                const naturalEnd = isLast ? duration : list[i + 1].time
                const effEnd = sec.end != null ? Math.min(sec.end, naturalEnd) : naturalEnd
                const endedEarly = sec.end != null && effEnd < naturalEnd - 0.01
                const span = Math.max(duration * 0.015, effEnd - sec.time)
                const isSelected = selected?.track === section && selected.id === sec.id
                const live = liveRing && active[section] === sec.id
                const palette = SECTION_BLOCK[section]
                // Exact-time ties: the engine hands the moment to the LATER
                // array entry and the earlier one goes inert until it moves
                // — an invisible, silent landmine. Name it on both chips so
                // a hover explains why "nothing changes" when one is edited.
                const tiedLaterIdx = list.findIndex(
                  (o, oi) => oi > i && Math.abs(o.time - sec.time) < 1e-9,
                )
                const tiedEarlierIdx = list.findIndex(
                  (o, oi) => oi < i && Math.abs(o.time - sec.time) < 1e-9,
                )
                const tieNote =
                  tiedLaterIdx >= 0
                    ? ` — tied with "${list[tiedLaterIdx].name}" at the same start: only the later block plays until one of them moves`
                    : tiedEarlierIdx >= 0
                      ? ` — covering "${list[tiedEarlierIdx].name}", which is tied at the same start and plays nothing`
                      : ''
                return (
                  <div
                    key={sec.id}
                    className="group absolute bottom-0 top-0"
                    style={{
                      left: `${sec.time * pxPerSec}px`,
                      width: `calc(${span * pxPerSec}px - 4px)`,
                      minWidth: expanded ? '72px' : '14px',
                      // Selected blocks ride above the lane's label chip
                      // (z-25) so the Editing badge at the block's top-left
                      // corner is never covered by it.
                      zIndex: isSelected ? 26 : live ? 15 : 10 + i,
                    }}
                  >
                    <div
                      data-cue-chip
                      role="button"
                      tabIndex={0}
                      aria-label={`${TIMELINE_SECTION_LABELS[section]} section "${sec.name}" at ${formatTimeFine(sec.time)} — holds until ${formatTimeFine(effEnd)}${endedEarly ? ', the base look returns after and a gap opens before the next section' : ''}${tieNote}. Drag to move, drag an edge to trim, Enter selects and jumps.`}
                      title={`${sec.name} — ${formatTimeFine(sec.time)} → ${formatTimeFine(effEnd)}${endedEarly ? ' · base look returns after' : ''}${tieNote}`}
                      onPointerDown={(e) => onBlockPointerDown(e, section, list, i)}
                      style={endedEarly ? { borderRightStyle: 'dashed' } : undefined}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        e.stopPropagation()
                        onSelect({ track: section, id: sec.id })
                        onSeek(sec.time)
                        revealEditor('section')
                      }}
                      className={cn(
                        'relative flex h-full cursor-grab flex-col justify-center overflow-hidden rounded-md border px-2 py-0.5 text-left transition-colors touch-none active:cursor-grabbing',
                        expanded ? 'gap-0' : 'flex-row items-center gap-1.5',
                        isSelected ? palette.selected : palette.base,
                        live && !isSelected && palette.liveRing,
                      )}
                    >
                      {expanded && isSelected ? (
                        <button
                          type="button"
                          aria-label="Editing this section — jump the playhead to its start and reveal its editor below"
                          title="Editing — jump here and open the editor below"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            onSeek(sec.time)
                            revealEditor('section')
                          }}
                          className="absolute left-2 top-1 z-30 flex cursor-pointer items-center gap-1 rounded bg-zinc-950/85 px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide text-zinc-100 transition-colors hover:bg-zinc-800"
                        >
                          <PencilLine className="size-2.5" aria-hidden />
                          Editing
                        </button>
                      ) : null}
                      {/* Edge trim handles — the left edge retimes this
                          section, the right edge sets its EARLY END on any
                          block: drag it in and the base look takes the
                          element back from that moment (a gap opens before
                          the next block); drag it out to the boundary and
                          the hold rides to the next block again. */}
                      <div
                        aria-hidden
                        onPointerDown={(e) => onTrimPointerDown(e, section, list, i, 'left')}
                        className="absolute inset-y-0 left-0 flex cursor-ew-resize items-center justify-start"
                        style={{ width: expanded ? '12px' : '10px' }}
                      >
                        <span
                          className="h-[55%] w-1 rounded-full opacity-30 transition-opacity group-hover:opacity-90"
                          style={{ background: SECTION_HEX[section] }}
                        />
                      </div>
                      <div
                        aria-hidden
                        onPointerDown={(e) => onTrimPointerDown(e, section, list, i, 'right')}
                        className="absolute inset-y-0 right-0 flex cursor-ew-resize items-center justify-end"
                        style={{ width: expanded ? '12px' : '10px' }}
                      >
                        <span
                          className={cn(
                            'h-[55%] w-1 rounded-full transition-opacity group-hover:opacity-90',
                            endedEarly ? 'opacity-90' : 'opacity-30',
                          )}
                          style={{ background: SECTION_HEX[section] }}
                        />
                      </div>
                      <div
                        className={cn(
                          'flex min-w-0 items-center gap-1',
                          expanded && 'pr-4',
                          expanded && isSelected && 'pr-16',
                        )}
                      >
                        <span
                          className={cn(
                            'truncate font-medium leading-tight',
                            expanded ? 'text-[11px]' : 'text-[10px]',
                          )}
                        >
                          {sec.name}
                        </span>
                        {/* The LIVE badge rides the name row — unlike the
                            live ring it survives selection, so a selected
                            block shows Editing (top-left) AND Live (here):
                            editing target and under-the-playhead are two
                            different facts and both stay visible. */}
                        {expanded && live ? (
                          <span className="flex shrink-0 items-center gap-0.5 rounded bg-zinc-950/85 px-1 py-px text-[8px] font-semibold uppercase tracking-wide text-emerald-300">
                            <span className="size-1 animate-pulse rounded-full bg-emerald-400" aria-hidden />
                            Live
                          </span>
                        ) : null}
                      </div>
                      {expanded ? (
                        <span className="truncate text-[10px] tabular-nums leading-none opacity-70">
                          {formatTimeFine(sec.time)} → {formatTimeFine(effEnd)}
                        </span>
                      ) : (
                        <span className="shrink-0 text-[9px] tabular-nums leading-none opacity-70">
                          {formatTimeFine(sec.time)}
                        </span>
                      )}
                    </div>
                    {expanded ? (
                      <>
                        <button
                          type="button"
                          aria-label={`Delete ${sec.name}`}
                          title="Delete this section"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            onDelete(section, sec.id)
                          }}
                          className={cn(
                            'absolute right-1 top-1 z-10 flex size-7 items-center justify-center rounded-md border border-zinc-950/40 bg-zinc-950/85 text-rose-300 transition-colors hover:border-rose-400 hover:bg-rose-500/25 hover:text-rose-200',
                            isSelected ? 'opacity-90' : 'opacity-60 group-hover:opacity-100',
                          )}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                        <button
                          type="button"
                          aria-label={`Duplicate ${sec.name} — Alt-dragging the block copies it too`}
                          title="Duplicate this section (Alt-drag also copies)"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            onDuplicate(section, sec)
                          }}
                          className={cn(
                            'absolute right-9 top-1 z-10 flex size-7 items-center justify-center rounded-md border border-zinc-950/40 bg-zinc-950/85 text-zinc-200 transition-colors hover:bg-zinc-800',
                            isSelected ? 'opacity-90' : 'opacity-50 group-hover:opacity-100',
                          )}
                        >
                          <Copy className="size-4" aria-hidden />
                        </button>
                      </>
                    ) : null}
                  </div>
                )
              })}
              {laneLabel}
            </div>
          )
        })}

        {/* The Background lane — scheduled image changes with transitions.
            A cue is a point event plus a transition window: the chip's body
            drags to retime, its right edge stretches the transition, and
            the chip spans the swap (so the lane reads like the look tracks:
            colored span = what is happening to the picture there). */}
        <div
          className="absolute left-0"
          style={{
            top: `${laneTop(variant, 4)}px`,
            height: `${geom.laneH}px`,
            width: '100%',
          }}
        >
          <span
            aria-hidden
            /* Same live-aware treatment as the look lanes — sticky in the
               expanded dialog only (see the lane-label note above: the
               compact strip sits under the mobile shell's sticky header,
               where a sticky label would paint over the pinned player). */
            className={cn(
              'pointer-events-none ml-1 inline-block whitespace-nowrap rounded px-1 text-[9px] font-medium uppercase tracking-wide',
              expanded ? 'sticky left-1 top-0 z-30 bg-zinc-950/90' : 'absolute left-1 top-0.5 z-[25] bg-zinc-950/80',
              bgLaneLive ? 'text-zinc-100' : 'text-zinc-400',
            )}
          >
            <span
              className={cn(
                'mr-1 inline-block size-1.5 rounded-full align-middle',
                bgLaneLive ? cn('animate-pulse', BG_DOT) : 'border border-zinc-600',
              )}
            />
            Background
          </span>
          {!bgModeOn && bgCues.length > 0 ? (
            <span
              aria-hidden
              className="absolute right-2 top-0.5 z-[25] rounded bg-zinc-950/80 px-1 text-[9px] text-zinc-600"
            >
              cues apply when the Background mode is Image
            </span>
          ) : null}
          {bgCues.map((cue, i) => {
            const isSelected = bgSelectedId === cue.id
            const live = bgModeOn && bgActiveId === cue.id
            const w = Math.max(expanded ? 72 : 14, cue.duration * pxPerSec)
            const empty = !cue.imageSrc
            return (
              <div
                key={cue.id}
                className="group absolute bottom-0 top-0"
                style={{
                  left: `${cue.time * pxPerSec}px`,
                  width: `calc(${w}px - 4px)`,
                  minWidth: expanded ? '72px' : '14px',
                  zIndex: isSelected ? 26 : live ? 15 : 10 + i,
                }}
              >
                <div
                  data-cue-chip
                  role="button"
                  tabIndex={0}
                  aria-label={`Background image change "${cue.name}" at ${formatTimeFine(cue.time)} — ${BG_TRANSITIONS.find((t) => t.id === cue.transition)?.label ?? cue.transition} over ${cue.duration.toFixed(1)}s. Drag to retime, drag the right edge to stretch the transition, Enter selects and jumps.`}
                  title={`${cue.name} — ${formatTimeFine(cue.time)} · ${BG_TRANSITIONS.find((t) => t.id === cue.transition)?.label ?? cue.transition} ${cue.duration.toFixed(1)}s`}
                  onPointerDown={(e) => onBgChipPointerDown(e, cue)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    e.preventDefault()
                    e.stopPropagation()
                    onSelectBg(cue.id)
                    onSeek(cue.time)
                    revealEditor('bg')
                  }}
                  className={cn(
                    'relative flex h-full cursor-grab flex-col justify-center overflow-hidden rounded-md border px-2 py-0.5 text-left transition-colors touch-none active:cursor-grabbing',
                    expanded ? 'gap-0' : 'flex-row items-center gap-1.5',
                    isSelected ? BG_BLOCK.selected : BG_BLOCK.base,
                    live && !isSelected && BG_BLOCK.liveRing,
                    !bgModeOn && 'opacity-50',
                  )}
                >
                  {expanded && isSelected ? (
                    <button
                      type="button"
                      aria-label="Editing this image change — jump the playhead to its start and reveal the background cue editor below"
                      title="Editing — jump here and open the editor below"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation()
                        onSelectBg(cue.id)
                        onSeek(cue.time)
                        revealEditor('bg')
                      }}
                      className="absolute left-2 top-1 z-30 flex cursor-pointer items-center gap-1 rounded bg-zinc-950/85 px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide text-zinc-100 transition-colors hover:bg-zinc-800"
                    >
                      <PencilLine className="size-2.5" aria-hidden />
                      Editing
                    </button>
                  ) : null}
                  {/* The right edge stretches the transition window —
                      the chip's width IS the swap's length on the lane. */}
                  <div
                    aria-hidden
                    onPointerDown={(e) => onBgEdgePointerDown(e, cue)}
                    className="absolute inset-y-0 right-0 flex cursor-ew-resize items-center justify-end"
                    style={{ width: expanded ? '12px' : '10px' }}
                  >
                    <span
                      className="h-[55%] w-1 rounded-full opacity-30 transition-opacity group-hover:opacity-90"
                      style={{ background: BG_HEX }}
                    />
                  </div>
                  {expanded ? (
                    <span className="flex items-center gap-1.5 pr-4">
                      <span
                        className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded border border-rose-300/30 bg-zinc-950/60"
                        aria-hidden
                      >
                        {cue.imageSrc ? (
                          <img src={cue.imageSrc} alt="" className="size-full object-cover" />
                        ) : (
                          <Images className="size-3 text-rose-300/70" />
                        )}
                      </span>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[11px] font-medium leading-tight">
                          {empty ? 'Pick an image' : cue.name}
                        </span>
                        <span className="truncate text-[10px] tabular-nums leading-none opacity-70">
                          {formatTimeFine(cue.time)} · {BG_TRANSITIONS.find((t) => t.id === cue.transition)?.label ?? cue.transition} {cue.duration.toFixed(1)}s
                        </span>
                      </span>
                    </span>
                  ) : (
                    <span className="shrink-0 text-[9px] tabular-nums leading-none opacity-70">
                      {formatTimeFine(cue.time)}
                    </span>
                  )}
                </div>
                {expanded ? (
                  <button
                    type="button"
                    aria-label={`Delete background image change ${cue.name}`}
                    title="Delete this image change"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      onBgDelete(cue.id)
                    }}
                    className={cn(
                      'absolute right-1 top-1 z-10 flex size-7 items-center justify-center rounded-md border border-zinc-950/40 bg-zinc-950/85 text-rose-300 transition-colors hover:border-rose-400 hover:bg-rose-500/25 hover:text-rose-200',
                      isSelected ? 'opacity-90' : 'opacity-60 group-hover:opacity-100',
                    )}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                ) : null}
              </div>
            )
          })}
        </div>

        {/* Playhead + time bubble */}
        <div
          ref={playheadRef}
          className="pointer-events-none absolute inset-y-0 z-40 w-0.5 bg-red-400/90"
          style={{ left: 0 }}
          aria-hidden
        >
          <div className="absolute -left-[3px] top-0 size-2.5 rounded-sm bg-red-400" />
          <span
            ref={bubbleRef}
            className="absolute left-1.5 top-0.5 whitespace-nowrap rounded bg-red-950/85 px-1 text-[9px] font-medium tabular-nums text-red-200"
          >
            0:00.0
          </span>
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*                             the automation lanes                           */
/* -------------------------------------------------------------------------- */

/** How close a keyframe must sit to a time to count as "that" keyframe
 *  (seconds) — selection and drag-retargeting match by time because the
 *  store re-sorts keyframes on every write and objects are replaced. */
const KF_MATCH = 0.02

/** Formats a dial value with the param's own formatter (the automation
 *  editor reads the same language as the panel's sliders). */
function formatParamValue(param: AutomatableParam, v: number): string {
  return param.format ? param.format(v) : String(Math.round(v * 100) / 100)
}

/** A keyframe drag gesture in flight: the dragged keyframe's CURRENT time
 *  (it follows the pointer and re-matches on every move) and the strip
 *  rect snapshot the drag converts pixels against. */
interface KfDragState {
  time: number
  rectLeft: number
  rectW: number
}

/* -------------------------------------------------------------------------- */
/*                          one lane's keyframe strip                         */
/* -------------------------------------------------------------------------- */

interface AutomationStripProps {
  lane: AutomationLane
  param: AutomatableParam
  duration: number
  variant: 'compact' | 'expanded'
  /** The lane is selected: empty-space clicks DROP keys. Unselected strips
   *  (the pop-out editor shows every lane) only select their lane. */
  interactive: boolean
  /** The selected keyframe's time — diamonds within KF_MATCH highlight. */
  selKfTime: number | null
  /** Snap drops + drags to the half-second grid (pop-out editor only). */
  snap: boolean
  /** Compact renders its own playhead; the pop-out shares one global
   *  playhead line across the ruler and every lane. */
  showPlayhead?: boolean
  className?: string
  /** Empty-space pointer down on an INTERACTIVE strip: drop a key at `t`
   *  capturing the curve's value there (the strip starts the drag). */
  onEmptyPointerDown?: (t: number) => void
  /** Empty-space pointer down on a NON-interactive strip: select the lane. */
  onLaneActivate?: () => void
  /** A diamond was pressed: select it (and its lane) in the parent. */
  onKeyPointerDown: (kf: AutomationKeyframe) => void
  /** The drag's write channel: move the keyframe at `fromTime` to `toTime`. */
  onKeyMove: (fromTime: number, toTime: number) => void
}

/**
 * One automation lane's keyframe strip — the violet sweep curve with its
 * diamond keys and the red playhead. One component at two sizes: compact
 * lives in the sidebar's lane editor; expanded fills the pop-out editor
 * where every lane's strip shares one zoomable time ruler. Click empty
 * space to drop a key capturing the curve's value there (so nothing
 * jumps), drag diamonds to retime, tap a diamond to edit its value. The
 * playhead rides the preview clock via direct DOM writes — the rAF loop
 * never re-renders the panel.
 */
function AutomationStrip({
  lane,
  param,
  duration,
  variant,
  interactive,
  selKfTime,
  snap,
  showPlayhead = true,
  className,
  onEmptyPointerDown,
  onLaneActivate,
  onKeyPointerDown,
  onKeyMove,
}: AutomationStripProps) {
  const stripRef = useRef<HTMLDivElement | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<KfDragState | null>(null)
  const expanded = variant === 'expanded'
  const dur = Math.max(0.1, duration)

  /* The playhead line rides the preview clock via direct DOM writes. */
  useEffect(() => {
    if (!showPlayhead) return
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const t = getPreviewControls()?.getTime() ?? 0
      if (playheadRef.current) {
        playheadRef.current.style.left = `${Math.min(100, Math.max(0, (t / dur) * 100))}%`
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [showPlayhead, dur])

  const timeFromClientX = (clientX: number): number | null => {
    const el = stripRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    let t = ((clientX - rect.left) / Math.max(1, rect.width)) * duration
    if (snap) t = Math.round(t / SNAP_STEP) * SNAP_STEP
    return Math.max(0, Math.min(duration, t))
  }

  /** One window-listener drag loop shared by drop-and-shape and diamond
   *  drags: the key re-matches by time on every move so it follows the
   *  pointer across the store's re-sorts. */
  const beginKfDrag = (time: number) => {
    const el = stripRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    dragRef.current = { time, rectLeft: rect.left, rectW: rect.width }
    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      let t = ((ev.clientX - drag.rectLeft) / Math.max(1, drag.rectW)) * duration
      if (snap) t = Math.round(t / SNAP_STEP) * SNAP_STEP
      t = Math.max(0, Math.min(duration, t))
      onKeyMove(drag.time, t)
      drag.time = t
    }
    const onUp = () => {
      dragRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onStripPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-kf-diamond]')) return
    const t = timeFromClientX(e.clientX)
    if (t == null) return
    if (interactive && onEmptyPointerDown) {
      onEmptyPointerDown(t)
      beginKfDrag(t)
    } else {
      onLaneActivate?.()
    }
  }

  const onKfPointerDown = (e: React.PointerEvent, kf: AutomationKeyframe) => {
    e.stopPropagation()
    onKeyPointerDown(kf)
    beginKfDrag(kf.time)
  }

  return (
    <div
      ref={stripRef}
      role="group"
      aria-label={
        interactive
          ? `${param.label} keyframe strip — click to drop a keyframe at that moment, drag diamonds to retime them`
          : `${param.label} keyframe strip — click to select this lane`
      }
      onPointerDown={onStripPointerDown}
      className={cn(
        'relative select-none rounded-lg border touch-none',
        expanded ? 'h-24' : 'h-16',
        interactive
          ? 'cursor-copy border-zinc-800 bg-zinc-950/70'
          : 'cursor-pointer border-zinc-800/70 bg-zinc-950/50 hover:border-zinc-700/80',
        interactive && selKfTime != null && 'border-violet-500/40',
        className,
      )}
    >
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <line x1="0" y1="50" x2="100" y2="50" stroke="#27272a" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        {lane.keyframes.length > 1 ? (
          <polyline
            points={lane.keyframes
              .map((k) => {
                const x = (k.time / dur) * 100
                const span = param.max - param.min || 1
                const y = 100 - ((Math.max(param.min, Math.min(param.max, k.value)) - param.min) / span) * 100
                return `${x},${y}`
              })
              .join(' ')}
            fill="none"
            stroke="#a78bfa"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>
      {lane.keyframes.map((kf, i) => {
        const isSel = selKfTime != null && Math.abs(kf.time - selKfTime) < KF_MATCH
        return (
          <button
            key={`${kf.time}-${i}`}
            data-kf-diamond
            type="button"
            aria-label={`${param.label} keyframe at ${formatTimeFine(kf.time)} holding ${formatParamValue(param, kf.value)} — drag to retime, tap to edit`}
            onPointerDown={(e) => onKfPointerDown(e, kf)}
            className={cn(
              'absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] border transition-colors touch-none',
              expanded ? 'size-3.5' : 'size-3',
            )}
            style={{
              left: `${(kf.time / dur) * 100}%`,
              background: isSel ? '#c4b5fd' : '#8b5cf6',
              borderColor: isSel ? '#ede9fe' : '#6d28d9',
            }}
          />
        )
      })}
      {showPlayhead ? (
        <div
          ref={playheadRef}
          aria-hidden
          className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-red-400/90"
          style={{ left: 0 }}
        />
      ) : null}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*                            the live value readout                          */
/* -------------------------------------------------------------------------- */

/**
 * The selected lane's live readout — the dial's automated value at the
 * playhead, written by rAF directly into the span (never a re-render).
 * Shared by the compact lane editor and the pop-out.
 */
function LaneValueReadout({ lane, param }: { lane: AutomationLane; param: AutomatableParam }) {
  const valueRef = useRef<HTMLSpanElement | null>(null)
  const laneRef = useRef(lane)
  useEffect(() => {
    laneRef.current = lane
  }, [lane])
  useEffect(() => {
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const t = getPreviewControls()?.getTime() ?? 0
      const l = laneRef.current
      if (valueRef.current) {
        const v = evaluateLaneValue(l, t)
        valueRef.current.textContent = v == null ? '—' : formatParamValue(param, v)
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [lane?.id, param])
  return (
    <>
      now: <span ref={valueRef}>—</span>
    </>
  )
}

/* -------------------------------------------------------------------------- */
/*                          the selected key's editor                         */
/* -------------------------------------------------------------------------- */

interface KeyframeEditorProps {
  param: AutomatableParam
  selKf: AutomationKeyframe | null
  duration: number
  /** Drops a key at the playhead capturing the curve's current value. */
  onKeyAtPlayhead: () => void
  /** Patches the SELECTED keyframe (value slider, nudges, At playhead). */
  onPatchKf: (patch: Partial<AutomationKeyframe>) => void
  /** Deletes the selected keyframe (the last one takes the lane). */
  onDeleteKf: () => void
}

/**
 * The selected keyframe's editor — the toolbar (drop a key at the
 * playhead, move/delete the selected one) plus the value slider built
 * from the dial's own range and step. Shared by the compact lane editor
 * and the pop-out.
 */
function KeyframeEditor({ param, selKf, duration, onKeyAtPlayhead, onPatchKf, onDeleteKf }: KeyframeEditorProps) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label="Drop a keyframe at the playhead capturing the curve's current value"
          onClick={onKeyAtPlayhead}
          className="flex h-8 items-center gap-1.5 rounded-md border border-violet-500/40 bg-violet-500/10 px-2 text-[11px] font-medium text-violet-300 transition-colors hover:border-violet-400 hover:bg-violet-500 hover:text-zinc-950"
        >
          <Plus className="size-3" aria-hidden />
          Key at playhead
        </button>
        {selKf ? (
          <>
            <button
              type="button"
              aria-label="Move this keyframe to the playhead"
              onClick={() =>
                onPatchKf({
                  time: Math.max(0, Math.min(duration, getPreviewControls()?.getTime() ?? 0)),
                })
              }
              className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-violet-500/60 hover:text-violet-300"
            >
              <Crosshair className="size-3" aria-hidden />
              At playhead
            </button>
            <button
              type="button"
              aria-label="Delete this keyframe"
              onClick={onDeleteKf}
              className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-rose-400/80 transition-colors hover:border-rose-500/60 hover:text-rose-300"
            >
              <Trash2 className="size-3" aria-hidden />
              Delete key
            </button>
            <span className="ml-auto text-[10px] tabular-nums text-zinc-500">
              key at {formatTimeFine(selKf.time)}
            </span>
          </>
        ) : (
          <span className="ml-auto text-[10px] text-zinc-600">
            Tap a diamond to edit a key
          </span>
        )}
      </div>

      {selKf ? (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <MicroLabel>Key value</MicroLabel>
            <span className="text-[10px] tabular-nums text-violet-300">
              {formatParamValue(param, selKf.value)}
            </span>
          </div>
          <Slider
            aria-label={`${param.label} keyframe value`}
            min={param.min}
            max={param.max}
            step={param.step}
            value={[Math.max(param.min, Math.min(param.max, selKf.value))]}
            onValueChange={(v) => {
              const nv = v[0]
              if (Number.isFinite(nv)) onPatchKf({ value: nv })
            }}
          />
          <div className="flex items-center gap-1.5">
            {[-1, -0.1, 0.1, 1].map((dt) => (
              <button
                key={dt}
                type="button"
                aria-label={`Move the keyframe ${Math.abs(dt)} seconds ${dt < 0 ? 'earlier' : 'later'}`}
                onClick={() =>
                  onPatchKf({
                    time: Math.max(0, Math.min(duration, selKf.time + dt)),
                  })
                }
                className="h-7 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] tabular-nums text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                {dt < 0 ? '−' : '+'}
                {Math.abs(dt) < 1 ? '0.1' : '1'}s
              </button>
            ))}
            <span className="ml-auto text-[10px] leading-snug text-zinc-600">
              linear between keys · holds past the ends
            </span>
          </div>
        </div>
      ) : null}
    </>
  )
}

/** A stable empty lane list — the selector must never fabricate a new
 *  one per render (an unstable snapshot sends React's store subscription
 *  into an infinite re-render loop). */
const EMPTY_LANES: AutomationLane[] = []

/**
 * The automation lanes — numeric dials driven over song time by
 * keyframes. Each lane targets ONE slider anywhere in the app (the
 * Perspective Direction / Depth pair first among them): park the
 * playhead, drop a key, move, drop another — the dial sweeps linearly
 * between keys and holds past the ends. The picker splits the dials into
 * the app's four sections — Style / Color / Filters / Lyrics — matching
 * the look timeline's tracks. Lanes ride the look timeline's master
 * switch and apply AFTER the look sections, so an automated dial sweeps
 * even inside a section's hold. Like the arrangement strip above, the
 * editor pops out: the compact sidebar card gives the quick glance and
 * the Expand button opens a full-width editor where every lane's strip
 * shares one zoomable, scrubbable ruler — with snapping, keyboard
 * nudges and a transport.
 */
function AutomationSection({ duration }: { duration: number }) {
  const config = useStudioStore((s) => s.config)
  const automations = useStudioStore((s) => s.config.timeline.automations)
  const timelineEnabled = useStudioStore((s) => s.config.timeline.enabled)
  const patchTimeline = useStudioStore((s) => s.patchTimeline)
  const addAutomationLane = useStudioStore((s) => s.addAutomationLane)
  const patchAutomationLane = useStudioStore((s) => s.patchAutomationLane)
  const removeAutomationLane = useStudioStore((s) => s.removeAutomationLane)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selKfTime, setSelKfTime] = useState<number | null>(null)
  // The pop-out editor (the automation answer to the arrangement's
  // Expand): every lane on one zoomable, scrubbable ruler.
  const [expanded, setExpanded] = useState(false)
  const [snap, setSnap] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [viewW, setViewW] = useState(320)
  const [playing, setPlaying] = useState(false)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const scrollCleanRef = useRef<(() => void) | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const xpPlayheadRef = useRef<HTMLDivElement | null>(null)

  const lanes = automations ?? EMPTY_LANES

  const lane = lanes.find((l) => l.id === selectedId) ?? null
  const param = lane ? getAutomatableParam(lane.slice, lane.key) : null
  const selKf =
    lane && selKfTime != null
      ? lane.keyframes.find((k) => Math.abs(k.time - selKfTime) < KF_MATCH) ?? null
      : null

  const dur = Math.max(0.1, duration)
  const [pickerSection, setPickerSection] = useState<AutomationSectionId | 'all'>('all')

  /* ------------------------- the picker's dial list ------------------------- */

  // The picker lists only the dials ACTUALLY IN THE PROJECT — the user's
  // ask: "only show the ones that are active in the project … so nothing
  // is turned on or automated accidentally that isn't actually being
  // used". A dial is active when its feature is switched on right now OR
  // a look parked on the look timeline switches it on mid-song; sub-switch
  // dials ("needs Glow on", "needs React to beat" …) also demand their
  // switch. A dial that already carries a lane ALWAYS shows (dimmed) so
  // an existing lane never vanishes from its own picker.
  const activeIds = useMemo(() => activeAutomatableParamIds(config), [config])
  const pickerData = useMemo(() => {
    const hasLane = (prm: AutomatableParam) => lanes.some((l) => l.slice === prm.slice && l.key === prm.key)
    return automatableSections()
      .map((s) => ({
        id: s.id,
        label: s.label,
        groups: s.groups
          .map((group) => ({
            name: group,
            params: AUTOMATABLE_PARAMS.filter(
              (prm) =>
                prm.section === s.id &&
                prm.group === group &&
                (activeIds.has(automationParamId(prm.slice, prm.key)) || hasLane(prm)),
            ),
          }))
          .filter((g) => g.params.length > 0),
      }))
      .filter((s) => s.groups.length > 0)
  }, [activeIds, lanes])

  /* ------------------------------- transport -------------------------------- */

  // The pop-out's play/pause button polls the preview clock's playing state.
  useEffect(() => {
    if (!expanded) return
    const id = window.setInterval(() => setPlaying(getPreviewControls()?.isPlaying() ?? false), 250)
    return () => window.clearInterval(id)
  }, [expanded])

  const toggleTransport = () => {
    const ctl = getPreviewControls()
    if (!ctl) return
    if (ctl.isPlaying()) ctl.pause()
    else ctl.play()
    setPlaying(ctl.isPlaying())
  }

  const seekTo = (t: number) => {
    getPreviewControls()?.seek(clampTime(t, duration))
  }

  /* --------------------- pop-out measurement + rAF clock -------------------- */

  // Measurement + the sideways wheel ride a CALLBACK ref on the scroll
  // container: the portal's content can mount a commit after the
  // `expanded` flip, so an effect keyed on the flip would run while the
  // ref is still null and never re-run. A callback ref fires exactly when
  // the element itself mounts — and its cleanup on unmount.
  const attachScrollRef = useCallback((el: HTMLDivElement | null) => {
    scrollCleanRef.current?.()
    scrollCleanRef.current = null
    scrollRef.current = el
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setViewW(Math.max(1, entry.contentRect.width))
    })
    ro.observe(el)
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    scrollCleanRef.current = () => {
      ro.disconnect()
      el.removeEventListener('wheel', onWheel)
    }
  }, [])

  const contentW = Math.max(viewW, viewW * zoom)
  const pxPerSec = contentW / dur
  const pxPerSecRef = useRef(pxPerSec)
  useEffect(() => {
    pxPerSecRef.current = pxPerSec
  }, [pxPerSec])

  // The pop-out's shared playhead rides the preview clock; while playing
  // and zoomed the lanes auto-follow (the arrangement's convention).
  useEffect(() => {
    if (!expanded) return
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const ctl = getPreviewControls()
      const t = ctl?.getTime() ?? 0
      const px = t * pxPerSecRef.current
      if (xpPlayheadRef.current) xpPlayheadRef.current.style.left = `${px}px`
      const el = scrollRef.current
      if (el && zoom > 1 && ctl?.isPlaying()) {
        const view = el.clientWidth
        if (px < el.scrollLeft + 20) el.scrollLeft = Math.max(0, px - 56)
        else if (px > el.scrollLeft + view - 20) el.scrollLeft = px - view + 56
      }
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [expanded, zoom])

  // Zoom changes re-anchor at the playhead, so zooming dives into where
  // you are; viewW rides along so the anchor also re-runs once the
  // container has actually been measured.
  const centerOnPlayhead = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    if (zoom <= 1) {
      el.scrollLeft = 0
      return
    }
    const t = getPreviewControls()?.getTime() ?? 0
    el.scrollLeft = Math.max(0, t * pxPerSecRef.current - el.clientWidth / 2)
  }, [zoom])

  useEffect(() => {
    if (!expanded) return
    centerOnPlayhead()
  }, [zoom, viewW, expanded, centerOnPlayhead])

  // Clicking / dragging the ruler scrubs the preview to that moment.
  const seekFromClientX = (clientX: number) => {
    const rect = contentRef.current?.getBoundingClientRect()
    if (!rect) return
    seekTo((clientX - rect.left) / pxPerSecRef.current)
  }

  const onRulerPointerDown = (e: React.PointerEvent) => {
    seekFromClientX(e.clientX)
    const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX)
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /* ------------------------------- key writes ------------------------------- */

  /** The dial's value RIGHT NOW (the base look's setting) — a fresh
   *  keyframe captures it so arming an automation never jumps the look. */
  const currentDialValue = (p: AutomatableParam): number => {
    const slice = useStudioStore.getState().config as unknown as Record<string, unknown>
    const obj = slice[p.slice]
    const raw = obj && typeof obj === 'object' ? (obj as Record<string, unknown>)[p.key] : undefined
    const v = Number(raw)
    return Number.isFinite(v) ? Math.max(p.min, Math.min(p.max, v)) : p.min
  }

  /** Drops a keyframe at `t` capturing the curve's value there (or the
   *  dial's current value on an empty lane). */
  const addKeyAt = (l: AutomationLane, p: AutomatableParam, t: number) => {
    const value = Math.max(p.min, Math.min(p.max, evaluateLaneValue(l, t) ?? currentDialValue(p)))
    const next = [...l.keyframes.filter((k) => Math.abs(k.time - t) >= KF_MATCH), { time: t, value }]
    patchAutomationLane(l.id, { keyframes: next })
  }

  /** Moves the keyframe sitting at `fromTime` to `toTime` (the strips'
   *  drag write channel — the key re-matches by time each move so it
   *  follows the pointer across re-sorts). */
  const moveKf = (laneId: string, fromTime: number, toTime: number) => {
    const cur = (useStudioStore.getState().config.timeline.automations ?? EMPTY_LANES).find(
      (l) => l.id === laneId,
    )
    if (!cur) return
    const idx = cur.keyframes.findIndex((k) => Math.abs(k.time - fromTime) < KF_MATCH)
    if (idx < 0) return
    const next = cur.keyframes.map((k, i) => (i === idx ? { ...k, time: Math.max(0, Math.min(duration, toTime)) } : k))
    patchAutomationLane(laneId, { keyframes: next })
  }

  /** Writes the SELECTED keyframe (the value slider, nudges, At playhead). */
  const patchSelKf = (l: AutomationLane, patch: Partial<AutomationKeyframe>) => {
    if (selKfTime == null) return
    const next = l.keyframes.map((k) =>
      Math.abs(k.time - selKfTime) < KF_MATCH ? { ...k, ...patch } : k,
    )
    patchAutomationLane(l.id, { keyframes: next })
    if (patch.time != null) setSelKfTime(patch.time)
  }

  /** Deletes the selected keyframe; the LAST keyframe takes the lane with
   *  it — a lane with no keys can never drive anything again. */
  const deleteSelKf = (l: AutomationLane) => {
    if (selKfTime == null) return
    const rest = l.keyframes.filter((k) => Math.abs(k.time - selKfTime) >= KF_MATCH)
    if (rest.length === 0) {
      removeAutomationLane(l.id)
      setSelectedId(null)
      setSelKfTime(null)
      toast.success('Lane removed', {
        description: 'Its last keyframe was deleted — a lane with no keys cannot drive a dial.',
      })
      return
    }
    patchAutomationLane(l.id, { keyframes: rest })
    setSelKfTime(null)
  }

  /** Drops a key on `l` at `t` and selects it — the strips' drop channel. */
  const dropKey = (l: AutomationLane, t: number) => {
    const p = getAutomatableParam(l.slice, l.key)
    if (!p) return
    addKeyAt(l, p, t)
    setSelKfTime(t)
  }

  /** The per-lane handler set handed to every strip (the compact editor
   *  wires the selected lane's; the pop-out builds one per lane row). */
  const laneHandlers = (l: AutomationLane) => ({
    onEmptyPointerDown: (t: number) => dropKey(l, t),
    onLaneActivate: () => {
      setSelectedId(l.id)
      setSelKfTime(null)
    },
    onKeyPointerDown: (kf: AutomationKeyframe) => {
      setSelectedId(l.id)
      setSelKfTime(kf.time)
    },
    onKeyMove: (from: number, to: number) => {
      moveKf(l.id, from, to)
      setSelKfTime(to)
    },
  })

  /* -------------------------------- picker ---------------------------------- */

  const addLane = (p: AutomatableParam) => {
    const t = Math.max(0, Math.min(duration, getPreviewControls()?.getTime() ?? 0))
    const laneNew: AutomationLane = {
      id: newAutomationLaneId(),
      slice: p.slice,
      key: p.key,
      keyframes: sortKeyframes([{ time: t, value: currentDialValue(p) }]),
      enabled: true,
    }
    addAutomationLane(laneNew)
    setSelectedId(laneNew.id)
    setSelKfTime(t)
    setPickerOpen(false)
    if (!timelineEnabled) patchTimeline({ enabled: true })
    toast.success(`${p.label} automation armed`, {
      description: `A keyframe at ${formatTimeFine(t)} holds the dial's current value — park the playhead elsewhere and tap the strip to drop more keys; the dial sweeps between them.`,
    })
  }

  /* ------------------------ pop-out keyboard shelf -------------------------- */

  const onAutoDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tgt = e.target as HTMLElement
    if (
      tgt.tagName === 'INPUT' ||
      tgt.tagName === 'TEXTAREA' ||
      tgt.tagName === 'SELECT' ||
      tgt.isContentEditable ||
      tgt.closest('[role="slider"]')
    ) {
      return
    }
    if (!lane || !param) return
    // stopPropagation keeps the preview's window-level handlers out (they
    // listen on window, which fires AFTER React's root listener —
    // preventDefault alone would still let them run). Space is deliberately
    // NOT handled here: the window handler already toggles transport
    // everywhere (and ignores typing targets).
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && selKf) {
      e.preventDefault()
      e.stopPropagation()
      const dt = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 0.1)
      patchSelKf(lane, { time: Math.max(0, Math.min(duration, selKf.time + dt)) })
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selKf) {
      e.preventDefault()
      e.stopPropagation()
      deleteSelKf(lane)
    }
  }

  /* --------------------------------- view ----------------------------------- */

  const tickStep = pickTickStep(pxPerSec)
  const tickCount = Math.floor(duration / tickStep)
  const ticks: number[] = []
  for (let i = 0; i <= tickCount; i++) ticks.push(i * tickStep)

  return (
    <section
      className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3"
      aria-label="Automation lanes"
    >
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Waypoints className="size-3.5 text-violet-400" aria-hidden />
          <MicroLabel className="text-violet-300/80">Automation</MicroLabel>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="Open the automation editor in a large view with zoom, snapping and keyboard nudges"
            title="Expand — author the automation lanes at full width"
            onClick={() => setExpanded(true)}
            className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-violet-500/60 hover:text-violet-300"
          >
            <Maximize2 className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Add an automation lane for a slider"
            title="Automate a slider — drive it over song time with keyframes"
            onClick={() => setPickerOpen(true)}
            className="flex h-8 items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-2.5 text-xs font-semibold text-violet-300 transition-colors hover:border-violet-400 hover:bg-violet-500 hover:text-zinc-950"
          >
            <Plus className="size-3.5" aria-hidden />
            Add lane
          </button>
        </div>
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        Drive a dial over song time: drop keyframes on a lane&apos;s strip and
        the dial sweeps between them — every numeric slider across the
        Style, Color, Filters and Lyrics sections (perspective direction
        and depth, the pulse image, sensitivities, sizes, the filter
        dials). Rides the look timeline&apos;s switch above (and bakes into
        every export). Hit Expand for the full-width editor.
      </p>

      {lanes.length === 0 ? (
        <p className="text-[10px] leading-snug text-zinc-600">
          No automation yet. Add a lane, park the playhead, and tap its strip
          wherever the dial should hold a new value.
        </p>
      ) : (
        <div className="space-y-1" role="list" aria-label="Automation lanes">
          {lanes.map((l) => {
            const p = getAutomatableParam(l.slice, l.key)
            const isSelected = l.id === selectedId
            return (
              <div
                key={l.id}
                role="listitem"
                className={cn(
                  'flex items-center gap-1.5 rounded-lg border px-2 py-1.5 transition-colors',
                  isSelected ? 'border-violet-400/70 bg-violet-500/10' : 'border-zinc-800 bg-zinc-950/60',
                )}
              >
                <button
                  type="button"
                  aria-label={`${p?.label ?? `${l.slice}.${l.key}`} automation lane, ${l.keyframes.length} keyframes — select it`}
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSelectedId(isSelected ? null : l.id)
                    setSelKfTime(null)
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="flex items-center gap-1.5 truncate text-xs text-zinc-200">
                    <span
                      className={cn(
                        'size-2 shrink-0 rounded-full',
                        l.enabled ? 'bg-violet-400' : 'bg-zinc-600',
                      )}
                      aria-hidden
                    />
                    {p?.label ?? `${l.slice}.${l.key}`}
                  </span>
                  <span className="ml-auto shrink-0 text-[10px] tabular-nums text-zinc-500">
                    {l.keyframes.length} key{l.keyframes.length === 1 ? '' : 's'}
                    {l.enabled ? '' : ' · muted'}
                  </span>
                </button>
                <Switch
                  aria-label={`${p?.label ?? l.key} automation on/off — muted hands the dial back to the base look`}
                  checked={l.enabled}
                  onCheckedChange={(enabled) => patchAutomationLane(l.id, { enabled })}
                />
                <button
                  type="button"
                  aria-label={`Delete the ${p?.label ?? l.key} automation lane`}
                  title="Delete this lane"
                  onClick={() => {
                    removeAutomationLane(l.id)
                    if (isSelected) {
                      setSelectedId(null)
                      setSelKfTime(null)
                    }
                  }}
                  className="flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-300"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* The selected lane's keyframe editor (compact) */}
      {lane && param ? (
        <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/50 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[11px] font-medium text-zinc-200">{param.label}</span>
            <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
              <LaneValueReadout lane={lane} param={param} />
            </span>
          </div>

          <AutomationStrip
            lane={lane}
            param={param}
            duration={duration}
            variant="compact"
            interactive
            selKfTime={selKfTime}
            snap={false}
            onEmptyPointerDown={(t) => dropKey(lane, t)}
            onKeyPointerDown={(kf) => setSelKfTime(kf.time)}
            onKeyMove={(from, to) => {
              moveKf(lane.id, from, to)
              setSelKfTime(to)
            }}
          />

          <KeyframeEditor
            param={param}
            selKf={selKf}
            duration={duration}
            onKeyAtPlayhead={() => {
              const t = Math.max(0, Math.min(duration, getPreviewControls()?.getTime() ?? 0))
              dropKey(lane, t)
            }}
            onPatchKf={(patch) => patchSelKf(lane, patch)}
            onDeleteKf={() => deleteSelKf(lane)}
          />
        </div>
      ) : null}

      {lanes.length > 0 && !timelineEnabled ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-2 text-[10px] leading-snug text-amber-200/80">
          The timeline is switched off — automations ride the same switch, so
          the dials hold their base values until you enable it above.
        </p>
      ) : null}

      {/* The picker — the dials ACTUALLY IN THE PROJECT (feature switched
          on right now or held by a look on the look timeline), organized
          by the app's sections (Style / Color / Filters / Lyrics) and each
          tab's own card groups; dials that already carry a lane are dimmed. */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="dark w-[calc(100vw-2rem)] max-w-md rounded-xl border-zinc-800 bg-zinc-950 p-4 sm:w-full">
          <DialogHeader className="gap-1">
            <DialogTitle className="flex items-center gap-2 text-sm text-zinc-100">
              <Waypoints className="size-4 text-violet-400" aria-hidden />
              Automate a slider
            </DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              Pick a dial to drive over song time. The lane starts with one
              keyframe holding the dial&apos;s current value at the playhead —
              add keys along the strip and the dial sweeps between them.
              Only the dials actually IN the project are listed — switched
              on right now or held by a look on the look timeline — so
              nothing gets automated that isn&apos;t playing.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter the dial list by section">
            <button
              type="button"
              aria-pressed={pickerSection === 'all'}
              onClick={() => setPickerSection('all')}
              className={cn(
                'h-7 rounded-md border px-2.5 text-[11px] font-medium transition-colors',
                pickerSection === 'all'
                  ? 'border-violet-400/70 bg-violet-500/15 text-violet-200'
                  : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
              )}
            >
              All
            </button>
            {pickerData.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={pickerSection === s.id}
                onClick={() => setPickerSection(s.id)}
                className={cn(
                  'h-7 rounded-md border px-2.5 text-[11px] font-medium transition-colors',
                  pickerSection === s.id
                    ? 'border-violet-400/70 bg-violet-500/15 text-violet-200'
                    : 'border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className="slim-scrollbar max-h-[52vh] space-y-3 overflow-y-auto pr-1">
            {pickerData
              .filter((s) => pickerSection === 'all' || s.id === pickerSection)
              .map((s) => (
              <div key={s.id} className="space-y-2">
                {pickerSection === 'all' ? (
                  <div className="flex items-center gap-2 pt-1" aria-hidden>
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-violet-300/90">
                      {s.label}
                    </span>
                    <span className="h-px flex-1 bg-zinc-800" />
                  </div>
                ) : null}
                {s.groups.map((group) => (
                  <div key={group.name} className="space-y-1">
                    <MicroLabel className="text-zinc-500">{group.name}</MicroLabel>
                    {group.params.map((prm) => {
                      const taken = lanes.some((l) => l.slice === prm.slice && l.key === prm.key)
                      return (
                        <button
                          key={automationParamId(prm.slice, prm.key)}
                          type="button"
                          disabled={taken}
                          aria-label={
                            taken
                              ? `${prm.label} already has an automation lane`
                              : `Automate ${prm.label} — ${prm.hint}`
                          }
                          onClick={() => addLane(prm)}
                          className={cn(
                            'flex w-full flex-col gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors',
                            taken
                              ? 'border-zinc-900 bg-zinc-950/60 opacity-45'
                              : 'border-zinc-800 bg-zinc-900/60 hover:border-violet-500/60 hover:bg-violet-500/10',
                          )}
                        >
                          <span className="text-xs font-medium text-zinc-200">{prm.label}</span>
                          <span className="text-[10px] leading-snug text-zinc-500">
                            {taken ? 'already automated' : prm.hint}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            ))}
            {pickerData.filter((s) => pickerSection === 'all' || s.id === pickerSection).length === 0 ? (
              <p className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-2.5 py-2 text-[11px] leading-snug text-zinc-400">
                Nothing here yet — switch a feature on (or park a look that
                uses it on the look timeline) and its dials join the list.
              </p>
            ) : null}
            <p className="px-1 pb-1 pt-1 text-[10px] leading-snug text-zinc-600">
              Dials join this list when their feature is on — right now or
              inside a look on the look timeline. Sub-switch dials ("needs
              Glow on", "needs React to beat" …) also wait for their switch.
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* --------------------- the expanded automation editor --------------------- */}

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent
          onKeyDown={onAutoDialogKeyDown}
          className="dark flex h-[100dvh] w-screen flex-col gap-3 overflow-y-auto rounded-none border-0 bg-background p-3 text-foreground sm:h-[min(800px,94vh)] sm:w-[min(1240px,96vw)] sm:max-w-[calc(100vw-2rem)] sm:overflow-hidden sm:rounded-xl sm:border sm:p-5"
        >
          <DialogHeader className="shrink-0 gap-1">
            <DialogTitle className="flex items-center gap-2 text-base text-zinc-100">
              <Waypoints className="size-4 text-violet-400" aria-hidden />
              Automate sliders along the song
            </DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              Every lane drives ONE dial with keyframes: park the playhead on
              the ruler, click the selected lane&apos;s strip to drop a key,
              move and drop another — the dial sweeps linearly between keys
              and holds past the ends. Zoom in for surgical placement, snap
              keys to the half-second grid, drag diamonds to retime, tap one
              to set its value below. Automations ride the timeline&apos;s
              master switch and exports sweep the exact same frames as this
              preview.
            </DialogDescription>
          </DialogHeader>

          {/* Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="Add an automation lane for a slider"
              onClick={() => setPickerOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 text-xs font-semibold text-violet-300 transition-colors hover:border-violet-400 hover:bg-violet-500 hover:text-zinc-950"
            >
              <Plus className="size-3.5" aria-hidden />
              Add lane
            </button>

            <button
              type="button"
              aria-label={playing ? 'Pause the preview' : 'Play the preview'}
              onClick={toggleTransport}
              className="flex size-9 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
            >
              {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
            </button>

            <span className="mx-1 h-6 w-px bg-zinc-800" aria-hidden />

            <div className="flex items-center gap-1.5" role="group" aria-label="Automation editor zoom">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(1, z - 1))}
                className="flex size-8 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <ZoomOut className="size-3.5" aria-hidden />
              </button>
              <Slider
                className="w-28"
                aria-label="Automation editor zoom"
                min={1}
                max={12}
                step={0.25}
                value={[zoom]}
                onValueChange={(v) => setZoom(v[0] ?? 1)}
              />
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(12, z + 1))}
                className="flex size-8 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <ZoomIn className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Zoom to fit the whole song"
                onClick={() => setZoom(1)}
                className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Scan className="size-3.5" aria-hidden />
                Fit
              </button>
              <span className="w-9 text-right text-[10px] tabular-nums text-zinc-500">{Number(zoom.toFixed(2))}×</span>
            </div>

            <span className="mx-1 h-6 w-px bg-zinc-800" aria-hidden />

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              Snap {SNAP_STEP}s
              <Switch
                checked={snap}
                onCheckedChange={setSnap}
                aria-label="Snap keyframe drops and drags to a half-second grid"
              />
            </label>

            <div className="ml-auto flex items-center gap-2">
              {lane && param ? (
                <span className="hidden items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 sm:flex">
                  <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-violet-400" aria-hidden />
                  <span className="max-w-[220px] truncate font-semibold">Editing: {param.label}</span>
                </span>
              ) : null}
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                Timeline
                <Switch
                  checked={timelineEnabled}
                  onCheckedChange={(enabled) => patchTimeline({ enabled })}
                  aria-label="Enable look timeline"
                />
              </span>
            </div>
          </div>

          {/* The lanes — one zoomable, scrubbable ruler above every strip */}
          <div
            ref={attachScrollRef}
            className="slim-scrollbar shrink-0 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950/40 sm:flex-1"
          >
            <div ref={contentRef} className="relative py-2" style={{ width: `${contentW}px` }}>
              {/* Ruler */}
              <div
                role="group"
                aria-label="Time ruler — click or drag to scrub the preview"
                onPointerDown={onRulerPointerDown}
                className="relative mb-2 h-6 cursor-crosshair select-none"
              >
                {ticks.map((t) => (
                  <div key={t} className="absolute top-0 h-full" style={{ left: `${t * pxPerSec}px` }} aria-hidden>
                    <div className="h-3 w-px bg-zinc-800" />
                    <span className="absolute left-1 top-0.5 text-[10px] tabular-nums text-zinc-600">
                      {formatTime(t)}
                    </span>
                  </div>
                ))}
              </div>

              {lanes.length === 0 ? (
                <div className="mx-2 flex h-28 items-center justify-center rounded-lg border border-dashed border-zinc-800 px-4 text-center text-[11px] leading-snug text-zinc-600">
                  No automation lanes yet — hit Add lane and pick a dial to
                  drive over song time (the Perspective Direction and Depth
                  dials lead the list).
                </div>
              ) : (
                <div className="space-y-2 pb-1">
                  {lanes.map((l) => {
                    const p = getAutomatableParam(l.slice, l.key)
                    const isSel = l.id === selectedId
                    if (!p) return null
                    return (
                      <div key={l.id} className="space-y-1">
                        <div className="flex items-center gap-2 px-0.5">
                          <button
                            type="button"
                            aria-label={`${p.label} automation lane, ${l.keyframes.length} keyframes — ${isSel ? 'deselect it' : 'select it'}`}
                            aria-pressed={isSel}
                            onClick={() => {
                              setSelectedId(isSel ? null : l.id)
                              setSelKfTime(null)
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span
                              className={cn('size-2 shrink-0 rounded-full', l.enabled ? 'bg-violet-400' : 'bg-zinc-600')}
                              aria-hidden
                            />
                            <span className={cn('truncate text-xs', isSel ? 'font-medium text-violet-200' : 'text-zinc-200')}>
                              {p.label}
                            </span>
                            <span className="shrink-0 text-[10px] tabular-nums text-zinc-500">
                              {l.keyframes.length} key{l.keyframes.length === 1 ? '' : 's'}
                              {l.enabled ? '' : ' · muted'}
                            </span>
                          </button>
                          <Switch
                            aria-label={`${p.label} automation on/off — muted hands the dial back to the base look`}
                            checked={l.enabled}
                            onCheckedChange={(enabled) => patchAutomationLane(l.id, { enabled })}
                          />
                          <button
                            type="button"
                            aria-label={`Delete the ${p.label} automation lane`}
                            title="Delete this lane"
                            onClick={() => {
                              removeAutomationLane(l.id)
                              if (isSel) {
                                setSelectedId(null)
                                setSelKfTime(null)
                              }
                            }}
                            className="flex size-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-300"
                          >
                            <Trash2 className="size-3.5" aria-hidden />
                          </button>
                        </div>
                        <AutomationStrip
                          lane={l}
                          param={p}
                          duration={duration}
                          variant="expanded"
                          interactive={isSel}
                          selKfTime={selKfTime}
                          snap={snap}
                          showPlayhead={false}
                          className={isSel ? 'border-violet-500/50 shadow-[0_0_0_1px_rgba(139,92,246,0.35)]' : undefined}
                          {...laneHandlers(l)}
                        />
                      </div>
                    )
                  })}
                </div>
              )}

              {/* The shared playhead across the ruler and every lane */}
              <div
                ref={xpPlayheadRef}
                aria-hidden
                className="pointer-events-none absolute inset-y-2 z-20 w-0.5 bg-red-400/90"
                style={{ left: 0 }}
              />
            </div>
          </div>

          {/* Legend + shortcuts */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-500">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-red-400" aria-hidden />
              playhead
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 rotate-45 rounded-[1px] bg-[#8b5cf6]" aria-hidden />
              keyframe
            </span>
            <span className="ml-auto hidden md:inline">
              Click a selected lane&apos;s strip to drop a key · drag diamonds
              to retime · tap a diamond to edit its value · Arrows nudge the
              selected key ±0.1s (Shift ±1s) · Delete removes it · Space
              play/pause
            </span>
          </div>

          {/* The selected keyframe's editor */}
          {lane && param ? (
            <div className="shrink-0 space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-[11px] font-medium text-zinc-200">{param.label}</span>
                <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                  <LaneValueReadout lane={lane} param={param} />
                </span>
              </div>
              <KeyframeEditor
                param={param}
                selKf={selKf}
                duration={duration}
                onKeyAtPlayhead={() => {
                  const t = Math.max(0, Math.min(duration, getPreviewControls()?.getTime() ?? 0))
                  dropKey(lane, t)
                }}
                onPatchKf={(patch) => patchSelKf(lane, patch)}
                onDeleteKf={() => deleteSelKf(lane)}
              />
            </div>
          ) : (
            <div className="flex shrink-0 items-center rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-3 text-[11px] leading-snug text-zinc-600">
              Select a lane (click its name or strip) to drop keys and edit
              them — the violet curve sketches each lane&apos;s sweep.
            </div>
          )}

          {lanes.length > 0 && !timelineEnabled ? (
            <p className="shrink-0 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-2 text-[10px] leading-snug text-amber-200/80">
              The timeline is switched off — automations ride the same switch,
              so the dials hold their base values until you enable it
              (toolbar, right).
            </p>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*                          the background cue editor                         */
/* -------------------------------------------------------------------------- */

/**
 * One Background lane cue: the picture it swaps in, the moment it starts,
 * how the new picture arrives (the seven transitions the renderer
 * implements) and how long the swap takes. Rendered wherever the cue is
 * being edited — the sidebar card (compact) and the expanded dialog —
 * with the rose accent the Background section carries everywhere else.
 */
function BackgroundCueEditor({
  cue,
  duration,
  bgModeOn,
  onPatch,
  onRemove,
  surface = 'compact',
}: {
  cue: BackgroundImageChange
  duration: number
  /** True while the Background mode is 'image' — otherwise the cue rests
   *  (still fully editable; the hint explains when it plays). */
  bgModeOn: boolean
  onPatch: (partial: Partial<Omit<BackgroundImageChange, 'id'>>) => void
  onRemove: () => void
  /** Where the editor is mounted. The expanded dialog's copy marks itself
   *  so the strip's Editing badge (and the chip's Enter key) can scroll it
   *  into view — it renders below the fold whenever the window runs short. */
  surface?: 'compact' | 'expanded'
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  // The chain's first picture — the framing box previews it when this cue
  // has no picture of its own yet.
  const baseImageSrc = useStudioStore((s) => s.config.background.imageSrc)

  const pickFile = async (file: File | undefined | null) => {
    if (!file) return
    if (file.type === 'image/gif') {
      toast.error('GIFs play through the Video background mode', {
        description: 'Pick a still image (PNG, JPG, WebP, AVIF) for the cue.',
      })
      return
    }
    if (!file.type.startsWith('image/')) {
      toast.error('That file is not an image', {
        description: 'The cue needs a still picture — PNG, JPG, WebP or AVIF.',
      })
      return
    }
    try {
      const imageSrc = await fileToDataUrl(file)
      onPatch({ imageSrc })
      toast.success('Picture loaded into the cue')
    } catch {
      toast.error('Could not read that file')
    }
  }

  const nudge = (dt: number) => onPatch({ time: clampTime(cue.time + dt, duration) })

  return (
    <section
      className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3"
      aria-label="Background image change editor"
      data-editor-surface={surface === 'expanded' ? 'bg-expanded' : 'bg-compact'}
    >
      <div className="flex h-5 items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className={cn('size-2 rounded-full', BG_DOT)} aria-hidden />
          <MicroLabel className="text-zinc-400">Background image</MicroLabel>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label="Jump the playhead to this image change"
            onClick={() => {
              const ctl = getPreviewControls()
              if (ctl) ctl.seek(clampTime(cue.time, duration))
            }}
            className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
          >
            <Crosshair className="size-3" aria-hidden />
            Jump
          </button>
          <button
            type="button"
            aria-label="Delete this image change"
            onClick={onRemove}
            className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-rose-400/80 transition-colors hover:border-rose-500/60 hover:text-rose-300"
          >
            <Trash2 className="size-3.5" aria-hidden />
            Delete
          </button>
        </div>
      </div>

      <div className="space-y-1">
        <MicroLabel>Name</MicroLabel>
        <input
          type="text"
          value={cue.name}
          aria-label="Image change name"
          onChange={(e) => onPatch({ name: e.target.value })}
          className="h-9 w-full rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm text-zinc-200 outline-none focus:border-rose-500/60"
        />
      </div>

      {/* The cue's picture */}
      <div className="space-y-1">
        <MicroLabel>Picture</MicroLabel>
        {cue.imageSrc ? (
          <div className="flex items-center gap-2">
            <img
              src={cue.imageSrc}
              alt="The picture this cue swaps in"
              className="h-16 w-28 shrink-0 rounded-md border border-zinc-800 object-cover"
            />
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                aria-label="Replace this cue's picture"
                onClick={() => fileRef.current?.click()}
                className="flex h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[11px] text-zinc-300 transition-colors hover:border-rose-500/60 hover:text-rose-200"
              >
                <ImagePlus className="size-3.5" aria-hidden />
                Replace
              </button>
              <button
                type="button"
                aria-label="Remove this cue's picture — the cue holds the previous picture until a new one is picked"
                onClick={() => onPatch({ imageSrc: '' })}
                className="flex h-8 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[11px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Remove
              </button>
            </div>
          </div>
        ) : (
          <ImageDropzone
            label="Choose the image"
            hint="PNG · JPG · WebP · AVIF"
            accent="rose"
            ariaLabel="Choose the image this cue swaps in"
            onClick={() => fileRef.current?.click()}
          />
        )}
        <input
          ref={fileRef}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp,image/avif"
          aria-label="Background cue image file"
          onChange={(e) => {
            void pickFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>

      {/* The picture's OWN framing — every image in the chain keeps its
          own focal point (the dialog is modal, so the preview's own drag
          surface is unreachable while arranging; this is the same move /
          zoom, same cover-fit mapping, writing the cue's x / y / scale).
          Fields the cue hasn't claimed inherit the base framing; the reset
          hands them back. */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <MicroLabel>Framing</MicroLabel>
          {cue.imageSrc && (cue.x !== undefined || cue.y !== undefined || cue.scale !== undefined) ? (
            <button
              type="button"
              aria-label="Drop this picture's own framing — follow the Background tab's base framing again"
              onClick={() => onPatch({ x: undefined, y: undefined, scale: undefined })}
              className="flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] text-zinc-400 transition-colors hover:border-rose-500/60 hover:text-rose-200"
            >
              <RotateCcw className="size-3" aria-hidden />
              Follow base
            </button>
          ) : null}
        </div>
        <BgCueFraming
          src={cue.imageSrc || baseImageSrc || ''}
          cueId={cue.imageSrc ? cue.id : undefined}
          cueFraming={cue.imageSrc ? { x: cue.x, y: cue.y, scale: cue.scale } : undefined}
        />
        <p className="text-[10px] leading-snug text-zinc-600">
          {cue.imageSrc
            ? 'Drag to move · corner or scroll to zoom — this picture keeps its own framing. Untouched it follows the base image\'s framing; move it here to give it a focal point of its own.'
            : "The base image's framing, editable here. Pick this cue's own picture first and it gets a framing of its own."}
        </p>
      </div>

      {/* Starts at + nudges + playhead */}
      <div className="space-y-1">
        <MicroLabel>Starts at</MicroLabel>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="number"
            min={0}
            max={duration}
            step={0.1}
            value={Number(cue.time.toFixed(2))}
            aria-label="Image change start time in seconds"
            onChange={(e) => {
              const v = Number(e.target.value)
              if (Number.isFinite(v)) onPatch({ time: clampTime(v, duration) })
            }}
            className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-rose-500/60"
          />
          {[-1, -0.1, 0.1, 1].map((dt) => (
            <button
              key={dt}
              type="button"
              aria-label={`Move the image change ${Math.abs(dt)} seconds ${dt < 0 ? 'earlier' : 'later'}`}
              onClick={() => nudge(dt)}
              className="h-8 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] tabular-nums text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
            >
              {dt < 0 ? '−' : '+'}
              {Math.abs(dt) < 1 ? '0.1' : '1'}s
            </button>
          ))}
          <button
            type="button"
            aria-label="Set this image change to the current playhead"
            onClick={() => {
              const ctl = getPreviewControls()
              onPatch({ time: clampTime(ctl?.getTime() ?? cue.time, duration) })
            }}
            className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-rose-500/60 hover:text-rose-300"
          >
            <Crosshair className="size-3" aria-hidden />
            At playhead
          </button>
        </div>
      </div>

      {/* The transition picker */}
      <div className="space-y-1">
        <MicroLabel>Transition</MicroLabel>
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="How the new picture arrives">
          {BG_TRANSITIONS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-label={`${t.label} transition — ${t.hint}`}
              aria-pressed={cue.transition === t.id}
              title={t.hint}
              onClick={() => onPatch({ transition: t.id })}
              className={cn(
                'h-8 rounded-md border text-[11px] transition-colors',
                cue.transition === t.id
                  ? 'border-rose-400 bg-rose-500/20 font-semibold text-rose-200'
                  : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* The swap's length */}
      <SliderRow
        label="Transition length"
        value={cue.duration}
        min={0.1}
        max={6}
        step={0.1}
        onChange={(v) => onPatch({ duration: v })}
        format={(v) => `${v.toFixed(1)}s`}
      />
      <p className="text-[10px] leading-snug text-zinc-600">
        The swap runs {cue.duration.toFixed(1)}s from{' '}
        {formatTimeFine(cue.time)} and settles at{' '}
        {formatTimeFine(cue.time + cue.duration)} — the previous picture
        {cue.transition === 'fade' || cue.transition === 'zoom' || cue.transition === 'blur'
          ? ' stays put underneath while the new one arrives over it.'
          : ' pushes out as the new one slides in.'}
      </p>

      {!bgModeOn ? (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-2.5 py-2 text-[10px] leading-snug text-rose-200/80">
          The Background mode is not Image right now — this cue (and the
          whole lane) rests until the Background mode is Image again.
        </p>
      ) : null}
    </section>
  )
}

/* -------------------------------------------------------------------------- */
/*                                   the tab                                  */
/* -------------------------------------------------------------------------- */

/**
 * Look timeline — the arrangement tab. Four independent element tracks
 * (Style / Color / Filters / Title card): capture the CURRENT look of one
 * track (or all four at once) at the playhead, drop it anywhere, and that
 * element switches at that moment while the others keep playing. The
 * sidebar strip gives the quick glance; the Expand button opens a
 * full-width editor with zoom, snapping, a section list, keyboard nudges
 * and a roomy editor — for actually arranging the timeline.
 */
export function TimelineTab() {
  const timeline = useStudioStore((s) => s.config.timeline)
  const background = useStudioStore((s) => s.config.background)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const patchTimeline = useStudioStore((s) => s.patchTimeline)
  const patchBackground = useStudioStore((s) => s.patchBackground)
  const addLookSection = useStudioStore((s) => s.addLookSection)
  const patchLookSection = useStudioStore((s) => s.patchLookSection)
  const removeLookSection = useStudioStore((s) => s.removeLookSection)
  const shiftLookTimeline = useStudioStore((s) => s.shiftLookTimeline)
  const addBackgroundImageChange = useStudioStore((s) => s.addBackgroundImageChange)
  const patchBackgroundImageChange = useStudioStore((s) => s.patchBackgroundImageChange)
  const removeBackgroundImageChange = useStudioStore((s) => s.removeBackgroundImageChange)

  const [selected, setSelected] = useState<SectionRef | null>(null)
  const [bgSelectedId, setBgSelectedId] = useState<string | null>(null)
  const [active, setActive] = useState<Record<TimelineSection, string | null>>(EMPTY_ACTIVE)
  const [bgActiveId, setBgActiveId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(true)
  const [seekSignal, setSeekSignal] = useState(0)
  const [playing, setPlaying] = useState(false)

  const duration = audioMeta?.duration && audioMeta.duration > 0.5 ? audioMeta.duration : FALLBACK_DURATION
  const tracks = timeline.tracks
  const linked = timeline.linkTracks
  const bgCues = useMemo(() => background.imageChanges ?? [], [background.imageChanges])
  const bgModeOn = background.mode === 'image'
  const bgSelected = bgSelectedId ? bgCues.find((c) => c.id === bgSelectedId) ?? null : null
  const totalCount = TIMELINE_SECTION_ORDER.reduce((n, s) => n + tracks[s].length, 0)
  const selTrack = selected?.track ?? null
  const selSection = selected ? tracks[selected.track].find((c) => c.id === selected.id) ?? null : null
  // The selected section's hold: from its start until its explicit early
  // end — or, when none is set, until the next section on the SAME track
  // (the lane's last block rides to the song's end).
  const selList = selTrack ? tracks[selTrack] : []
  const selIndex = selSection ? selList.findIndex((c) => c.id === selSection.id) : -1
  const selIsLast = selSection ? selIndex === selList.length - 1 : false
  // The selected section's natural boundary: the next block on its lane,
  // or the song's end for the lane's last block. An explicit early end
  // (any block may carry one) clamps to this.
  const selNaturalEnd = selSection ? (selIsLast ? duration : selList[selIndex + 1].time) : 0
  const selectedEnd = selSection
    ? selSection.end != null
      ? Math.min(selSection.end, selNaturalEnd)
      : selNaturalEnd
    : 0
  const selectedSpan = selSection ? Math.max(0, selectedEnd - selSection.time) : 0
  // Is the SELECTED block the one playing under the playhead right now —
  // and when not, what IS playing on its lane (the editors' status box
  // names it, so "is that what's changing when I make adjustments?" has
  // an in-place answer).
  const selIsLive =
    !!selSection && !!selTrack && timeline.enabled && active[selTrack] === selSection.id
  const selLaneLiveName = selTrack
    ? timeline.enabled && active[selTrack]
      ? tracks[selTrack].find((c) => c.id === active[selTrack])?.name ?? null
      : null
    : null

  /* ------------------------------- transport ------------------------------- */

  // The dialog's play/pause button polls the preview clock's playing state.
  useEffect(() => {
    if (!expanded) return
    const id = window.setInterval(() => setPlaying(getPreviewControls()?.isPlaying() ?? false), 250)
    return () => window.clearInterval(id)
  }, [expanded])

  const toggleTransport = useCallback(() => {
    const ctl = getPreviewControls()
    if (!ctl) return
    if (ctl.isPlaying()) ctl.pause()
    else ctl.play()
    setPlaying(ctl.isPlaying())
  }, [])

  const seekTo = useCallback(
    (t: number) => {
      const ctl = getPreviewControls()
      if (ctl) ctl.seek(clampTime(t, duration))
      setSeekSignal((s) => s + 1)
    },
    [duration],
  )

  const onSectionPatch = useCallback(
    (track: TimelineSection, id: string, partial: Partial<Omit<LookSection, 'id'>>) => {
      patchLookSection(track, id, partial)
    },
    [patchLookSection],
  )

  const onShiftAll = useCallback(
    (track: TimelineSection, id: string, targetTime: number) => {
      shiftLookTimeline(track, id, targetTime)
    },
    [shiftLookTimeline],
  )

  /** Link / unlink the four lanes: linked, dragging or nudging any block
   *  slides all four tracks together; unlinked, each lane moves alone. */
  const toggleLinked = (next: boolean) => {
    patchTimeline({ linkTracks: next })
    toast.success(next ? 'Tracks linked — all four lanes move together' : 'Tracks unlinked — each lane moves alone', {
      description: next
        ? 'Drag any block and every block on all four lanes slides by the same amount — the arrangement moves as one. Unlink to copy a single element with Alt-drag.'
        : 'Blocks move within their own lane again — drag, trim and copy one element at a time.',
    })
  }

  /** Sets the selected section's early end (null = hold to the next
   *  block on its lane, or to the song's end for the lane's last block).
   *  The end never crosses the section's own start nor the next block's
   *  start — a trim can't silently cut into another hold. */
  const patchSectionEnd = (track: TimelineSection, section: LookSection, v: number | null) => {
    if (v == null) {
      patchLookSection(track, section.id, { end: null })
      return
    }
    const list = tracks[track]
    const idx = list.findIndex((c) => c.id === section.id)
    const nextTime = idx >= 0 && idx < list.length - 1 ? list[idx + 1].time : duration
    patchLookSection(track, section.id, {
      end: Math.max(section.time + 0.1, Math.min(v, nextTime)),
    })
  }

  /** Wipe EVERY track after the confirm dialog said yes. The pre-wipe
   *  arrangement is snapshotted first and handed to the toast's Undo
   *  action — one tap puts every block back exactly where it was. */
  const clearAllSections = () => {
    const snapshot = structuredClone(useStudioStore.getState().config.timeline.tracks)
    const count = totalCount
    patchTimeline({ tracks: { style: [], color: [], filters: [], lyrics: [] } })
    setSelected(null)
    toast.success(`Timeline cleared — ${count} section${count === 1 ? '' : 's'} removed`, {
      description: 'All four tracks are empty again — the base look plays the whole way through.',
      // The undo window gets real breathing room — a 4s toast is gone
      // before you can reach it.
      duration: 8000,
      action: {
        label: 'Undo',
        onClick: () => {
          patchTimeline({ tracks: snapshot })
          toast.success('Timeline restored', { description: `All ${count} section${count === 1 ? '' : 's'} are back exactly where they were.` })
        },
      },
    })
  }

  /** Delete a section from its lane (the corner trash button on the
   *  strip's blocks). Selection clears only when the deleted block was
   *  the one being edited. */
  const deleteSection = useCallback(
    (track: TimelineSection, id: string) => {
      removeLookSection(track, id)
      setSelected((prev) => (prev && prev.id === id ? null : prev))
    },
    [removeLookSection],
  )

  /* ----------------------- the Background image lane ----------------------- */

  const patchBgCue = useCallback(
    (id: string, partial: Partial<Omit<BackgroundImageChange, 'id'>>) => {
      patchBackgroundImageChange(id, partial)
    },
    [patchBackgroundImageChange],
  )

  const deleteBgCue = useCallback(
    (id: string) => {
      removeBackgroundImageChange(id)
      setBgSelectedId((prev) => (prev === id ? null : prev))
    },
    [removeBackgroundImageChange],
  )

  // One editor at a time: picking a look section closes the background
  // cue editor and vice versa (the strip chips, the section list and the
  // keyboard shelf all route through these two).
  const selectSection = useCallback((ref: SectionRef | null) => {
    setSelected(ref)
    if (ref) setBgSelectedId(null)
  }, [])

  const selectBg = useCallback((id: string | null) => {
    setBgSelectedId(id)
    if (id) setSelected(null)
  }, [])

  /** Place a background image change at the playhead. The cue is born
   *  holding the CURRENT background picture (nothing jumps on screen —
   *  the swap happens when the editor picks the new image), and adding
   *  the first cue arms the Image mode if another mode was active — a
   *  background image change IS an image background. */
  const addBackgroundCue = () => {
    const t = captureAt()
    const bg = useStudioStore.getState().config.background
    const cue: BackgroundImageChange = {
      id: newSectionId(),
      time: t,
      imageSrc: bg.mode === 'image' ? bg.imageSrc : '',
      transition: 'fade',
      duration: 0.6,
      name: `Image ${bgCues.length + 1}`,
    }
    if (bg.mode !== 'image') patchBackground({ mode: 'image' })
    addBackgroundImageChange(cue)
    setBgSelectedId(cue.id)
    setSeekSignal((s) => s + 1)
    toast.success(`${cue.name} placed at ${formatTimeFine(t)}`, {
      description:
        bg.mode === 'image' && bg.imageSrc
          ? 'It holds the current picture for now — open the editor below and pick the image this cue swaps in.'
          : 'Pick the picture this cue swaps in from the editor below.',
    })
  }

  /* -------------------------------- actions -------------------------------- */

  const captureAt = () => {
    const ctl = getPreviewControls()
    return Math.min(ctl?.getTime() ?? 0, Math.max(0, duration - 0.01))
  }

  /** Capture ALL four tracks at the playhead — the full-look cue. The
   *  captured look is the one PLAYING at the playhead (live sections
   *  overlaid on the panels' base), so "the current look" is literally
   *  what the preview shows — a cue born while another block is live
   *  holds THAT look, never the panels' hidden base. Moving the cue
   *  anywhere (the beginning included) therefore follows the look it
   *  was captured from. */
  const captureAllTracks = () => {
    const config = useStudioStore.getState().config
    const t = captureAt()
    const live = applyLookTimeline(config, t)
    const name = `Cue ${totalCount + 1}`
    let firstId: SectionRef | null = null
    for (const section of TIMELINE_SECTION_ORDER) {
      const sec = captureLookSection(live, section, name, t)
      addLookSection(section, sec)
      if (!firstId) firstId = { track: section, id: sec.id }
    }
    // Capturing a first section arms the strip — the intent is unmistakable.
    if (!timeline.enabled) patchTimeline({ enabled: true })
    if (firstId) setSelected(firstId)
    setSeekSignal((s) => s + 1)
    const playingNames = TIMELINE_SECTION_ORDER.map((s) => liveSectionAt(tracks[s], t)?.name ?? null)
      .filter((n): n is string => !!n)
    toast.success(`${name} captured on all four tracks`, {
      description:
        playingNames.length > 0
          ? `Holds the look playing at ${formatTimeFine(t)} — pulled from ${playingNames.join(' + ')}. The panels' dials stayed with the base look; Refresh re-captures from them.`
          : `Style, Color, Filters and Title card all switch at ${formatTimeFine(t)} — capture a single track below to move one element alone.`,
    })
  }

  /** Capture ONE track at the playhead — one element transitions alone.
   *  Captures the look PLAYING at the playhead: the live section's look
   *  when one holds this track, the panels' base otherwise. A new item
   *  always holds what the preview was showing at that moment, so moving
   *  it anywhere (the beginning included) follows the look it was born
   *  from — no hidden "underlying default" sneaks in underneath. */
  const captureOneTrack = (track: TimelineSection) => {
    const config = useStudioStore.getState().config
    const t = captureAt()
    const liveSource = liveSectionAt(tracks[track], t)
    const sec = captureLookSection(
      applyLookTimeline(config, t),
      track,
      `${TIMELINE_SECTION_LABELS[track]} ${tracks[track].length + 1}`,
      t,
    )
    addLookSection(track, sec)
    if (!timeline.enabled) patchTimeline({ enabled: true })
    setSelected({ track, id: sec.id })
    setSeekSignal((s) => s + 1)
    toast.success(`${sec.name} captured`, {
      description: liveSource
        ? `Holds the look playing at ${formatTimeFine(t)} — ${liveSource.name}'s look, not the panels' base dials. Refresh re-captures from the panels.`
        : `${TIMELINE_SECTION_LABELS[track]} switches at ${formatTimeFine(t)} — the other tracks keep playing untouched.`,
    })
  }

  // Duplicate a section within its track: the copy lands 5s later (or at
  // `at` for Alt-drags, which start from the original's own time), dodging
  // to the first free half-second slot on that lane so it never ties with
  // an existing section — a tie would silently make the earlier section
  // inert. Returns the copy's id so an Alt-drag can ride the pointer from
  // the moment it's born.
  const duplicateSection = (track: TimelineSection, section: LookSection, at?: number): string | null => {
    const copyTime = freeSectionTime(tracks[track], at ?? section.time + 5, duration, section.id)
    const copy: LookSection = {
      ...structuredClone(section),
      id: newSectionId(),
      time: copyTime,
      // A copied block keeps its length: an early-ended section's end
      // rides the same delta (and stays inside the song).
      end:
        section.end != null
          ? Math.min(duration, Math.max(copyTime + 0.1, section.end + (copyTime - section.time)))
          : null,
      name: `${section.name} copy`,
    }
    addLookSection(track, copy)
    setSelected({ track, id: copy.id })
    if (at === undefined) {
      toast.success(`${copy.name} created`, {
        description: `Landed at ${formatTimeFine(copy.time)} — drag it wherever it belongs.`,
      })
    }
    return copy.id
  }

  const setToPlayhead = (track: TimelineSection, section: LookSection) => {
    const t = getPreviewControls()?.getTime() ?? 0
    patchLookSection(track, section.id, { time: clampTime(t, duration) })
  }

  const refreshSection = (track: TimelineSection, section: LookSection) => {
    const config = useStudioStore.getState().config
    patchLookSection(track, section.id, { look: refreshLookSection(config, track, section).look })
    toast.success(`${section.name} refreshed`, {
      description: `Re-captured the ${TIMELINE_SECTION_LABELS[track]} look from the panels.`,
    })
  }

  /* -------------------------- dialog keyboard shelf ------------------------ */

  const onDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tgt = e.target as HTMLElement
    if (
      tgt.tagName === 'INPUT' ||
      tgt.tagName === 'TEXTAREA' ||
      tgt.tagName === 'SELECT' ||
      tgt.isContentEditable ||
      tgt.closest('[role="slider"]') ||
      // The cue editor's framing stage owns its own keys (arrows nudge the
      // picture's pan, +/− zoom) — the shelf's cue/section nudges and
      // Delete must not fire underneath it.
      tgt.closest('[data-framing-stage]')
    ) {
      return
    }
    // The Background cue's keys (before the section shelf — only one editor
    // is live at a time): Delete removes the cue, arrows nudge its time.
    if (bgSelected) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        e.stopPropagation()
        removeBackgroundImageChange(bgSelected.id)
        setBgSelectedId(null)
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      e.stopPropagation()
      const dt = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 0.1)
      patchBackgroundImageChange(bgSelected.id, {
        time: clampTime(bgSelected.time + dt, duration),
      })
      return
    }
    if (!selSection || !selTrack) return
    // stopPropagation keeps the preview's window-level handlers out (they
    // listen on window, which fires AFTER React's root listener —
    // preventDefault alone would still let them run) — while the editor is
    // open these keys belong to the section. Ctrl/Cmd+D also stops the
    // browser's bookmark dialog. Space is deliberately NOT handled here:
    // the window handler already toggles transport everywhere (and ignores
    // typing targets), and handling it here too would double-toggle (play
    // then pause — a net no-op).
    if ((e.key === 'd' || e.key === 'D') && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      duplicateSection(selTrack, selSection)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      e.stopPropagation()
      removeLookSection(selTrack, selSection.id)
      setSelected(null)
      return
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopPropagation()
    const dt = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 0.1)
    if (linked) {
      // Linked lanes: the nudge slides the whole arrangement.
      shiftLookTimeline(selTrack, selSection.id, clampTime(selSection.time + dt, duration))
      return
    }
    // An end-carrying block keeps its length: the nudge stops where its
    // end would hit the next block's start (or the song's end).
    const selNext = selIndex >= 0 && selIndex < selList.length - 1 ? selList[selIndex + 1] : null
    const selLen = selSection.end != null ? selSection.end - selSection.time : 0
    const maxT =
      selSection.end != null && selNext
        ? Math.max(selSection.time, selNext.time - selLen)
        : duration - 0.01
    patchLookSection(selTrack, selSection.id, {
      time: Math.max(0, Math.min(selSection.time + dt, maxT)),
    })
  }

  /* -------------------------------- compact -------------------------------- */

  return (
    <div className="space-y-4">
      <section className={sectionShell('amber', undefined, (timeline.enabled && totalCount > 0) || bgCues.length > 0)}>
        <div className="flex h-7 items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-3.5 text-amber-500" aria-hidden />
            <MicroLabel className="text-amber-300/80">Look timeline</MicroLabel>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Open the timeline in a large editor with zoom, snapping and keyboard nudges"
              title="Expand — arrange the timeline at full width"
              onClick={() => setExpanded(true)}
              className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
            >
              <Maximize2 className="size-3.5" aria-hidden />
            </button>
            <Switch
              aria-label="Enable look timeline"
              checked={timeline.enabled}
              onCheckedChange={(enabled) => patchTimeline({ enabled })}
            />
          </div>
        </div>
        <p className="text-[11px] leading-snug text-zinc-600">
          Four look tracks — Style, Color, Filters, Title card — each with
          its own timeline, plus the Background lane: place image changes
          along the song and pick how each one arrives (fade, slide, zoom,
          focus). On by default: nothing changes until a section, an
          automation lane or a background cue lands on it. Capture takes the
          look PLAYING at the playhead — the preview's look, never a hidden
          base — so a captured block follows that look wherever you move it.
          Capture one track to move just that element, or all four at once.
          Hit Expand for the full editor.
        </p>

        {/* NOW PLAYING — what each lane is showing under the playhead this
            second (block name, or Base look in a gap). Click a chip to
            select that block. */}
        <NowPlayingRow
          tracks={tracks}
          active={active}
          bgCues={bgCues}
          bgActiveId={bgActiveId}
          bgModeOn={bgModeOn}
          timelineOn={timeline.enabled}
          onSelect={selectSection}
          onSelectBg={selectBg}
        />

        {/* Capture all + clear */}
        <div className="grid grid-cols-[1fr_auto] gap-1.5">
          <button
            type="button"
            aria-label="Capture the current look on all four tracks at the playhead"
            onClick={captureAllTracks}
            className="flex h-11 items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-sm font-semibold text-amber-300 transition-colors hover:border-amber-400 hover:bg-amber-500 hover:text-zinc-950"
          >
            <Crosshair className="size-4" aria-hidden />
            Capture all tracks
          </button>
          {/* Clear all — asks first, and the toast that follows carries Undo */}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <button
                type="button"
                aria-label="Clear all — remove every section from every track (asks first, undoable)"
                disabled={totalCount === 0}
                className="flex h-11 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-40"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Clear all
              </button>
            </AlertDialogTrigger>
            <AlertDialogContent className="dark w-[calc(100vw-2rem)] max-w-sm rounded-xl border-zinc-800 bg-zinc-950 sm:w-full">
              <AlertDialogHeader>
                <AlertDialogTitle className="text-zinc-100">Clear all sections?</AlertDialogTitle>
                <AlertDialogDescription className="text-zinc-400">
                  This removes every section from all four tracks — {totalCount} total. The base look then plays the whole way through. You can undo right after from the toast.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel className="rounded-lg border-zinc-800 bg-zinc-950/70 text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100">
                  Keep them
                </AlertDialogCancel>
                <AlertDialogAction
                  className="rounded-lg border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/30 hover:text-rose-200"
                  onClick={clearAllSections}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  Clear all
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        {/* Per-track quick capture — one element at a time (the fifth button
            places a background image change at the playhead) */}
        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="Capture one track at the playhead">
          {TIMELINE_SECTION_ORDER.map((section) => (
            <button
              key={section}
              type="button"
              aria-label={`Capture only the ${TIMELINE_SECTION_LABELS[section]} track at the playhead`}
              title={`Capture ${TIMELINE_SECTION_LABELS[section]} at the playhead — one element transitions alone`}
              onClick={() => captureOneTrack(section)}
              className="flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-950/70 text-[10px] text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-200"
            >
              <span className={cn('size-2 rounded-full', SECTION_DOT[section])} aria-hidden />
              {TIMELINE_SECTION_LABELS[section]}
            </button>
          ))}
          <button
            type="button"
            aria-label="Place a background image change at the playhead"
            title="Background image change at the playhead — the picture swaps with a transition"
            onClick={addBackgroundCue}
            className="flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg border border-zinc-800 bg-zinc-950/70 text-[10px] text-zinc-400 transition-colors hover:border-rose-500/60 hover:text-rose-200"
          >
            <span className={cn('size-2 rounded-full', BG_DOT)} aria-hidden />
            Background
          </button>
        </div>

        {/* Link the lanes — move all four together or each on its own */}
        <label className="flex min-h-9 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5">
          <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            {timeline.linkTracks ? (
              <Link2 className="size-3.5 text-amber-400" aria-hidden />
            ) : (
              <Link2Off className="size-3.5" aria-hidden />
            )}
            Move all four together
          </span>
          <Switch
            checked={timeline.linkTracks}
            onCheckedChange={toggleLinked}
            aria-label="Link the four tracks — dragging or nudging any block moves all four lanes together"
          />
        </label>

        {totalCount > 0 && !timeline.enabled ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-2 text-[10px] leading-snug text-amber-200/80">
            The strip is arranged but switched off — the base look plays all
            the way through until you enable it above.
          </p>
        ) : null}

        {/* The strip */}
        <TimelineStrip
          duration={duration}
          tracks={tracks}
          selected={selected}
          active={active}
          variant="compact"
          zoom={1}
          snap={snap}
          liveRing={timeline.enabled}
          seekSignal={seekSignal}
          onSeek={seekTo}
          onSelect={selectSection}
          onSectionPatch={onSectionPatch}
          onShiftAll={onShiftAll}
          linked={timeline.linkTracks}
          onActiveChange={setActive}
          onDuplicate={duplicateSection}
          onDelete={deleteSection}
          bgCues={bgCues}
          bgSelectedId={bgSelectedId}
          bgActiveId={bgActiveId}
          bgModeOn={bgModeOn}
          onSelectBg={selectBg}
          onBgPatch={patchBgCue}
          onBgDelete={deleteBgCue}
          onBgActiveChange={setBgActiveId}
        />

        <p className="text-[10px] leading-snug text-zinc-600">
          Each lane is its own timeline: drag a block to retime it (snaps to{' '}
          {SNAP_STEP}s), drag its edges to trim the hold, Alt-drag to copy.
          A block's right edge ends its hold early — the base look returns
          and a gap opens until the next block on the lane (or the song's
          end). Two blocks with a gap between them never have to touch. The
          pulse ring marks what's playing under the playhead; clicking a
          block only aims the editor below — the panel dials keep tuning the
          base look, and Refresh (in the editor) pulls your latest look into
          the selected block.
        </p>

        {totalCount === 0 ? (
          <p className="text-[10px] leading-snug text-zinc-600">
            No sections yet. Dial in a look on the other tabs, park the
            playhead where it should begin, then capture one track — or all
            four. Each element plays the base look until its first section
            takes over.
          </p>
        ) : null}
      </section>

      {/* Selected section editor (compact) */}
      {selSection && selTrack ? (
        <section
          className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3"
          aria-label="Selected section editor"
          data-editor-surface="section-compact"
        >
          <div className="flex h-5 items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className={cn('size-2 rounded-full', SECTION_DOT[selTrack])} aria-hidden />
              <MicroLabel className="text-zinc-400">
                {TIMELINE_SECTION_LABELS[selTrack]} section
              </MicroLabel>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Jump the playhead to this section"
                onClick={() => seekTo(selSection.time)}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Crosshair className="size-3" aria-hidden />
                Jump
              </button>
              <button
                type="button"
                aria-label="Refresh this section from the current look"
                onClick={() => refreshSection(selTrack, selSection)}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <RefreshCw className="size-3" aria-hidden />
                Refresh
              </button>
              <button
                type="button"
                aria-label="Duplicate this section"
                onClick={() => duplicateSection(selTrack, selSection)}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Copy className="size-3" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Delete this section"
                onClick={() => {
                  removeLookSection(selTrack, selSection.id)
                  setSelected(null)
                }}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-rose-400/80 transition-colors hover:border-rose-500/60 hover:text-rose-300"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Delete
              </button>
            </div>
          </div>

          {/* Is THIS what's changing when I make adjustments? — the status
              box answers it in place (see SelectionLiveStatus). */}
          <SelectionLiveStatus
            isLive={selIsLive}
            laneLiveName={selLaneLiveName}
            laneLabel={TIMELINE_SECTION_LABELS[selTrack]}
          />

          <div className="space-y-1">
            <MicroLabel>Name</MicroLabel>
            <input
              type="text"
              value={selSection.name}
              aria-label="Section name"
              onChange={(e) => patchLookSection(selTrack, selSection.id, { name: e.target.value })}
              className="h-9 w-full rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm text-zinc-200 outline-none focus:border-amber-500/60"
            />
          </div>

          <div className="space-y-1">
            <MicroLabel>Starts at</MicroLabel>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                max={duration}
                step={0.5}
                value={Number(selSection.time.toFixed(2))}
                aria-label="Section start time in seconds"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v))
                    patchLookSection(selTrack, selSection.id, { time: clampTime(v, duration) })
                }}
                className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
              />
              <button
                type="button"
                aria-label="Set this section's start to the current playhead"
                onClick={() => setToPlayhead(selTrack, selSection)}
                className="flex h-9 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
              >
                <Crosshair className="size-3" aria-hidden />
                Use playhead
              </button>
              <span className="whitespace-nowrap text-[10px] tabular-nums text-zinc-500">
                holds until {formatTimeFine(selectedEnd)} · {selectedSpan.toFixed(1)}s
              </span>
            </div>
          </div>

          <div className="space-y-1">
            <MicroLabel>
              Ends at{selSection.end == null ? (selIsLast ? ' (song end)' : ' (next block)') : ''}
            </MicroLabel>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={selSection.time + 0.1}
                max={selNaturalEnd}
                step={0.5}
                value={Number((selSection.end ?? selNaturalEnd).toFixed(2))}
                aria-label="Section end time in seconds — the moment the base look returns"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) patchSectionEnd(selTrack, selSection, v)
                }}
                className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
              />
              <button
                type="button"
                aria-label={
                  selIsLast
                    ? "Hold this section to the song's end — remove the early ending"
                    : 'Hold this section until the next block on its lane — remove the early ending'
                }
                onClick={() => patchSectionEnd(selTrack, selSection, null)}
                className="flex h-9 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
              >
                {selIsLast ? 'Hold to song end' : 'Hold to next block'}
              </button>
              <span className="whitespace-nowrap text-[10px] leading-snug text-zinc-500">
                {selSection.end == null
                  ? selIsLast
                    ? 'rides to the end of the song'
                    : 'hands over to the next block'
                  : 'the base look returns after'}
              </span>
            </div>
          </div>

          <p className="text-[10px] leading-snug text-zinc-600">
            Only the {TIMELINE_SECTION_LABELS[selTrack]} look changes at this
            moment — the other tracks keep playing their own timelines.
          </p>
        </section>
      ) : null}

      {/* Background cue editor (compact) — the rose lane's picked cue */}
      {bgSelected ? (
        <BackgroundCueEditor
          cue={bgSelected}
          duration={duration}
          bgModeOn={bgModeOn}
          onPatch={(partial) => patchBgCue(bgSelected.id, partial)}
          onRemove={() => deleteBgCue(bgSelected.id)}
        />
      ) : null}

      {/* Automation lanes — keyframe-driven dials (perspective direction /
          depth and the rest of the Style sliders) over song time */}
      <AutomationSection duration={duration} />

      {totalCount > 0 && !selSection ? (
        <p className="text-[10px] leading-snug text-zinc-600">
          Tap a block to edit it — drag the middle to move, drag an edge to
          trim the hold, Alt-drag to copy.
        </p>
      ) : null}

      {/* ------------------------ the expanded editor ------------------------ */}

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent
          onKeyDown={onDialogKeyDown}
          className="dark flex h-[100dvh] w-screen flex-col gap-3 overflow-y-auto overflow-x-hidden rounded-none border-0 bg-background p-3 text-foreground sm:h-[min(800px,94vh)] sm:w-[min(1240px,96vw)] sm:max-w-[calc(100vw-2rem)] sm:rounded-xl sm:border sm:p-5"
        >
          <DialogHeader className="shrink-0 gap-1">
            <DialogTitle className="flex items-center gap-2 text-base text-zinc-100">
              <CalendarClock className="size-4 text-amber-400" aria-hidden />
              Arrange looks along the song
            </DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              Four look lanes, four independent timelines: each block switches ONLY
              its own element (Style / Color / Filters / the title card) from
              its start until the next block on the same lane — so one
              element can transition alone. ANY block can end early: drag its
              right edge in and the base look returns from that moment,
              opening a gap until the next block (or the song&apos;s end). The
              rose Background lane schedules image swaps: drag a cue to
              retime it, drag its right edge to stretch the transition. The
              background cue editor sits below the strip (scroll to it, or
              tap a cue&apos;s Editing badge): the picture, its framing, the
              timing and the transition. Link
              the lanes to move all four look tracks together, unlink to
              move one; Alt-drag duplicates, the corner buttons duplicate
              and delete. Automation lanes drive dials like the
              perspective tilt over song time — they pop out into their own
              full-width editor from the Automation card below. Exports
              switch on the exact same frames. The Now playing row names
              what each lane is playing this second; a block's Editing
              badge means the editor below writes to it — dialing the
              panels tunes the base look, and Refresh pulls that into the
              selected block.
            </DialogDescription>
          </DialogHeader>

          {/* Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="Capture the current look on all four tracks at the playhead"
              onClick={captureAllTracks}
              className="flex h-9 items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-semibold text-amber-300 transition-colors hover:border-amber-400 hover:bg-amber-500 hover:text-zinc-950"
            >
              <Crosshair className="size-3.5" aria-hidden />
              Capture all tracks
            </button>

            <div className="flex items-center gap-1" role="group" aria-label="Capture one track at the playhead">
              {TIMELINE_SECTION_ORDER.map((section) => (
                <button
                  key={section}
                  type="button"
                  aria-label={`Capture only the ${TIMELINE_SECTION_LABELS[section]} track at the playhead`}
                  title={`Capture ${TIMELINE_SECTION_LABELS[section]} at the playhead — one element transitions alone`}
                  onClick={() => captureOneTrack(section)}
                  className="flex h-9 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[11px] text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-200"
                >
                  <span className={cn('size-2 rounded-full', SECTION_DOT[section])} aria-hidden />
                  {TIMELINE_SECTION_LABELS[section]}
                </button>
              ))}
              <button
                type="button"
                aria-label="Place a background image change at the playhead"
                title="Background image change at the playhead — the picture swaps with a transition"
                onClick={addBackgroundCue}
                className="flex h-9 items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[11px] text-zinc-400 transition-colors hover:border-rose-500/60 hover:text-rose-200"
              >
                <span className={cn('size-2 rounded-full', BG_DOT)} aria-hidden />
                Background
              </button>
            </div>

            <button
              type="button"
              aria-label={playing ? 'Pause the preview' : 'Play the preview'}
              onClick={toggleTransport}
              className="flex size-9 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950/70 text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
            >
              {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
            </button>

            <span className="mx-1 h-6 w-px bg-zinc-800" aria-hidden />

            <div className="flex items-center gap-1.5" role="group" aria-label="Timeline zoom">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(1, z - 1))}
                className="flex size-8 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <ZoomOut className="size-3.5" aria-hidden />
              </button>
              <Slider
                className="w-28"
                aria-label="Timeline zoom"
                min={1}
                max={12}
                step={0.25}
                value={[zoom]}
                onValueChange={(v) => setZoom(v[0] ?? 1)}
              />
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(12, z + 1))}
                className="flex size-8 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <ZoomIn className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Zoom to fit the whole song"
                onClick={() => setZoom(1)}
                className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Scan className="size-3.5" aria-hidden />
                Fit
              </button>
              <span className="w-9 text-right text-[10px] tabular-nums text-zinc-500">{Number(zoom.toFixed(2))}×</span>
            </div>

            <span className="mx-1 h-6 w-px bg-zinc-800" aria-hidden />

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              Snap {SNAP_STEP}s
              <Switch
                checked={snap}
                onCheckedChange={setSnap}
                aria-label="Snap section starts to a half-second grid while dragging"
              />
            </label>

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              {timeline.linkTracks ? (
                <Link2 className="size-3.5 text-amber-400" aria-hidden />
              ) : (
                <Link2Off className="size-3.5" aria-hidden />
              )}
              Link lanes
              <Switch
                checked={timeline.linkTracks}
                onCheckedChange={toggleLinked}
                aria-label="Link the four lanes — dragging or nudging any block moves all four together"
              />
            </label>

            <div className="ml-auto flex items-center gap-2">
              {selSection && selTrack ? (
                <button
                  type="button"
                  aria-label={`You are editing ${selSection.name} — jump the playhead to its start`}
                  title="The section you are editing — click to jump the playhead to its start"
                  onClick={() => seekTo(selSection.time)}
                  className="flex h-8 max-w-[300px] items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900 px-2 text-[11px] text-zinc-200 transition-colors hover:border-zinc-500"
                >
                  <span
                    className={cn('size-1.5 shrink-0 animate-pulse rounded-full', SECTION_DOT[selTrack])}
                    aria-hidden
                  />
                  <span className="truncate font-semibold">Now editing: {selSection.name}</span>
                  {selIsLive ? (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-emerald-300">
                      live
                    </span>
                  ) : null}
                  <span className="shrink-0 tabular-nums text-zinc-400">
                    {formatTimeFine(selSection.time)} → {formatTimeFine(selectedEnd)}
                  </span>
                </button>
              ) : (
                <span className="text-[11px] text-zinc-600">Nothing selected — tap a block or a list row</span>
              )}
              <span className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                Timeline
                <Switch
                  checked={timeline.enabled}
                  onCheckedChange={(enabled) => patchTimeline({ enabled })}
                  aria-label="Enable look timeline"
                />
              </span>
            </div>
          </div>

          {/* NOW PLAYING — the strip's live legenda, above the lanes: five
              chips naming what each lane is playing this second. */}
          <NowPlayingRow
            tracks={tracks}
            active={active}
            bgCues={bgCues}
            bgActiveId={bgActiveId}
            bgModeOn={bgModeOn}
            timelineOn={timeline.enabled}
            onSelect={selectSection}
            onSelectBg={selectBg}
          />

          {/* The big strip */}
          <TimelineStrip
            duration={duration}
            tracks={tracks}
            selected={selected}
            active={active}
            variant="expanded"
            zoom={zoom}
            snap={snap}
            liveRing={timeline.enabled}
            seekSignal={seekSignal}
            onSeek={seekTo}
            onSelect={selectSection}
            onSectionPatch={onSectionPatch}
            onShiftAll={onShiftAll}
            linked={timeline.linkTracks}
            onActiveChange={setActive}
            onDuplicate={duplicateSection}
            onDelete={deleteSection}
            bgCues={bgCues}
            bgSelectedId={bgSelectedId}
            bgActiveId={bgActiveId}
            bgModeOn={bgModeOn}
            onSelectBg={selectBg}
            onBgPatch={patchBgCue}
            onBgDelete={deleteBgCue}
            onBgActiveChange={setBgActiveId}
          />

          {/* Legend + shortcuts */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-500">
            <span className="flex items-center gap-1">
              <span className="size-2 rounded-full bg-red-400" aria-hidden />
              playhead
            </span>
            {TIMELINE_SECTION_ORDER.map((s) => (
              <span key={s} className="flex items-center gap-1">
                <span className={cn('size-2 rounded-full', SECTION_DOT[s])} aria-hidden />
                {TIMELINE_SECTION_LABELS[s]} lane
              </span>
            ))}
            <span className="flex items-center gap-1">
              <span className={cn('size-2 rounded-full', BG_DOT)} aria-hidden />
              Background lane
            </span>
            <span className="ml-auto hidden md:inline">
              Drag block edges to trim · a block&apos;s right edge ends its
              hold early (gap to the next) · Alt-drag copies (unlink first)
              · Arrows nudge ±0.1s (Shift ±1s — all lanes while linked) ·
              Ctrl/Cmd+D duplicate · Delete remove · Space play/pause
            </span>
          </div>

          {/* Bottom editor: section list · selected section · per-track capture */}
          <div className="grid shrink-0 gap-3 lg:grid-cols-[minmax(0,230px)_minmax(0,1fr)_minmax(0,300px)]">
            {/* Section list — every track flattened, time-ordered */}
            <div className="space-y-1.5">
              <MicroLabel className="text-zinc-400">Sections ({totalCount})</MicroLabel>
              <div
                className="slim-scrollbar max-h-[150px] space-y-1 overflow-y-auto pr-1 lg:max-h-[168px]"
                role="list"
                aria-label="All sections across the four tracks"
              >
                {totalCount === 0 ? (
                  <p className="text-[10px] leading-snug text-zinc-600">
                    Nothing captured yet — park the playhead where a look
                    should begin and hit a capture button.
                  </p>
                ) : (
                  TIMELINE_SECTION_ORDER.flatMap((track) =>
                    tracks[track].map((sec) => ({ track, sec })),
                  )
                    .sort((a, b) => a.sec.time - b.sec.time)
                    .map(({ track, sec }) => (
                      <button
                        key={sec.id}
                        type="button"
                        role="listitem"
                        aria-label={`${TIMELINE_SECTION_LABELS[track]} section ${sec.name} at ${formatTimeFine(sec.time)} — select and jump`}
                        onClick={() => {
                          selectSection({ track, id: sec.id })
                          seekTo(sec.time)
                        }}
                        className={cn(
                          'grid w-full grid-cols-[auto_1fr_auto] items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors',
                          selected?.track === track && selected.id === sec.id
                            ? 'border-zinc-500 bg-zinc-800/80'
                            : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-700',
                          active[track] === sec.id && timeline.enabled && 'ring-1 ring-red-400/50',
                        )}
                      >
                        <span className={cn('size-2 shrink-0 rounded-full', SECTION_DOT[track])} aria-hidden />
                        <span className="truncate text-xs text-zinc-200">{sec.name}</span>
                        <span className="text-[10px] tabular-nums text-zinc-500">{formatTimeFine(sec.time)}</span>
                      </button>
                    ))
                )}
              </div>
            </div>

            {/* Selected section: identity + timing */}
            {selSection && selTrack ? (
              <div className="space-y-2" data-editor-surface="section-expanded">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className={cn('size-2 rounded-full', SECTION_DOT[selTrack])} aria-hidden />
                    <MicroLabel className="text-zinc-400">
                      {TIMELINE_SECTION_LABELS[selTrack]} section
                    </MicroLabel>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Jump the playhead to this section"
                      onClick={() => seekTo(selSection.time)}
                      className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <Crosshair className="size-3" aria-hidden />
                      Jump
                    </button>
                    <button
                      type="button"
                      aria-label="Refresh this section from the current look"
                      onClick={() => refreshSection(selTrack, selSection)}
                      className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <RefreshCw className="size-3" aria-hidden />
                      Refresh
                    </button>
                    <button
                      type="button"
                      aria-label="Duplicate this section"
                      onClick={() => duplicateSection(selTrack, selSection)}
                      className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <Copy className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete this section"
                      onClick={() => {
                        removeLookSection(selTrack, selSection.id)
                        setSelected(null)
                      }}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 text-[11px] font-semibold text-rose-300 transition-colors hover:border-rose-400 hover:bg-rose-500/25 hover:text-rose-200"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                      Delete
                    </button>
                  </div>
                </div>

                {/* The same in-place answer the compact editor carries —
                    this dialog is where the arranging actually happens. */}
                <SelectionLiveStatus
                  isLive={selIsLive}
                  laneLiveName={selLaneLiveName}
                  laneLabel={TIMELINE_SECTION_LABELS[selTrack]}
                />

                <input
                  type="text"
                  value={selSection.name}
                  aria-label="Section name"
                  onChange={(e) => patchLookSection(selTrack, selSection.id, { name: e.target.value })}
                  className="h-9 w-full rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm text-zinc-200 outline-none focus:border-amber-500/60"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={Number(selSection.time.toFixed(2))}
                    aria-label="Section start time in seconds"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isFinite(v))
                        patchLookSection(selTrack, selSection.id, { time: clampTime(v, duration) })
                    }}
                    className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
                  />
                  {[-1, -0.1, 0.1, 1].map((dt) => (
                    <button
                      key={dt}
                      type="button"
                      aria-label={`Move the section ${Math.abs(dt)} seconds ${dt < 0 ? 'earlier' : 'later'}`}
                      onClick={() =>
                        patchLookSection(selTrack, selSection.id, { time: clampTime(selSection.time + dt, duration) })
                      }
                      className="h-8 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] tabular-nums text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      {dt < 0 ? '−' : '+'}
                      {Math.abs(dt) < 1 ? '0.1' : '1'}s
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-label="Set this section's start to the current playhead"
                    onClick={() => setToPlayhead(selTrack, selSection)}
                    className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
                  >
                    <Crosshair className="size-3" aria-hidden />
                    At playhead
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] uppercase tracking-wide text-zinc-500">
                    Ends at{selSection.end == null ? (selIsLast ? ' (song end)' : ' (next block)') : ''}
                  </span>
                  <input
                    type="number"
                    min={selSection.time + 0.1}
                    max={selNaturalEnd}
                    step={0.1}
                    value={Number((selSection.end ?? selNaturalEnd).toFixed(2))}
                    aria-label="Section end time in seconds — the moment the base look returns"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isFinite(v)) patchSectionEnd(selTrack, selSection, v)
                    }}
                    className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
                  />
                  {[-1, -0.1, 0.1, 1].map((dt) => (
                    <button
                      key={dt}
                      type="button"
                      aria-label={`Move the section's end ${Math.abs(dt)} seconds ${dt < 0 ? 'earlier' : 'later'}`}
                      onClick={() =>
                        patchSectionEnd(selTrack, selSection, (selSection.end ?? selNaturalEnd) + dt)
                      }
                      className="h-8 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] tabular-nums text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      {dt < 0 ? '−' : '+'}
                      {Math.abs(dt) < 1 ? '0.1' : '1'}s
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-label="Set this section's end to the current playhead"
                    onClick={() =>
                      patchSectionEnd(selTrack, selSection, getPreviewControls()?.getTime() ?? 0)
                    }
                    className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
                  >
                    <Crosshair className="size-3" aria-hidden />
                    At playhead
                  </button>
                  <button
                    type="button"
                    aria-label={
                      selIsLast
                        ? "Hold this section to the song's end — remove the early ending"
                        : 'Hold this section until the next block on its lane — remove the early ending'
                    }
                    onClick={() => patchSectionEnd(selTrack, selSection, null)}
                    className={cn(
                      'flex h-8 items-center gap-1 rounded-md border px-2 text-[10px] transition-colors',
                      selSection.end == null
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:border-amber-500/60 hover:text-amber-300',
                    )}
                  >
                    {selIsLast ? 'Hold to song end' : 'Hold to next block'}
                  </button>
                </div>

                <p className="text-[10px] leading-snug text-zinc-600">
                  The {TIMELINE_SECTION_LABELS[selTrack]} look takes over at{' '}
                  {formatTimeFine(selSection.time)} and holds until{' '}
                  {formatTimeFine(selectedEnd)} ({selectedSpan.toFixed(1)}s)
                  — drag the block&apos;s edges on its lane to trim the hold.
                  {selIsLast
                    ? ' This is the last block on its lane: its right edge (or the Ends-at field) decides where the base look returns — Hold to song end restores a full-length hold.'
                    : selSection.end != null
                      ? ' This block ends early: the base look plays in the gap before the next block takes over — Hold to next block removes the early end.'
                      : ' It hands over to the next block on its lane — trim its right edge (or set Ends-at) to end it early and open a gap before that block.'}
                  {timeline.linkTracks
                    ? ' The lanes are linked: dragging or nudging this block slides all four together.'
                    : ''}
                  {' '}The other three tracks keep playing untouched.
                </p>
              </div>
            ) : (
              <div className="flex items-center rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-3 text-[11px] leading-snug text-zinc-600">
                Select a block on the strip or a row in the list to rename it,
                retime it and trim its hold.
              </div>
            )}

            {/* Per-track capture — the one-element-at-a-time action */}
            <div className="space-y-1.5">
              <MicroLabel className="text-zinc-400">Capture one track</MicroLabel>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Capture one track at the playhead">
                {TIMELINE_SECTION_ORDER.map((section) => (
                  <button
                    key={section}
                    type="button"
                    aria-label={`Capture only the ${TIMELINE_SECTION_LABELS[section]} track at the playhead`}
                    onClick={() => captureOneTrack(section)}
                    className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 text-xs text-zinc-400 transition-colors hover:border-zinc-600 hover:text-zinc-200"
                  >
                    <span className={cn('size-2.5 rounded-full', SECTION_DOT[section])} aria-hidden />
                    {TIMELINE_SECTION_LABELS[section]}
                  </button>
                ))}
              </div>
              <p className="text-[10px] leading-snug text-zinc-600">
                Captures just that element from the current look at the
                playhead — one track changes, the others keep playing their
                own timelines.
              </p>
            </div>
          </div>

          {/* Background cue editor (expanded) — the rose lane's picked cue */}
          {bgSelected ? (
            <BackgroundCueEditor
              cue={bgSelected}
              duration={duration}
              bgModeOn={bgModeOn}
              surface="expanded"
              onPatch={(partial) => patchBgCue(bgSelected.id, partial)}
              onRemove={() => deleteBgCue(bgSelected.id)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}
