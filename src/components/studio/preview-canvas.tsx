'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AudioEngine } from '@/lib/audio/engine'
import { makeIdleFrame } from '@/lib/visualizer/idle'
import { renderFrame } from '@/lib/visualizer/renderer'
import { resolutionShape, type AudioFrame } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { setPreviewCanvas } from '@/components/studio/canvas-registry'
import { setEngine, setPreviewControls, type PreviewControls } from '@/components/studio/engine-registry'
import { loadAudioFile } from '@/components/studio/load-audio'
import {
  getPreviewVideoElement,
  isGifSrc,
  setPreviewVideosMuted,
  warmGif,
} from '@/lib/visualizer/animated-bg'
import { PlayerBar } from '@/components/studio/player-bar'
import { BgImageTransform } from '@/components/studio/bg-image-transform'
import { cn } from '@/lib/utils'

/** Fallback song length used while no audio is loaded (demo pattern loops). */
const DEMO_DURATION = 60

/**
 * The full-frame filter keys — the whole chain the renderer runs over the
 * finished picture every frame (Color tab tools + Filters tab effects).
 * Used to weigh the chain: the preview backing store drops to a lighter
 * proxy resolution while a heavy stack is active (see the sizing effect).
 */
const CHAIN_FILTER_KEYS = [
  'screenFilter',
  'vhsFilter',
  'camcorderFilter',
  'filmFilter',
  'halftoneFilter',
  'glitchFilter',
  'anaglyphFilter',
  'adaptiveEqFilter',
  'retinexFilter',
  'thresholdFilter',
  'posterizeFilter',
  'sketchFilter',
  'neonSplitFilter',
  'colorGradeFilter',
  'gradientMapFilter',
  'halationFilter',
  'exposureFilter',
  'textureFilter',
  'polaroidFilter',
  'ditherFilter',
  'pixelateFilter',
  'phosphorFilter',
  'contourFilter',
  'cubifyFilter',
  'kaleidoscopeFilter',
  'fisheyeFilter',
  'waveWarpFilter',
  'vignetteFilter',
  'shakeFilter',
  'strobeFilter',
  'thermalFilter',
] as const

/** Backing-store long side while the chain is light — crisp on hi-dpi panes. */
const PREVIEW_CAP_LIGHT = 1152
/** 3–4 effects live: a lighter proxy — per-pixel filter cost is linear in pixels. */
const PREVIEW_CAP_MEDIUM = 960
/** 5+ effects live: the heaviest proxy that still composes the look faithfully. */
const PREVIEW_CAP_HEAVY = 832

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  )
}

/**
 * Live preview surface.
 *
 * The rAF loop below runs unconditionally (even while paused) so config
 * tweaks repaint instantly; the frame source switches between the
 * AudioEngine analyser, the same analyser driven only by the background
 * clip's own audio (opt-in, no track loaded), and a synthetic idle pattern
 * in demo mode.
 * Also hosts drop-anywhere audio loading and Space / ←→ shortcuts.
 */
export function PreviewCanvas() {
  const config = useStudioStore((s) => s.config)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const barCount = useStudioStore((s) => s.config.visualizer.barCount)
  const smoothing = useStudioStore((s) => s.config.visualizer.smoothing)
  const patchBackground = useStudioStore((s) => s.patchBackground)
  // Chain weight — how many full-frame effects actually render per frame.
  // The layer bypasses and the color key each add their own full-frame
  // snapshot / composite pass, so they weigh in too. A primitive selector:
  // re-renders this component only when the count itself changes.
  const chainWeight = useStudioStore((s) => {
    const c = s.config as Record<string, { enabled?: boolean } | undefined>
    let n = 0
    for (const k of CHAIN_FILTER_KEYS) if (c[k]?.enabled) n++
    if (c.layers?.stayColored) n++
    if (c.layers?.bgUntouched) n++
    if ((c.layers?.filterAlpha ?? 1) < 1) n++
    if (c.visualizer?.keyColorEnabled) n++
    return n
  })
  // The preview mirrors the export resolution's shape, so a portrait/square
  // export is composed on screen exactly as it will render — no surprises.
  const exportResolution = useStudioStore((s) => s.exportSettings.resolution)

  const containerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<AudioEngine | null>(null)
  const configRef = useRef(config)
  const playingRef = useRef(false)
  const demoTimeRef = useRef(0)
  const currentTimeRef = useRef(0)
  const durationRef = useRef(DEMO_DURATION)

  const [playing, setPlaying] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(DEMO_DURATION)
  const [box, setBox] = useState({ w: 640, h: 360 })
  const [dragOver, setDragOver] = useState(false)

  useEffect(() => {
    configRef.current = config
  }, [config])

  /* ------------------------------ playback API ----------------------------- */

  const play = useCallback(() => {
    playingRef.current = true
    setPlaying(true)
    const engine = engineRef.current
    if (engine?.isLoaded) void engine.play()
  }, [])

  const pause = useCallback(() => {
    playingRef.current = false
    setPlaying(false)
    engineRef.current?.pause()
  }, [])

  const seek = useCallback((time: number) => {
    const engine = engineRef.current
    if (engine?.isLoaded) {
      engine.seek(time)
    } else {
      demoTimeRef.current = Math.max(0, Math.min(DEMO_DURATION, time))
    }
    currentTimeRef.current = time
    setCurrentTime(time)
  }, [])

  /* --------------------------- engine lifecycle ---------------------------- */

  useEffect(() => {
    const engine = new AudioEngine()
    engineRef.current = engine
    setEngine(engine)
    setPreviewCanvas(canvasRef.current)
    const controls: PreviewControls = {
      play,
      pause,
      seek,
      isPlaying: () => playingRef.current,
      getTime: () => currentTimeRef.current,
    }
    setPreviewControls(controls)
    engine.onEnded(() => {
      playingRef.current = false
      setPlaying(false)
    })
    return () => {
      setPreviewControls(null)
      setPreviewCanvas(null)
      setEngine(null)
      engine.dispose()
      engineRef.current = null
    }
  }, [play, pause, seek])

  useEffect(() => {
    engineRef.current?.setAnalysisOptions({ barCount, smoothing })
  }, [barCount, smoothing])

  /* ------------------------ background video audio ------------------------- */

  /**
   * The background video's own sound, strictly opt-in (off by default):
   * when enabled on a real (non-GIF) video background, the render element
   * is unmuted and routed into the audio engine — the clip's audio is
   * analysed together with the track (the visualizer reacts to both) and
   * plays through the master volume. Toggling off, switching to a GIF or
   * another background mode re-mutes everything and unroutes it.
   */
  const bgMode = config.background.mode
  const bgVideoSrc = config.background.videoSrc
  const bgVideoAudio = config.background.videoAudio
  useEffect(() => {
    const engine = engineRef.current
    const active =
      bgMode === 'video' && !!bgVideoSrc && !isGifSrc(bgVideoSrc) && !!bgVideoAudio
    if (active) {
      const el = getPreviewVideoElement(bgVideoSrc)
      if (el) {
        // The clip loops on the wall clock; make sure it is actually rolling
        // (autoplay may have been blocked before any user gesture — a toggle
        // click IS a gesture, so play() succeeds here).
        if (el.paused) void el.play().catch(() => undefined)
        el.muted = false
        engine?.attachVideoElement(el)
      }
    } else {
      engine?.detachVideoElement()
      setPreviewVideosMuted(true)
    }
  }, [bgMode, bgVideoSrc, bgVideoAudio])

  /* ----------------------- drop-anywhere + shortcuts ----------------------- */

  /**
   * Dropped images become the background (with the shade fader available).
   * Animated GIFs route to the Video/GIF mode, where they are decoded into
   * deterministic frames so exports stay frame-exact.
   */
  const setBackgroundFromFile = useCallback(
    (file: File): Promise<void> =>
      new Promise((resolve) => {
        const reader = new FileReader()
        reader.onload = () => {
          const dataUrl = String(reader.result)
          if (file.type === 'image/gif') {
            warmGif(dataUrl)
            patchBackground({ mode: 'video', videoSrc: dataUrl })
          } else {
            patchBackground({ mode: 'image', imageSrc: dataUrl })
          }
          resolve()
        }
        reader.onerror = () => resolve()
        reader.readAsDataURL(file)
      }),
    [patchBackground],
  )

  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault()
        setDragOver(true)
      }
    }
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragOver(false)
    }
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      const files = Array.from(e.dataTransfer?.files ?? [])
      const image = files.find((f) => f.type.startsWith('image/'))
      const audio = files.find((f) => f.type.startsWith('audio/'))
      if (image) void setBackgroundFromFile(image)
      if (audio) void loadAudioFile(audio)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.code === 'Space') {
        e.preventDefault()
        if (playingRef.current) pause()
        else play()
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault()
        seek(Math.max(0, currentTimeRef.current - 5))
      } else if (e.code === 'ArrowRight') {
        e.preventDefault()
        seek(Math.min(durationRef.current, currentTimeRef.current + 5))
      }
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [play, pause, seek, setBackgroundFromFile])

  /* ------------------------------- sizing ---------------------------------- */

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const { aspect } = resolutionShape(exportResolution)
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        let w = width
        let h = width / aspect
        if (h > height) {
          h = height
          w = height * aspect
        }
        if (w > 2 && h > 2) setBox({ w: Math.floor(w), h: Math.floor(h) })
      }
    })
    ro.observe(container)
    return () => ro.disconnect()
  }, [exportResolution])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    let w = Math.max(2, Math.round(box.w * dpr))
    let h = Math.max(2, Math.round(box.h * dpr))
    // Preview backing cap — the full-frame chain's per-pixel cost is linear
    // in pixels, and a big pane on a hi-dpi display can push the preview past
    // 2M pixels (heavier than an export frame renders). While a heavy stack
    // is active the backing drops to a lighter proxy resolution: the pane is
    // CSS-scaled anyway, the composition (S-scaled metrics) is unchanged, and
    // exports render at their own full resolution untouched. Never upscales
    // past what the pane asked for.
    const cap =
      chainWeight >= 5 ? PREVIEW_CAP_HEAVY : chainWeight >= 3 ? PREVIEW_CAP_MEDIUM : PREVIEW_CAP_LIGHT
    const long = Math.max(w, h)
    if (long > cap) {
      const f = cap / long
      w = Math.max(2, Math.round(w * f))
      h = Math.max(2, Math.round(h * f))
    }
    canvas.width = w
    canvas.height = h
  }, [box, chainWeight])

  /* ------------------------------- rAF loop -------------------------------- */

  useEffect(() => {
    let raf = 0
    let frameCount = 0
    let last = performance.now()
    let lastUi = 0
    // Adaptive render pacing — a heavy filter chain can outlast the frame
    // budget (a stacked randomize look costs hundreds of ms per frame). The
    // engine/analysis state still updates every tick; only renderFrame is
    // spread over every 2nd (then 3rd) rAF tick, so the main thread keeps
    // breathing between frames and the panel stays interactive while the
    // preview plays at the rate the machine can actually deliver. Fast
    // chains render on every tick exactly as before.
    let tick = 0
    let renderEvery = 1
    let ema = 0

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now

      const engine = engineRef.current
      const currentConfig = configRef.current
      const loaded = engine?.isLoaded ?? false

      // The background clip's own clock — the video element the renderer
      // draws, so it advances exactly while the picture (and its opt-in
      // audio) is rolling. 0 when nothing video-ish is playing.
      const videoClock = (): number => {
        const bg = currentConfig.background
        const el =
          bg.mode === 'video' && bg.videoSrc ? getPreviewVideoElement(bg.videoSrc) : null
        return el && !el.paused ? el.currentTime : 0
      }

      let frame: AudioFrame
      if (loaded && engine) {
        frame = engine.getLiveFrame()
        currentTimeRef.current = engine.currentTime
        durationRef.current = engine.duration
        // Engine is authoritative while audio is loaded (e.g. natural end).
        if (engine.isPlaying !== playingRef.current) {
          playingRef.current = engine.isPlaying
          setPlaying(engine.isPlaying)
        }
        // Track paused but the background clip's sound is live: keep the
        // song-time fields on the video's clock so the time-epoch filter
        // animations (VHS tracking, film dust, glitch slices) roll with the
        // picture instead of freezing on the parked song position.
        if (!engine.isPlaying && engine.isVideoAudioLive) {
          frame.time = videoClock() || frame.time
        }
      } else if (engine?.isVideoAudioLive) {
        // No track loaded at all, but the background clip's own sound is
        // live: analyse it so the bars and audio-reactive filters follow
        // the video (VHS / film / glitch read the same frame). The
        // song-time fields ride the video's clock for the same reason.
        if (playingRef.current) {
          demoTimeRef.current = (demoTimeRef.current + dt) % DEMO_DURATION
        }
        currentTimeRef.current = demoTimeRef.current
        durationRef.current = DEMO_DURATION
        // Decorative clock (cycle colors, wobbles) free-runs on the wall
        // clock so styling stays alive even while the demo clock is paused.
        frame = engine.getLiveFrame()
        frame.time = videoClock() || demoTimeRef.current
      } else {
        // Demo mode: synthetic idle pattern driven by a clock that only
        // advances while "playing".
        if (playingRef.current) {
          demoTimeRef.current = (demoTimeRef.current + dt) % DEMO_DURATION
        }
        currentTimeRef.current = demoTimeRef.current
        durationRef.current = DEMO_DURATION
        // Decorative clock (cycle colors, wobbles) free-runs on the wall
        // clock so styling stays alive even while the demo clock is paused.
        frame = makeIdleFrame(currentConfig.visualizer.barCount, demoTimeRef.current, now / 1000)
      }

      const canvas = canvasRef.current
      if (canvas) {
        const ctx = canvas.getContext('2d')
        if (ctx && ++tick % renderEvery === 0) {
          const t0 = performance.now()
          renderFrame(
            { ctx, width: canvas.width, height: canvas.height, frame: frameCount++, interactive: true },
            frame,
            currentConfig
          )
          const cost = performance.now() - t0
          ema = ema === 0 ? cost : ema * 0.8 + cost * 0.2
          renderEvery = ema > 40 ? 3 : ema > 19 ? 2 : 1
        }
      }

      // Throttled UI sync (~8 Hz) for the time readout + seek slider.
      if (now - lastUi > 120) {
        lastUi = now
        setCurrentTime(currentTimeRef.current)
        const d = durationRef.current
        setDuration((prev) => (Math.abs(prev - d) > 0.01 ? d : prev))
      }
    }

    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  /* --------------------------------- view ---------------------------------- */

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div
        ref={containerRef}
        className={cn(
          'relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden rounded-xl border bg-zinc-900/40 p-2 transition-colors sm:p-4',
          dragOver ? 'border-emerald-500 bg-emerald-500/5' : 'border-zinc-800',
        )}
      >
        <div
          className="relative overflow-hidden rounded-lg shadow-2xl shadow-black/60 ring-1 ring-zinc-800"
          style={{ width: box.w, height: box.h }}
        >
          {config.background.mode === 'transparent' ? (
            <div className="checkerboard absolute inset-0" aria-hidden />
          ) : null}
          <canvas
            ref={canvasRef}
            className="absolute inset-0 block h-full w-full"
            aria-label="Visualizer live preview"
          />
          {/* Image/video-background move / resize surface (image + video modes) */}
          <BgImageTransform />
        </div>

        {/* Drop hint */}
        <p className="pointer-events-none absolute inset-x-0 bottom-2 text-center text-[11px] text-zinc-500 sm:bottom-3">
          Drop an audio file anywhere — Space plays/pauses, ←/→ skips 5 seconds
        </p>

        {dragOver ? (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-zinc-950/60"
            aria-hidden
          >
            <span className="rounded-lg border border-emerald-500/60 bg-zinc-900/90 px-4 py-2 text-sm font-medium text-emerald-400">
              Drop audio to load
            </span>
          </div>
        ) : null}
      </div>

      <PlayerBar
        playing={playing}
        currentTime={currentTime}
        duration={duration}
        onPlayToggle={() => (playing ? pause() : play())}
        onSeek={seek}
      />

      {/* a11y: audioMeta read so the bar re-renders the track name from the store */}
      <span className="sr-only" aria-live="polite">
        {audioMeta ? `Loaded ${audioMeta.name}` : 'No track loaded'}
      </span>
    </div>
  )
}
