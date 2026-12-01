'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CalendarClock,
  Copy,
  Crosshair,
  Maximize2,
  Pause,
  PencilLine,
  Play,
  RefreshCw,
  Scan,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { toast } from 'sonner'
import type { LookSection, TimelineSection } from '@/lib/visualizer/types'
import {
  captureLookSection,
  freeSectionTime,
  newSectionId,
  refreshLookSection,
  TIMELINE_SECTION_LABELS,
  TIMELINE_SECTION_ORDER,
} from '@/lib/visualizer/look-timeline'
import { useStudioStore } from '@/store/studio'
import { getPreviewControls } from '@/components/studio/engine-registry'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { MicroLabel, formatTime, sectionShell } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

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

/** Lane geometry (px): ruler strip then four lanes of blocks. */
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

function clampTime(t: number, duration: number): number {
  return Math.max(0, Math.min(duration - 0.01, t))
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
  onSectionTime: (track: TimelineSection, id: string, time: number) => void
  onActiveChange: (map: Record<TimelineSection, string | null>) => void
  /** Duplicate a section (optional `at` pins the copy's start) — returns the copy's id. */
  onDuplicate: (track: TimelineSection, section: LookSection, at?: number) => string | null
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
  onSectionTime,
  onActiveChange,
  onDuplicate,
}: StripProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [viewW, setViewW] = useState(320)

  const expanded = variant === 'expanded'
  const geom = LANE_GEOMETRY[variant]
  const contentH = geom.ruler + 4 * (geom.laneH + geom.gap) - geom.gap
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
      // Track which section is live per lane: the last one at or before the
      // playhead. State only changes on section boundaries — a few times per
      // song across all four lanes.
      const act: Record<TimelineSection, string | null> = { ...EMPTY_ACTIVE }
      for (const section of TIMELINE_SECTION_ORDER) {
        for (const sec of tracksRef.current[section]) {
          if (sec.time <= t + 1e-6) act[section] = sec.id
        }
      }
      if (!sameActive(act, activeRef.current)) {
        activeRef.current = act
        onActiveChange(act)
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
  }, [expanded, onActiveChange])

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
      onSectionTime(drag.track, drag.id, t)
    }
    const onUp = () => {
      const drag = dragRef.current
      // An Alt-drag copy must never REST on another section's exact time —
      // a tie silently makes the earlier section inert — so the final time
      // is nudged to the first free slot from wherever it landed (free
      // spots pass through untouched; an unmoved drop walks just past its
      // own original).
      if (drag?.altCopy) {
        onSectionTime(
          drag.track,
          drag.id,
          freeSectionTime(tracksRef.current[drag.track], drag.lastT, duration, drag.id),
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

  // Dragging the block's BODY moves the section along its whole lane —
  // crossing a neighbor re-sorts, so this is the reorder gesture too.
  // Alt starts a drag of a fresh copy instead: the copy is created at the
  // original's own time (an identical look, so nothing visibly jumps),
  // rides the pointer, and the original pops back underneath. The classic
  // option-drag duplicate.
  const onBlockPointerDown = (
    e: React.PointerEvent,
    track: TimelineSection,
    section: LookSection,
  ) => {
    e.stopPropagation()
    onSelect({ track, id: section.id })
    if (e.altKey) {
      const copyId = onDuplicate(track, section, section.time)
      if (copyId) {
        beginDrag({
          track,
          id: copyId,
          startTime: section.time,
          startX: e.clientX,
          min: 0,
          max: Math.max(0.1, duration - 0.01),
          lastT: section.time,
          altCopy: true,
        })
      }
      return
    }
    beginDrag({
      track,
      id: section.id,
      startTime: section.time,
      startX: e.clientX,
      min: 0,
      max: Math.max(0.1, duration - 0.01),
      lastT: section.time,
      altCopy: false,
    })
  }

  // The block's EDGE handles trim the section IN PLACE within its lane:
  // the left edge moves this section's own start (the lane's base zone or
  // the previous section hands over territory), the right edge moves the
  // NEXT section on the SAME track (the last section holds to the song's
  // end, so it has no right handle). Both clamp between the lane's
  // neighbors — trimming never reorders, and it never touches another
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
    const prevTime = index > 0 ? sections[index - 1].time : 0
    const next = sections[index + 1]
    if (side === 'left') {
      beginDrag({
        track,
        id: section.id,
        startTime: section.time,
        startX: e.clientX,
        min: index === 0 ? 0 : prevTime + 0.1,
        max: Math.max(0.1, Math.min(next ? next.time - 0.1 : dur - 0.01, dur - 0.01)),
        lastT: section.time,
        altCopy: false,
      })
      return
    }
    if (!next) return
    const afterNext = index + 2 < sections.length ? sections[index + 2].time : dur
    beginDrag({
      track,
      id: next.id,
      startTime: next.time,
      startX: e.clientX,
      min: section.time + 0.1,
      max: Math.max(section.time + 0.2, Math.min(afterNext - 0.1, dur - 0.01)),
      lastT: next.time,
      altCopy: false,
    })
  }

  /* --------------------------------- view ---------------------------------- */

  const tickStep = pickTickStep(pxPerSec)
  const tickCount = Math.floor(duration / tickStep)
  const ticks: number[] = []
  for (let i = 0; i <= tickCount; i++) ticks.push(i * tickStep)

  return (
    <div
      ref={scrollRef}
      role="group"
      aria-label="Look timeline lanes — one lane per element track. Click or drag to scrub, drag a block to move it, drag a block's edge to trim its hold, Alt-drag or the corner button to duplicate"
      onPointerDown={onStripPointerDown}
      className={cn(
        'cursor-crosshair select-none rounded-lg border border-zinc-800 bg-zinc-950/70',
        expanded
          ? 'slim-scrollbar shrink-0 overflow-x-auto overflow-y-hidden sm:flex-1'
          : 'relative h-[112px] overflow-hidden',
      )}
      style={expanded ? { minHeight: contentH + 16 } : undefined}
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
          const laneLabel = (
            <span
              aria-hidden
              className="absolute left-1 top-0.5 z-[25] rounded bg-zinc-950/80 px-1 text-[9px] font-medium uppercase tracking-wide text-zinc-500"
            >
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
              {/* Base zone: everything before this lane's first section */}
              {expanded && list.length > 0 && list[0].time > 0.01 ? (
                <div
                  className="absolute bottom-0 top-0 rounded-md border border-dashed border-zinc-700/80 bg-zinc-900/50"
                  style={{ left: '2px', width: `${Math.max(0, list[0].time * pxPerSec - 4)}px` }}
                >
                  <span className="absolute bottom-0.5 left-1.5 text-[9px] uppercase tracking-wide text-zinc-500">
                    Base
                  </span>
                </div>
              ) : null}

              {/* Blocks — drag the body to move (Alt drags a copy), drag an
                  edge to trim the hold within this lane, corner button to
                  duplicate. */}
              {list.map((sec, i) => {
                const nextTime = i + 1 < list.length ? list[i + 1].time : duration
                const span = Math.max(duration * 0.015, nextTime - sec.time)
                const isSelected = selected?.track === section && selected.id === sec.id
                const live = liveRing && active[section] === sec.id
                const palette = SECTION_BLOCK[section]
                return (
                  <div
                    key={sec.id}
                    className="group absolute bottom-0 top-0"
                    style={{
                      left: `${sec.time * pxPerSec}px`,
                      width: `calc(${span * pxPerSec}px - 4px)`,
                      minWidth: expanded ? '72px' : '14px',
                      zIndex: isSelected ? 20 : live ? 15 : 10 + i,
                    }}
                  >
                    <div
                      data-cue-chip
                      role="button"
                      tabIndex={0}
                      aria-label={`${TIMELINE_SECTION_LABELS[section]} section "${sec.name}" at ${formatTimeFine(sec.time)} — holds until ${formatTimeFine(nextTime)}. Drag to move, drag an edge to trim, Enter selects and jumps.`}
                      title={`${sec.name} — ${formatTimeFine(sec.time)} → ${formatTimeFine(nextTime)}`}
                      onPointerDown={(e) => onBlockPointerDown(e, section, sec)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        e.stopPropagation()
                        onSelect({ track: section, id: sec.id })
                        onSeek(sec.time)
                      }}
                      className={cn(
                        'relative flex h-full cursor-grab flex-col justify-center overflow-hidden rounded-md border px-2 py-0.5 text-left transition-colors touch-none active:cursor-grabbing',
                        expanded ? 'gap-0' : 'flex-row items-center gap-1.5',
                        isSelected ? palette.selected : palette.base,
                        live && !isSelected && palette.liveRing,
                      )}
                    >
                      {expanded && isSelected ? (
                        <span className="absolute right-7 top-1 flex items-center gap-1 rounded bg-zinc-950/85 px-1 py-0.5 text-[8px] font-semibold uppercase tracking-wide text-zinc-100">
                          <PencilLine className="size-2.5" aria-hidden />
                          Editing
                        </span>
                      ) : null}
                      {/* Edge trim handles — the left edge retimes this
                          section, the right edge retimes the NEXT one on
                          this track (the boundary between the two holds);
                          the last section holds to the song's end, so it
                          carries no right handle. */}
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
                      {i + 1 < list.length ? (
                        <div
                          aria-hidden
                          onPointerDown={(e) => onTrimPointerDown(e, section, list, i, 'right')}
                          className="absolute inset-y-0 right-0 flex cursor-ew-resize items-center justify-end"
                          style={{ width: expanded ? '12px' : '10px' }}
                        >
                          <span
                            className="h-[55%] w-1 rounded-full opacity-30 transition-opacity group-hover:opacity-90"
                            style={{ background: SECTION_HEX[section] }}
                          />
                        </div>
                      ) : null}
                      <span
                        className={cn(
                          'truncate font-medium leading-tight',
                          expanded ? 'pr-4 text-[11px]' : 'text-[10px]',
                          expanded && isSelected && 'pr-16',
                        )}
                      >
                        {sec.name}
                      </span>
                      {expanded ? (
                        <span className="truncate text-[10px] tabular-nums leading-none opacity-70">
                          {formatTimeFine(sec.time)} → {formatTimeFine(nextTime)}
                        </span>
                      ) : (
                        <span className="shrink-0 text-[9px] tabular-nums leading-none opacity-70">
                          {formatTimeFine(sec.time)}
                        </span>
                      )}
                    </div>
                    {expanded ? (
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
                          'absolute right-1 top-1 z-10 flex size-5 items-center justify-center rounded border border-zinc-950/40 bg-zinc-950/85 text-zinc-200 transition-colors hover:bg-zinc-800',
                          isSelected ? 'opacity-90' : 'opacity-50 group-hover:opacity-100',
                        )}
                      >
                        <Copy className="size-3" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                )
              })}
              {laneLabel}
            </div>
          )
        })}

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
/*                                   the tab                                  */
/* -------------------------------------------------------------------------- */

/**
 * Look timeline — the arrangement tab. Four independent element tracks
 * (Style / Color / Filters / Lyrics): capture the CURRENT look of one
 * track (or all four at once) at the playhead, drop it anywhere, and that
 * element switches at that moment while the others keep playing. The
 * sidebar strip gives the quick glance; the Expand button opens a
 * full-width editor with zoom, snapping, a section list, keyboard nudges
 * and a roomy editor — for actually arranging the timeline.
 */
export function TimelineTab() {
  const timeline = useStudioStore((s) => s.config.timeline)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const patchTimeline = useStudioStore((s) => s.patchTimeline)
  const addLookSection = useStudioStore((s) => s.addLookSection)
  const patchLookSection = useStudioStore((s) => s.patchLookSection)
  const removeLookSection = useStudioStore((s) => s.removeLookSection)

  const [selected, setSelected] = useState<SectionRef | null>(null)
  const [active, setActive] = useState<Record<TimelineSection, string | null>>(EMPTY_ACTIVE)
  const [expanded, setExpanded] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(true)
  const [seekSignal, setSeekSignal] = useState(0)
  const [playing, setPlaying] = useState(false)

  const duration = audioMeta?.duration && audioMeta.duration > 0.5 ? audioMeta.duration : FALLBACK_DURATION
  const tracks = timeline.tracks
  const totalCount = TIMELINE_SECTION_ORDER.reduce((n, s) => n + tracks[s].length, 0)
  const selTrack = selected?.track ?? null
  const selSection = selected ? tracks[selected.track].find((c) => c.id === selected.id) ?? null : null
  // The selected section's hold: it runs from its start until the next
  // section on the SAME track (or the song's end) — the exact span the
  // edge handles trim, and nothing else changes with it.
  const selList = selTrack ? tracks[selTrack] : []
  const selIndex = selSection ? selList.findIndex((c) => c.id === selSection.id) : -1
  const selectedEnd = selSection ? (selIndex + 1 < selList.length ? selList[selIndex + 1].time : duration) : 0
  const selectedSpan = selSection ? Math.max(0, selectedEnd - selSection.time) : 0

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

  const onSectionTime = useCallback(
    (track: TimelineSection, id: string, time: number) => {
      patchLookSection(track, id, { time })
    },
    [patchLookSection],
  )

  /* -------------------------------- actions -------------------------------- */

  const captureAt = () => {
    const ctl = getPreviewControls()
    return Math.min(ctl?.getTime() ?? 0, Math.max(0, duration - 0.01))
  }

  /** Capture ALL four tracks at the playhead — the full-look cue. */
  const captureAllTracks = () => {
    const config = useStudioStore.getState().config
    const t = captureAt()
    const name = `Cue ${totalCount + 1}`
    let firstId: SectionRef | null = null
    for (const section of TIMELINE_SECTION_ORDER) {
      const sec = captureLookSection(config, section, name, t)
      addLookSection(section, sec)
      if (!firstId) firstId = { track: section, id: sec.id }
    }
    // Capturing a first section arms the strip — the intent is unmistakable.
    if (!timeline.enabled) patchTimeline({ enabled: true })
    if (firstId) setSelected(firstId)
    setSeekSignal((s) => s + 1)
    toast.success(`${name} captured on all four tracks`, {
      description: `Style, Color, Filters and Lyrics all switch at ${formatTimeFine(t)} — capture a single track below to move one element alone.`,
    })
  }

  /** Capture ONE track at the playhead — one element transitions alone. */
  const captureOneTrack = (track: TimelineSection) => {
    const config = useStudioStore.getState().config
    const t = captureAt()
    const sec = captureLookSection(
      config,
      track,
      `${TIMELINE_SECTION_LABELS[track]} ${tracks[track].length + 1}`,
      t,
    )
    addLookSection(track, sec)
    if (!timeline.enabled) patchTimeline({ enabled: true })
    setSelected({ track, id: sec.id })
    setSeekSignal((s) => s + 1)
    toast.success(`${sec.name} captured`, {
      description: `${TIMELINE_SECTION_LABELS[track]} switches at ${formatTimeFine(t)} — the other tracks keep playing untouched.`,
    })
  }

  // Duplicate a section within its track: the copy lands 5s later (or at
  // `at` for Alt-drags, which start from the original's own time), dodging
  // to the first free half-second slot on that lane so it never ties with
  // an existing section — a tie would silently make the earlier section
  // inert. Returns the copy's id so an Alt-drag can ride the pointer from
  // the moment it's born.
  const duplicateSection = (track: TimelineSection, section: LookSection, at?: number): string | null => {
    const copy: LookSection = {
      ...structuredClone(section),
      id: newSectionId(),
      time: freeSectionTime(tracks[track], at ?? section.time + 5, duration, section.id),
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
      tgt.closest('[role="slider"]')
    ) {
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
    patchLookSection(selTrack, selSection.id, { time: clampTime(selSection.time + dt, duration) })
  }

  /* -------------------------------- compact -------------------------------- */

  return (
    <div className="space-y-4">
      <section className={sectionShell('amber', undefined, timeline.enabled && totalCount > 0)}>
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
          Four tracks — Style, Color, Filters, Lyrics — each with its own
          timeline. Capture one track at the playhead to move just that
          element, or all four at once. Hit Expand for the full editor.
        </p>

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
          <button
            type="button"
            aria-label="Remove every section from every track"
            disabled={totalCount === 0}
            onClick={() => {
              patchTimeline({ tracks: { style: [], color: [], filters: [], lyrics: [] } })
              setSelected(null)
            }}
            className="flex h-11 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-40"
          >
            <Trash2 className="size-3.5" aria-hidden />
            Clear
          </button>
        </div>

        {/* Per-track quick capture — one element at a time */}
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Capture one track at the playhead">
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
        </div>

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
          onSelect={setSelected}
          onSectionTime={onSectionTime}
          onActiveChange={setActive}
          onDuplicate={duplicateSection}
        />

        <p className="text-[10px] leading-snug text-zinc-600">
          Each lane is its own timeline: drag a block to retime it (snaps to{' '}
          {SNAP_STEP}s), drag its edges to trim the hold, Alt-drag to copy.
          A section holds until the next one on its own lane.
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
        <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3" aria-label="Selected section editor">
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
                <Trash2 className="size-3" aria-hidden />
              </button>
            </div>
          </div>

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

          <p className="text-[10px] leading-snug text-zinc-600">
            Only the {TIMELINE_SECTION_LABELS[selTrack]} look changes at this
            moment — the other tracks keep playing their own timelines.
          </p>
        </section>
      ) : null}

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
          className="dark flex h-[100dvh] w-screen flex-col gap-3 overflow-y-auto rounded-none border-0 bg-background p-3 text-foreground sm:h-[min(800px,94vh)] sm:w-[min(1240px,96vw)] sm:max-w-[calc(100vw-2rem)] sm:overflow-hidden sm:rounded-xl sm:border sm:p-5"
        >
          <DialogHeader className="shrink-0 gap-1">
            <DialogTitle className="flex items-center gap-2 text-base text-zinc-100">
              <CalendarClock className="size-4 text-amber-400" aria-hidden />
              Arrange looks along the song
            </DialogTitle>
            <DialogDescription className="text-xs text-zinc-500">
              Four lanes, four independent timelines: each block switches ONLY
              its own element (Style / Color / Filters / Lyrics) from its
              start until the next block on the same lane — so one element
              can transition alone. Capture a single track at the playhead,
              or all four at once. Drag a block&apos;s edges to trim its hold;
              Alt-drag (or the corner button) duplicates. Exports switch on
              the exact same frames.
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
            onSelect={setSelected}
            onSectionTime={onSectionTime}
            onActiveChange={setActive}
            onDuplicate={duplicateSection}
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
            <span className="ml-auto hidden md:inline">
              Drag block edges to trim · Alt-drag copies · Arrows nudge ±0.1s
              (Shift ±1s) · Ctrl/Cmd+D duplicate · Delete remove · Space
              play/pause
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
                          setSelected({ track, id: sec.id })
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
              <div className="space-y-2">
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
                      className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-rose-400/80 transition-colors hover:border-rose-500/60 hover:text-rose-300"
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </div>
                </div>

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

                <p className="text-[10px] leading-snug text-zinc-600">
                  The {TIMELINE_SECTION_LABELS[selTrack]} look takes over at{' '}
                  {formatTimeFine(selSection.time)} and holds until{' '}
                  {formatTimeFine(selectedEnd)} ({selectedSpan.toFixed(1)}s)
                  — drag the block&apos;s edges on its lane to trim the hold.
                  The other three tracks keep playing untouched.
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
        </DialogContent>
      </Dialog>
    </div>
  )
}
