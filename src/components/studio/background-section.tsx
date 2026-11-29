'use client'

import { useRef } from 'react'
import {
  Blend,
  Clapperboard,
  FlipHorizontal2,
  FlipVertical2,
  Grid3x3,
  ImagePlus,
  ImageIcon,
  Palette,
  RotateCcw,
  Trash2,
  ZoomIn,
} from 'lucide-react'
import { toast } from 'sonner'
import type { BackgroundMode } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { GradientEditor } from '@/components/studio/gradient-editor'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { parseColor, toHex6 } from '@/components/studio/color-utils'
import { MicroLabel, OptionCard, SECTION_ACCENT, SliderRow, ToggleRow, ImageDropzone, sectionShell } from '@/components/studio/controls'
import { cn } from '@/lib/utils'
import {
  forgetAnimatedBackground,
  isGifSrc,
  warmGif,
} from '@/lib/visualizer/animated-bg'

const MODES: { id: BackgroundMode; label: string; icon: typeof Palette }[] = [
  { id: 'solid', label: 'Solid', icon: Palette },
  { id: 'gradient', label: 'Gradient', icon: Blend },
  { id: 'image', label: 'Image', icon: ImageIcon },
  { id: 'video', label: 'Video', icon: Clapperboard },
  { id: 'transparent', label: 'Alpha', icon: Grid3x3 },
]

/** The zoom focus grid's nine cells, row-major from the top left. */
const REGION_NAMES = [
  'Top left',
  'Top',
  'Top right',
  'Left',
  'Center',
  'Right',
  'Bottom left',
  'Bottom',
  'Bottom right',
]

/**
 * The zoom motion's focus regions — the 3×3 grid over the picture; tapping
 * cells toggles them in and out of the selection (mirrors the renderer's
 * regionPoint mapping: index = row * 3 + col, fractions col/2, row/2). Each
 * sweep drifts toward ONE selected region, alternating through the selection
 * in order — the last selected cell can't be deselected, so the sweep always
 * keeps a target.
 */
function FocusRegionsPicker({
  value,
  onChange,
}: {
  value: number[]
  onChange: (v: number[]) => void
}) {
  const selected = value.filter((i) => Number.isInteger(i) && i >= 0 && i <= 8)
  const toggle = (i: number) => {
    if (selected.includes(i)) {
      if (selected.length > 1) onChange(selected.filter((v) => v !== i))
    } else {
      onChange([...selected, i].sort((a, b) => a - b))
    }
  }
  return (
    <div className="flex items-center gap-3 pt-1">
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Zoom focus regions">
        {REGION_NAMES.map((name, i) => {
          const on = selected.includes(i)
          return (
            <button
              key={name}
              type="button"
              aria-label={`Focus region ${name}`}
              aria-pressed={on}
              onClick={() => toggle(i)}
              className={cn(
                'flex size-7 items-center justify-center rounded-md border transition-colors',
                on
                  ? 'border-emerald-400 bg-emerald-500'
                  : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700',
              )}
            >
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  on ? 'bg-zinc-950' : 'bg-zinc-600',
                )}
                aria-hidden
              />
            </button>
          )
        })}
      </div>
      <p className="text-[10px] leading-snug text-zinc-500">
        Focus regions
        <span className="block font-medium text-zinc-300">
          {selected.map((i) => REGION_NAMES[i]).join(', ')}
        </span>
        <span className="block text-zinc-600">the push alternates through them</span>
      </p>
    </div>
  )
}

/** Read a File into a data URL (for the canvas + project persistence). */
function fileToDataUrl(file: File, kind = 'image'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error(`Could not read the ${kind} file`))
    reader.readAsDataURL(file)
  })
}

/**
 * Controls shared by the image and video/GIF backgrounds: shade fader, zoom,
 * media blur, mirror flips and the reset button.
 */
function MediaBackgroundControls() {
  const background = useStudioStore((s) => s.config.background)
  const patchBackground = useStudioStore((s) => s.patchBackground)

  const transformDirty =
    Math.abs(background.x) > 0.001 ||
    Math.abs(background.y) > 0.001 ||
    Math.abs(background.scale - 1) > 0.001

  return (
    <>
      <SliderRow
        label="Shade"
        value={background.shade}
        min={0}
        max={1}
        step={0.05}
        onChange={(shade) => patchBackground({ shade })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      <SliderRow
        label="Zoom"
        value={background.scale}
        min={0.1}
        max={5}
        step={0.05}
        onChange={(scale) => patchBackground({ scale })}
        format={(v) => `${v.toFixed(2)}×`}
      />
      <SliderRow
        label="Blur"
        value={background.blur}
        min={0}
        max={1}
        step={0.05}
        onChange={(blur) => patchBackground({ blur })}
        format={(v) => `${Math.round(v * 100)}%`}
      />
      {/* Beat motion — zoom / shake / blur swell, riding the bass — or
          flipped on by kicks when Flip on kick is on */}
      <section className="space-y-1.5">
        <MicroLabel>With the beat</MicroLabel>
        <SliderRow
          label="Beat bounce"
          value={background.pulse}
          min={0}
          max={1}
          step={0.05}
          onChange={(pulse) => patchBackground({ pulse })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <SliderRow
          label="Beat shake"
          value={background.shake}
          min={0}
          max={1}
          step={0.05}
          onChange={(shake) => patchBackground({ shake })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <SliderRow
          label="Blur pulse"
          value={background.blurPulse}
          min={0}
          max={1}
          step={0.05}
          onChange={(blurPulse) => patchBackground({ blurPulse })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <ToggleRow
          label="Flip on kick"
          checked={!!background.beatFlip}
          onCheckedChange={(beatFlip) => patchBackground({ beatFlip })}
        />
        {background.beatFlip ? (
          <>
            <SliderRow
              label="Kick sensitivity"
              value={background.flipSensitivity ?? 0.1}
              min={0}
              max={1}
              step={0.05}
              onChange={(flipSensitivity) => patchBackground({ flipSensitivity })}
              format={(v) =>
                v <= 0.025 ? 'Slams only' : v >= 0.975 ? 'Every hit' : `${Math.round(v * 100)}%`
              }
            />
            <SliderRow
              label="Flip hold"
              value={background.flipHold ?? 0.2}
              min={0}
              max={1}
              step={0.05}
              onChange={(flipHold) => patchBackground({ flipHold })}
              format={(v) => (v < 0.025 ? 'Quick flash' : `${(v * 2).toFixed(1)}s`)}
            />
            <p className="text-[10px] leading-snug text-zinc-600">
              On every detected kick the With the beat motion flips on — the
              bounce, shake and blur swell stamp in at their dialed strength,
              hold for Flip hold, then ease back to a still background. Turn
              it off and the same motions follow the bass continuously. Same
              kick detector as the halftone print and 3D glasses flips (each
              card keeps its own dials): lower sensitivity = only the hardest
              slams, higher = every tap.
            </p>
          </>
        ) : null}
      </section>
      {/* Zoom motion — a boxed sub-category under the media background: the
          slow Ken Burns push with its multi-region focus, plus the flicker.
          Off, the box shows just the header and a one-line hint (the vinyl
          card's minimize pattern); on, the border lights rose and every
          control returns. Shared by the image and video/GIF backgrounds. */}
      <section
        aria-label="Zoom motion"
        className={cn(
          'space-y-2 rounded-lg border p-2.5 transition-colors duration-300',
          background.zoomMotion
            ? 'border-rose-400/50 bg-rose-500/[0.05]'
            : 'border-zinc-800 bg-zinc-900/40',
        )}
      >
        <div className="flex h-5 items-center justify-between">
          <div className="flex items-center gap-1.5">
            <ZoomIn
              className={cn('size-3.5', background.zoomMotion ? 'text-rose-400' : 'text-zinc-500')}
              aria-hidden
            />
            <MicroLabel className={background.zoomMotion ? 'text-rose-300/80' : undefined}>
              Zoom motion
            </MicroLabel>
          </div>
          <Switch
            aria-label="Enable zoom motion"
            checked={!!background.zoomMotion}
            onCheckedChange={(zoomMotion) => patchBackground({ zoomMotion })}
          />
        </div>
        {background.zoomMotion ? (
          <>
            <SliderRow
              label="Speed"
              value={background.zoomSpeed ?? 0.35}
              min={0}
              max={1}
              step={0.05}
              onChange={(zoomSpeed) => patchBackground({ zoomSpeed })}
              format={(v) => `${Math.round(32 - 26 * v)}s sweep`}
            />
            <SliderRow
              label="Depth"
              value={background.zoomDepth ?? 0.4}
              min={0}
              max={1}
              step={0.05}
              onChange={(zoomDepth) => patchBackground({ zoomDepth })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <FocusRegionsPicker
              value={background.zoomRegions ?? [4]}
              onChange={(zoomRegions) => patchBackground({ zoomRegions })}
            />
            {/* Flicker — the inner box: an instant enlargement to a random
                point at a random depth, driven by kicks or by its own
                clock. */}
            <div
              className={cn(
                'space-y-2 rounded-lg border p-2.5 transition-colors',
                background.zoomFlicker
                  ? 'border-zinc-700 bg-zinc-900/60'
                  : 'border-zinc-800 bg-zinc-900/40',
              )}
            >
              <ToggleRow
                label="Flicker"
                checked={!!background.zoomFlicker}
                onCheckedChange={(zoomFlicker) => patchBackground({ zoomFlicker })}
              />
              {background.zoomFlicker ? (
                <>
                  {/* Continuous — the flick style: on, each flick's point is
                      held until the next flick jumps; off, the original
                      punch-and-ease-back. */}
                  <ToggleRow
                    label="Continuous"
                    checked={background.flickerContinuous ?? true}
                    onCheckedChange={(flickerContinuous) => patchBackground({ flickerContinuous })}
                  />
                  <ToggleRow
                    label="React to audio"
                    checked={background.flickerAudio ?? true}
                    onCheckedChange={(flickerAudio) => patchBackground({ flickerAudio })}
                  />
                  {background.flickerAudio ?? true ? (
                    <>
                      <SliderRow
                        label="Kick sensitivity"
                        value={background.flickerSensitivity ?? 0.1}
                        min={0}
                        max={1}
                        step={0.05}
                        onChange={(flickerSensitivity) => patchBackground({ flickerSensitivity })}
                        format={(v) =>
                          v <= 0.025 ? 'Slams only' : v >= 0.975 ? 'Every hit' : `${Math.round(v * 100)}%`
                        }
                      />
                      <p className="text-[10px] leading-snug text-zinc-600">
                        Each detected kick fires one flicker (same kick detector
                        as Flip on kick, its own dials): lower sensitivity = only
                        the hardest slams fire, higher = every tap fires. Nothing
                        fires without a playing track — switch React to audio off
                        to run the flicks on their own clock instead.
                      </p>
                    </>
                  ) : (
                    <>
                      <SliderRow
                        label="Interval"
                        value={background.flickerInterval ?? 2.5}
                        min={0.2}
                        max={15}
                        step={0.1}
                        onChange={(flickerInterval) => patchBackground({ flickerInterval })}
                        format={(v) =>
                          v < 0.95
                            ? `~${Math.round(v * 1000)}ms avg`
                            : `~${v.toFixed(1)}s avg`
                        }
                      />
                      <p className="text-[10px] leading-snug text-zinc-600">
                        The flicks fire on their own clock — the dialed interval
                        is the AVERAGE, and each actual gap lands anywhere from
                        half to 1.5× it, so the timing never falls into a
                        rhythm. Completely independent of the audio: works with
                        no track loaded (and while the preview is paused).
                      </p>
                    </>
                  )}
                  {background.flickerContinuous ?? true ? (
                    <p className="text-[10px] leading-snug text-zinc-600">
                      Every flick snaps the zoom instantly to a RANDOM point
                      anywhere in the picture at a RANDOM depth (20–90%
                      larger) and STAYS parked there — the next flick jumps
                      straight from that point to a fresh draw, never easing
                      back to the standard view. Points and depths are
                      independent draws, unlinked from the focus regions
                      above, and never the same spot twice in a row; while a
                      flick holds, it owns the motion and the slow sweep
                      resumes when you switch Flicker off.
                    </p>
                  ) : (
                    <p className="text-[10px] leading-snug text-zinc-600">
                      Every flick snaps the zoom instantly to a RANDOM point
                      anywhere in the picture at a RANDOM depth (20–90%
                      larger), holds a beat, then eases back into the smooth
                      sweep — the original flicker. Fresh draws each time —
                      points and depths independent, unlinked from the focus
                      regions above, never the same spot twice in a row.
                    </p>
                  )}
                </>
              ) : null}
            </div>
            <p className="text-[10px] leading-snug text-zinc-600">
              The picture slowly pushes in and settles back — Speed sets the
              sweep time, Depth how far it travels. Each sweep drifts toward
              one selected focus region, alternating through your selection as
              it settles back, so the hand-off never jumps the frame.
            </p>
          </>
        ) : (
          <p className="text-[10px] leading-snug text-zinc-600">
            A slow push in and out over the picture, drifting toward the focus
            regions you pick, with an optional flicker that snaps to a random
            point at a random depth on every hit.
          </p>
        )}
      </section>
      {/* Mirror toggles — compose to none / H / V / both */}
      <section className="space-y-1.5">
        <MicroLabel>Mirror</MicroLabel>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={background.flipX}
            onClick={() => patchBackground({ flipX: !background.flipX })}
            className={cn(
              'flex h-11 items-center justify-center gap-2 rounded-lg border text-xs font-medium transition-colors',
              background.flipX
                ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100',
            )}
          >
            <FlipHorizontal2 className="size-4" aria-hidden />
            Flip horizontal
          </button>
          <button
            type="button"
            aria-pressed={background.flipY}
            onClick={() => patchBackground({ flipY: !background.flipY })}
            className={cn(
              'flex h-11 items-center justify-center gap-2 rounded-lg border text-xs font-medium transition-colors',
              background.flipY
                ? 'border-emerald-400 bg-emerald-500 text-zinc-950'
                : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100',
            )}
          >
            <FlipVertical2 className="size-4" aria-hidden />
            Flip vertical
          </button>
        </div>
      </section>
      {transformDirty ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 justify-start px-2 text-xs text-zinc-400 hover:text-emerald-400"
          onClick={() => patchBackground({ x: 0, y: 0, scale: 1 })}
        >
          <RotateCcw className="size-3" aria-hidden />
          Reset position & zoom
        </Button>
      ) : null}
    </>
  )
}

/**
 * Image background: upload a PNG/JPG, preview it, and dial in the shade /
 * blur / zoom controls. GIF uploads are routed to the Video mode, where they
 * are decoded into deterministic frames (exports stay frame-exact).
 */
function ImageBackgroundSection() {
  const background = useStudioStore((s) => s.config.background)
  const patchBackground = useStudioStore((s) => s.patchBackground)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      if (file.type === 'image/gif') {
        // Animated GIFs belong in the deterministic Video/GIF pipeline.
        const videoSrc = await fileToDataUrl(file)
        forgetAnimatedBackground(background.videoSrc)
        warmGif(videoSrc)
        patchBackground({ mode: 'video', videoSrc })
        toast.info('Animated GIF set as background', {
          description: 'GIFs use the Video background mode so exports stay frame-exact.',
        })
        return
      }
      if (!file.type.startsWith('image/')) return
      const imageSrc = await fileToDataUrl(file)
      patchBackground({ mode: 'image', imageSrc })
    } catch {
      // Reading failed — keep the previous background.
    }
  }

  return (
    <section className="space-y-3">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        className="hidden"
        aria-label="Background image file"
        onChange={(e) => {
          void handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {background.imageSrc ? (
        <div className="space-y-2">
          <img
            src={background.imageSrc}
            alt="Background preview"
            className="h-24 w-full rounded-lg border border-zinc-800 object-cover"
          />
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 flex-1 border-zinc-800 text-xs text-zinc-300 hover:border-zinc-600"
              onClick={() => inputRef.current?.click()}
            >
              <ImagePlus className="size-3.5" aria-hidden />
              Replace image
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-zinc-500 hover:text-red-400"
              aria-label="Remove background image"
              onClick={() => patchBackground({ imageSrc: '' })}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      ) : (
        <ImageDropzone
          accent="rose"
          label="Upload PNG / JPG"
          hint="or drop an image anywhere on the preview"
          onClick={() => inputRef.current?.click()}
        />
      )}

      <MediaBackgroundControls />

      <p className="text-[11px] leading-snug text-zinc-500">
        On the preview: drag the image to move it, drag the corner handle or
        scroll to zoom. The shade fader darkens the image so the visualizer
        and lyrics stay readable. Animated GIFs are sent to the Video mode.
      </p>
    </section>
  )
}

/**
 * Video / GIF background: upload an MP4/WebM/MOV clip or an animated GIF.
 * Videos loop muted on the wall clock (and are seeked frame-by-frame in
 * deterministic exports); GIFs are decoded once into frame canvases so both
 * preview and export pick frames by song time — pixel-identical.
 */
function VideoBackgroundSection() {
  const background = useStudioStore((s) => s.config.background)
  const patchBackground = useStudioStore((s) => s.patchBackground)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const MAX_VIDEO_BYTES = 120 * 1024 * 1024 // data URLs live in memory + IndexedDB

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      if (file.type === 'image/gif') {
        const videoSrc = await fileToDataUrl(file, 'GIF')
        forgetAnimatedBackground(background.videoSrc)
        warmGif(videoSrc)
        patchBackground({ mode: 'video', videoSrc })
        return
      }
      if (!file.type.startsWith('video/')) return
      if (file.size > MAX_VIDEO_BYTES) {
        toast.error('Video is too large', {
          description: 'Keep background clips under ~120 MB — a short loop is plenty.',
        })
        return
      }
      const videoSrc = await fileToDataUrl(file, 'video')
      forgetAnimatedBackground(background.videoSrc)
      patchBackground({ mode: 'video', videoSrc })
    } catch {
      // Reading failed — keep the previous background.
    }
  }

  const remove = () => {
    forgetAnimatedBackground(background.videoSrc)
    patchBackground({ videoSrc: '' })
  }

  return (
    <section className="space-y-3">
      <input
        ref={inputRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,image/gif"
        className="hidden"
        aria-label="Background video or GIF file"
        onChange={(e) => {
          void handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {background.videoSrc ? (
        <div className="space-y-2">
          {isGifSrc(background.videoSrc) ? (
            <img
              src={background.videoSrc}
              alt="Background GIF preview"
              className="h-24 w-full rounded-lg border border-zinc-800 object-cover"
            />
          ) : (
            <video
              src={background.videoSrc}
              muted
              loop
              autoPlay
              playsInline
              className="h-24 w-full rounded-lg border border-zinc-800 object-cover"
            />
          )}
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 flex-1 border-zinc-800 text-xs text-zinc-300 hover:border-zinc-600"
              onClick={() => inputRef.current?.click()}
            >
              <ImagePlus className="size-3.5" aria-hidden />
              Replace
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-zinc-500 hover:text-red-400"
              aria-label="Remove background video"
              onClick={remove}
            >
              <Trash2 className="size-4" aria-hidden />
            </Button>
          </div>
        </div>
      ) : (
        <ImageDropzone
          accent="rose"
          icon={Clapperboard}
          label="Upload MP4 / WebM / GIF"
          hint="a short loop is all you need"
          onClick={() => inputRef.current?.click()}
        />
      )}

      <MediaBackgroundControls />

      {/* The clip's own sound — strictly opt-in (off by default). GIFs carry
          no audio, so the toggle only shows for real video files. */}
      {background.videoSrc && !isGifSrc(background.videoSrc) ? (
        <section className="space-y-1.5">
          <ToggleRow
            label="Video audio"
            checked={!!background.videoAudio}
            onCheckedChange={(videoAudio) => patchBackground({ videoAudio })}
          />
          <p className="text-[10px] leading-snug text-zinc-600">
            Play the clip's own sound through the audio engine — it drives
            the visualizer and audio-reactive filters with or without a
            track loaded, and mixes with your track when one is playing.
            Off by default, so clips stay silent until you ask for sound.
            Exports keep your track's audio.
          </p>
        </section>
      ) : null}

      <p className="text-[11px] leading-snug text-zinc-500">
        The clip loops automatically and stays muted behind your track
        unless you turn Video audio on. On the preview: drag the video to
        move it, drag the corner handle or scroll
        to zoom — same framing controls as the image background. Videos loop
        in real time; GIFs are decoded into frames so the exported MP4 is
        frame-exact. The shade fader keeps the visualizer readable.
      </p>
    </section>
  )
}

/** Background controls — rendered as the last section of the Style tab. */
export function BackgroundSection() {
  const background = useStudioStore((s) => s.config.background)
  const patchBackground = useStudioStore((s) => s.patchBackground)

  const solidRgb = parseColor(background.color) ?? { r: 10, g: 10, b: 10, a: 1 }

  // The background has no switch — adding media IS turning it on. Light the
  // shell up whenever the current mode actually carries a picture or clip,
  // so an image/video background reads as active just like switched-on
  // sections elsewhere (solid / gradient / alpha have nothing "added").
  const mediaOn =
    (background.mode === 'image' && !!background.imageSrc) ||
    (background.mode === 'video' && !!background.videoSrc)

  return (
    <div className={sectionShell('rose', 'space-y-4', mediaOn)}>
      <span className={cn('text-[11px] font-medium uppercase tracking-widest', SECTION_ACCENT.rose.label)}>
        BACKGROUND
      </span>

      {/* Mode */}
      <section className="space-y-2">
        <div className="grid grid-cols-5 gap-2">
          {MODES.map(({ id, label, icon }) => (
            <OptionCard
              key={id}
              icon={icon}
              label={label}
              active={background.mode === id}
              onClick={() => patchBackground({ mode: id })}
            />
          ))}
        </div>
      </section>

      {/* Solid color */}
      {background.mode === 'solid' ? (
        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <ColorPickerButton
              value={background.color}
              onChange={(color) => patchBackground({ color })}
              ariaLabel="Background color"
              className="h-8 w-10"
            />
            <input
              type="color"
              value={toHex6(solidRgb)}
              onChange={(e) => patchBackground({ color: e.target.value })}
              className="h-8 w-12 cursor-pointer rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
              aria-label="Native background color picker"
            />
            <Input
              value={background.color}
              onChange={(e) => {
                const parsed = parseColor(e.target.value)
                if (parsed) patchBackground({ color: toHex6(parsed) })
              }}
              spellCheck={false}
              className="h-8 flex-1 font-mono text-xs"
              aria-label="Background hex color"
              placeholder="#0a0a0a"
            />
          </div>
        </section>
      ) : null}

      {/* Gradient */}
      {background.mode === 'gradient' ? (
        <section className="space-y-2">
          <GradientEditor
            value={background.gradient}
            onChange={(gradient) => patchBackground({ gradient })}
          />
        </section>
      ) : null}

      {/* Image + shade fader */}
      {background.mode === 'image' ? (
        <ImageBackgroundSection />
      ) : null}

      {/* Video / GIF background */}
      {background.mode === 'video' ? (
        <VideoBackgroundSection />
      ) : null}

      {/* Transparent hint */}
      {background.mode === 'transparent' ? (
        <p className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2 text-[11px] leading-relaxed text-emerald-300/90">
          The canvas renders with full alpha — export to MP4 keeps transparency
          where supported, and WebM recording captures the alpha channel.
        </p>
      ) : null}

      {/* Vignette / Grain */}
      <section className="space-y-3">
        <SliderRow
          label="Vignette"
          value={background.vignette}
          min={0}
          max={1}
          step={0.05}
          onChange={(vignette) => patchBackground({ vignette })}
          format={(v) => v.toFixed(2)}
        />
        <SliderRow
          label="Grain"
          value={background.grain}
          min={0}
          max={1}
          step={0.05}
          onChange={(grain) => patchBackground({ grain })}
          format={(v) => v.toFixed(2)}
        />
      </section>
    </div>
  )
}
