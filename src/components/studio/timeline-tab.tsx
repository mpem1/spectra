'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CalendarClock,
  Copy,
  Crosshair,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Scan,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { toast } from 'sonner'
import type { LookCue } from '@/lib/visualizer/types'
import {
  captureLookCue,
  captureSectionSlices,
  newCueId,
  refreshLookCue,
  TIMELINE_SECTION_LABELS,
  TIMELINE_SECTION_ORDER,
  type TimelineSection,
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

/** The section dot colors on the cue chips (one per owned group). */
const SECTION_DOT: Record<TimelineSection, string> = {
  style: 'bg-emerald-400',
  color: 'bg-pink-400',
  filters: 'bg-cyan-400',
  lyrics: 'bg-amber-400',
}

/** Ruler step that keeps tick labels ~76px apart at any zoom level. */
function pickTickStep(pxPerSec: number): number {
  for (const step of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]) {
    if (step * pxPerSec >= 76) return step
  }
  return 600
}

/** Formats seconds as m:ss.d — tenths matter when placing cues. */
function formatTimeFine(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0'
  const s = Math.floor(seconds)
  const d = Math.floor((seconds - s) * 10)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${d}`
}

function clampTime(t: number, duration: number): number {
  return Math.max(0, Math.min(duration - 0.01, t))
}

/* -------------------------------------------------------------------------- */
/*                              the shared strip                              */
/* -------------------------------------------------------------------------- */

interface StripProps {
  duration: number
  cues: LookCue[]
  selectedId: string | null
  /** The cue currently playing (the last one at or before the playhead). */
  activeId: string | null
  variant: 'compact' | 'expanded'
  /** Horizontal zoom multiplier (expanded only; 1 = fit the whole song). */
  zoom: number
  snap: boolean
  liveRing: boolean
  /** Bumped by the parent after every programmatic seek so the strip can re-center. */
  seekSignal: number
  onSeek: (t: number) => void
  onSelect: (id: string) => void
  onCueTime: (id: string, time: number) => void
  onActiveChange: (id: string | null) => void
}

/**
 * The arrangement strip. One component at two sizes: compact lives in the
 * sidebar card; expanded fills a large dialog with zoom, scroll and
 * auto-follow. Click/drag the background to scrub, drag chips to retime.
 * The playhead rides the preview clock via direct DOM writes so the rAF
 * loop never re-renders the panel.
 */
function TimelineStrip({
  duration,
  cues,
  selectedId,
  activeId,
  variant,
  zoom,
  snap,
  liveRing,
  seekSignal,
  onSeek,
  onSelect,
  onCueTime,
  onActiveChange,
}: StripProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const bubbleRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<{ id: string; startTime: number; startX: number } | null>(null)
  const [viewW, setViewW] = useState(320)

  const expanded = variant === 'expanded'
  const contentW = expanded ? Math.max(viewW, viewW * zoom) : viewW
  const pxPerSec = contentW / Math.max(0.1, duration)
  const pxPerSecRef = useRef(pxPerSec)
  useEffect(() => {
    pxPerSecRef.current = pxPerSec
  }, [pxPerSec])

  const cuesRef = useRef(cues)
  useEffect(() => {
    cuesRef.current = cues
  }, [cues])
  const activeRef = useRef(activeId)
  useEffect(() => {
    activeRef.current = activeId
  }, [activeId])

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
      // Track which cue is live: the last one at or before the playhead.
      // State only changes on cue boundaries — a few times per song.
      let act: string | null = null
      for (const c of cuesRef.current) {
        if (c.time <= t + 1e-6) act = c.id
        else break
      }
      if (act !== activeRef.current) {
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
    const t = getPreviewControls()?.getTime() ?? 0
    el.scrollLeft = Math.max(0, t * pxPerSecRef.current - el.clientWidth / 2)
  }, [])

  useEffect(() => {
    if (!expanded) return
    centerOnPlayhead()
  }, [zoom, viewW, expanded, centerOnPlayhead])

  // Programmatic seeks (jump, capture, cue-list click) re-center too.
  useEffect(() => {
    if (!expanded || seekSignal === 0) return
    centerOnPlayhead()
  }, [seekSignal, expanded, centerOnPlayhead])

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

  // Dragging listens on the WINDOW (not the chip + pointer capture): the
  // pointer keeps reporting while it roams anywhere over the page, touch
  // included, and no capture step can fail — a chip drag always drags.
  const onChipPointerDown = (e: React.PointerEvent, cue: LookCue) => {
    e.stopPropagation()
    onSelect(cue.id)
    dragRef.current = { id: cue.id, startTime: cue.time, startX: e.clientX }
    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const dt = (ev.clientX - drag.startX) / pxPerSecRef.current
      let t = drag.startTime + dt
      if (snap) t = Math.round(t / SNAP_STEP) * SNAP_STEP
      onCueTime(drag.id, clampTime(t, duration))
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

  /* --------------------------------- view ---------------------------------- */

  const tickStep = pickTickStep(pxPerSec)
  const tickCount = Math.floor(duration / tickStep)
  const ticks: number[] = []
  for (let i = 0; i <= tickCount; i++) ticks.push(i * tickStep)
  const firstCueTime = cues.length ? cues[0].time : null

  return (
    <div
      ref={scrollRef}
      role="group"
      aria-label="Look timeline strip — click or drag to scrub, drag chips to retime cues"
      onPointerDown={onStripPointerDown}
      className={cn(
        'cursor-crosshair select-none rounded-lg border border-zinc-800 bg-zinc-950/70',
        expanded
          ? 'slim-scrollbar h-[38vh] shrink-0 overflow-x-auto overflow-y-hidden sm:h-auto sm:min-h-[240px] sm:flex-1'
          : 'relative h-[120px] overflow-hidden',
      )}
    >
      <div
        ref={contentRef}
        className="relative h-full"
        style={expanded ? { width: `${contentW}px` } : undefined}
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

        {/* Base-look zone: everything before the first cue */}
        {firstCueTime !== null && firstCueTime > 0.01 ? (
          <div
            className="absolute bottom-2 top-6 rounded-md border border-dashed border-zinc-700/80 bg-zinc-900/50"
            style={{ left: '2px', width: `${Math.max(0, firstCueTime * pxPerSec - 4)}px` }}
          >
            <span className="absolute bottom-1 left-1.5 text-[9px] uppercase tracking-wide text-zinc-500">
              Base look
            </span>
          </div>
        ) : null}

        {/* Cue chips */}
        {cues.map((cue, i) => {
          const nextTime = i + 1 < cues.length ? cues[i + 1].time : duration
          const span = Math.max(duration * 0.02, nextTime - cue.time)
          const selected = cue.id === selectedId
          const live = liveRing && cue.id === activeId
          return (
            <button
              key={cue.id}
              data-cue-chip
              type="button"
              aria-label={`${cue.name} at ${formatTimeFine(cue.time)} — owns ${TIMELINE_SECTION_ORDER.filter((s) => cue.sections[s])
                .map((s) => TIMELINE_SECTION_LABELS[s])
                .join(', ') || 'nothing yet'}`}
              onPointerDown={(e) => onChipPointerDown(e, cue)}
              className={cn(
                'absolute bottom-2 flex cursor-grab flex-col justify-between rounded-md border px-2 py-1.5 text-left transition-colors touch-none active:cursor-grabbing',
                expanded ? 'h-16' : 'h-14',
                selected
                  ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-200/90 hover:border-amber-400/60',
                live && !selected && 'ring-2 ring-red-400/60',
              )}
              style={{
                left: `${cue.time * pxPerSec}px`,
                width: `calc(${span * pxPerSec}px - 4px)`,
                minWidth: expanded ? '92px' : '56px',
                zIndex: selected ? 20 : live ? 15 : 10 + i,
              }}
            >
              <span className={cn('truncate font-medium leading-tight', expanded ? 'text-xs' : 'text-[11px]')}>
                {cue.name}
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className={cn('tabular-nums leading-none text-amber-200/70', expanded ? 'text-[11px]' : 'text-[10px]')}
                >
                  {formatTimeFine(cue.time)}
                </span>
                <span className="flex gap-1" aria-hidden>
                  {TIMELINE_SECTION_ORDER.filter((s) => cue.sections[s]).map((s) => (
                    <span key={s} className={cn('rounded-full', SECTION_DOT[s], expanded ? 'size-2' : 'size-1.5')} />
                  ))}
                </span>
              </span>
            </button>
          )
        })}

        {/* Playhead + time bubble */}
        <div
          ref={playheadRef}
          className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-red-400/90"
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
/*                              shared cue pieces                             */
/* -------------------------------------------------------------------------- */

function CueOwns({
  cue,
  onToggle,
  large,
}: {
  cue: LookCue
  onToggle: (cue: LookCue, section: TimelineSection) => void
  large?: boolean
}) {
  return (
    <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Sections this cue overrides">
      {TIMELINE_SECTION_ORDER.map((section) => {
        const owned = cue.sections[section]
        return (
          <button
            key={section}
            type="button"
            aria-pressed={owned}
            onClick={() => onToggle(cue, section)}
            className={cn(
              'flex items-center justify-center gap-1.5 rounded-lg border px-2 transition-colors',
              large ? 'min-h-11 text-sm' : 'min-h-[38px] text-xs',
              owned
                ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
            )}
          >
            <span className={cn('rounded-full', SECTION_DOT[section], large ? 'size-2.5' : 'size-2')} aria-hidden />
            {TIMELINE_SECTION_LABELS[section]}
          </button>
        )
      })}
    </div>
  )
}

/* -------------------------------------------------------------------------- */
/*                                   the tab                                  */
/* -------------------------------------------------------------------------- */

/**
 * Look timeline — the arrangement tab. Capture the CURRENT studio look
 * (style / color / filters / lyrics) as a cue, drop it anywhere on the
 * song, and the render switches to it from that moment on. The sidebar
 * strip gives the quick glance; the Expand button opens a full-width
 * editor with zoom, snapping, a cue list, keyboard nudges and a roomier
 * cue editor — for actually arranging the timeline.
 */
export function TimelineTab() {
  const timeline = useStudioStore((s) => s.config.timeline)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const patchTimeline = useStudioStore((s) => s.patchTimeline)
  const addLookCue = useStudioStore((s) => s.addLookCue)
  const patchLookCue = useStudioStore((s) => s.patchLookCue)
  const removeLookCue = useStudioStore((s) => s.removeLookCue)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(true)
  const [seekSignal, setSeekSignal] = useState(0)
  const [playing, setPlaying] = useState(false)

  const duration = audioMeta?.duration && audioMeta.duration > 0.5 ? audioMeta.duration : FALLBACK_DURATION
  const cues = timeline.cues
  const selected = cues.find((c) => c.id === selectedId) ?? null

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

  const onCueTime = useCallback(
    (id: string, time: number) => {
      patchLookCue(id, { time })
    },
    [patchLookCue],
  )

  /* -------------------------------- actions -------------------------------- */

  const captureCurrentLook = () => {
    const config = useStudioStore.getState().config
    const t = getPreviewControls()?.getTime() ?? 0
    const cue = captureLookCue(
      config,
      { style: true, color: true, filters: true, lyrics: true },
      `Cue ${cues.length + 1}`,
      Math.min(t, Math.max(0, duration - 0.01)),
    )
    addLookCue(cue)
    // Capturing a first cue arms the strip — the intent is unmistakable.
    if (!timeline.enabled) patchTimeline({ enabled: true })
    setSelectedId(cue.id)
    setSeekSignal((s) => s + 1)
    toast.success(`${cue.name} captured`, {
      description: `The current look takes over at ${formatTimeFine(cue.time)} — drag the chip to retime it.`,
    })
  }

  const toggleSection = (cue: LookCue, section: TimelineSection) => {
    const owned = cue.sections[section]
    if (owned) {
      patchLookCue(cue.id, { sections: { ...cue.sections, [section]: false } })
      return
    }
    // Gaining a section: clone its slices from the CURRENT look so the cue
    // actually carries the group it now owns.
    const config = useStudioStore.getState().config
    patchLookCue(cue.id, {
      sections: { ...cue.sections, [section]: true },
      look: { ...cue.look, ...captureSectionSlices(config, section) },
    })
  }

  const duplicateCue = (cue: LookCue) => {
    const copy: LookCue = {
      ...structuredClone(cue),
      id: newCueId(),
      time: Math.min(duration - 0.01, cue.time + 5),
      name: `${cue.name} copy`,
    }
    addLookCue(copy)
    setSelectedId(copy.id)
  }

  const setToPlayhead = (cue: LookCue) => {
    const t = getPreviewControls()?.getTime() ?? 0
    patchLookCue(cue.id, { time: clampTime(t, duration) })
  }

  /* -------------------------- dialog keyboard shelf ------------------------ */

  const onDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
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
    if (!selected) return
    // stopPropagation keeps the preview's window-level ±5s seek handler out
    // (it listens on window, which fires AFTER React's root listener —
    // preventDefault alone would still let it run) — while the editor is
    // open, the arrows belong to the cue nudge. Space is deliberately NOT
    // handled here: the window handler already toggles transport everywhere
    // (and ignores typing targets), and handling it here too would
    // double-toggle (play then pause — a net no-op).
    e.preventDefault()
    e.stopPropagation()
    const dt = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 0.1)
    patchLookCue(selected.id, { time: clampTime(selected.time + dt, duration) })
  }

  /* -------------------------------- compact -------------------------------- */

  return (
    <div className="space-y-4">
      <section className={sectionShell('amber', undefined, timeline.enabled && cues.length > 0)}>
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
          Arrange looks along the song: capture the current Style / Color /
          Filters / Lyrics setup as a cue, drop it anywhere, and the video
          switches effects at that moment. Hit Expand for a full-width editor
          with zoom, snapping and fine nudges.
        </p>

        {/* Capture + clear */}
        <div className="grid grid-cols-[1fr_auto] gap-1.5">
          <button
            type="button"
            aria-label="Capture the current look as a cue at the playhead"
            onClick={captureCurrentLook}
            className="flex h-11 items-center justify-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-sm font-semibold text-amber-300 transition-colors hover:border-amber-400 hover:bg-amber-500 hover:text-zinc-950"
          >
            <Crosshair className="size-4" aria-hidden />
            Capture current look
          </button>
          <button
            type="button"
            aria-label="Remove every cue from the timeline"
            disabled={cues.length === 0}
            onClick={() => {
              patchTimeline({ cues: [] })
              setSelectedId(null)
            }}
            className="flex h-11 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200 disabled:pointer-events-none disabled:opacity-40"
          >
            <Trash2 className="size-3.5" aria-hidden />
            Clear
          </button>
        </div>

        {cues.length > 0 && !timeline.enabled ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-2.5 py-2 text-[10px] leading-snug text-amber-200/80">
            The strip is arranged but switched off — the base look plays all
            the way through until you enable it above.
          </p>
        ) : null}

        {/* The strip */}
        <TimelineStrip
          duration={duration}
          cues={cues}
          selectedId={selectedId}
          activeId={activeId}
          variant="compact"
          zoom={1}
          snap={snap}
          liveRing={timeline.enabled}
          seekSignal={seekSignal}
          onSeek={seekTo}
          onSelect={setSelectedId}
          onCueTime={onCueTime}
          onActiveChange={setActiveId}
        />

        <p className="text-[10px] leading-snug text-zinc-600">
          Drag a chip to retime it (snaps to {SNAP_STEP}s), scrub the strip to
          move the playhead, tap a chip to edit it.
        </p>

        {cues.length === 0 ? (
          <p className="text-[10px] leading-snug text-zinc-600">
            No cues yet. Dial in a look on the other tabs, park the playhead
            where it should begin, then hit Capture. The panels&apos; base
            look plays until the first cue takes over.
          </p>
        ) : null}
      </section>

      {/* Selected cue editor (compact) */}
      {selected ? (
        <section className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-3" aria-label="Selected cue editor">
          <div className="flex h-5 items-center justify-between">
            <MicroLabel className="text-zinc-400">Cue</MicroLabel>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="Jump the playhead to this cue"
                onClick={() => seekTo(selected.time)}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Crosshair className="size-3" aria-hidden />
                Jump
              </button>
              <button
                type="button"
                aria-label="Refresh this cue from the current look"
                onClick={() => {
                  const config = useStudioStore.getState().config
                  patchLookCue(selected.id, { look: refreshLookCue(config, selected).look })
                  toast.success(`${selected.name} refreshed`, {
                    description: 'Re-captured the owned sections from the current look.',
                  })
                }}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <RefreshCw className="size-3" aria-hidden />
                Refresh
              </button>
              <button
                type="button"
                aria-label="Duplicate this cue"
                onClick={() => duplicateCue(selected)}
                className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
              >
                <Copy className="size-3" aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Delete this cue"
                onClick={() => {
                  removeLookCue(selected.id)
                  setSelectedId(null)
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
              value={selected.name}
              aria-label="Cue name"
              onChange={(e) => patchLookCue(selected.id, { name: e.target.value })}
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
                value={Number(selected.time.toFixed(2))}
                aria-label="Cue start time in seconds"
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v))
                    patchLookCue(selected.id, { time: clampTime(v, duration) })
                }}
                className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
              />
              <button
                type="button"
                aria-label="Set this cue's start to the current playhead"
                onClick={() => setToPlayhead(selected)}
                className="flex h-9 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
              >
                <Crosshair className="size-3" aria-hidden />
                Use playhead
              </button>
              <span className="text-[10px] text-zinc-600">holds until the next cue</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <MicroLabel>Owns</MicroLabel>
            <CueOwns cue={selected} onToggle={toggleSection} />
            <p className="text-[10px] leading-snug text-zinc-600">
              Switching a section on captures it from the current look.
              Content (lyric lines, title text) always follows the Lyrics
              tab — cues change the look only.
            </p>
          </div>
        </section>
      ) : null}

      {cues.length > 0 && !selected ? (
        <p className="text-[10px] leading-snug text-zinc-600">
          Tap a chip to edit it — drag to retime, the editor handles the
          rest.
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
              Capture the current look as a cue, drop it anywhere, and the
              video switches effects from that moment — one timeline, many
              looks. Exports switch on the exact same frames.
            </DialogDescription>
          </DialogHeader>

          {/* Toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="Capture the current look as a cue at the playhead"
              onClick={captureCurrentLook}
              className="flex h-9 items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 text-xs font-semibold text-amber-300 transition-colors hover:border-amber-400 hover:bg-amber-500 hover:text-zinc-950"
            >
              <Crosshair className="size-3.5" aria-hidden />
              Capture current look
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
                aria-label="Snap cue starts to a half-second grid while dragging"
              />
            </label>

            <span className="ml-auto flex items-center gap-1.5 text-[11px] text-zinc-400">
              Timeline
              <Switch
                checked={timeline.enabled}
                onCheckedChange={(enabled) => patchTimeline({ enabled })}
                aria-label="Enable look timeline"
              />
            </span>
          </div>

          {/* The big strip */}
          <TimelineStrip
            duration={duration}
            cues={cues}
            selectedId={selectedId}
            activeId={activeId}
            variant="expanded"
            zoom={zoom}
            snap={snap}
            liveRing={timeline.enabled}
            seekSignal={seekSignal}
            onSeek={seekTo}
            onSelect={setSelectedId}
            onCueTime={onCueTime}
            onActiveChange={setActiveId}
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
                {TIMELINE_SECTION_LABELS[s]}
              </span>
            ))}
            <span className="ml-auto hidden md:inline">
              Arrows nudge the selected cue ±0.1s (Shift ±1s) · Space plays / pauses
            </span>
          </div>

          {/* Bottom editor: cue list · selected cue · owns */}
          <div className="grid shrink-0 gap-3 lg:grid-cols-[minmax(0,230px)_minmax(0,1fr)_minmax(0,320px)]">
            {/* Cue list */}
            <div className="space-y-1.5">
              <MicroLabel className="text-zinc-400">Cues ({cues.length})</MicroLabel>
              <div
                className="slim-scrollbar max-h-[150px] space-y-1 overflow-y-auto pr-1 lg:max-h-[168px]"
                role="list"
                aria-label="All cues"
              >
                {cues.length === 0 ? (
                  <p className="text-[10px] leading-snug text-zinc-600">
                    No cues yet — park the playhead where a look should begin
                    and hit Capture.
                  </p>
                ) : (
                  cues.map((cue) => (
                    <button
                      key={cue.id}
                      type="button"
                      role="listitem"
                      aria-label={`${cue.name} at ${formatTimeFine(cue.time)} — select and jump`}
                      onClick={() => {
                        setSelectedId(cue.id)
                        seekTo(cue.time)
                      }}
                      className={cn(
                        'grid w-full grid-cols-[auto_1fr_auto] items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors',
                        cue.id === selectedId
                          ? 'border-amber-400/70 bg-amber-500/15'
                          : 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-700',
                        cue.id === activeId && timeline.enabled && 'ring-1 ring-red-400/50',
                      )}
                    >
                      <span className="flex w-9 gap-0.5" aria-hidden>
                        {TIMELINE_SECTION_ORDER.filter((s) => cue.sections[s]).map((s) => (
                          <span key={s} className={cn('size-1.5 rounded-full', SECTION_DOT[s])} />
                        ))}
                      </span>
                      <span className="truncate text-xs text-zinc-200">{cue.name}</span>
                      <span className="text-[10px] tabular-nums text-zinc-500">{formatTimeFine(cue.time)}</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Selected cue: identity + timing */}
            {selected ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <MicroLabel className="text-zinc-400">Selected cue</MicroLabel>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Jump the playhead to this cue"
                      onClick={() => seekTo(selected.time)}
                      className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <Crosshair className="size-3" aria-hidden />
                      Jump
                    </button>
                    <button
                      type="button"
                      aria-label="Refresh this cue from the current look"
                      onClick={() => {
                        const config = useStudioStore.getState().config
                        patchLookCue(selected.id, { look: refreshLookCue(config, selected).look })
                        toast.success(`${selected.name} refreshed`, {
                          description: 'Re-captured the owned sections from the current look.',
                        })
                      }}
                      className="flex h-7 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <RefreshCw className="size-3" aria-hidden />
                      Refresh
                    </button>
                    <button
                      type="button"
                      aria-label="Duplicate this cue"
                      onClick={() => duplicateCue(selected)}
                      className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      <Copy className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Delete this cue"
                      onClick={() => {
                        removeLookCue(selected.id)
                        setSelectedId(null)
                      }}
                      className="flex size-7 items-center justify-center rounded-md border border-zinc-800 bg-zinc-950/70 text-rose-400/80 transition-colors hover:border-rose-500/60 hover:text-rose-300"
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  value={selected.name}
                  aria-label="Cue name"
                  onChange={(e) => patchLookCue(selected.id, { name: e.target.value })}
                  className="h-9 w-full rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm text-zinc-200 outline-none focus:border-amber-500/60"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={duration}
                    step={0.1}
                    value={Number(selected.time.toFixed(2))}
                    aria-label="Cue start time in seconds"
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isFinite(v)) patchLookCue(selected.id, { time: clampTime(v, duration) })
                    }}
                    className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
                  />
                  {[-1, -0.1, 0.1, 1].map((dt) => (
                    <button
                      key={dt}
                      type="button"
                      aria-label={`Move the cue ${Math.abs(dt)} seconds ${dt < 0 ? 'earlier' : 'later'}`}
                      onClick={() => patchLookCue(selected.id, { time: clampTime(selected.time + dt, duration) })}
                      className="h-8 rounded-md border border-zinc-800 bg-zinc-950/70 px-1.5 text-[10px] tabular-nums text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
                    >
                      {dt < 0 ? '−' : '+'}
                      {Math.abs(dt) < 1 ? '0.1' : '1'}s
                    </button>
                  ))}
                  <button
                    type="button"
                    aria-label="Set this cue's start to the current playhead"
                    onClick={() => setToPlayhead(selected)}
                    className="flex h-8 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-[10px] text-zinc-400 transition-colors hover:border-amber-500/60 hover:text-amber-300"
                  >
                    <Crosshair className="size-3" aria-hidden />
                    At playhead
                  </button>
                </div>

                <p className="text-[10px] leading-snug text-zinc-600">
                  The cue takes over at its start time and holds until the
                  next cue (or the song's end).
                </p>
              </div>
            ) : (
              <div className="flex items-center rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-3 text-[11px] leading-snug text-zinc-600">
                Select a chip on the strip or a row in the cue list to rename
                it, retime it and choose which sections it owns.
              </div>
            )}

            {/* Owns */}
            {selected ? (
              <div className="space-y-1.5">
                <MicroLabel className="text-zinc-400">Owns</MicroLabel>
                <CueOwns cue={selected} large onToggle={toggleSection} />
                <p className="text-[10px] leading-snug text-zinc-600">
                  Switching a section on captures it from the current look.
                  Content (lyric lines, title text) always follows the Lyrics
                  tab — cues change the look only.
                </p>
              </div>
            ) : (
              <div className="hidden lg:block" aria-hidden />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
