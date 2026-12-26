'use client'

import { create } from 'zustand'
import {
  DEFAULT_STUDIO_CONFIG,
  GRADIENT_PRESETS,
  resolveLayersConfig,
  type BackgroundConfig,
  type BackgroundImageChange,
  type BackgroundImageTransition,
  type DiscConfig,
  type ExportProgress,
  type ExportQuality,
  type ExportSettings,
  type GradientConfig,
  type GradientPresetId,
  type LayersConfig,
  type LyricsConfig,
  type StudioConfig,
  type TitleConfig,
  type VisualizerConfig,
  type WatermarkConfig,
  type PulseImageConfig,
  type CustomFontConfig,
  type ScreenFilterConfig,
  type VhsFilterConfig,
  type CamcorderFilterConfig,
  type FilmFilterConfig,
  type HalftoneFilterConfig,
  type GlitchFilterConfig,
  type AnaglyphFilterConfig,
  type AdaptiveEqFilterConfig,
  type RetinexFilterConfig,
  type ThresholdFilterConfig,
  type PosterizeFilterConfig,
  type SketchFilterConfig,
  type NeonSplitFilterConfig,
  type ColorGradeFilterConfig,
  type GradientMapFilterConfig,
  type HalationFilterConfig,
  type ExposureFilterConfig,
  type TextureFilterConfig,
  type PolaroidFilterConfig,
  type DitherFilterConfig,
  type PixelateFilterConfig,
  type PhosphorFilterConfig,
  type ContourFilterConfig,
  type CubifyFilterConfig,
  type KaleidoscopeFilterConfig,
  type FisheyeFilterConfig,
  type WaveWarpFilterConfig,
  type VignetteFilterConfig,
  type ShakeFilterConfig,
  type StrobeFilterConfig,
  type ThermalFilterConfig,
  type LookSection,
  type LookTimelineConfig,
  type TimelineSection,
  type AutomationLane,
} from '@/lib/visualizer/types'
import {
  exportMP4,
  exportWEBM,
  audioBufferToWav,
  sanitizeFilename,
  type ExportMediaResult,
} from '@/lib/export/exporter'
import { transcodeMp4AudioToAac, muxWavIntoMp4 } from '@/lib/ffmpeg-wasm'
import { sanitizeTimeline, TIMELINE_SECTION_ORDER } from '@/lib/visualizer/look-timeline'
import { sortKeyframes } from '@/lib/visualizer/look-automation'
import { getEngine, getPreviewControls } from '@/components/studio/engine-registry'
import { getPreviewCanvas } from '@/components/studio/canvas-registry'
import { toast } from 'sonner'

export type StudioTab = 'style' | 'color' | 'filters' | 'lyrics' | 'timeline' | 'export' | 'presets'

export interface AudioMeta {
  name: string
  duration: number
}

export const DEFAULT_EXPORT_SETTINGS: ExportSettings = {
  format: 'mp4',
  fps: 30,
  resolution: '1920x1080',
  length: 'full',
  quality: 'high',
  startSec: 0,
}

/**
 * Live-recording video bitrate (MediaRecorder defaults to ~1 Mbps, which looks
 * terrible). Sized like the MP4 export: 0.2 bits/pixel/frame at 30 fps,
 * clamped to a sane range for the preview canvas backing store.
 */
export function recordingVideoBitrate(width: number, height: number): number {
  return Math.min(20_000_000, Math.max(4_000_000, Math.round(width * height * 30 * 0.2)))
}

/** Human labels for the export quality tiers (shared by the Export tab). */
export const EXPORT_QUALITY_LABELS: Record<ExportQuality, string> = {
  standard: 'Standard · smaller file',
  high: 'High · recommended',
  max: 'Max · largest file',
}

/** Live-recording state shared by the top-bar Record button and the Export tab. */
interface RecordingSlice {
  recording: boolean
  recordElapsed: number
  /** Last finished WebM recording — offered to the Convert dialog. */
  lastRecording: Blob | null
  startRecording: () => void
  stopRecording: () => void
}

/** Deterministic MP4 export state shared by top-bar + Export tab. */
interface ExportSlice {
  exportJob: { active: boolean; progress: ExportProgress | null }
  startExport: () => Promise<void>
  cancelExport: () => void
}

type StudioState = {
  config: StudioConfig
  activeTab: StudioTab
  audioMeta: AudioMeta | null
  projectId: string | null
  exportSettings: ExportSettings
  /** Player bar: repeat toggle + output volume 0..1. */
  loop: boolean
  volume: number

  patchVisualizer: (partial: Partial<VisualizerConfig>) => void
  patchBackground: (partial: Partial<BackgroundConfig>) => void
  /** The timeline's Background lane: add a scheduled image change
   *  (inserted sorted by time) */
  addBackgroundImageChange: (change: BackgroundImageChange) => void
  /** Patch one scheduled image change (time edits re-sort the lane) */
  patchBackgroundImageChange: (id: string, partial: Partial<Omit<BackgroundImageChange, 'id'>>) => void
  /** Remove one scheduled image change */
  removeBackgroundImageChange: (id: string) => void
  patchLyrics: (partial: Partial<LyricsConfig>) => void
  patchTitle: (partial: Partial<TitleConfig>) => void
  patchDisc: (partial: Partial<DiscConfig>) => void
  patchWatermark: (partial: Partial<WatermarkConfig>) => void
  patchPulseImage: (partial: Partial<PulseImageConfig>) => void
  patchScreenFilter: (partial: Partial<ScreenFilterConfig>) => void
  patchVhsFilter: (partial: Partial<VhsFilterConfig>) => void
  /** Patches config.camcorderFilter (the Backrooms camcorder print) */
  patchCamcorderFilter: (partial: Partial<CamcorderFilterConfig>) => void
  patchFilmFilter: (partial: Partial<FilmFilterConfig>) => void
  patchHalftoneFilter: (partial: Partial<HalftoneFilterConfig>) => void
  patchGlitchFilter: (partial: Partial<GlitchFilterConfig>) => void
  patchAnaglyphFilter: (partial: Partial<AnaglyphFilterConfig>) => void
  /** Patches config.neonSplitFilter */
  patchNeonSplitFilter: (partial: Partial<NeonSplitFilterConfig>) => void
  /** Patches config.colorGradeFilter */
  patchColorGradeFilter: (partial: Partial<ColorGradeFilterConfig>) => void
  /** Patches config.gradientMapFilter (the standalone gradient-map stage) */
  patchGradientMapFilter: (partial: Partial<GradientMapFilterConfig>) => void
  /** Patches config.adaptiveEqFilter (Vayce's adaptive equalizer / CLAHE) */
  patchAdaptiveEqFilter: (partial: Partial<AdaptiveEqFilterConfig>) => void
  /** Patches config.retinexFilter (Vayce's multiscale Retinex) */
  patchRetinexFilter: (partial: Partial<RetinexFilterConfig>) => void
  /** Patches config.thresholdFilter (Vayce's image threshold stencil) */
  patchThresholdFilter: (partial: Partial<ThresholdFilterConfig>) => void
  /** Patches config.posterizeFilter (Vayce's comic-book poster print) */
  patchPosterizeFilter: (partial: Partial<PosterizeFilterConfig>) => void
  /** Patches config.sketchFilter (Vayce's pencil-sketch print) */
  patchSketchFilter: (partial: Partial<SketchFilterConfig>) => void
  /** Patches config.halationFilter */
  patchHalationFilter: (partial: Partial<HalationFilterConfig>) => void
  /** Patches config.exposureFilter (the instant-film stock grade) */
  patchExposureFilter: (partial: Partial<ExposureFilterConfig>) => void
  /** Patches config.textureFilter (the material-texture displacement stage) */
  patchTextureFilter: (partial: Partial<TextureFilterConfig>) => void
  /** Patches config.polaroidFilter (the polaroid-print wall) */
  patchPolaroidFilter: (partial: Partial<PolaroidFilterConfig>) => void
  patchDitherFilter: (partial: Partial<DitherFilterConfig>) => void
  /** Patches config.pixelateFilter (the 8-bit / 16-bit console look) */
  patchPixelateFilter: (partial: Partial<PixelateFilterConfig>) => void
  /** Patches config.phosphorFilter */
  patchPhosphorFilter: (partial: Partial<PhosphorFilterConfig>) => void
  /** Patches config.contourFilter */
  patchContourFilter: (partial: Partial<ContourFilterConfig>) => void
  /** Patches config.cubifyFilter (the glossy cube-tile print) */
  patchCubifyFilter: (partial: Partial<CubifyFilterConfig>) => void
  /** Patches config.kaleidoscopeFilter (the radial mirror wedges) */
  patchKaleidoscopeFilter: (partial: Partial<KaleidoscopeFilterConfig>) => void
  /** Patches config.fisheyeFilter (the vayce lens bulge) */
  patchFisheyeFilter: (partial: Partial<FisheyeFilterConfig>) => void
  /** Patches config.waveWarpFilter (the water-ripple strip warp) */
  patchWaveWarpFilter: (partial: Partial<WaveWarpFilterConfig>) => void
  /** Patches config.vignetteFilter (the lens edge falloff) */
  patchVignetteFilter: (partial: Partial<VignetteFilterConfig>) => void
  /** Patches config.shakeFilter (the handheld camera drift) */
  patchShakeFilter: (partial: Partial<ShakeFilterConfig>) => void
  /** Patches config.strobeFilter (the random-interval color inversion) */
  patchStrobeFilter: (partial: Partial<StrobeFilterConfig>) => void
  /** Patches config.thermalFilter (the sensor-simulation filter) */
  patchThermalFilter: (partial: Partial<ThermalFilterConfig>) => void
  /** Patches config.timeline (the look timeline's switch + wholesale tracks) */
  patchTimeline: (partial: Partial<LookTimelineConfig>) => void
  /** Adds a section to one element track (the lane re-sorts by time) */
  addLookSection: (track: TimelineSection, section: LookSection) => void
  /** Patches one section by track + id (a moved section re-sorts its lane) */
  patchLookSection: (
    track: TimelineSection,
    id: string,
    partial: Partial<Omit<LookSection, 'id'>>,
  ) => void
  /** Removes one section by track + id */
  removeLookSection: (track: TimelineSection, id: string) => void
  /** LINKED MOVE — slides one section to `targetTime` and shifts EVERY
   *  section on ALL four tracks by the same delta: the whole arrangement
   *  moves together with the block-by-block geometry preserved. Clamped
   *  so nothing leaves the song: no start below 0, no hold past the
   *  end (a last section's `end` rides along and stops at the boundary
   *  with everything else). */
  shiftLookTimeline: (track: TimelineSection, id: string, targetTime: number) => void
  /** Adds an automation lane (a numeric dial driven over song time by
   *  keyframes) to config.timeline.automations */
  addAutomationLane: (lane: AutomationLane) => void
  /** Patches one automation lane by id (keyframes re-sort on write) */
  patchAutomationLane: (id: string, partial: Partial<Omit<AutomationLane, 'id'>>) => void
  /** Removes one automation lane by id */
  removeAutomationLane: (id: string) => void
  /** Patches config.layers (the layers-vs-filters options) */
  patchLayers: (partial: Partial<LayersConfig>) => void
  /** Adds an imported font file to the shared lyrics/title library */
  addCustomFont: (font: CustomFontConfig) => void
  /** Removes a font; any text layer using it falls back to Sans */
  removeCustomFont: (id: string) => void
  /** Patches config.visualizer.gradient */
  patchGradient: (partial: Partial<GradientConfig>) => void
  /** Patches config.background.gradient */
  patchBgGradient: (partial: Partial<GradientConfig>) => void
  applyPreset: (id: GradientPresetId) => void
  setExportSettings: (partial: Partial<ExportSettings>) => void
  setActiveTab: (tab: StudioTab) => void
  setAudioMeta: (meta: AudioMeta | null) => void
  setProjectId: (id: string | null) => void
  setConfig: (config: StudioConfig) => void
  setLoop: (loop: boolean) => void
  setVolume: (volume: number) => void

  /** Randomize-look history: pre-roll snapshots for Undo / Redo / Reset. */
  lookPast: LookSnapshot[]
  lookFuture: LookSnapshot[]
  /** Snapshots the current look BEFORE a roll lands — call right before
   *  randomizeLook() so the roll can be undone, redone and reset. */
  pushLookSnapshot: () => void
  /** Steps one roll back. False when there is nothing to undo. */
  undoLook: () => boolean
  /** Steps one roll forward (after an undo or a reset). False when there is
   *  nothing to redo. */
  redoLook: () => boolean
  /** Jumps back to the look from before the FIRST roll of the streak; the
   *  rolled looks stay on the redo stack. False when there is nothing to
   *  reset. */
  resetLook: () => boolean
} & RecordingSlice &
  ExportSlice

/* ------------------------- recorder internals (module) ------------------------ */

let recorderRef: MediaRecorder | null = null
let recordChunks: Blob[] = []
let recordTimer: number | null = null
let recordStart = 0

function pickRecorderMime(alpha: boolean): string {
  const candidates = alpha
    ? ['video/webm;codecs=vp9', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(candidate)) {
      return candidate
    }
  }
  return ''
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

/** Shared download helper (export tab + PNG seq + recorder). */
export { downloadBlob }

/* --------------------------------- the store --------------------------------- */

let exportCancelFlag = { cancelled: false }

/* ------------------------------- look history -------------------------------- */

/**
 * The config slices the randomizer owns — exactly what Undo / Redo / Reset
 * swap when walking the Randomize streak back and forward: the visualizer
 * card (gradient included), the background and every color tool / filter.
 * Text, uploads, audio, fonts, the polaroid wall and the Filters tab's
 * Layers switches are not the randomizer's dice, so they are deliberately
 * left out — a roll, an undo and a reset never touch them.
 */
const LOOK_KEYS = [
  'visualizer',
  'background',
  // Color tab tools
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
  // Filters tab effects
  'screenFilter',
  'vhsFilter',
  'camcorderFilter',
  'filmFilter',
  'textureFilter',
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
  'vignetteFilter',
  'shakeFilter',
  'strobeFilter',
  'thermalFilter',
] as const

export type LookSnapshot = Pick<StudioConfig, (typeof LOOK_KEYS)[number]>

/** Deep clone of the current look — safe to hold and restore later. */
function captureLook(config: StudioConfig): LookSnapshot {
  const snap = {} as Record<(typeof LOOK_KEYS)[number], unknown>
  for (const key of LOOK_KEYS) snap[key] = config[key]
  return structuredClone(snap) as LookSnapshot
}

/** Each track is a time-ordered arrangement — sections are kept sorted
 *  ascending on every mutation (a dragged section re-sorts in place). */
function sortSections(sections: LookSection[]): LookSection[] {
  return [...sections].sort((a, b) => a.time - b.time)
}

/** The Background lane's transitions, the only values the renderer knows. */
const BG_IMAGE_TRANSITIONS: BackgroundImageTransition[] = [
  'fade',
  'slide-left',
  'slide-right',
  'slide-up',
  'slide-down',
  'zoom',
  'blur',
]

/** Defensive normalize for the timeline's Background cues arriving from
 *  older saves / share links / IndexedDB: every field coerced to type,
 *  garbage entries dropped, the list sorted ascending by time. An absent
 *  or broken list is an EMPTY lane — the base picture then plays the
 *  whole way through, exactly like before the feature existed. */
function sanitizeBgImageChanges(input: unknown): BackgroundImageChange[] {
  if (!Array.isArray(input)) return []
  const out: BackgroundImageChange[] = []
  /** Optional number field: coerced + clamped when present, undefined
   *  (inherit the base framing) when absent or garbage. */
  const num = (v: unknown, lo: number, hi: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : undefined
  for (const raw of input) {
    if (typeof raw !== 'object' || raw === null) continue
    const c = raw as Record<string, unknown>
    if (typeof c.id !== 'string' || !c.id) continue
    if (typeof c.imageSrc !== 'string') continue
    const time = typeof c.time === 'number' && Number.isFinite(c.time) ? Math.max(0, c.time) : 0
    const duration =
      typeof c.duration === 'number' && Number.isFinite(c.duration)
        ? Math.min(6, Math.max(0.1, c.duration))
        : 0.6
    const transition = BG_IMAGE_TRANSITIONS.includes(c.transition as BackgroundImageTransition)
      ? (c.transition as BackgroundImageTransition)
      : 'fade'
    out.push({
      id: c.id,
      time,
      imageSrc: c.imageSrc,
      transition,
      duration,
      name: typeof c.name === 'string' && c.name.trim() ? c.name : 'Image change',
      x: num(c.x, -1, 1),
      y: num(c.y, -1, 1),
      scale: num(c.scale, 0.1, 5),
    })
  }
  return out.sort((a, b) => a.time - b.time)
}

export const useStudioStore = create<StudioState>()((set, get) => ({
  config: structuredClone(DEFAULT_STUDIO_CONFIG),
  activeTab: 'style',
  audioMeta: null,
  projectId: null,
  exportSettings: { ...DEFAULT_EXPORT_SETTINGS },
  loop: false,
  volume: 1,

  // Randomize-look history — empty until the first roll pushes its
  // pre-roll snapshot (setConfig clears it when a project arrives).
  lookPast: [],
  lookFuture: [],

  recording: false,
  recordElapsed: 0,
  lastRecording: null,

  exportJob: { active: false, progress: null },

  patchVisualizer: (partial) =>
    set((s) => ({
      config: { ...s.config, visualizer: { ...s.config.visualizer, ...partial } },
    })),

  patchBackground: (partial) =>
    set((s) => ({
      config: { ...s.config, background: { ...s.config.background, ...partial } },
    })),

  // The Background lane's CRUD: the list stays sorted ascending by time
  // on every write (the renderer scans it in order; the lane draws it
  // left-to-right), so a retimed cue slides to its slot automatically.
  addBackgroundImageChange: (change) =>
    set((s) => ({
      config: {
        ...s.config,
        background: {
          ...s.config.background,
          imageChanges: [...(s.config.background.imageChanges ?? []), change].sort(
            (a, b) => a.time - b.time,
          ),
        },
      },
    })),

  patchBackgroundImageChange: (id, partial) =>
    set((s) => ({
      config: {
        ...s.config,
        background: {
          ...s.config.background,
          imageChanges: (s.config.background.imageChanges ?? [])
            .map((c) => (c.id === id ? { ...c, ...partial } : c))
            .sort((a, b) => a.time - b.time),
        },
      },
    })),

  removeBackgroundImageChange: (id) =>
    set((s) => ({
      config: {
        ...s.config,
        background: {
          ...s.config.background,
          imageChanges: (s.config.background.imageChanges ?? []).filter((c) => c.id !== id),
        },
      },
    })),

  patchLyrics: (partial) =>
    set((s) => ({
      config: { ...s.config, lyrics: { ...s.config.lyrics, ...partial } },
    })),

  patchTitle: (partial) =>
    set((s) => ({
      config: { ...s.config, title: { ...s.config.title, ...partial } },
    })),

  patchDisc: (partial) =>
    set((s) => ({
      config: { ...s.config, disc: { ...s.config.disc, ...partial } },
    })),

  patchWatermark: (partial) =>
    set((s) => ({
      config: { ...s.config, watermark: { ...s.config.watermark, ...partial } },
    })),

  patchPulseImage: (partial) =>
    set((s) => ({
      config: { ...s.config, pulseImage: { ...s.config.pulseImage, ...partial } },
    })),

  patchScreenFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, screenFilter: { ...s.config.screenFilter, ...partial } },
    })),

  patchVhsFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, vhsFilter: { ...s.config.vhsFilter, ...partial } },
    })),

  patchCamcorderFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, camcorderFilter: { ...s.config.camcorderFilter, ...partial } },
    })),

  patchFilmFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, filmFilter: { ...s.config.filmFilter, ...partial } },
    })),

  patchHalftoneFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, halftoneFilter: { ...s.config.halftoneFilter, ...partial } },
    })),

  patchGlitchFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, glitchFilter: { ...s.config.glitchFilter, ...partial } },
    })),

  patchAnaglyphFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, anaglyphFilter: { ...s.config.anaglyphFilter, ...partial } },
    })),

  patchNeonSplitFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, neonSplitFilter: { ...s.config.neonSplitFilter, ...partial } },
    })),

  patchColorGradeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, colorGradeFilter: { ...s.config.colorGradeFilter, ...partial } },
    })),

  patchGradientMapFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, gradientMapFilter: { ...s.config.gradientMapFilter, ...partial } },
    })),

  patchAdaptiveEqFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, adaptiveEqFilter: { ...s.config.adaptiveEqFilter, ...partial } },
    })),

  patchRetinexFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, retinexFilter: { ...s.config.retinexFilter, ...partial } },
    })),

  patchThresholdFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, thresholdFilter: { ...s.config.thresholdFilter, ...partial } },
    })),

  patchPosterizeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, posterizeFilter: { ...s.config.posterizeFilter, ...partial } },
    })),

  patchSketchFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, sketchFilter: { ...s.config.sketchFilter, ...partial } },
    })),

  patchHalationFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, halationFilter: { ...s.config.halationFilter, ...partial } },
    })),

  patchExposureFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, exposureFilter: { ...s.config.exposureFilter, ...partial } },
    })),

  patchTextureFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, textureFilter: { ...s.config.textureFilter, ...partial } },
    })),

  patchPolaroidFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, polaroidFilter: { ...s.config.polaroidFilter, ...partial } },
    })),

  patchDitherFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, ditherFilter: { ...s.config.ditherFilter, ...partial } },
    })),

  patchPixelateFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, pixelateFilter: { ...s.config.pixelateFilter, ...partial } },
    })),

  patchPhosphorFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, phosphorFilter: { ...s.config.phosphorFilter, ...partial } },
    })),

  patchContourFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, contourFilter: { ...s.config.contourFilter, ...partial } },
    })),

  patchCubifyFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, cubifyFilter: { ...s.config.cubifyFilter, ...partial } },
    })),

  patchKaleidoscopeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, kaleidoscopeFilter: { ...s.config.kaleidoscopeFilter, ...partial } },
    })),

  patchFisheyeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, fisheyeFilter: { ...s.config.fisheyeFilter, ...partial } },
    })),

  patchWaveWarpFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, waveWarpFilter: { ...s.config.waveWarpFilter, ...partial } },
    })),

  patchVignetteFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, vignetteFilter: { ...s.config.vignetteFilter, ...partial } },
    })),

  patchShakeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, shakeFilter: { ...s.config.shakeFilter, ...partial } },
    })),

  patchStrobeFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, strobeFilter: { ...s.config.strobeFilter, ...partial } },
    })),

  patchThermalFilter: (partial) =>
    set((s) => ({
      config: { ...s.config, thermalFilter: { ...s.config.thermalFilter, ...partial } },
    })),

  patchTimeline: (partial) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          ...partial,
          ...(partial.tracks
            ? {
                tracks: Object.fromEntries(
                  Object.entries(partial.tracks).map(([k, v]) => [k, sortSections(v)]),
                ) as LookTimelineConfig['tracks'],
              }
            : {}),
        },
      },
    })),

  addLookSection: (track, section) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          tracks: {
            ...s.config.timeline.tracks,
            [track]: sortSections([...s.config.timeline.tracks[track], section]),
          },
        },
      },
    })),

  patchLookSection: (track, id, partial) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          tracks: {
            ...s.config.timeline.tracks,
            [track]: sortSections(
              s.config.timeline.tracks[track].map((c) =>
                c.id === id ? { ...c, ...partial } : c,
              ),
            ),
          },
        },
      },
    })),

  removeLookSection: (track, id) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          tracks: {
            ...s.config.timeline.tracks,
            [track]: s.config.timeline.tracks[track].filter((c) => c.id !== id),
          },
        },
      },
    })),

  shiftLookTimeline: (track, id, targetTime) =>
    set((s) => {
      const tracks = s.config.timeline.tracks
      const anchor = tracks[track].find((c) => c.id === id)
      if (!anchor) return {}
      // The delta the whole arrangement may take: bounded by the earliest
      // start (nothing below 0) and the furthest hold (nothing past the
      // song's end — a last section's explicit `end` binds, everything
      // else binds at its own start).
      const dur =
        s.audioMeta?.duration && s.audioMeta.duration > 0.5 ? s.audioMeta.duration : Number.POSITIVE_INFINITY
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
      if (minStart === Infinity) return {}
      const requested = targetTime - anchor.time
      const delta = Math.max(-minStart, Math.min(dur - maxEnd, requested))
      if (delta === 0) return {}
      // Uniform shift — order is preserved, so no re-sort needed. Ends
      // ride along and stay at least 0.1s past their own start.
      const nextTracks = Object.fromEntries(
        TIMELINE_SECTION_ORDER.map((key) => [
          key,
          tracks[key].map((sec) => {
            const time = Math.max(0, sec.time + delta)
            const end =
              sec.end == null ? null : Math.max(time + 0.1, Math.min(dur, sec.end + delta))
            return { ...sec, time, end }
          }),
        ]),
      ) as LookTimelineConfig['tracks']
      return {
        config: {
          ...s.config,
          timeline: { ...s.config.timeline, tracks: nextTracks },
        },
      }
    }),

  // Automation lanes — numeric dials driven over song time by keyframes
  // (the Perspective Direction / Depth sweep and the Style tab's sliders).
  // The lanes live in config.timeline.automations and ride the timeline's
  // master switch; keyframes re-sort on every write so the evaluated
  // curve stays a pure function of song time.

  addAutomationLane: (lane) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          automations: [...(s.config.timeline.automations ?? []), lane],
        },
      },
    })),

  patchAutomationLane: (id, partial) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          automations: (s.config.timeline.automations ?? []).map((lane) =>
            lane.id === id
              ? {
                  ...lane,
                  ...partial,
                  ...(partial.keyframes
                    ? { keyframes: sortKeyframes(partial.keyframes) }
                    : {}),
                }
              : lane,
          ),
        },
      },
    })),

  removeAutomationLane: (id) =>
    set((s) => ({
      config: {
        ...s.config,
        timeline: {
          ...s.config.timeline,
          automations: (s.config.timeline.automations ?? []).filter((lane) => lane.id !== id),
        },
      },
    })),

  patchLayers: (partial) =>
    set((s) => ({
      config: { ...s.config, layers: { ...s.config.layers, ...partial } },
    })),

  addCustomFont: (font) =>
    set((s) => ({ config: { ...s.config, fonts: [...s.config.fonts, font] } })),

  removeCustomFont: (id) =>
    set((s) => ({
      config: {
        ...s.config,
        fonts: s.config.fonts.filter((f) => f.id !== id),
        // Layers pointing at the removed font fall back to Sans.
        lyrics:
          s.config.lyrics.font === id ? { ...s.config.lyrics, font: 'sans' } : s.config.lyrics,
        title: s.config.title.font === id ? { ...s.config.title, font: 'sans' } : s.config.title,
      },
    })),

  patchGradient: (partial) =>
    set((s) => ({
      config: {
        ...s.config,
        visualizer: {
          ...s.config.visualizer,
          gradient: { ...s.config.visualizer.gradient, ...partial },
        },
      },
    })),

  patchBgGradient: (partial) =>
    set((s) => ({
      config: {
        ...s.config,
        background: {
          ...s.config.background,
          gradient: { ...s.config.background.gradient, ...partial },
        },
      },
    })),

  applyPreset: (id) =>
    set((s) => ({
      config: {
        ...s.config,
        visualizer: {
          ...s.config.visualizer,
          gradient: {
            ...s.config.visualizer.gradient,
            stops: GRADIENT_PRESETS[id].stops.map((stop) => ({ ...stop })),
          },
        },
      },
    })),

  setExportSettings: (partial) =>
    set((s) => ({ exportSettings: { ...s.exportSettings, ...partial } })),

  setActiveTab: (activeTab) => set({ activeTab }),
  setAudioMeta: (audioMeta) => set({ audioMeta }),
  setProjectId: (projectId) => set({ projectId }),
  setConfig: (config) => {
    // The retired Dot Sphere FILTER graduates into the Dot Sphere STYLE:
    // old saves that tuned the filter's dials carry them over (the same
    // look re-renders when the user picks the style in the grid). The
    // style itself is NOT auto-switched — the user picks it like any
    // other style. The cast is deliberate: the field only exists in saves
    // made before the filter moved to the Style tab.
    const legacyDotSphere = (
      config as StudioConfig & {
        dotSphereFilter?: {
          size: number
          rows: number
          dotSize: number
          flowSpeed: number
          waveAmount: number
          waveScale: number
          waveSpeed: number
          bandTwist: number
          ripple: number
          glow: number
          backdrop: number
          colorMode: 'neon' | 'picture'
          beatReactive: boolean
          beatStrength: number
        }
      }
    ).dotSphereFilter
    return set({
      // Merge over the factory defaults so configs saved by older versions
      // (missing newer fields like background.imageSrc / shade) still load.
      config: {
        visualizer: {
          ...DEFAULT_STUDIO_CONFIG.visualizer,
          ...config.visualizer,
          // The retired 'horizon' road style lives on as 'perspective' (same
          // geometry family) — remap old saves so nothing renders blank. The
          // string cast is deliberate: old saves may carry any style string.
          style:
            (config.visualizer as VisualizerConfig | undefined)?.style ===
            ('horizon' as VisualizerConfig['style'])
              ? 'perspective'
              : ((config.visualizer as VisualizerConfig | undefined)?.style ??
                DEFAULT_STUDIO_CONFIG.visualizer.style),
          // The retired Dot Sphere FILTER graduates into the Dot Sphere
          // STYLE: old saves that tuned the filter's dials carry them over
          // (the same look re-renders when the user picks the style). The
          // style itself is NOT auto-switched — the user picks it in the
          // grid like any other style.
          ...(legacyDotSphere
            ? {
                dotSphereSize: legacyDotSphere.size,
                dotSphereRows: legacyDotSphere.rows,
                dotSphereDotSize: legacyDotSphere.dotSize,
                dotSphereFlow: legacyDotSphere.flowSpeed,
                dotSphereWave: legacyDotSphere.waveAmount,
                dotSphereWaveScale: legacyDotSphere.waveScale,
                dotSphereWaveSpeed: legacyDotSphere.waveSpeed,
                dotSphereTwist: legacyDotSphere.bandTwist,
                dotSphereRipple: legacyDotSphere.ripple,
                dotSphereGlow: legacyDotSphere.glow,
                dotSphereColors: legacyDotSphere.colorMode,
                dotSphereBeat: legacyDotSphere.beatReactive,
                dotSphereBeatStrength: legacyDotSphere.beatStrength,
              }
            : {}),
        },
        background: {
          ...DEFAULT_STUDIO_CONFIG.background,
          ...config.background,
          // Saves from before the multi-region focus carried a single
          // `zoomRegion` number — seed the selection from it (the old
          // key itself is dropped, it no longer exists on the type).
          ...(config.background &&
          !Array.isArray(config.background.zoomRegions) &&
          typeof (config.background as { zoomRegion?: number }).zoomRegion === 'number'
            ? {
                zoomRegions: [
                  Math.min(8, Math.max(0, Math.round((config.background as { zoomRegion?: number }).zoomRegion ?? 4))),
                ],
              }
            : {}),
          // Saves from before the flicker's Interval slider carried
          // `flickerRate`, a 0..1 dial whose mean gap was 6 − 5.2·rate
          // seconds — translate it into the real seconds the Interval
          // slider now sets (the old key itself is dropped, it no longer
          // exists on the type).
          ...(config.background &&
          !('flickerInterval' in config.background) &&
          typeof (config.background as { flickerRate?: number }).flickerRate === 'number'
            ? {
                flickerInterval: Math.min(
                  15,
                  Math.max(
                    0.2,
                    6 -
                      5.2 *
                        Math.min(1, Math.max(0, (config.background as { flickerRate?: number }).flickerRate ?? 0.35)),
                  ),
                ),
              }
            : {}),
          // The timeline's Background lane: saves from before it carry no
          // list (an empty lane), arrivals are coerced field-by-field and
          // sorted — a broken entry never takes the background down.
          imageChanges: sanitizeBgImageChanges(config.background?.imageChanges),
        },
        lyrics: { ...DEFAULT_STUDIO_CONFIG.lyrics, ...config.lyrics },
        title: {
          ...DEFAULT_STUDIO_CONFIG.title,
          ...config.title,
          // Saves from before the subtitle got its own case switch rendered
          // the subtitle's caps off the title's Uppercase flag — backfill the
          // new per-block flag from that old coupled one (not the factory
          // default) so existing lockups render exactly as they did.
          ...(config.title && !('subtitleUppercase' in config.title)
            ? {
                subtitleUppercase:
                  (config.title as { uppercase?: boolean }).uppercase ??
                  DEFAULT_STUDIO_CONFIG.title.uppercase,
              }
            : {}),
        },
        disc: { ...DEFAULT_STUDIO_CONFIG.disc, ...config.disc },
        watermark: { ...DEFAULT_STUDIO_CONFIG.watermark, ...config.watermark },
        pulseImage: { ...DEFAULT_STUDIO_CONFIG.pulseImage, ...config.pulseImage },
        screenFilter: { ...DEFAULT_STUDIO_CONFIG.screenFilter, ...config.screenFilter },
        vhsFilter: { ...DEFAULT_STUDIO_CONFIG.vhsFilter, ...config.vhsFilter },
        camcorderFilter: { ...DEFAULT_STUDIO_CONFIG.camcorderFilter, ...config.camcorderFilter },
        filmFilter: { ...DEFAULT_STUDIO_CONFIG.filmFilter, ...config.filmFilter },
        halftoneFilter: { ...DEFAULT_STUDIO_CONFIG.halftoneFilter, ...config.halftoneFilter },
        glitchFilter: { ...DEFAULT_STUDIO_CONFIG.glitchFilter, ...config.glitchFilter },
        anaglyphFilter: { ...DEFAULT_STUDIO_CONFIG.anaglyphFilter, ...config.anaglyphFilter },
        adaptiveEqFilter: { ...DEFAULT_STUDIO_CONFIG.adaptiveEqFilter, ...config.adaptiveEqFilter },
        retinexFilter: { ...DEFAULT_STUDIO_CONFIG.retinexFilter, ...config.retinexFilter },
        thresholdFilter: { ...DEFAULT_STUDIO_CONFIG.thresholdFilter, ...config.thresholdFilter },
        posterizeFilter: { ...DEFAULT_STUDIO_CONFIG.posterizeFilter, ...config.posterizeFilter },
        sketchFilter: { ...DEFAULT_STUDIO_CONFIG.sketchFilter, ...config.sketchFilter },
        neonSplitFilter: { ...DEFAULT_STUDIO_CONFIG.neonSplitFilter, ...config.neonSplitFilter },
        colorGradeFilter: { ...DEFAULT_STUDIO_CONFIG.colorGradeFilter, ...config.colorGradeFilter },
        gradientMapFilter: { ...DEFAULT_STUDIO_CONFIG.gradientMapFilter, ...config.gradientMapFilter },
        halationFilter: { ...DEFAULT_STUDIO_CONFIG.halationFilter, ...config.halationFilter },
        exposureFilter: { ...DEFAULT_STUDIO_CONFIG.exposureFilter, ...config.exposureFilter },
        textureFilter: { ...DEFAULT_STUDIO_CONFIG.textureFilter, ...config.textureFilter },
        polaroidFilter: { ...DEFAULT_STUDIO_CONFIG.polaroidFilter, ...config.polaroidFilter },
        ditherFilter: { ...DEFAULT_STUDIO_CONFIG.ditherFilter, ...config.ditherFilter },
        pixelateFilter: { ...DEFAULT_STUDIO_CONFIG.pixelateFilter, ...config.pixelateFilter },
        phosphorFilter: { ...DEFAULT_STUDIO_CONFIG.phosphorFilter, ...config.phosphorFilter },
        contourFilter: { ...DEFAULT_STUDIO_CONFIG.contourFilter, ...config.contourFilter },
        cubifyFilter: { ...DEFAULT_STUDIO_CONFIG.cubifyFilter, ...config.cubifyFilter },
        kaleidoscopeFilter: { ...DEFAULT_STUDIO_CONFIG.kaleidoscopeFilter, ...config.kaleidoscopeFilter },
        fisheyeFilter: { ...DEFAULT_STUDIO_CONFIG.fisheyeFilter, ...config.fisheyeFilter },
        waveWarpFilter: { ...DEFAULT_STUDIO_CONFIG.waveWarpFilter, ...config.waveWarpFilter },
        vignetteFilter: { ...DEFAULT_STUDIO_CONFIG.vignetteFilter, ...config.vignetteFilter },
        shakeFilter: { ...DEFAULT_STUDIO_CONFIG.shakeFilter, ...config.shakeFilter },
        strobeFilter: { ...DEFAULT_STUDIO_CONFIG.strobeFilter, ...config.strobeFilter },
        thermalFilter: { ...DEFAULT_STUDIO_CONFIG.thermalFilter, ...config.thermalFilter },
        // The look timeline: every cue field coerced to type + sorted (old
        // saves, share links and IndexedDB projects may carry anything).
        timeline: sanitizeTimeline(config.timeline),
        // Layers-vs-filters options: new saves carry their own section; old
        // saves graduate the halftone's flip-gated "Layers stay colored".
        layers: resolveLayersConfig(config),
        // Imported font library — keep only well-formed entries.
        fonts: Array.isArray(config.fonts)
          ? config.fonts.filter(
              (f): f is CustomFontConfig =>
                !!f && typeof f.id === 'string' && typeof f.data === 'string' && f.data.length > 0,
            )
          : [],
      },
      // A project (or share link, or demo) arriving wholesale is a new look
      // timeline — the previous rolls have nothing to do with it anymore.
      lookPast: [],
      lookFuture: [],
    })
  },

  setLoop: (loop) => {
    set({ loop })
    getEngine()?.setLoop(loop)
  },

  /* ----------------------------- look history ----------------------------- */

  // Pre-roll snapshot for the Randomize button: the current look joins the
  // undo stack and any redo future is cut off (a fresh roll is a new leaf).
  pushLookSnapshot: () => {
    set((s) => ({ lookPast: [...s.lookPast, captureLook(s.config)], lookFuture: [] }))
  },

  undoLook: () => {
    const { lookPast, lookFuture, config } = get()
    const previous = lookPast[lookPast.length - 1]
    if (!previous) return false
    set({
      config: { ...config, ...structuredClone(previous) },
      lookPast: lookPast.slice(0, -1),
      lookFuture: [...lookFuture, captureLook(config)],
    })
    return true
  },

  redoLook: () => {
    const { lookPast, lookFuture, config } = get()
    const next = lookFuture[lookFuture.length - 1]
    if (!next) return false
    set({
      config: { ...config, ...structuredClone(next) },
      lookPast: [...lookPast, captureLook(config)],
      lookFuture: lookFuture.slice(0, -1),
    })
    return true
  },

  resetLook: () => {
    const { lookPast, config } = get()
    const original = lookPast[0]
    if (!original) return false
    // Back to the look from before the first roll; every rolled look joins
    // the redo stack nearest-first, so Redo walks the streak forward again
    // one press at a time.
    set({
      config: { ...config, ...structuredClone(original) },
      lookPast: [],
      lookFuture: [captureLook(config), ...lookPast.slice(1).reverse()],
    })
    return true
  },

  setVolume: (volume) => {
    set({ volume })
    getEngine()?.setVolume(volume)
  },

  /* ------------------------------ recording ------------------------------ */

  startRecording: () => {
    if (get().recording) return
    const canvas = getPreviewCanvas()
    if (!canvas) {
      toast.error('Preview canvas not ready')
      return
    }
    const alpha = get().config.background.mode === 'transparent'
    let stream: MediaStream
    try {
      stream = canvas.captureStream(30)
    } catch {
      toast.error('Canvas capture is not supported in this browser')
      return
    }
    const mimeType = pickRecorderMime(alpha)
    let recorder: MediaRecorder
    try {
      const options: MediaRecorderOptions = {
        videoBitsPerSecond: recordingVideoBitrate(canvas.width, canvas.height),
      }
      if (mimeType) options.mimeType = mimeType
      recorder = new MediaRecorder(stream, options)
    } catch {
      toast.error('MediaRecorder could not start in this browser')
      return
    }
    recordChunks = []
    recorder.ondataavailable = (e: BlobEvent) => {
      if (e.data.size > 0) recordChunks.push(e.data)
    }
    recorder.onstop = () => {
      const blob = new Blob(recordChunks, { type: recorder.mimeType || 'video/webm' })
      stream.getTracks().forEach((t) => t.stop())
      set({ lastRecording: blob.size > 0 ? blob : null })
      if (blob.size > 0) {
        downloadBlob(blob, 'spectra-recording.webm')
        toast.success('Recording saved', {
          description: `spectra-recording.webm · ${(blob.size / (1024 * 1024)).toFixed(1)} MB`,
        })
      } else {
        toast.error('Recording was empty')
      }
    }
    recorder.start()
    recorderRef = recorder

    // Force playback from the top so the capture is a full run-through.
    getPreviewControls()?.seek(0)
    getPreviewControls()?.play()

    set({ recording: true, recordElapsed: 0 })
    recordStart = Date.now()
    recordTimer = window.setInterval(() => {
      const secs = (Date.now() - recordStart) / 1000
      set({ recordElapsed: secs })
      // Auto-stop once playback has finished (audio ended or demo loop wrapped).
      const controls = getPreviewControls()
      if (secs > 1.5 && controls && !controls.isPlaying()) get().stopRecording()
    }, 250)
  },

  stopRecording: () => {
    if (recordTimer !== null) {
      window.clearInterval(recordTimer)
      recordTimer = null
    }
    const rec = recorderRef
    if (rec && rec.state !== 'inactive') rec.stop()
    recorderRef = null
    set({ recording: false })
    getPreviewControls()?.pause()
  },

  /* -------------------------------- export -------------------------------- */

  startExport: async () => {
    const state = get()
    if (state.exportJob.active) return
    const engine = getEngine()
    const audioBuffer = engine?.audioBuffer
    if (!audioBuffer) {
      toast.error('Load audio first', {
        description: 'Deterministic export muxes your original audio file.',
      })
      return
    }
    const fmt = state.exportSettings.format
    exportCancelFlag = { cancelled: false }
    set({ exportJob: { active: true, progress: null }, activeTab: 'export' })
    try {
      const runExport = () =>
        fmt === 'webm'
          ? exportWEBM({
              config: state.config,
              settings: state.exportSettings,
              audioBuffer,
              onProgress: (progress) => set({ exportJob: { active: true, progress } }),
              signal: exportCancelFlag,
              onNotice: (message) => toast.warning('Export notice', { description: message }),
            })
          : exportMP4({
              config: state.config,
              settings: state.exportSettings,
              audioBuffer,
              onProgress: (progress) => set({ exportJob: { active: true, progress } }),
              signal: exportCancelFlag,
              onNotice: (message) => toast.warning('Export notice', { description: message }),
            })

      const result: ExportMediaResult = await runExport()
      let blob = result.blob

      // Social-media guarantee for the MP4 target: the file must carry AAC
      // audio — Facebook/Instagram reject Opus-in-MP4, and some browsers have
      // no AAC encoder (the exporter then muxes Opus or nothing). Fix the
      // soundtrack in-browser with ffmpeg.wasm; the video stream is copied,
      // so this costs seconds, not a re-render. Failures degrade to the
      // un-converted file with a warning rather than losing the export.
      if (fmt === 'mp4' && result.audioKind !== 'aac') {
        const dur = result.durationSec
        const converting = (pct: number) =>
          set({
            exportJob: {
              active: true,
              progress: {
                phase: 'converting',
                progress: Math.min(0.97, pct / 100),
                time: dur * Math.min(1, pct / 100),
              },
            },
          })
        try {
          if (result.audioKind === 'opus') {
            blob = await transcodeMp4AudioToAac(result.blob, {
              durationSec: dur,
              onProgress: converting,
            })
          } else {
            // Silent MP4 (no audio encoder at all): attach the original song
            // — re-encoded lossless-ish to WAV — as a fresh AAC track.
            blob = await muxWavIntoMp4(
              result.blob,
              audioBufferToWav(audioBuffer, dur, state.exportSettings.startSec ?? 0),
              { durationSec: dur, onProgress: converting },
            )
          }
        } catch {
          toast.warning('Audio could not be converted to AAC', {
            description:
              result.audioKind === 'opus'
                ? 'The file keeps Opus audio, which Facebook may reject. Check your connection and export again.'
                : 'The video stays silent (Facebook accepts it, just without sound).',
          })
        }
      }

      const ext = fmt === 'webm' ? 'webm' : 'mp4'
      const base = sanitizeFilename(state.audioMeta?.name ?? 'spectra')
      const filename = `${base}-${state.exportSettings.fps}fps.${ext}`
      downloadBlob(blob, filename)
      toast.success(`${ext.toUpperCase()} exported`, {
        description: `${filename} · ${(blob.size / (1024 * 1024)).toFixed(1)} MB`,
      })
    } catch (err) {
      if (exportCancelFlag.cancelled) {
        toast.info('Export cancelled')
      } else {
        toast.error('Export failed', {
          description: err instanceof Error ? err.message : 'Unknown error while exporting.',
        })
      }
    } finally {
      set({ exportJob: { active: false, progress: null } })
    }
  },

  cancelExport: () => {
    exportCancelFlag.cancelled = true
  },
}))

/** Dev-only debug hook: live access to the store for browser-console probes
 *  and automated verification (agent-browser). Never present in production
 *  bundles — tree-shaken by the NODE_ENV guard (and inert outside a browser,
 *  so the bun-run harnesses that import the store keep working). */
if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') {
  ;(window as unknown as { __studio?: typeof useStudioStore }).__studio = useStudioStore
}

/** Cooperative cancel handle for the running export (read by the Export tab). */
export function isExportCancelled(): boolean {
  return exportCancelFlag.cancelled
}
