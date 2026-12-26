'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ImageOff, Move } from 'lucide-react'
import { useStudioStore } from '@/store/studio'
import { cn } from '@/lib/utils'

/** Normalized-transform limits — the same clamp set the preview's drag
 *  surface (BgImageTransform) and the Background tab's Zoom slider share. */
const MIN_SCALE = 0.1
const MAX_SCALE = 5
const XY_LIMIT = 1

/** Arrow-key nudge, as a fraction of the box per press (Shift = big step). */
const NUDGE = 0.04
const NUDGE_BIG = 0.12
/** Keyboard zoom factor per + / − press. */
const ZOOM_STEP = 1.08

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

type DragState =
  | { kind: 'move'; px: number; py: number; x: number; y: number }
  | { kind: 'scale'; px: number; py: number; cx: number; cy: number; startDist: number; scale: number }

/** The framing triple this stage reads and writes. */
type Framing = { x: number; y: number; scale: number }

/**
 * The background picture's framing, editable in place — the mini stage
 * the Background cue editor carries so the picture can be moved and
 * zoomed WITHOUT closing the arrange dialog and reaching for the preview.
 * The mapping is the renderer's own cover-fit math (fit × zoom, centered
 * plus the normalized pan, flips honored), so what this box shows is what
 * the preview draws (minus the beat / zoom-motion wobble, which is
 * performance, not framing).
 *
 * TWO TARGETS. Without `cueId` the stage edits the Background tab's base
 * framing (the shared config fields), exactly like the preview's drag
 * surface. With `cueId` the stage edits THAT cue's own framing — every
 * image in the chain keeps its own focal point — reading the cue's
 * x / y / scale and falling back to the base framing for any field the
 * cue hasn't claimed yet (undefined = inherit). The first write seeds all
 * three fields from the inherited values, so grabbing a drag never jumps
 * the picture, and the cue owns its framing from then on.
 */
export function BgCueFraming({
  src,
  cueId,
  cueFraming,
}: {
  src: string
  /** When set, framing writes go to this Background-lane cue's own fields
   *  instead of the shared base background. */
  cueId?: string
  /** The cue's current framing (possibly undefined fields = inherit). */
  cueFraming?: { x?: number; y?: number; scale?: number }
}) {
  const patchBackground = useStudioStore((s) => s.patchBackground)
  const patchBackgroundImageChange = useStudioStore((s) => s.patchBackgroundImageChange)
  const baseBg = useStudioStore((s) => s.config.background)

  /** The framing on display: the cue's claimed fields, inherited from the
   *  base for the rest — or just the base when no cue is attached. */
  const shown: Framing = {
    x: cueFraming?.x ?? baseBg.x ?? 0,
    y: cueFraming?.y ?? baseBg.y ?? 0,
    scale: cueFraming?.scale ?? baseBg.scale ?? 1,
  }

  /** The framing as the store holds it RIGHT NOW (drags read the live
   *  state, not the render snapshot). */
  const live = useCallback((): Framing => {
    const bg = useStudioStore.getState().config.background
    if (!cueId) return { x: bg.x ?? 0, y: bg.y ?? 0, scale: bg.scale ?? 1 }
    const cur = bg.imageChanges?.find((c) => c.id === cueId)
    return {
      x: cur?.x ?? bg.x ?? 0,
      y: cur?.y ?? bg.y ?? 0,
      scale: cur?.scale ?? bg.scale ?? 1,
    }
  }, [cueId])

  /** Write the framing to this stage's target. Cue writes carry the full
   *  triple seeded from the inherited values, so the cue's framing starts
   *  exactly where the picture sits and the drag never jumps. */
  const write = useCallback(
    (p: Partial<Framing>) => {
      if (!cueId) {
        patchBackground(p)
        return
      }
      const seed = live()
      patchBackgroundImageChange(cueId, { ...seed, ...p })
    },
    [cueId, live, patchBackground, patchBackgroundImageChange],
  )

  const boxRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [active, setActive] = useState(false)
  /** The box's pixel size (fluid — measured, never assumed). */
  const [box, setBox] = useState({ w: 0, h: 0 })
  /** The picture's natural size (re-read whenever the src changes). */
  const [img, setImg] = useState({ w: 0, h: 0 })

  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setBox((prev) => (prev.w === r.width && prev.h === r.height ? prev : { w: r.width, h: r.height }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const onPointerDownMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return
      e.preventDefault()
      e.stopPropagation()
      // A stale text selection turns the drag into a selection drag and the
      // browser fires pointercancel — clear it so the move always starts
      // (the preview surface's own trick).
      document.getSelection()?.removeAllRanges()
      const surface = boxRef.current
      if (!surface) return
      surface.setPointerCapture(e.pointerId)
      const f = live()
      dragRef.current = { kind: 'move', px: e.clientX, py: e.clientY, x: f.x, y: f.y }
      setActive(true)
    },
    [live],
  )

  const onPointerDownScale = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return
      e.preventDefault()
      e.stopPropagation()
      document.getSelection()?.removeAllRanges()
      const surface = boxRef.current
      if (!surface) return
      surface.setPointerCapture(e.pointerId)
      const rect = surface.getBoundingClientRect()
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      dragRef.current = {
        kind: 'scale',
        px: e.clientX,
        py: e.clientY,
        cx,
        cy,
        startDist: Math.max(12, Math.hypot(e.clientX - cx, e.clientY - cy)),
        scale: live().scale,
      }
      setActive(true)
    },
    [live],
  )

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      const surface = boxRef.current
      if (!drag || !surface) return
      const rect = surface.getBoundingClientRect()
      if (drag.kind === 'move') {
        const nx = clamp(drag.x + (e.clientX - drag.px) / rect.width, -XY_LIMIT, XY_LIMIT)
        const ny = clamp(drag.y + (e.clientY - drag.py) / rect.height, -XY_LIMIT, XY_LIMIT)
        write({ x: nx, y: ny })
      } else {
        const dist = Math.max(12, Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy))
        write({ scale: clamp((dist / drag.startDist) * drag.scale, MIN_SCALE, MAX_SCALE) })
      }
    },
    [write],
  )

  const endDrag = useCallback(() => {
    dragRef.current = null
    setActive(false)
  }, [])

  /* Wheel zoom — needs a non-passive native listener to preventDefault.
     NOTE: no deps array on purpose — same pattern as BgImageTransform: the
     box div can mount/unmount as cues come and go, and re-running on every
     render keeps the listener on the live node. */
  useEffect(() => {
    const surface = boxRef.current
    if (!surface) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      e.stopPropagation()
      const next = live().scale * Math.exp(-e.deltaY / 600)
      write({ scale: clamp(next, MIN_SCALE, MAX_SCALE) })
    }
    surface.addEventListener('wheel', onWheel, { passive: false })
    return () => surface.removeEventListener('wheel', onWheel)
  })

  /** Keyboard framing: arrows nudge the pan, + / − zooms — the box is
     focusable, so the framing is reachable without a pointer at all. */
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const f = live()
    const step = e.shiftKey ? NUDGE_BIG : NUDGE
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      write({ x: clamp(f.x - step, -XY_LIMIT, XY_LIMIT) })
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      write({ x: clamp(f.x + step, -XY_LIMIT, XY_LIMIT) })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      write({ y: clamp(f.y - step, -XY_LIMIT, XY_LIMIT) })
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      write({ y: clamp(f.y + step, -XY_LIMIT, XY_LIMIT) })
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault()
      write({ scale: clamp(f.scale * ZOOM_STEP, MIN_SCALE, MAX_SCALE) })
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault()
      write({ scale: clamp(f.scale / ZOOM_STEP, MIN_SCALE, MAX_SCALE) })
    }
  }

  if (!src) {
    return (
      <div
        aria-label="Picture framing — pick a picture first"
        className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 px-3 text-center"
      >
        <ImageOff className="size-4 text-zinc-600" aria-hidden />
        <p className="text-[10px] leading-snug text-zinc-600">
          Pick a picture — its framing previews here
        </p>
      </div>
    )
  }

  // The renderer's static cover-fit mapping (drawMediaCover without the
  // beat / zoom-motion wobble): fit = cover the box, × the user zoom,
  // centered + the normalized pan, flips mirrored around the center.
  const have = box.w > 0 && box.h > 0 && img.w > 0 && img.h > 0
  let frame: React.CSSProperties | undefined
  if (have) {
    const fit = Math.max(box.w / img.w, box.h / img.h)
    const s = fit * shown.scale
    const dw = img.w * s
    const dh = img.h * s
    frame = {
      width: `${dw}px`,
      height: `${dh}px`,
      left: `${box.w / 2 + shown.x * box.w - dw / 2}px`,
      top: `${box.h / 2 + shown.y * box.h - dh / 2}px`,
      transform: `scale(${baseBg.flipX ? -1 : 1}, ${baseBg.flipY ? -1 : 1})`,
    }
  }

  return (
    <div
      ref={boxRef}
      role="group"
      tabIndex={0}
      /* Marks the stage for the dialog's keyboard shelf: the arrange dialog
         routes Delete / Left / Right to the selected cue or section — the
         focused stage owns its own keys (arrows nudge the pan, +/- zoom),
         so the shelf must stand down here. */
      data-framing-stage=""
      aria-label="Picture framing — drag to move, drag the corner handle or scroll to zoom, arrow keys nudge, plus and minus zoom"
      onKeyDown={onKeyDown}
      className="group relative aspect-video w-full touch-none select-none overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 focus-visible:border-emerald-400/70 focus-visible:outline-none"
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      data-active={active || undefined}
    >
      {/* Hidden measurer — loads the src and reports its natural size (the
          positioned copy only renders once both sizes are known). */}
      <img
        src={src}
        alt=""
        aria-hidden
        className="hidden"
        onLoad={(e) =>
          setImg({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
        }
      />

      {have ? (
        <img
          src={src}
          alt="The background picture as the renderer frames it"
          draggable={false}
          className="pointer-events-none absolute max-w-none"
          style={frame}
        />
      ) : null}

      {/* Move surface */}
      <div
        className="absolute inset-0 cursor-move"
        onPointerDown={onPointerDownMove}
        aria-label="Picture framing: drag to move, scroll to zoom"
      />

      {/* Frame + handles become visible on hover or while dragging */}
      <div
        aria-hidden
        className={
          'pointer-events-none absolute inset-1.5 rounded-md border border-dashed transition-opacity duration-150 ' +
          (active ? 'border-emerald-400/80 opacity-100' : 'border-emerald-400/50 opacity-0 group-hover:opacity-100')
        }
      />

      {/* Corner resize handle — inside the box (it clips overflow), ~36px hit area */}
      <div
        className="absolute bottom-1 right-1 flex size-9 cursor-nwse-resize items-center justify-center rounded-md"
        onPointerDown={onPointerDownScale}
        aria-label="Zoom the picture"
      >
        <span
          className={cn(
            'size-3 rounded-sm border-2 border-zinc-950 bg-emerald-400 shadow transition-transform duration-150',
            active ? 'scale-125' : 'scale-90 group-hover:scale-100',
          )}
        />
      </div>

      {/* Hint chip */}
      <div
        aria-hidden
        className={
          'pointer-events-none absolute left-1/2 top-2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-zinc-700/80 bg-zinc-950/85 px-2.5 py-1 text-[10px] font-medium text-zinc-300 backdrop-blur transition-opacity duration-150 ' +
          (active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')
        }
      >
        <Move className="size-3 text-emerald-400" />
        Drag to move · corner or scroll to zoom
      </div>
    </div>
  )
}
