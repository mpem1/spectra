'use client'

import { useEffect, useRef, useState } from 'react'
import { CalendarClock, Copy, Crosshair, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { CueSections, LookCue } from '@/lib/visualizer/types'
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
import { Switch } from '@/components/ui/switch'
import { MicroLabel, formatTime, sectionShell } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

/** Demo fallback while no track is loaded — matches the preview's clock. */
const FALLBACK_DURATION = 60

/** The section dot colors on the cue chips (one per owned group). */
const SECTION_DOT: Record<TimelineSection, string> = {
  style: 'bg-emerald-400',
  color: 'bg-pink-400',
  filters: 'bg-cyan-400',
  lyrics: 'bg-amber-400',
}

/** Ruler step that keeps tick labels readable at any zoom/duration. */
function pickTickStep(duration: number): number {
  for (const step of [1, 2, 5, 10, 15, 30, 60, 120]) {
    if (duration / step <= 14) return step
  }
  return 300
}

/**
 * Look timeline — the arrangement strip. Capture the CURRENT studio look
 * (style / color / filters / lyrics) as a cue, drop it anywhere on the
 * song, and the render switches to it from that moment on: build one
 * video that changes effects throughout the timeline. Cues drag; the
 * playhead line follows playback; the base look (the panels as they stand)
 * plays before the first cue and under every gap. Deterministic, so
 * exports switch looks on the exact same frames as the preview.
 */
export function TimelineTab() {
  const timeline = useStudioStore((s) => s.config.timeline)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const patchTimeline = useStudioStore((s) => s.patchTimeline)
  const addLookCue = useStudioStore((s) => s.addLookCue)
  const patchLookCue = useStudioStore((s) => s.patchLookCue)
  const removeLookCue = useStudioStore((s) => s.removeLookCue)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [stripWidth, setStripWidth] = useState(320)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const playheadLabelRef = useRef<HTMLSpanElement | null>(null)
  const dragRef = useRef<{ id: string; startTime: number; startX: number } | null>(null)

  const duration = audioMeta?.duration && audioMeta.duration > 0.5 ? audioMeta.duration : FALLBACK_DURATION
  const cues = timeline.cues
  const selected = cues.find((c) => c.id === selectedId) ?? null

  /* --------------------------- strip + playhead --------------------------- */

  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setStripWidth(Math.max(1, entry.contentRect.width))
    })
    ro.observe(strip)
    return () => ro.disconnect()
  }, [])

  // The playhead rides the preview clock — updated by direct DOM writes so
  // the rAF loop never re-renders the panel.
  useEffect(() => {
    let raf = 0
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const t = getPreviewControls()?.getTime() ?? 0
      const pct = Math.min(100, Math.max(0, (t / duration) * 100))
      if (playheadRef.current) playheadRef.current.style.left = `${pct}%`
      if (playheadLabelRef.current) playheadLabelRef.current.textContent = formatTime(t)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [duration])

  /* ------------------------------- actions -------------------------------- */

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
    toast.success(`${cue.name} captured`, {
      description: `The current look takes over at ${formatTime(cue.time)} — drag the chip to retime it.`,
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

  const seekTo = (t: number) => {
    getPreviewControls()?.seek(Math.max(0, Math.min(duration, t)))
  }

  /* ------------------------------- dragging ------------------------------- */

  // Dragging listens on the WINDOW (not the chip + pointer capture): the
  // pointer keeps reporting while it roams anywhere over the page, touch
  // included, and no capture step can fail — a chip drag always drags.
  const onChipPointerDown = (e: React.PointerEvent, cue: LookCue) => {
    e.stopPropagation()
    dragRef.current = { id: cue.id, startTime: cue.time, startX: e.clientX }
    setSelectedId(cue.id)

    const onMove = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const dx = ev.clientX - drag.startX
      const dt = (dx / stripWidth) * duration
      patchLookCue(drag.id, { time: Math.max(0, Math.min(duration - 0.01, drag.startTime + dt)) })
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

  // Clicking the strip background seeks the preview to that moment.
  const onStripPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-cue-chip]')) return
    const rect = stripRef.current?.getBoundingClientRect()
    if (!rect) return
    const t = ((e.clientX - rect.left) / rect.width) * duration
    seekTo(t)
  }

  /* --------------------------------- view --------------------------------- */

  const tickStep = pickTickStep(duration)
  const ticks: number[] = []
  for (let t = 0; t <= duration + 1e-6; t += tickStep) ticks.push(t)
  const firstCueTime = cues.length ? cues[0].time : null

  return (
    <div className="space-y-4">
      <section className={sectionShell('amber', undefined, timeline.enabled && cues.length > 0)}>
        <div className="flex h-7 items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-3.5 text-amber-500" aria-hidden />
            <MicroLabel className="text-amber-300/80">Look timeline</MicroLabel>
          </div>
          <Switch
            aria-label="Enable look timeline"
            checked={timeline.enabled}
            onCheckedChange={(enabled) => patchTimeline({ enabled })}
          />
        </div>
        <p className="text-[11px] leading-snug text-zinc-600">
          Arrange looks along the song: capture the current Style / Color /
          Filters / Lyrics setup as a cue, drop it anywhere, and the video
          switches effects at that moment — one timeline, many looks. Exports
          switch on the exact same frames.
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
        <div
          ref={stripRef}
          role="group"
          aria-label="Look timeline strip — click to seek, drag chips to retime cues"
          onPointerDown={onStripPointerDown}
          className="relative h-[92px] cursor-crosshair overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/70 select-none"
        >
          {/* Ruler */}
          {ticks.map((t) => (
            <div
              key={t}
              className="absolute top-0 h-full"
              style={{ left: `${(t / duration) * 100}%` }}
              aria-hidden
            >
              <div className="h-2.5 w-px bg-zinc-800" />
              <span className="absolute left-1 top-0.5 text-[9px] tabular-nums text-zinc-600">
                {formatTime(t)}
              </span>
            </div>
          ))}

          {/* Base-look zone: everything before the first cue */}
          {firstCueTime !== null && firstCueTime > 0.01 ? (
            <div
              className="absolute bottom-6 top-4 rounded-md border border-dashed border-zinc-700/80 bg-zinc-900/50"
              style={{ left: '2px', width: `calc(${(firstCueTime / duration) * 100}% - 4px)` }}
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
            return (
              <button
                key={cue.id}
                data-cue-chip
                type="button"
                aria-label={`${cue.name} at ${formatTime(cue.time)} — owns ${TIMELINE_SECTION_ORDER.filter((s) => cue.sections[s])
                  .map((s) => TIMELINE_SECTION_LABELS[s])
                  .join(', ') || 'nothing yet'}`}
                onPointerDown={(e) => onChipPointerDown(e, cue)}
                className={cn(
                  'absolute bottom-1.5 flex flex-col justify-between rounded-md border px-1.5 py-1 text-left transition-colors touch-none',
                  cue.id === selectedId
                    ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-200/90 hover:border-amber-400/60',
                )}
                style={{
                  left: `${(cue.time / duration) * 100}%`,
                  width: `calc(${(span / duration) * 100}% - 2px)`,
                  minWidth: '52px',
                  zIndex: cue.id === selectedId ? 20 : 10 + i,
                }}
              >
                <span className="truncate text-[10px] font-medium leading-tight">{cue.name}</span>
                <span className="flex items-center gap-1">
                  <span className="text-[9px] tabular-nums leading-none text-amber-200/70">
                    {formatTime(cue.time)}
                  </span>
                  <span className="flex gap-0.5" aria-hidden>
                    {TIMELINE_SECTION_ORDER.filter((s) => cue.sections[s]).map((s) => (
                      <span key={s} className={cn('size-1.5 rounded-full', SECTION_DOT[s])} />
                    ))}
                  </span>
                </span>
              </button>
            )
          })}

          {/* Playhead */}
          <div
            ref={playheadRef}
            className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-red-400/90"
            style={{ left: '0%' }}
            aria-hidden
          >
            <div className="absolute -left-[3px] top-0 size-2.5 rounded-sm bg-red-400" />
          </div>
        </div>

        <div className="flex items-center justify-between text-[10px] text-zinc-600">
          <span>Playhead {timeline.enabled ? '— the active cue owns the look' : ''}</span>
          <span ref={playheadLabelRef} className="tabular-nums text-zinc-400">
            0:00
          </span>
        </div>

        {cues.length === 0 ? (
          <p className="text-[10px] leading-snug text-zinc-600">
            No cues yet. Dial in a look on the other tabs, park the playhead
            where it should begin, then hit Capture. The panels&apos; base
            look plays until the first cue takes over.
          </p>
        ) : null}
      </section>

      {/* Selected cue editor */}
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
            <div className="flex items-center gap-2">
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
                    patchLookCue(selected.id, { time: Math.max(0, Math.min(duration - 0.01, v)) })
                }}
                className="h-9 w-24 rounded-md border border-zinc-800 bg-zinc-950/70 px-2 text-sm tabular-nums text-zinc-200 outline-none focus:border-amber-500/60"
              />
              <span className="text-[10px] text-zinc-600">
                seconds · holds until the next cue
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <MicroLabel>Owns</MicroLabel>
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Sections this cue overrides">
              {TIMELINE_SECTION_ORDER.map((section) => {
                const owned = selected.sections[section]
                return (
                  <button
                    key={section}
                    type="button"
                    aria-pressed={owned}
                    onClick={() => toggleSection(selected, section)}
                    className={cn(
                      'flex min-h-[36px] items-center justify-center gap-1.5 rounded-lg border px-1 text-xs transition-colors',
                      owned
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                        : 'border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200',
                    )}
                  >
                    <span className={cn('size-2 rounded-full', SECTION_DOT[section])} aria-hidden />
                    {TIMELINE_SECTION_LABELS[section]}
                  </button>
                )
              })}
            </div>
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
    </div>
  )
}
