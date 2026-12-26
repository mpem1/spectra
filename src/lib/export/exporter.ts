/**
 * Pulse Studio — deterministic MP4 export pipeline.
 *
 * Browser-side, fully offline: renders every frame with the pure renderFrame()
 * at the export resolution, encodes H.264 (WebCodecs VideoEncoder) + AAC
 * (AudioEncoder) and muxes both into a single MP4 via mp4-muxer. The audio
 * track is TRUE STEREO taken straight from the original decoded AudioBuffer
 * (left → L, right → R, mono duplicated), encoded at 256 kbps AAC and
 * truncated to the exported length, so it stays faithful to the source file.
 *
 * Determinism rules:
 *  - OfflineAnalyzer.frame() is called strictly sequentially 0,1,2,… so its
 *    temporal smoothing state advances exactly like the live preview.
 *  - renderFrame() is pure (no Math.random / Date.now / shared state).
 *  - VideoFrame timestamps are derived from the frame index, never the clock.
 *  - requestAnimationFrame is NEVER used (headless-tab safe; export works even
 *    when the preview canvas is unmounted).
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { ArrayBufferTarget as WebMArrayBufferTarget, Muxer as WebMMuxer } from 'webm-muxer'
import { OfflineAnalyzer } from '../audio/offline'
import { renderFrame } from '../visualizer/renderer'
import { loadBackgroundImage } from '../visualizer/image-cache'
import { registerCustomFonts } from '../visualizer/custom-fonts'
import {
  isGifSrc,
  prepareExportVideo,
  prepareGif,
  releaseExportVideo,
  seekExportVideo,
} from '../visualizer/animated-bg'
import { bindSeratoSource, prepareSeratoEnvelope } from '../visualizer/serato'
import type {
  ExportProgress,
  ExportQuality,
  ExportSettings,
  StudioConfig,
} from '../visualizer/types'
import { RESOLUTION_DIMS as RESOLUTIONS } from '../visualizer/types'

/**
 * True when the export's frames will touch the Serato strip: the base
 * style is Serato, or a look-timeline cue switches the style to it
 * mid-song — the whole-song envelope + sync binding must exist before
 * frame 0 either way.
 */
function timelineTouchesSerato(config: StudioConfig): boolean {
  if (config.visualizer.style === 'serato') return true
  const tl = config.timeline
  if (!tl?.enabled) return false
  const styleTrack = tl.tracks?.style
  if (!styleTrack) return false
  return styleTrack.some(
    (sec) =>
      (sec.look as { visualizer?: { style?: string } } | undefined)?.visualizer?.style ===
      'serato',
  )
}

export interface ExportMP4Options {
  /** Studio configuration to render (visualizer/background/lyrics). */
  config: StudioConfig
  /** Export settings (format/fps/resolution/length) from the store. */
  settings: ExportSettings
  /** Decoded audio buffer from the AudioEngine (get audioBuffer()). */
  audioBuffer: AudioBuffer
  /** Optional progress callback, 0..1 overall with phase + song time. */
  onProgress?: (progress: ExportProgress) => void
  /** Cooperative cancel flag — polled between frames/chunks. */
  signal?: { cancelled: boolean }
  /** Optional non-fatal notice (e.g. "audio skipped — no encoder"). */
  onNotice?: (message: string) => void
}

/** Thrown when opts.signal.cancelled flips true mid-export. */
export class ExportCancelledError extends Error {
  constructor() {
    super('Export cancelled')
    this.name = 'ExportCancelledError'
  }
}

/** Audio track kinds a finished export can carry. */
export type ExportAudioKind = 'aac' | 'opus' | 'silent'

export interface ExportMediaResult {
  blob: Blob
  /** AAC for mp4 targets, Opus for webm, 'silent' when no audio encoder exists. */
  audioKind: ExportAudioKind
  /** The winning WebCodecs video codec string (diagnostics). */
  videoCodec: string
  frames: number
  durationSec: number
}

/**
 * Per-quality bitrate tuning, expressed as bits-per-pixel-per-frame (bpp).
 * Synthetic visualizer content (glow, gradients, saturated neon on dark)
 * compresses poorly at camera-style rates — banding shows up fast — so the
 * factors here are deliberately generous:
 *  - standard ≈ 0.12 bpp: 1080p30 →  7.5 Mbps (small files, still decent)
 *  - high     ≈ 0.28 bpp: 1080p30 → 17.4 Mbps (recommended default)
 *  - max      ≈ 0.45 bpp: 1080p30 → 28.0 Mbps (near transparent)
 * Grain, film dust and glitch slices are the worst case for H.264 — they
 * read as mush at camera-style rates, so High now targets what premium
 * tools ship (16–25 Mbps at 1080p30). The clamp keeps short/low-res exports
 * from dropping below usable rates and full-length 1080p60 "max" runs from
 * becoming absurdly large.
 */
const QUALITY_PRESETS: Record<ExportQuality, { bpp: number; min: number; max: number }> = {
  standard: { bpp: 0.12, min: 5_000_000, max: 24_000_000 },
  high: { bpp: 0.28, min: 10_000_000, max: 60_000_000 },
  max: { bpp: 0.45, min: 16_000_000, max: 80_000_000 },
}

/**
 * Smallest H.264 High-profile level that legally carries this stream
 * (macroblock/second AND bitrate ceilings from Annex A). Encoding 1080p60
 * — or 1080p30 above 20 Mbps — while declaring level 4.0 makes strict
 * decoders refuse or degrade the file, so the level is derived from the
 * actual resolution × fps × bitrate.
 */
function h264LevelHex(width: number, height: number, fps: number, bitrate: number): string {
  const macroblocksPerSec = ((width + 15) >> 4) * ((height + 15) >> 4) * fps
  if (macroblocksPerSec <= 245_760) {
    // level 4.0 tops out at 20 Mbps (High profile) — 1080p30 and below
    return bitrate > 20_000_000 ? '2a' : '28'
  }
  if (macroblocksPerSec <= 522_240) {
    // level 4.2 — up to 1080p60, 50 Mbps ceiling
    return bitrate > 50_000_000 ? '33' : '2a'
  }
  return '33' // level 5.1 — headroom beyond
}

/** H.264 High profile configs tried in order, then a constrained-baseline fallback. */
function avcCodecCandidates(width: number, height: number, fps: number, bitrate: number): string[] {
  const high = `avc1.6400${h264LevelHex(width, height, fps, bitrate)}`
  return [high, 'avc1.640033', 'avc1.42001f']
}

/**
 * Rate-control option sets, tried in order. `latencyMode: 'quality'` tells the
 * encoder it is encoding offline (spend more time per frame) and VBR squeezes
 * visibly more quality out of dark, high-contrast content than a fixed rate.
 * Older WebCodecs builds that reject the extra knobs fall back to plain CBR.
 */
type EncoderConfig = VideoEncoderConfig & {
  bitrateMode?: 'constant' | 'variable' | 'quantitative'
}
const RATE_CONTROL_SETS: Array<Partial<EncoderConfig>> = [
  { latencyMode: 'quality', bitrateMode: 'variable' },
  { latencyMode: 'quality' },
  {},
]

/**
 * Audio codec negotiation, tried in order of compatibility:
 *  - AAC (best player support: DaVinci, QuickTime, VLC) — unavailable in some
 *    Chromium builds (headless, some Linux distros) because it is proprietary.
 *    256 kbps AAC-LC stereo is effectively transparent (Apple Music tier).
 *  - Opus (royalty-free, widely supported in Chromium) — but Opus only runs at
 *    8/12/16/24/48 kHz, so 44.1 kHz sources must be resampled to 48 kHz.
 *    192 kbps Opus is already transparent for music (it is more efficient
 *    than AAC), so it keeps the lower rate.
 * If neither is available the export continues with a silent video track.
 */
type NegotiatedAudio =
  | { kind: 'aac'; sampleRate: number; chL: Float32Array; chR: Float32Array }
  | { kind: 'opus'; sampleRate: number; chL: Float32Array; chR: Float32Array }
  | { kind: 'silent' }

/**
 * True-stereo source extraction, truncated to the exported length.
 * Channel views reference the decoded AudioBuffer directly (no copy) so the
 * common AAC path costs zero extra memory. Mono sources are duplicated to
 * both planes; >2-channel sources use the first two channels.
 */
function extractStereoAudio(buffer: AudioBuffer, maxSeconds: number, startSeconds = 0): {
  chL: Float32Array
  chR: Float32Array
  sampleRate: number
  truncated: boolean
} {
  const first = Math.min(
    buffer.length,
    Math.max(0, Math.round(startSeconds * buffer.sampleRate)),
  )
  const maxSamples = Math.min(
    buffer.length - first,
    Math.max(1, Math.ceil(maxSeconds * buffer.sampleRate)),
  )
  const left = buffer.getChannelData(0)
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : left
  return {
    chL: left.subarray(first, first + maxSamples),
    chR: right.subarray(first, first + maxSamples),
    sampleRate: buffer.sampleRate,
    truncated: first + maxSamples < buffer.length,
  }
}

/** Deterministic linear-interpolation resampler (per channel). */
function resampleLinear(src: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (srcRate === dstRate) return src
  const ratio = srcRate / dstRate
  const dstLen = Math.max(1, Math.floor(src.length / ratio))
  const out = new Float32Array(dstLen)
  for (let i = 0; i < dstLen; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, src.length - 1)
    const frac = pos - i0
    out[i] = src[i0] * (1 - frac) + src[i1] * frac
  }
  return out
}

async function negotiateAudioCodec(audio: {
  chL: Float32Array
  chR: Float32Array
  sampleRate: number
}): Promise<NegotiatedAudio> {
  const aacConfig: AudioEncoderConfig = {
    codec: 'mp4a.40.2',
    sampleRate: audio.sampleRate,
    numberOfChannels: 2,
    bitrate: 256_000,
  }
  try {
    const support = await AudioEncoder.isConfigSupported(aacConfig)
    if (support.supported) {
      return { kind: 'aac', sampleRate: audio.sampleRate, chL: audio.chL, chR: audio.chR }
    }
  } catch {
    /* fall through to Opus */
  }

  // Opus requires 48 kHz (or lower standard rates) — resample if needed.
  const opusRate = 48_000
  const opusL = resampleLinear(audio.chL, audio.sampleRate, opusRate)
  const opusR = resampleLinear(audio.chR, audio.sampleRate, opusRate)
  const opusConfig: AudioEncoderConfig = {
    codec: 'opus',
    sampleRate: opusRate,
    numberOfChannels: 2,
    bitrate: 192_000,
  }
  try {
    const support = await AudioEncoder.isConfigSupported(opusConfig)
    if (support.supported) {
      return { kind: 'opus', sampleRate: opusRate, chL: opusL, chR: opusR }
    }
  } catch {
    /* fall through to silent video */
  }
  return { kind: 'silent' }
}

/** Microtask-friendly sleep used for backpressure + event-loop yields. */
function sleep(ms = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Decode every optional asset that must exist before frame 0 so each
 * rendered frame includes it (deterministic output): background image,
 * album art / disc face, watermark, pulse image, image-visualizer artwork,
 * imported fonts, and the background video or GIF. Returns the background
 * video source ('' when none) so the render loop can seek it per frame.
 */
async function prepareExportAssets(
  config: StudioConfig,
  onNotice?: (message: string) => void,
): Promise<string> {
  if (config.background.mode === 'image' && config.background.imageSrc) {
    try {
      await loadBackgroundImage(config.background.imageSrc)
    } catch {
      onNotice?.('Background image could not be loaded — exporting with a dark background.')
    }
  }
  // The timeline's Background lane: every scheduled picture must be
  // decoded before frame 0 too — a cue's transition reads its image
  // synchronously mid-render, and a miss would hold the previous
  // picture past the cue (the preview's decode-late look, frozen
  // into the export).
  for (const change of config.background.imageChanges ?? []) {
    if (!change.imageSrc) continue
    try {
      await loadBackgroundImage(change.imageSrc)
    } catch {
      onNotice?.('A timeline background image could not be loaded — its cue keeps the previous picture.')
    }
  }
  if (config.disc?.enabled && config.disc.imageSrc) {
    try {
      await loadBackgroundImage(config.disc.imageSrc)
    } catch {
      onNotice?.('Album art could not be loaded — exporting with a blank disc.')
    }
  }
  // Optional separate disc-face image (vinyl label / CD face / cassette label).
  if (config.disc?.enabled && config.disc.discImageSrc) {
    try {
      await loadBackgroundImage(config.disc.discImageSrc)
    } catch {
      onNotice?.('Disc face art could not be loaded — exporting with the shared album art.')
    }
  }
  // Corner watermark logo — must be on frame 0 like every other layer.
  if (config.watermark?.enabled && config.watermark.imageSrc) {
    try {
      await loadBackgroundImage(config.watermark.imageSrc)
    } catch {
      onNotice?.('Watermark logo could not be loaded — exporting without it.')
    }
  }
  // Pulse image (music-reactive emblem) — same frame-0 rule.
  if (config.pulseImage?.enabled && config.pulseImage.imageSrc) {
    try {
      await loadBackgroundImage(config.pulseImage.imageSrc)
    } catch {
      onNotice?.('Pulse image could not be loaded — exporting without it.')
    }
  }
  // Image visualizer style — the whole style renders around this artwork,
  // so frame 0 needs it decoded too.
  if (config.visualizer.style === 'imgviz' && config.visualizer.imgvizSrc) {
    try {
      await loadBackgroundImage(config.visualizer.imgvizSrc)
    } catch {
      onNotice?.('Image visualizer artwork could not be loaded — the style shows its placeholder.')
    }
  }
  // Dot Sphere's face picture — the ball's face prints on frame 0 too.
  if (
    config.visualizer.style === 'dotsphere' &&
    config.visualizer.dotSphereFace === 'image' &&
    config.visualizer.dotSphereFaceSrc
  ) {
    try {
      await loadBackgroundImage(config.visualizer.dotSphereFaceSrc)
    } catch {
      onNotice?.('Dot Sphere face picture could not be loaded — the ball shows its face color.')
    }
  }
  // Texture filter's custom bump image — the texture warps frame 0 too.
  if (
    config.textureFilter?.enabled &&
    config.textureFilter.type === 'custom' &&
    config.textureFilter.customSrc
  ) {
    try {
      await loadBackgroundImage(config.textureFilter.customSrc)
    } catch {
      onNotice?.('Custom texture image could not be loaded — the texture stage is skipped.')
    }
  }
  // Polaroid wall's own images — frame 0 prints the per-card photo on every
  // card / reveals the wall image across the page / draws the 'image'
  // backdrop, so every one must be decoded before the first frame.
  {
    const pf = config.polaroidFilter
    const srcs = new Set<string>()
    if (pf?.enabled) {
      if (pf.photoMode === 'photo' && pf.photoSrc) srcs.add(pf.photoSrc)
      if (pf.photoMode === 'mosaic' && pf.mosaicSrc) srcs.add(pf.mosaicSrc)
      if (pf.backdrop === 'image') {
        const backdropSrc = pf.mosaicSrc || pf.photoSrc
        if (backdropSrc) srcs.add(backdropSrc)
      }
    }
    for (const src of srcs) {
      try {
        await loadBackgroundImage(src)
      } catch {
        onNotice?.('Polaroid image could not be loaded — the frames show the picture instead.')
      }
    }
  }
  // Imported fonts (lyrics / title) — registered before frame 0 so every
  // frame uses the same faces (broken files silently fall back).
  await registerCustomFonts(config.fonts)

  // Animated background (video file or GIF): GIFs decode into deterministic
  // frame canvases; videos get an export-private element that the render loop
  // seeks to song time modulo its length before every frame.
  const bgVideoSrc = config.background.mode === 'video' ? config.background.videoSrc : ''
  if (bgVideoSrc && isGifSrc(bgVideoSrc)) {
    try {
      await prepareGif(bgVideoSrc)
    } catch {
      onNotice?.('Background GIF could not be decoded — exporting with a dark background.')
    }
  } else if (bgVideoSrc) {
    try {
      await prepareExportVideo(bgVideoSrc)
    } catch {
      onNotice?.('Background video could not be loaded — exporting with a dark background.')
    }
  }
  return bgVideoSrc
}

/**
 * Renders + encodes the visualizer to a finished MP4 (H.264 video, AAC or
 * Opus audio per platform negotiation). The returned audioKind tells callers
 * whether the platform AAC encoder was available — Opus-in-MP4 files are
 * rejected by social platforms (Facebook/Instagram), so callers fix the
 * audio with ffmpeg.wasm when this is not 'aac'.
 * Progress mapping: preparing 0 → rendering 0..0.9 → encoding 0.9..0.97 →
 * muxing 0.97 → done 1.
 */
export async function exportMP4(opts: ExportMP4Options): Promise<ExportMediaResult> {
  const { config, settings, audioBuffer, onProgress, signal, onNotice } = opts

  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') {
    throw new Error(
      'WebCodecs is not supported in this browser. Use Chrome or Edge for deterministic export.',
    )
  }

  const report = (p: ExportProgress): void => {
    onProgress?.(p)
  }
  const cancelled = (): boolean => signal?.cancelled === true

  report({ phase: 'preparing', progress: 0, time: 0 })

  const bgVideoSrc = await prepareExportAssets(config, onNotice)

  const fps = settings.fps
  const analyzer = new OfflineAnalyzer(audioBuffer, fps, settings.startSec ?? 0)

  // Serato strip: the whole-song envelope must exist before frame 0 so the
  // scroll is identical to the preview (see serato.ts). Binding also points
  // the renderer's sync getter at THIS buffer during export.
  if (timelineTouchesSerato(config)) {
    bindSeratoSource(audioBuffer)
    await prepareSeratoEnvelope(audioBuffer)
  }

  const previewFrames =
    settings.length === '30s' ? 30 * fps : settings.length === '15s' ? 15 * fps : null
  // Sample exports may start mid-song — only the frames from analyzer.startSec
  // on are available to render.
  const availableFrames = Math.max(
    1,
    analyzer.totalFrames - Math.floor(analyzer.startSec * fps),
  )
  const totalFrames = Math.min(
    previewFrames === null ? availableFrames : Math.ceil(previewFrames),
    availableFrames,
  )
  if (totalFrames < 1) {
    throw new Error('Audio buffer is empty — nothing to export.')
  }

  const { width, height } = RESOLUTIONS[settings.resolution]
  const durationSeconds = totalFrames / fps

  // Negotiate the audio codec BEFORE creating the muxer (its config must match
  // the encoded chunks: AAC as-is, Opus resampled to 48 kHz, or video-only).
  // Audio is taken straight from the original decoded buffer (true stereo) and
  // truncated to the exported length so 15s/30s previews stay in sync.
  const stereoSource = extractStereoAudio(audioBuffer, durationSeconds, analyzer.startSec)
  const audio =
    stereoSource.chL.length > 0 ? await negotiateAudioCodec(stereoSource) : { kind: 'silent' as const }
  if (audio.kind === 'silent') {
    onNotice?.(
      'No supported audio encoder (AAC/Opus) in this browser — exporting a silent video.',
    )
  }

  const target = new ArrayBufferTarget()
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height, frameRate: fps },
    ...(audio.kind !== 'silent'
      ? {
          audio: {
            codec: audio.kind,
            sampleRate: audio.sampleRate,
            numberOfChannels: 2,
          },
        }
      : {}),
    fastStart: 'in-memory',
  })

  /* ------------------------------ video pass ------------------------------ */

  // A detached (never attached to the DOM) canvas: RenderContext requires a
  // CanvasRenderingContext2D, and rendering is invisible to the user anyway.
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) {
    throw new Error('Could not create a 2D canvas context for the export render.')
  }

  // Encoder errors arrive asynchronously — capture and rethrow at await points.
  let failure: Error | null = null
  const fail = (err: DOMException | Error): void => {
    if (!failure) failure = err instanceof Error ? err : new Error(String(err))
  }

  const bitratePreset = QUALITY_PRESETS[settings.quality ?? 'high']
  const requestedBitrate = Math.round(width * height * fps * bitratePreset.bpp)
  const encoderBitrate = Math.min(bitratePreset.max, Math.max(bitratePreset.min, requestedBitrate))
  const keyFrameInterval = Math.max(1, fps * 2) // one keyframe every 2 seconds
  const frameDurationMicros = Math.round(1e6 / fps)

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: fail,
  })

  // Pick the best supported (codec × rate-control) configuration up front via
  // isConfigSupported, so a browser that dislikes VBR/quality-latency still
  // gets the highest bitrate it can encode rather than a failed export.
  let chosenConfig: EncoderConfig | null = null
  for (const codec of avcCodecCandidates(width, height, fps, encoderBitrate)) {
    for (const rateControl of RATE_CONTROL_SETS) {
      const candidate: EncoderConfig = {
        codec,
        width,
        height,
        bitrate: encoderBitrate,
        framerate: fps,
        avc: { format: 'avc' },
        ...rateControl,
      }
      try {
        const support = await VideoEncoder.isConfigSupported(candidate)
        if (support.supported) {
          chosenConfig = candidate
          break
        }
      } catch {
        /* try the next, simpler configuration */
      }
    }
    if (chosenConfig) break
  }
  if (!chosenConfig) {
    videoEncoder.close()
    throw new Error('No supported H.264 encoder configuration available.')
  }
  videoEncoder.configure(chosenConfig)

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (cancelled()) throw new ExportCancelledError()
      if (failure) throw failure

      // MUST be sequential 0,1,2,… (temporal smoothing state depends on it).
      const frame = analyzer.frame(i, config.visualizer.barCount, config.visualizer.smoothing)

      // Video backgrounds are anchored to song time: park the private element
      // on the matching frame before drawing. In exports styleTime === time.
      if (bgVideoSrc && !isGifSrc(bgVideoSrc)) {
        await seekExportVideo(bgVideoSrc, frame.styleTime)
      }

      // Clear first so 'transparent' backgrounds don't bleed the previous
      // frame's pixels; opaque modes repaint everything anyway.
      ctx.clearRect(0, 0, width, height)
      renderFrame({ ctx, width, height, frame: i }, frame, config)

      const videoFrame = new VideoFrame(canvas, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: frameDurationMicros,
      })
      try {
        videoEncoder.encode(videoFrame, { keyFrame: i % keyFrameInterval === 0 })
      } finally {
        videoFrame.close()
      }

      // Backpressure: don't let the encode queue grow unbounded.
      while (videoEncoder.encodeQueueSize > 8) {
        if (failure) throw failure
        await sleep(2)
      }

      // Yield to the event loop every ~8 frames so UI + cancel flag stay live.
      if (i % 8 === 7 || i === totalFrames - 1) {
        await sleep()
        report({
          phase: 'rendering',
          progress: ((i + 1) / totalFrames) * 0.9,
          time: analyzer.startSec + (i + 1) / fps,
        })
      }
    }
    if (failure) throw failure
    await videoEncoder.flush()
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close()
    if (bgVideoSrc) releaseExportVideo(bgVideoSrc)
  }
  if (failure) throw failure

  /* ------------------------------ audio pass ------------------------------ */

  if (audio.kind !== 'silent') {
    const sampleRate = audio.sampleRate
    const totalSamples = audio.chL.length

    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: fail,
    })
    audioEncoder.configure({
      codec: audio.kind === 'aac' ? 'mp4a.40.2' : 'opus',
      sampleRate,
      numberOfChannels: 2,
      bitrate: audio.kind === 'aac' ? 256_000 : 192_000,
    })

    const CHUNK_FRAMES = 1024
    // Planar stereo scratch: channel planes are packed (ch1 directly after ch0).
    const planar = new Float32Array(CHUNK_FRAMES * 2)

    try {
      for (let offset = 0; offset < totalSamples; offset += CHUNK_FRAMES) {
        if (cancelled()) throw new ExportCancelledError()
        if (failure) throw failure

        const n = Math.min(CHUNK_FRAMES, totalSamples - offset)
        // Left and right planes come from the original stereo mix.
        planar.set(audio.chL.subarray(offset, offset + n), 0)
        planar.set(audio.chR.subarray(offset, offset + n), n)

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: n,
          numberOfChannels: 2,
          timestamp: Math.round((offset / sampleRate) * 1e6),
          data: planar.subarray(0, n * 2),
        })
        try {
          audioEncoder.encode(audioData)
        } finally {
          audioData.close()
        }

        while (audioEncoder.encodeQueueSize > 8) {
          if (failure) throw failure
          await sleep(2)
        }

        const done = Math.min(offset + CHUNK_FRAMES, totalSamples)
        report({
          phase: 'encoding',
          progress: 0.9 + (done / totalSamples) * 0.07,
          time: done / sampleRate,
        })
      }
      if (failure) throw failure
      await audioEncoder.flush()
    } finally {
      if (audioEncoder.state !== 'closed') audioEncoder.close()
    }
    if (failure) throw failure
  }

  /* ------------------------------- finalize ------------------------------- */

  report({ phase: 'muxing', progress: 0.97, time: analyzer.startSec + durationSeconds })
  muxer.finalize()

  const blob = new Blob([target.buffer], { type: 'video/mp4' })
  report({ phase: 'done', progress: 1, time: analyzer.startSec + durationSeconds })
  return {
    blob,
    audioKind: audio.kind,
    videoCodec: chosenConfig.codec,
    frames: totalFrames,
    durationSec: durationSeconds,
  }
}

/* ------------------------------- WebM (VP9 + Opus) ------------------------------ */

/**
 * VP9 codec candidates, probed in order with `isConfigSupported`. The level
 * digit must legally cover resolution × fps; libvpx accepts higher levels
 * loosely, so the ladder starts generous (level 4.1 covers 1080p60) and ends
 * at the safest smallest level.
 */
const VP9_CANDIDATES = [
  'vp09.00.41.08', // profile 0 · level 4.1 · 1080p60 and below
  'vp09.00.40.08', // profile 0 · level 4.0 · 1080p30
  'vp09.00.31.08', // profile 0 · level 3.1 · 720p
  'vp09.00.10.08', // profile 0 · level 1.0 · small frames
]

/**
 * Renders + encodes the visualizer to a finished WebM blob (VP9 video +
 * Opus audio). The frame loop mirrors the MP4 exporter — the deterministic
 * rules are identical — only the codec negotiation and the muxer differ.
 * Opus only runs at 48 kHz, so 44.1 kHz sources are resampled first with
 * the same deterministic linear interpolator the MP4 audio path uses.
 */
export async function exportWEBM(opts: ExportMP4Options): Promise<ExportMediaResult> {
  const { config, settings, audioBuffer, onProgress, signal, onNotice } = opts

  if (typeof VideoEncoder === 'undefined') {
    throw new Error(
      'WebCodecs is not supported in this browser. Use Chrome, Edge, Firefox 130+ or Safari 16.4+ for WebM export.',
    )
  }

  const report = (p: ExportProgress): void => {
    onProgress?.(p)
  }
  const cancelled = (): boolean => signal?.cancelled === true

  report({ phase: 'preparing', progress: 0, time: 0 })
  const bgVideoSrc = await prepareExportAssets(config, onNotice)

  const fps = settings.fps
  const analyzer = new OfflineAnalyzer(audioBuffer, fps, settings.startSec ?? 0)

  // Serato strip: identical whole-song envelope + sync binding as the MP4
  // path so the scroll matches the preview frame for frame.
  if (timelineTouchesSerato(config)) {
    bindSeratoSource(audioBuffer)
    await prepareSeratoEnvelope(audioBuffer)
  }

  const previewFrames =
    settings.length === '30s' ? 30 * fps : settings.length === '15s' ? 15 * fps : null
  // Sample exports may start mid-song — only the frames from analyzer.startSec
  // on are available to render.
  const availableFrames = Math.max(
    1,
    analyzer.totalFrames - Math.floor(analyzer.startSec * fps),
  )
  const totalFrames = Math.min(
    previewFrames === null ? availableFrames : Math.ceil(previewFrames),
    availableFrames,
  )
  if (totalFrames < 1) {
    throw new Error('Audio buffer is empty — nothing to export.')
  }

  const { width, height } = RESOLUTIONS[settings.resolution]
  const durationSeconds = totalFrames / fps

  // Opus negotiation (48 kHz stereo, 192 kbps). A missing encoder degrades
  // to a silent WebM with a notice — never fails the whole export.
  let opus: { chL: Float32Array; chR: Float32Array } | null = null
  if (typeof AudioEncoder !== 'undefined') {
    try {
      const support = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: 48_000,
        numberOfChannels: 2,
        bitrate: 192_000,
      })
      if (support.supported) {
        const stereo = extractStereoAudio(audioBuffer, durationSeconds, analyzer.startSec)
        if (stereo.chL.length > 0) {
          opus = {
            chL: resampleLinear(stereo.chL, stereo.sampleRate, 48_000),
            chR: resampleLinear(stereo.chR, stereo.sampleRate, 48_000),
          }
        }
      }
    } catch {
      /* fall through to a silent WebM */
    }
  }
  if (!opus) {
    onNotice?.('No Opus audio encoder in this browser — exporting a silent WebM.')
  }

  const target = new WebMArrayBufferTarget()
  const muxer = new WebMMuxer({
    target,
    video: { codec: 'V_VP9', width, height, frameRate: fps },
    ...(opus ? { audio: { codec: 'A_OPUS', sampleRate: 48_000, numberOfChannels: 2 } } : {}),
    type: 'webm',
  })

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) {
    throw new Error('Could not create a 2D canvas context for the export render.')
  }

  let failure: Error | null = null
  const fail = (err: DOMException | Error): void => {
    if (!failure) failure = err instanceof Error ? err : new Error(String(err))
  }

  const bitratePreset = QUALITY_PRESETS[settings.quality ?? 'high']
  const requestedBitrate = Math.round(width * height * fps * bitratePreset.bpp)
  const encoderBitrate = Math.min(bitratePreset.max, Math.max(bitratePreset.min, requestedBitrate))
  const keyFrameInterval = Math.max(1, fps * 2)
  const frameDurationMicros = Math.round(1e6 / fps)

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: fail,
  })

  let chosenConfig: EncoderConfig | null = null
  let chosenCodec: string | null = null
  for (const codec of VP9_CANDIDATES) {
    for (const rateControl of RATE_CONTROL_SETS) {
      const candidate: EncoderConfig = {
        codec,
        width,
        height,
        bitrate: encoderBitrate,
        framerate: fps,
        ...rateControl,
      }
      try {
        const support = await VideoEncoder.isConfigSupported(candidate)
        if (support.supported) {
          chosenConfig = candidate
          chosenCodec = codec
          break
        }
      } catch {
        /* try the next, simpler configuration */
      }
    }
    if (chosenConfig) break
  }
  if (!chosenConfig || !chosenCodec) {
    videoEncoder.close()
    throw new Error('No supported VP9 encoder configuration available.')
  }
  videoEncoder.configure(chosenConfig)

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (cancelled()) throw new ExportCancelledError()
      if (failure) throw failure

      // MUST be sequential 0,1,2,… (temporal smoothing state depends on it).
      const frame = analyzer.frame(i, config.visualizer.barCount, config.visualizer.smoothing)

      if (bgVideoSrc && !isGifSrc(bgVideoSrc)) {
        await seekExportVideo(bgVideoSrc, frame.styleTime)
      }

      ctx.clearRect(0, 0, width, height)
      renderFrame({ ctx, width, height, frame: i }, frame, config)

      const videoFrame = new VideoFrame(canvas, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: frameDurationMicros,
      })
      try {
        videoEncoder.encode(videoFrame, { keyFrame: i % keyFrameInterval === 0 })
      } finally {
        videoFrame.close()
      }

      while (videoEncoder.encodeQueueSize > 8) {
        if (failure) throw failure
        await sleep(2)
      }

      if (i % 8 === 7 || i === totalFrames - 1) {
        await sleep()
        report({
          phase: 'rendering',
          progress: ((i + 1) / totalFrames) * 0.9,
          time: analyzer.startSec + (i + 1) / fps,
        })
      }
    }
    if (failure) throw failure
    await videoEncoder.flush()
  } finally {
    if (videoEncoder.state !== 'closed') videoEncoder.close()
    if (bgVideoSrc) releaseExportVideo(bgVideoSrc)
  }
  if (failure) throw failure

  if (opus) {
    const sampleRate = 48_000
    const totalSamples = opus.chL.length
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: fail,
    })
    audioEncoder.configure({
      codec: 'opus',
      sampleRate,
      numberOfChannels: 2,
      bitrate: 192_000,
    })

    const CHUNK_FRAMES = 1024
    const planar = new Float32Array(CHUNK_FRAMES * 2)

    try {
      for (let offset = 0; offset < totalSamples; offset += CHUNK_FRAMES) {
        if (cancelled()) throw new ExportCancelledError()
        if (failure) throw failure

        const n = Math.min(CHUNK_FRAMES, totalSamples - offset)
        planar.set(opus.chL.subarray(offset, offset + n), 0)
        planar.set(opus.chR.subarray(offset, offset + n), n)

        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: n,
          numberOfChannels: 2,
          timestamp: Math.round((offset / sampleRate) * 1e6),
          data: planar.subarray(0, n * 2),
        })
        try {
          audioEncoder.encode(audioData)
        } finally {
          audioData.close()
        }

        while (audioEncoder.encodeQueueSize > 8) {
          if (failure) throw failure
          await sleep(2)
        }

        const done = Math.min(offset + CHUNK_FRAMES, totalSamples)
        report({
          phase: 'encoding',
          progress: 0.9 + (done / totalSamples) * 0.07,
          time: done / sampleRate,
        })
      }
      if (failure) throw failure
      await audioEncoder.flush()
    } finally {
      if (audioEncoder.state !== 'closed') audioEncoder.close()
    }
    if (failure) throw failure
  }

  report({ phase: 'muxing', progress: 0.97, time: analyzer.startSec + durationSeconds })
  muxer.finalize()

  const blob = new Blob([target.buffer], { type: 'video/webm' })
  report({ phase: 'done', progress: 1, time: analyzer.startSec + durationSeconds })
  return {
    blob,
    audioKind: opus ? ('opus' as const) : ('silent' as const),
    videoCodec: chosenCodec,
    frames: totalFrames,
    durationSec: durationSeconds,
  }
}

/* ------------------------------- shared helpers ------------------------------ */

/**
 * Encode an AudioBuffer's first two channels as a 16-bit PCM WAV — the
 * universal lossless-ish interchange format ffmpeg.wasm consumes when the
 * browser had no audio encoder at all and the song must be attached to a
 * silent MP4 as AAC. Truncated to maxSeconds (the exported length).
 */
export function audioBufferToWav(buffer: AudioBuffer, maxSeconds: number, startSeconds = 0): Blob {
  const sampleRate = buffer.sampleRate
  const first = Math.min(
    buffer.length,
    Math.max(0, Math.round(startSeconds * sampleRate)),
  )
  const maxSamples = Math.min(
    buffer.length - first,
    Math.max(1, Math.ceil(maxSeconds * sampleRate)),
  )
  const chL = buffer.getChannelData(0)
  const chR = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : chL

  const blockAlign = 4 // 2 channels × 2 bytes
  const dataSize = maxSamples * blockAlign
  const view = new DataView(new ArrayBuffer(44 + dataSize))
  const writeStr = (off: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 2, true) // stereo
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true) // bits per sample
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  let off = 44
  for (let i = 0; i < maxSamples; i++) {
    const l = Math.max(-1, Math.min(1, chL[first + i]))
    const r = Math.max(-1, Math.min(1, chR[first + i]))
    view.setInt16(off, l < 0 ? l * 0x8000 : l * 0x7fff, true)
    off += 2
    view.setInt16(off, r < 0 ? r * 0x8000 : r * 0x7fff, true)
    off += 2
  }
  return new Blob([view.buffer], { type: 'audio/wav' })
}

/** Filesystem-safe, lowercased basename for exported files. */
export function sanitizeFilename(name: string): string {
  const base = (name || 'spectra').replace(/\.[a-z0-9]+$/i, '')
  return (
    base
      .replace(/[^a-z0-9-_ ]/gi, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 60)
      .toLowerCase() || 'spectra'
  )
}
