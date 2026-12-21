'use client'

import { useRef, useState } from 'react'
import { AudioWaveform, BarChart3, CircleDashed, CircleDot, Disc3, Droplet, Globe, Grid3x3, ImagePlus, Loader2, Mountain, Move3d, Orbit, Radar, Rows3, ScatterChart, Sparkles, Trash2, Triangle, Wand2, Waves, Waypoints } from 'lucide-react'
import { toast } from 'sonner'
import type { VisualizerStyle } from '@/lib/visualizer/types'
import { extractPaletteFromArt } from '@/lib/visualizer/palette'
import { formatTiltDirection } from '@/lib/visualizer/look-automation'
import { useStudioStore } from '@/store/studio'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { GradientEditor } from '@/components/studio/gradient-editor'
import { BackgroundSection } from '@/components/studio/background-section'
import { PolaroidFilterSection } from '@/components/studio/polaroid-filter-section'
import { DotSphereStyleSection } from '@/components/studio/dot-sphere-style-section'
import { VinylSection } from '@/components/studio/vinyl-section'
import { WatermarkSection } from '@/components/studio/watermark-section'
import { PulseImageSection } from '@/components/studio/pulse-image-section'
import { MicroLabel, OptionCard, SECTION_ACCENT, SliderRow, ToggleRow, ImageDropzone, sectionShell, type SectionAccent } from '@/components/studio/controls'
import { ColorPickerButton } from '@/components/studio/color-picker'

const STYLES: { id: VisualizerStyle; label: string; icon: typeof BarChart3 }[] = [
  { id: 'bars', label: 'Bars', icon: BarChart3 },
  { id: 'wave', label: 'Wave', icon: AudioWaveform },
  { id: 'radial', label: 'Radial', icon: Radar },
  { id: 'particles', label: 'Particles', icon: Sparkles },
  { id: 'blob', label: 'Blob', icon: Droplet },
  { id: 'grid', label: 'Grid', icon: Grid3x3 },
  { id: 'ribbon', label: 'Ribbon', icon: Waves },
  { id: 'perspective', label: 'Perspective', icon: Move3d },
  { id: 'terrain', label: 'Terrain', icon: Mountain },
  { id: 'sphere', label: 'Sphere', icon: Orbit },
  { id: 'dotsphere', label: 'Dot Sphere', icon: Globe },
  { id: 'serato', label: 'Serato', icon: Disc3 },
  { id: 'imgviz', label: 'Image', icon: ImagePlus },
  { id: 'veintunnel', label: 'Vein Tunnel', icon: Waypoints },
  { id: 'spectrum', label: 'Spectrum', icon: Rows3 },
  { id: 'prism', label: 'Prism', icon: Triangle },
  { id: 'signal', label: 'Signal Map', icon: ScatterChart },
  { id: 'tube', label: 'Tube', icon: CircleDot },
  { id: 'portal', label: 'Portal', icon: CircleDashed },
]

/** Plain uppercase section label (VISUALIZER / GRADIENT / …) like the reference UI. */
function SectionLabel({ children, accent }: { children: React.ReactNode; accent?: SectionAccent }) {
  return (
    <MicroLabel className={cn('text-[11px] tracking-widest', accent ? SECTION_ACCENT[accent].label : 'text-zinc-500')}>
      {children}
    </MicroLabel>
  )
}

/** One click: pull the visualizer palette straight from the uploaded album art. */
function AutoPaletteButton() {
  const artSrc = useStudioStore((s) => s.config.disc.imageSrc)
  const gradient = useStudioStore((s) => s.config.visualizer.gradient)
  const patchGradient = useStudioStore((s) => s.patchGradient)
  const [busy, setBusy] = useState(false)
  const disabled = !artSrc || busy
  return (
    <button
      type="button"
      disabled={disabled}
      title={
        artSrc
          ? 'Pull this palette from your album art'
          : 'Upload album art in the Vinyl & cover section first'
      }
      onClick={() => {
        if (!artSrc) return
        setBusy(true)
        extractPaletteFromArt(artSrc, 4)
          .then((stops) => {
            patchGradient({ ...gradient, stops })
            toast.success('Palette pulled from your album art')
          })
          .catch(() => toast.error('Could not read colors from that image'))
          .finally(() => setBusy(false))
      }}
      className={cn(
        'inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors',
        'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100',
        disabled && 'pointer-events-none opacity-40',
      )}
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
      ) : (
        <Wand2 className="size-3.5 text-emerald-500" aria-hidden />
      )}
      From art
    </button>
  )
}

export function StyleTab() {
  const visualizer = useStudioStore((s) => s.config.visualizer)
  const backgroundMode = useStudioStore((s) => s.config.background.mode)
  const patchVisualizer = useStudioStore((s) => s.patchVisualizer)
  const patchGradient = useStudioStore((s) => s.patchGradient)
  const imageInputRef = useRef<HTMLInputElement>(null)
  // The invert-overlap stencil only means something over real media — the
  // toggle stays reachable but disabled until an image or video is up.
  const mediaBg = backgroundMode === 'image' || backgroundMode === 'video'

  const handleImageFile = (file: File | undefined): void => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('That file is not an image')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      patchVisualizer({ imgvizSrc: String(reader.result) })
      toast.success('Image set — press play and watch it light up')
    }
    reader.onerror = () => toast.error('Could not read that image')
    reader.readAsDataURL(file)
  }

  return (
    <div className="space-y-5">
      {/* Visualizer style — 2-column icon grid (emerald = the app accent).
          The Image style is the custom-artwork entry point: it spans BOTH
          columns (double the size of the other tabs) and carries a tell,
          so the one style that takes your own picture stands out even
          though it sits at the bottom of the grid. */}
      <section className={sectionShell('emerald', 'space-y-2')}>
        <SectionLabel accent="emerald">VISUALIZER</SectionLabel>
        <div className="grid grid-cols-2 gap-2">
          {STYLES.map(({ id, label, icon }) => (
            <OptionCard
              key={id}
              icon={icon}
              label={label}
              sub={id === 'imgviz' ? 'your own artwork' : undefined}
              className={id === 'imgviz' ? 'col-span-2' : undefined}
              active={visualizer.style === id}
              onClick={() => patchVisualizer({ style: id })}
            />
          ))}
        </div>
        {/* Transparency — fade the whole visualizer layer into the background */}
        <SliderRow
          label="Transparency"
          value={visualizer.transparency}
          min={0}
          max={1}
          step={0.05}
          onChange={(transparency) => patchVisualizer({ transparency })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <p className="text-xs leading-relaxed text-zinc-500">
          See-through the bars: 0% is the solid classic look, 100% fades the whole
          visualizer into the background behind it.
        </p>
        {/* Invert over media — the visualizer becomes a difference-blend
            stencil over an image or video backdrop: wherever it sits, the
            picture's colors flip. Inert without media beneath, so the row
            dims until something is loaded. */}
        <div className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5">
          <MicroLabel>Invert over image/video</MicroLabel>
          <Switch
            aria-label="Toggle invert over image or video"
            checked={visualizer.invertOverlap}
            disabled={!mediaBg}
            onCheckedChange={(invertOverlap) => patchVisualizer({ invertOverlap })}
          />
        </div>
        <p className="text-xs leading-relaxed text-zinc-500">
          {mediaBg
            ? 'Difference-blend stencil: the visualizer gives up its own colors and flips the picture wherever it overlaps — bright areas go dark under the bars, dark ones glow.'
            : 'Arms over an image or video background: the visualizer then flips the picture\u2019s colors wherever it overlaps (a difference-blend stencil).'}
        </p>
      </section>

      {/* Image visualizer — the custom PNG style's own card. It sits right
          under the style grid (previously buried inside "Shape & motion",
          where nobody could tell the controls belonged to this style). */}
      {visualizer.style === 'imgviz' ? (
        <section className={sectionShell('rose', 'space-y-2', !!visualizer.imgvizSrc)}>
          <SectionLabel accent="rose">IMAGE VISUALIZER</SectionLabel>
          <p className="text-xs leading-relaxed text-zinc-500">
            Your PNG is the visualizer — everything below belongs to it: what
            fills its shape, how its edges glow and how it sparks.
          </p>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/png,image/webp,image/jpeg,image/svg+xml"
            className="hidden"
            aria-label="Image visualizer file"
            onChange={(e) => {
              handleImageFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {visualizer.imgvizSrc ? (
            <div className="space-y-2">
              <img
                src={visualizer.imgvizSrc}
                alt="Image visualizer artwork preview"
                className="h-16 w-full rounded-lg border border-zinc-800 bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:16px_16px] object-contain p-1"
              />
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 flex-1 border-zinc-800 text-xs text-zinc-300 hover:border-zinc-600"
                  onClick={() => imageInputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" aria-hidden />
                  Replace image
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-zinc-500 hover:text-red-400"
                  aria-label="Remove image visualizer artwork"
                  onClick={() => patchVisualizer({ imgvizSrc: '' })}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <ImageDropzone
              accent="rose"
              label="Upload your PNG"
              hint="PNG with transparency works best"
              onClick={() => imageInputRef.current?.click()}
            />
          )}
          <SliderRow
            label="Artwork size"
            value={visualizer.imgvizSize}
            min={15}
            max={100}
            step={1}
            onChange={(imgvizSize) => patchVisualizer({ imgvizSize })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Artwork dim"
            value={visualizer.imgvizDim}
            min={0}
            max={1}
            step={0.05}
            onChange={(imgvizDim) => patchVisualizer({ imgvizDim })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <div className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5">
            <MicroLabel>React to music</MicroLabel>
            <Switch
              aria-label="Toggle music motion"
              checked={visualizer.imgvizMotion}
              onCheckedChange={(imgvizMotion) => patchVisualizer({ imgvizMotion })}
            />
          </div>
          {visualizer.imgvizMotion ? (
            <SliderRow
              label="Motion amount"
              value={visualizer.imgvizMotionAmount}
              min={0}
              max={1}
              step={0.05}
              onChange={(imgvizMotionAmount) => patchVisualizer({ imgvizMotionAmount })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
          ) : null}
          <div className="space-y-1.5">
            <MicroLabel>Inner visualizer</MicroLabel>
            <div className="grid grid-cols-4 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'bars', label: 'Bars' },
                  { id: 'wave', label: 'Wave' },
                  { id: 'radial', label: 'Radial' },
                  { id: 'particles', label: 'Dots' },
                  { id: 'blob', label: 'Blob' },
                  { id: 'grid', label: 'Grid' },
                  { id: 'ribbon', label: 'Ribbon' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={visualizer.imgvizInner === m.id}
                  onClick={() => patchVisualizer({ imgvizInner: m.id })}
                  className={cn(
                    'h-7 rounded-md text-[11px] transition-colors',
                    visualizer.imgvizInner === m.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          {visualizer.imgvizInner === 'bars' ||
          visualizer.imgvizInner === 'wave' ||
          visualizer.imgvizInner === 'grid' ||
          visualizer.imgvizInner === 'ribbon' ? (
            <div className="space-y-1.5">
              <MicroLabel>Inner orientation</MicroLabel>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                {(
                  [
                    { id: 'horizontal', label: 'Horizontal' },
                    { id: 'vertical', label: 'Vertical' },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={visualizer.imgvizInnerOrient === o.id}
                    onClick={() => patchVisualizer({ imgvizInnerOrient: o.id })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      visualizer.imgvizInnerOrient === o.id
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <SliderRow
            label="Inner gain"
            value={visualizer.imgvizInnerGain}
            min={0.2}
            max={2}
            step={0.05}
            onChange={(imgvizInnerGain) => patchVisualizer({ imgvizInnerGain })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Inner X"
            value={visualizer.imgvizInnerX}
            min={0}
            max={100}
            step={1}
            onChange={(imgvizInnerX) => patchVisualizer({ imgvizInnerX })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Inner Y"
            value={visualizer.imgvizInnerY}
            min={0}
            max={100}
            step={1}
            onChange={(imgvizInnerY) => patchVisualizer({ imgvizInnerY })}
            format={(v) => `${Math.round(v)}%`}
          />
          <div className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5">
            <MicroLabel>Glowing edges</MicroLabel>
            <Switch
              aria-label="Toggle glowing edges"
              checked={visualizer.imgvizGlow}
              onCheckedChange={(imgvizGlow) => patchVisualizer({ imgvizGlow })}
            />
          </div>
          {visualizer.imgvizGlow ? (
            <>
              <div className="space-y-1.5">
                <MicroLabel>Glow placement</MicroLabel>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  {(
                    [
                      { id: 'over', label: 'Over image' },
                      { id: 'outside', label: 'Outside only' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={visualizer.imgvizGlowPlacement === p.id}
                      onClick={() => patchVisualizer({ imgvizGlowPlacement: p.id })}
                      className={cn(
                        'h-7 rounded-md text-xs transition-colors',
                        visualizer.imgvizGlowPlacement === p.id
                          ? 'bg-emerald-500 font-medium text-zinc-950'
                          : 'text-zinc-300 hover:text-zinc-100',
                      )}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex h-5 items-center justify-between">
                  <MicroLabel>Glow color</MicroLabel>
                  {visualizer.imgvizGlowMode === 'custom' ? (
                    <ColorPickerButton
                      value={visualizer.imgvizGlowColor}
                      onChange={(imgvizGlowColor) => patchVisualizer({ imgvizGlowColor })}
                      showAlpha
                      ariaLabel="Glow color"
                    />
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  {(
                    [
                      { id: 'palette', label: 'Match scene' },
                      { id: 'custom', label: 'Custom' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={visualizer.imgvizGlowMode === m.id}
                      onClick={() => patchVisualizer({ imgvizGlowMode: m.id })}
                      className={cn(
                        'h-7 rounded-md text-xs transition-colors',
                        visualizer.imgvizGlowMode === m.id
                          ? 'bg-emerald-500 font-medium text-zinc-950'
                          : 'text-zinc-300 hover:text-zinc-100',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow
                label="Glow strength"
                value={visualizer.imgvizGlowStrength}
                min={0}
                max={1}
                step={0.05}
                onChange={(imgvizGlowStrength) => patchVisualizer({ imgvizGlowStrength })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
            </>
          ) : null}
          <div className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5">
            <MicroLabel>Electricity</MicroLabel>
            <Switch
              aria-label="Toggle electricity"
              checked={visualizer.imgvizBolt}
              onCheckedChange={(imgvizBolt) => patchVisualizer({ imgvizBolt })}
            />
          </div>
          {visualizer.imgvizBolt ? (
            <>
              <div className="space-y-1.5">
                <div className="flex h-5 items-center justify-between">
                  <MicroLabel>Bolt color</MicroLabel>
                  {visualizer.imgvizBoltMode === 'custom' ? (
                    <ColorPickerButton
                      value={visualizer.imgvizBoltColor}
                      onChange={(imgvizBoltColor) => patchVisualizer({ imgvizBoltColor })}
                      showAlpha
                      ariaLabel="Bolt color"
                    />
                  ) : null}
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  {(
                    [
                      { id: 'palette', label: 'Match scene' },
                      { id: 'custom', label: 'Custom' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={visualizer.imgvizBoltMode === m.id}
                      onClick={() => patchVisualizer({ imgvizBoltMode: m.id })}
                      className={cn(
                        'h-7 rounded-md text-xs transition-colors',
                        visualizer.imgvizBoltMode === m.id
                          ? 'bg-emerald-500 font-medium text-zinc-950'
                          : 'text-zinc-300 hover:text-zinc-100',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow
                label="Bolt density"
                value={visualizer.imgvizBoltDensity}
                min={0}
                max={1}
                step={0.05}
                onChange={(imgvizBoltDensity) => patchVisualizer({ imgvizBoltDensity })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <SliderRow
                label="Bolt reach"
                value={visualizer.imgvizBoltLength}
                min={0.3}
                max={2}
                step={0.05}
                onChange={(imgvizBoltLength) => patchVisualizer({ imgvizBoltLength })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
            </>
          ) : null}
          <p className="text-xs leading-relaxed text-zinc-500">
            The inner visualizer is one of the seven real styles, clipped to
            your PNG&apos;s own shape (Dots = Particles; Bar count, Roundness
            and Gap in Shape &amp; motion below dress the inner bars). Glowing
            edges tint and bloom the artwork&apos;s exact contour with the
            beat; Electricity throws branching lightning with sparks crawling
            along the edge; React to music swells and drifts the artwork —
            switch it off to pin it perfectly still. PNG with transparency
            works best; the Layout section moves and resizes the whole layer.
          </p>
        </section>
      ) : null}

      {/* Dot Sphere — the LED-ball style's own card, right under the style
          grid (same home as the Image style's card above). */}
      {visualizer.style === 'dotsphere' ? <DotSphereStyleSection /> : null}

      {/* Vein Tunnel — the glowing-vein flight's own card (same home as the
          Dot Sphere / Image cards). Its two hues are its own palette: the
          shared gradient editor below stays hidden, like the perspective's
          strict two-color split. */}
      {visualizer.style === 'veintunnel' ? (
        <section className={sectionShell('emerald', 'space-y-2')}>
          <SectionLabel accent="emerald">VEIN TUNNEL</SectionLabel>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <MicroLabel>Vein color A</MicroLabel>
              <div className="flex h-8 items-center">
                <ColorPickerButton
                  value={visualizer.veinColor1}
                  onChange={(veinColor1) => patchVisualizer({ veinColor1 })}
                  ariaLabel="Primary vein color"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <MicroLabel>Vein color B</MicroLabel>
              <div className="flex h-8 items-center">
                <ColorPickerButton
                  value={visualizer.veinColor2}
                  onChange={(veinColor2) => patchVisualizer({ veinColor2 })}
                  ariaLabel="Secondary vein color"
                />
              </div>
            </div>
          </div>
          <SliderRow
            label="Flight speed"
            value={visualizer.veinSpeed}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinSpeed) => patchVisualizer({ veinSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Vein count"
            value={visualizer.veinDensity}
            min={4}
            max={44}
            step={1}
            onChange={(veinDensity) => patchVisualizer({ veinDensity })}
            format={(v) => `${Math.round(v)}`}
          />
          <SliderRow
            label="Wall warp"
            value={visualizer.veinWobble}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinWobble) => patchVisualizer({ veinWobble })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Coil"
            value={visualizer.veinTwist}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinTwist) => patchVisualizer({ veinTwist })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Thickness"
            value={visualizer.veinThickness}
            min={0.4}
            max={2.5}
            step={0.05}
            onChange={(veinThickness) => patchVisualizer({ veinThickness })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.veinGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinGlow) => patchVisualizer({ veinGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Core glow"
            value={visualizer.veinCore}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinCore) => patchVisualizer({ veinCore })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Rings"
            value={visualizer.veinRings}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinRings) => patchVisualizer({ veinRings })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Backdrop"
            value={visualizer.veinBackdrop}
            min={0}
            max={1}
            step={0.05}
            onChange={(veinBackdrop) => patchVisualizer({ veinBackdrop })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            Fly through a tunnel of glowing veins: the web streams toward you,
            the walls swell on the low end (Sensitivity below scales the
            punch), the deep end coils tighter. The two colors alternate
            across the strands. Backdrop 0% lets your own background show
            behind the web. Glow strength works with the Glow switch in
            Shape &amp; motion.
          </p>
        </section>
      ) : null}

      {/* Spectrum — the light-style rows' own card (same home as the Vein
          Tunnel / Dot Sphere cards). Colors chooses between the reference's
          signature ramp and the user's palette (the shared gradient editor
          below shows for the spectrum in Palette mode only), like the
          Serato card's own Colors choice. */}
      {visualizer.style === 'spectrum' ? (
        <section className={sectionShell('orange', 'space-y-2')}>
          <SectionLabel accent="orange">SPECTRUM</SectionLabel>
          <div className="space-y-1.5">
            <MicroLabel>Colors</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'signature', label: 'Signature' },
                  { id: 'palette', label: 'Palette' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={visualizer.spectrumColors === c.id}
                  onClick={() => patchVisualizer({ spectrumColors: c.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.spectrumColors === c.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <SliderRow
            label="Rows"
            value={visualizer.spectrumRows}
            min={3}
            max={12}
            step={1}
            onChange={(spectrumRows) => patchVisualizer({ spectrumRows })}
            format={(v) => `${Math.round(v)}`}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.spectrumGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(spectrumGlow) => patchVisualizer({ spectrumGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Sway"
            value={visualizer.spectrumSway}
            min={0}
            max={1}
            step={0.05}
            onChange={(spectrumSway) => patchVisualizer({ spectrumSway })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Speed"
            value={visualizer.spectrumSpeed}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(spectrumSpeed) => patchVisualizer({ spectrumSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Grain"
            value={visualizer.spectrumGrain}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(spectrumGrain) => patchVisualizer({ spectrumGrain })}
            format={(v) => v.toFixed(2)}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            Soft gradient rows breathing over your own background — every
            row&apos;s burning tip tracks its own slice of the spectrum (bass
            rows top, treble rows bottom), trailing back through teal into a
            deep blue that dissolves off the left edge. Colors: Signature
            keeps the reference&apos;s own ramp; Palette paints every row
            with your gradient from the editor below (first color at the
            dissolving tail, last at the burning tip — the cycle sweep rides
            along). Roundness, Gap, Mirror and Orientation live in Shape
            &amp; motion. Sensitivity scales the punch. Glow strength works
            with the Glow switch in Shape &amp; motion.
          </p>
        </section>
      ) : null}

      {/* Prism — the light-style streaks' own card (same home as the
          Spectrum / Vein Tunnel cards). Colors chooses between the
          reference's rainbow sweep and the user's palette (the shared
          gradient editor below shows for the prism in Palette mode only). */}
      {visualizer.style === 'prism' ? (
        <section className={sectionShell('fuchsia', 'space-y-2')}>
          <SectionLabel accent="fuchsia">PRISM</SectionLabel>
          <div className="space-y-1.5">
            <MicroLabel>Colors</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'signature', label: 'Signature' },
                  { id: 'palette', label: 'Palette' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={visualizer.prismColors === c.id}
                  onClick={() => patchVisualizer({ prismColors: c.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.prismColors === c.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <SliderRow
            label="Streaks"
            value={visualizer.prismStreaks}
            min={12}
            max={64}
            step={1}
            onChange={(prismStreaks) => patchVisualizer({ prismStreaks })}
            format={(v) => `${Math.round(v)}`}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.prismGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(prismGlow) => patchVisualizer({ prismGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Speed"
            value={visualizer.prismSpeed}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(prismSpeed) => patchVisualizer({ prismSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Scanlines"
            value={visualizer.prismScan}
            min={0}
            max={1}
            step={0.05}
            onChange={(prismScan) => patchVisualizer({ prismScan })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Grain"
            value={visualizer.prismGrain}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(prismGrain) => patchVisualizer({ prismGrain })}
            format={(v) => v.toFixed(2)}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            Rainbow light streaks riding the waveform around the stage&apos;s
            waist — a single white signal line through them, pixel blocks
            sparking along it, CRT scanlines finishing the broadcast look.
            Colors: Signature keeps the reference&apos;s rainbow sweep;
            Palette paints every streak with your gradient from the editor
            below (swept across the strip — the cycle rides along). Streaks
            sets how many light bars spread across the stage. Speed drives
            the hue sweep and the flicker. Gap, Mirror, Orientation and
            Sensitivity live in Shape &amp; motion. Glow strength works with
            the Glow switch in Shape &amp; motion.
          </p>
        </section>
      ) : null}

      {/* Signal Map — the light-style dot field's own card. Colors chooses
          between the reference's deep-blue field and the user's palette
          (the shared gradient editor below shows for the signal map in
          Palette mode only). */}
      {visualizer.style === 'signal' ? (
        <section className={sectionShell('cyan', 'space-y-2')}>
          <SectionLabel accent="cyan">SIGNAL MAP</SectionLabel>
          <div className="space-y-1.5">
            <MicroLabel>Colors</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'signature', label: 'Signature' },
                  { id: 'palette', label: 'Palette' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={visualizer.signalColors === c.id}
                  onClick={() => patchVisualizer({ signalColors: c.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.signalColors === c.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <SliderRow
            label="Density"
            value={visualizer.signalDensity}
            min={32}
            max={96}
            step={1}
            onChange={(signalDensity) => patchVisualizer({ signalDensity })}
            format={(v) => `${Math.round(v)} cols`}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.signalGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(signalGlow) => patchVisualizer({ signalGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Speed"
            value={visualizer.signalSpeed}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(signalSpeed) => patchVisualizer({ signalSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Grain"
            value={visualizer.signalGrain}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(signalGrain) => patchVisualizer({ signalGrain })}
            format={(v) => v.toFixed(2)}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            A dot matrix hugging a drifting signal curve — the white core
            traces the line, the orange fringe hugs it from below, and blue
            levels fade upward like a field of signal strength over soft glow
            ribbons. Colors: Signature keeps the reference&apos;s deep-blue
            field; Palette paints the ribbons and dot levels with your
            gradient from the editor below (first color deep in the field,
            last at the burning core — the cycle sweep rides along). Density
            sets how many dot columns grid the stage; Speed drifts the curve.
            Gap, Mirror, Orientation and Sensitivity live in Shape &amp;
            motion. Glow strength works with the Glow switch in Shape &amp;
            motion.
          </p>
        </section>
      ) : null}

      {/* Tube — the neon-ring style's own card. Colors chooses between the
          reference's magenta→teal sweep, two picked colors blended in the
          same orientation, and the user's palette (the shared gradient
          editor below shows for the tube in Palette mode only). The two
          pole swatches stay on the card outside Palette mode — they show
          the exact colors the ring burns, and picking one flips the mode
          to Custom on the spot so recoloring is one tap ("change the
          pink out"), not a mode hunt. */}
      {visualizer.style === 'tube' ? (
        <section className={sectionShell('pink', 'space-y-2')}>
          <SectionLabel accent="pink">TUBE</SectionLabel>
          <div className="space-y-1.5">
            <MicroLabel>Colors</MicroLabel>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'signature', label: 'Signature' },
                  { id: 'custom', label: 'Custom' },
                  { id: 'palette', label: 'Palette' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={visualizer.tubeColors === c.id}
                  onClick={() => patchVisualizer({ tubeColors: c.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.tubeColors === c.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          {visualizer.tubeColors !== 'palette' ? (
            // The ring's own orientation format: the top picker lands at
            // 12 o'clock, the bottom at 6, the sides blending between them
            // exactly like the signature ramp does. Visible in Signature
            // mode too — the swatches there are the factory poles the ring
            // is burning, and picking either one switches the mode to
            // Custom in the same patch, so the new color lands instantly
            // (no silent swatch that does nothing). Palette hands the
            // colors to the gradient editor below instead.
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <MicroLabel>Top color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={
                      visualizer.tubeColors === 'signature'
                        ? '#ff29a6'
                        : visualizer.tubeColorTop
                    }
                    onChange={(tubeColorTop) =>
                      patchVisualizer({ tubeColorTop, tubeColors: 'custom' })
                    }
                    ariaLabel="Tube top color"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <MicroLabel>Bottom color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={
                      visualizer.tubeColors === 'signature'
                        ? '#29ffe2'
                        : visualizer.tubeColorBottom
                    }
                    onChange={(tubeColorBottom) =>
                      patchVisualizer({ tubeColorBottom, tubeColors: 'custom' })
                    }
                    ariaLabel="Tube bottom color"
                  />
                </div>
              </div>
            </div>
          ) : null}
          <SliderRow
            label="Rays"
            value={visualizer.tubeRays}
            min={24}
            max={96}
            step={1}
            onChange={(tubeRays) => patchVisualizer({ tubeRays })}
            format={(v) => `${Math.round(v)}`}
          />
          <SliderRow
            label="Ring size"
            value={visualizer.tubeSize}
            min={0.55}
            max={1.35}
            step={0.01}
            onChange={(tubeSize) => patchVisualizer({ tubeSize })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Thickness"
            value={visualizer.tubeThickness}
            min={0.4}
            max={2.2}
            step={0.05}
            onChange={(tubeThickness) => patchVisualizer({ tubeThickness })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.tubeGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(tubeGlow) => patchVisualizer({ tubeGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Speed"
            value={visualizer.tubeSpeed}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(tubeSpeed) => patchVisualizer({ tubeSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Grain"
            value={visualizer.tubeGrain}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(tubeGrain) => patchVisualizer({ tubeGrain })}
            format={(v) => v.toFixed(2)}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            A glowing neon ring pulsing around the stage&apos;s center —
            dotted spectrum rays reaching in from the tube, long accent
            streams through the four cardinal points, echo arcs rippling
            outward like a tunnel behind it. On a hard bass hit the ring
            fractures into rotating arcs that reassemble on the release.
            Colors: the Top / Bottom swatches are the ring&apos;s own
            poles — tap either to recolor that end of the sweep (Top at
            12 o&apos;clock, Bottom at 6, the sides blending between
            them); picking from the factory pink/teal pair switches the
            mode to Custom for you, and Signature restores the reference&apos;s
            magenta→teal. Palette sweeps your gradient around the ring
            (first color at the top, last at the bottom, the loop closing
            seamlessly — the cycle sweep rides along).
            Rays sets how many dotted rays radiate around the circle.
            Sensitivity lives in Shape &amp; motion. Glow strength works
            with the Glow switch in Shape &amp; motion.
          </p>
        </section>
      ) : null}

      {/* Portal — the tube-viz stage's own card (the second port of the
          same reference, following its actual design). Colors chooses
          between the reference's magenta→teal sweep, two picked colors
          blended in the same orientation, and the user's palette (the
          shared gradient editor below shows for the portal in Palette
          mode only). Same tap-to-recolor poles as the tube: the swatches
          stay visible outside Palette mode and picking one flips the
          mode to Custom in the same patch. */}
      {visualizer.style === 'portal' ? (
        <section className={sectionShell('cyan', 'space-y-2')}>
          <SectionLabel accent="cyan">PORTAL</SectionLabel>
          <div className="space-y-1.5">
            <MicroLabel>Colors</MicroLabel>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'signature', label: 'Signature' },
                  { id: 'custom', label: 'Custom' },
                  { id: 'palette', label: 'Palette' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={visualizer.portalColors === c.id}
                  onClick={() => patchVisualizer({ portalColors: c.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.portalColors === c.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          {visualizer.portalColors !== 'palette' ? (
            // The stage's own orientation format: the top picker lands at
            // the ring's 12 o'clock, the bottom at 6, the sides blending
            // between them exactly like the signature. Visible in
            // Signature mode too (the swatches are the factory poles the
            // stage is burning) and picking either one switches the mode
            // to Custom in the same patch. Palette hands the colors to
            // the gradient editor below instead.
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <MicroLabel>Top color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={
                      visualizer.portalColors === 'signature'
                        ? '#ff29a6'
                        : visualizer.portalColorTop
                    }
                    onChange={(portalColorTop) =>
                      patchVisualizer({ portalColorTop, portalColors: 'custom' })
                    }
                    ariaLabel="Portal top color"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <MicroLabel>Bottom color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={
                      visualizer.portalColors === 'signature'
                        ? '#29ffe2'
                        : visualizer.portalColorBottom
                    }
                    onChange={(portalColorBottom) =>
                      patchVisualizer({ portalColorBottom, portalColors: 'custom' })
                    }
                    ariaLabel="Portal bottom color"
                  />
                </div>
              </div>
            </div>
          ) : null}
          <SliderRow
            label="Rows"
            value={visualizer.portalRows}
            min={12}
            max={36}
            step={1}
            onChange={(portalRows) => patchVisualizer({ portalRows })}
            format={(v) => `${Math.round(v)}`}
          />
          <SliderRow
            label="Ring size"
            value={visualizer.portalSize}
            min={0.55}
            max={1.35}
            step={0.01}
            onChange={(portalSize) => patchVisualizer({ portalSize })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Thickness"
            value={visualizer.portalThickness}
            min={0.4}
            max={2.2}
            step={0.05}
            onChange={(portalThickness) => patchVisualizer({ portalThickness })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Glow strength"
            value={visualizer.portalGlow}
            min={0}
            max={1}
            step={0.05}
            onChange={(portalGlow) => patchVisualizer({ portalGlow })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Speed"
            value={visualizer.portalSpeed}
            min={0.05}
            max={1}
            step={0.05}
            onChange={(portalSpeed) => patchVisualizer({ portalSpeed })}
            format={(v) => v.toFixed(2)}
          />
          <SliderRow
            label="Grain"
            value={visualizer.portalGrain}
            min={0}
            max={0.5}
            step={0.01}
            onChange={(portalGrain) => patchVisualizer({ portalGrain })}
            format={(v) => v.toFixed(2)}
          />
          <p className="text-xs leading-relaxed text-zinc-500">
            The tube-viz stage, followed to the letter: a fixed circular
            spectrum pulsing in place — four mirror-symmetric combs of
            tangential ticks laddering outward on fixed concentric circles
            (bass rows live beyond the ring, what slams on the drop),
            faint groove circles filling the frame, echo arcs cycling past
            the mouth, and the neon ring broken into drifting arcs in the
            quiet that close into a full blazing circle on a hard hit.
            Colors: the Top / Bottom swatches are the stage&apos;s own
            poles — tap either to recolor that end of the sweep (Top at
            12 o&apos;clock, Bottom at 6, the sides blending between
            them); picking from the factory pink/teal pair switches the
            mode to Custom for you, and Signature restores the reference&apos;s
            magenta→teal. Palette sweeps your gradient around the circle
            (first color at the top, last at the bottom, the loop closing
            seamlessly — the cycle sweep rides along).
            Rows sets how many tick rows the combs ladder on. Sensitivity
            lives in Shape &amp; motion. Glow strength works with the Glow
            switch in Shape &amp; motion.
          </p>
        </section>
      ) : null}

      {/* Gradient — the perspective style keeps its own strict two-color
          split (Up / Down pickers above), the Vein Tunnel carries its
          own two vein hues the same way, and the Tube / Portal Custom
          mode runs off its own two ring-pole pickers. The Spectrum /
          Prism / Signal Map / Tube / Portal show the editor only in
          Palette mode — Signature and Custom carry their own colors, so
          the palette would sit there doing nothing; every other style
          sweeps the palette directly. */}
      {visualizer.style !== 'perspective' && visualizer.style !== 'veintunnel' &&
      (visualizer.style !== 'spectrum' || visualizer.spectrumColors === 'palette') &&
      (visualizer.style !== 'prism' || visualizer.prismColors === 'palette') &&
      (visualizer.style !== 'signal' || visualizer.signalColors === 'palette') &&
      (visualizer.style !== 'tube' || visualizer.tubeColors === 'palette') &&
      (visualizer.style !== 'portal' || visualizer.portalColors === 'palette') ? (
        <section className={sectionShell('violet', 'space-y-2')}>
          <div className="flex items-center justify-between">
            <SectionLabel accent="violet">GRADIENT</SectionLabel>
            <AutoPaletteButton />
          </div>
          <GradientEditor value={visualizer.gradient} onChange={patchGradient} />
        </section>
      ) : null}

      {/* Shape & motion */}
      <section className={sectionShell('amber')}>
        <SectionLabel accent="amber">SHAPE &amp; MOTION</SectionLabel>

        {/* The Image style's own card (artwork + effects) sits right under
            the style grid — this section only keeps the shared dials that
            tune the visualizer inside the PNG. */}
        {visualizer.style === 'imgviz' ? (
          <p className="text-xs leading-relaxed text-zinc-500">
            These tune the visualizer inside your PNG: Bar count and Smoothing
            shape the spectrum, Sensitivity its punch, Roundness and Gap the
            bars. The artwork itself, its glow and its electricity live in the
            Image visualizer card near the top.
          </p>
        ) : null}

        {/* Orientation — the long strip styles can run left→right or top→bottom
            (the perspective road rotates with them: vertical points its
            vanishing at the top edge, near pills at the bottom — the terrain
            landscape rotates the same way, horizon turning vertical — the
            sphere quarter-rolls its whole axis into the horizontal — and the
            spectrum's row stack rotates rigidly into a column of vertical
            streaks rising from the bottom edge, the bass rows landing left) */}
        {visualizer.style === 'bars' ||
        visualizer.style === 'wave' ||
        visualizer.style === 'grid' ||
        visualizer.style === 'ribbon' ||
        visualizer.style === 'perspective' ||
        visualizer.style === 'terrain' ||
        visualizer.style === 'sphere' ||
        visualizer.style === 'serato' ||
        visualizer.style === 'spectrum' ||
        visualizer.style === 'prism' ||
        visualizer.style === 'signal' ? (
          <div className="space-y-1.5">
            <MicroLabel>Orientation</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'horizontal', label: 'Horizontal' },
                  { id: 'vertical', label: 'Vertical' },
                ] as const
              ).map((o) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={visualizer.orientation === o.id}
                  onClick={() => patchVisualizer({ orientation: o.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    visualizer.orientation === o.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {/* Side — vertical strips can hang from either edge (the sphere
                has no edges to hang from, so it skips this choice) */}
            {visualizer.orientation === 'vertical' && visualizer.style !== 'sphere' ? (
              <div className="space-y-1.5">
                <MicroLabel>Side</MicroLabel>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  {(
                    [
                      { id: 'left', label: 'Left edge' },
                      { id: 'right', label: 'Right edge' },
                    ] as const
                  ).map((side) => (
                    <button
                      key={side.id}
                      type="button"
                      aria-pressed={visualizer.anchor === side.id}
                      onClick={() => patchVisualizer({ anchor: side.id })}
                      className={cn(
                        'h-7 rounded-md text-xs transition-colors',
                        visualizer.anchor === side.id
                          ? 'bg-emerald-500 font-medium text-zinc-950'
                          : 'text-zinc-300 hover:text-zinc-100',
                      )}
                    >
                      {side.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {visualizer.style !== 'serato' && visualizer.style !== 'dotsphere' && visualizer.style !== 'spectrum' && visualizer.style !== 'prism' && visualizer.style !== 'signal' && visualizer.style !== 'tube' && visualizer.style !== 'portal' ? (
          // Bar count — the spectrum's own count lives in its card as Rows
          // (the row stack maps its bands by row, not by bar), the prism's
          // as Streaks, the signal map's as Density, the tube's as Rays and
          // the portal's as Rows (each style maps its bands by its own
          // unit), so the shared dial would sit there doing nothing on
          // these styles.
          <SliderRow
            label="Bar count"
            value={visualizer.barCount}
            min={16}
            max={256}
            step={8}
            onChange={(barCount) => patchVisualizer({ barCount })}
          />
        ) : null}
        {visualizer.style !== 'serato' && visualizer.style !== 'dotsphere' ? (
          // Smoothing — engine-level (the analyser's own time constant), so
          // it shapes EVERY style's motion, spectrum rows included.
          <SliderRow
            label="Smoothing"
            value={visualizer.smoothing}
            min={0}
            max={0.95}
            step={0.05}
            onChange={(smoothing) => patchVisualizer({ smoothing })}
            format={(v) => v.toFixed(2)}
          />
        ) : null}
        {(visualizer.style === 'perspective' || visualizer.style === 'terrain') ? (
          <>
            {/* Horizon line height — where the road's up/down halves meet
                (perspective) or where the terrain's vanishing line sits
                (terrain) */}
            <SliderRow
              label="Horizon"
              value={visualizer.mirrorOffset}
              min={0.1}
              max={0.9}
              step={0.01}
              onChange={(mirrorOffset) => patchVisualizer({ mirrorOffset })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <SliderRow
              label="Flow speed"
              value={visualizer.flowSpeed}
              min={0}
              max={1}
              step={0.05}
              onChange={(flowSpeed) => patchVisualizer({ flowSpeed })}
              format={(v) => v.toFixed(2)}
            />
          </>
        ) : null}

        {/* Perspective — the reference look's own colors & LED dressing */}
        {visualizer.style === 'perspective' ? (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <MicroLabel>Up color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={visualizer.perspUp}
                    onChange={(perspUp) => patchVisualizer({ perspUp })}
                    ariaLabel="Up side color"
                  />
                  <span className="ml-2 truncate text-xs text-zinc-500">above the line</span>
                </div>
              </div>
              <div className="space-y-1.5">
                <MicroLabel>Down color</MicroLabel>
                <div className="flex h-8 items-center">
                  <ColorPickerButton
                    value={visualizer.perspDown}
                    onChange={(perspDown) => patchVisualizer({ perspDown })}
                    ariaLabel="Down side color"
                  />
                  <span className="ml-2 truncate text-xs text-zinc-500">below the line</span>
                </div>
              </div>
            </div>
            <SliderRow
              label="LED texture"
              value={visualizer.perspTexture}
              min={0}
              max={1}
              step={0.05}
              onChange={(perspTexture) => patchVisualizer({ perspTexture })}
              format={(v) => v.toFixed(2)}
            />
            <SliderRow
              label="Echo trails"
              value={visualizer.perspEcho}
              min={0}
              max={1}
              step={0.05}
              onChange={(perspEcho) => patchVisualizer({ perspEcho })}
              format={(v) => v.toFixed(2)}
            />
            <p className="text-xs leading-relaxed text-zinc-500">
              The reference look: red bars above the line, blue below, streaming
              out of a vanishing point on the right while heights ride the music.
              Echo trails redraw where each bar stood a moment ago. Mirror lays
              a faded twin under the road — the bars&apos; exact 1:1 flip across
              the water line (Mirror offset moves that line lower); Center
              converges a twin tunnel dead ahead.
            </p>
          </>
        ) : null}

        {/* Terrain — the 3D landscape's own dressing */}
        {visualizer.style === 'terrain' ? (
          <>
            <SliderRow
              label="Fill"
              value={visualizer.terrainFill}
              min={0}
              max={1}
              step={0.05}
              onChange={(terrainFill) => patchVisualizer({ terrainFill })}
              format={(v) => v.toFixed(2)}
            />
            <p className="text-xs leading-relaxed text-zinc-500">
              A 3D landscape of spectrum ridges rolling toward the camera —
              rows bunch at the horizon, bass lifts the near hills, and the
              surface streams forward with Flow speed. The palette sweeps
              across the columns; Fill 0 is the pure glowing wireframe;
              Mirror lays a true lake under the full landscape — the hills
              end at the water line and their exact reflection fills the
              water below (nothing draws under the surface), and a deeper
              Horizon stretches the land longer. Mirror offset slides the
              water line: positive sinks it toward the bottom edge (the
              lake shrinks and the drowned foreground resurfaces), negative
              raises it into the range (high water — the flooded foothills
              vanish and the lake reflects the peaks still above the line).
              Center grows the range both ways with its own hills below
              (Spread dials their depth). Zero is always the factory look.
            </p>
          </>
        ) : null}
        {/* Sphere — the 3D planet's own dressing */}
        {visualizer.style === 'sphere' ? (
          <>
            <SliderRow
              label="Spin"
              value={visualizer.sphereSpin}
              min={0}
              max={1}
              step={0.05}
              onChange={(sphereSpin) => patchVisualizer({ sphereSpin })}
              format={(v) => v.toFixed(2)}
            />
            <SliderRow
              label="Quills"
              value={visualizer.sphereQuills}
              min={0}
              max={1}
              step={0.05}
              onChange={(sphereQuills) => patchVisualizer({ sphereQuills })}
              format={(v) => v.toFixed(2)}
            />
            <p className="text-xs leading-relaxed text-zinc-500">
              A 3D planet of dots spinning on a tilted axis — every latitude
              rides its own frequency band, so the bass equator surges while
              the poles crackle with treble, and the back hemisphere prints
              dim for the depth. Quills grows the audio spikes; Spin sets the
              rotation; Vertical rolls the axis sideways. The palette
              sweeps pole to pole.
            </p>
          </>
        ) : null}
        {/* Serato — the turntable strip's own dressing */}
        {visualizer.style === 'serato' ? (
          <>
            <SliderRow
              label="Zoom"
              value={visualizer.seratoWindow}
              min={4}
              max={30}
              step={1}
              onChange={(seratoWindow) => patchVisualizer({ seratoWindow })}
              format={(v) => `${Math.round(v)}s window`}
            />
            <SliderRow
              label="Strip height"
              value={visualizer.seratoHeight}
              min={0.3}
              max={1}
              step={0.02}
              onChange={(seratoHeight) => patchVisualizer({ seratoHeight })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <div className="space-y-1.5">
              <MicroLabel>Colors</MicroLabel>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                {(
                  [
                    { id: 'rainbow', label: 'Rainbow' },
                    { id: 'palette', label: 'Palette' },
                    { id: 'solid', label: 'Solid' },
                  ] as const
                ).map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={visualizer.seratoColors === c.id}
                    onClick={() => patchVisualizer({ seratoColors: c.id })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      visualizer.seratoColors === c.id
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-xs leading-relaxed text-zinc-500">
              The DJ deck wave: your whole track scrolls under a fixed needle
              dead center — past on the left, what&apos;s coming on the right.
              Rainbow colors passages by their own frequency content (bassy
              parts green, crisp parts pink) like the turntables do; Palette
              sweeps your gradient across the strip; Solid paints one color.
              Zoom sets how many seconds the window shows. Needs a loaded
              track — the envelope is computed from your audio the moment the
              style draws.
            </p>
          </>
        ) : null}

        <SliderRow
          label="Sensitivity"
          value={visualizer.sensitivity}
          min={0.1}
          max={3}
          step={0.1}
          onChange={(sensitivity) => patchVisualizer({ sensitivity })}
          format={(v) => v.toFixed(1)}
        />
        {(visualizer.style !== 'ribbon' && visualizer.style !== 'terrain' && visualizer.style !== 'sphere' && visualizer.style !== 'dotsphere' && visualizer.style !== 'veintunnel' && visualizer.style !== 'prism' && visualizer.style !== 'signal' && visualizer.style !== 'tube' && visualizer.style !== 'portal') ? (
          // Roundness — the light styles have nothing to cap: the prism's
          // streaks are vertical gradients whose ends fade out, the signal
          // map's field is built from dots (already round), and the tube
          // and portal are strokes and dots the same way.
          <SliderRow
            label="Roundness"
            value={visualizer.roundness}
            min={0}
            max={1}
            step={0.05}
            onChange={(roundness) => patchVisualizer({ roundness })}
            format={(v) => v.toFixed(2)}
          />
        ) : null}
        {(visualizer.style !== 'ribbon' &&
          visualizer.style !== 'terrain' &&
          visualizer.style !== 'sphere' &&
          visualizer.style !== 'dotsphere' &&
          visualizer.style !== 'veintunnel' &&
          visualizer.style !== 'tube' &&
          visualizer.style !== 'portal' &&
          visualizer.style !== 'serato') ? (
          <SliderRow
            label="Gap"
            value={visualizer.gap}
            min={0}
            max={0.8}
            step={0.05}
            onChange={(gap) => patchVisualizer({ gap })}
            format={(v) => v.toFixed(2)}
          />
        ) : null}

        {visualizer.style === 'sphere' || visualizer.style === 'dotsphere' || visualizer.style === 'serato' || visualizer.style === 'imgviz' || visualizer.style === 'veintunnel' || visualizer.style === 'tube' || visualizer.style === 'portal' ? (
          // The planet reads best as one clean orb — its mirrored twin just
          // doubled the dots into mush, so the sphere keeps no Mirror choice.
          // The dot sphere is a ball of dots the same way (and carries its
          // own Glow dial in its card). The Serato strip is already
          // symmetric around its needle, and the deck wave has no twin
          // either. The image style is one freeform artwork — glow switch
          // only. The vein tunnel is a head-on flight — a mirrored twin
          // just doubled the web into mush and the core stays singular, so
          // it answers the Glow switch only, exactly like the orb styles.
          // The tube's neon ring is symmetric — a mirrored ring is the same
          // ring — so it answers the Glow switch only too. The spectrum
          // JOINED the full Mirror family below (its stack folds and parts
          // like the bars'), so every remaining style here answers the Glow
          // switch only.
          <div className="space-y-1.5 pt-1">
            <MicroLabel>Glow</MicroLabel>
            <div className="flex h-8 items-center justify-end">
              <Switch
                aria-label="Toggle glow"
                checked={visualizer.glow}
                onCheckedChange={(glow) => patchVisualizer({ glow })}
              />
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="space-y-1.5">
              <MicroLabel>Mirror</MicroLabel>
              <Select
                value={visualizer.mirror}
                onValueChange={(mirror) =>
                  patchVisualizer({ mirror: mirror as typeof visualizer.mirror })
                }
              >
                <SelectTrigger size="sm" className="w-full" aria-label="Mirror mode">
                  <SelectValue placeholder="Mirror" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="mirror">Mirror</SelectItem>
                  <SelectItem value="center">Center</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <MicroLabel>Glow</MicroLabel>
              <div className="flex h-8 items-center justify-end">
                <Switch
                  aria-label="Toggle glow"
                  checked={visualizer.glow}
                  onCheckedChange={(glow) => patchVisualizer({ glow })}
                />
              </div>
            </div>
          </div>
        )}

        {/* Mirror/center axis position (styles with a vertical mirror axis) */}
        {visualizer.mirror !== 'none' &&
        (visualizer.style === 'bars' ||
          visualizer.style === 'wave' ||
          visualizer.style === 'grid' ||
          visualizer.style === 'spectrum' ||
          visualizer.style === 'prism' ||
          visualizer.style === 'signal') ? (
          <div className="space-y-1.5">
            <SliderRow
              label="Mirror offset"
              value={visualizer.mirrorOffset}
              min={0}
              max={1}
              step={0.01}
              onChange={(mirrorOffset) => patchVisualizer({ mirrorOffset })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            {visualizer.mirror === 'mirror' &&
            (visualizer.style === 'bars' || visualizer.style === 'grid') ? (
              <p className="text-xs leading-relaxed text-zinc-500">
                0% is the classic flip — the reflection hangs from the far
                edge. Toward 100% it slides down toward the bars in one
                direction, and always stays fully in view.
              </p>
            ) : null}
            {visualizer.mirror === 'mirror' && visualizer.style === 'wave' ? (
              <p className="text-xs leading-relaxed text-zinc-500">
                50% is the classic fold — the mirror traces the wave exactly.
                Toward either end the mirrored line slides up or down away
                from the original, opening a real offset between the two.
              </p>
            ) : null}
            {visualizer.style === 'spectrum' ? (
              <p className="text-xs leading-relaxed text-zinc-500">
                Mirror folds the stack: the rows compress above the fold line
                and their exact flip fills below it — 50% is the symmetric
                butterfly, 100% the factory stack, 0% the flipped stack only.
                Center parts the stack around the axis instead: the dial picks
                which rows go up (50% is the factory layout), and the rows
                re-lay to fill both sides.
              </p>
            ) : null}
            {visualizer.style === 'prism' || visualizer.style === 'signal' ? (
              <p className="text-xs leading-relaxed text-zinc-500">
                Mirror hangs an exact flipped twin alongside the original —
                50% is the classic symmetric fold, and toward either end the
                twin slides up or down away from it. Center moves the whole
                look to the axis instead: the curve's waist rides the dial's
                line (50% is the factory center).
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Terrain's dial answers both mirror modes, signed both ways from
            the factory look at 0: Mirror offset slides the lake's water
            line — positive sinks it toward the bottom edge (the lake
            shrinks), negative raises it into the range (high water floods
            the foothills); the land itself never moves. Spread scales how
            deep the Center underside grows. Perspective's road reflection
            keeps its own one-way water line under the road. */}
        {visualizer.style === 'terrain' && visualizer.mirror !== 'none' ? (
          <SliderRow
            label={visualizer.mirror === 'mirror' ? 'Mirror offset' : 'Spread'}
            value={visualizer.terrainMirrorDrop}
            min={-1}
            max={1}
            step={0.01}
            onChange={(terrainMirrorDrop) => patchVisualizer({ terrainMirrorDrop })}
            format={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`}
          />
        ) : null}

        {visualizer.mirror === 'mirror' && visualizer.style === 'perspective' ? (
          <SliderRow
            label="Mirror offset"
            value={visualizer.perspMirrorDrop}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => patchVisualizer({ perspMirrorDrop: v })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        ) : null}
      </section>

      {/* Layout — move & resize the whole visualizer layer */}
      <section className={sectionShell('cyan')}>
        <SectionLabel accent="cyan">LAYOUT</SectionLabel>
        <p className="text-xs leading-relaxed text-zinc-500">
          Move &amp; resize the visualizer as one layer — e.g. shrink it into a spectrum column
          beside the spinning disc (pair it with Orientation&nbsp;→&nbsp;Vertical for a full-height
          wall). 50 / 50 is the classic full-width layout. Show only on color clips the whole
          layer to the backdrop pixels matching a picked color — the style lives only on that
          color and the rest of the backdrop stays bare.
        </p>
        <SliderRow
          label="Position X"
          value={visualizer.positionX}
          min={0}
          max={100}
          step={1}
          onChange={(positionX) => patchVisualizer({ positionX })}
          format={(v) => `${Math.round(v)}%`}
        />
        <SliderRow
          label="Position Y"
          value={visualizer.positionY}
          min={0}
          max={100}
          step={1}
          onChange={(positionY) => patchVisualizer({ positionY })}
          format={(v) => `${Math.round(v)}%`}
        />
        <SliderRow
          label="Size"
          value={visualizer.scale}
          min={0.1}
          max={2.5}
          step={0.05}
          onChange={(scale) => patchVisualizer({ scale })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        {/* Show only on color — the Layout section's key: the style is
            clipped to the backdrop pixels matching the picked color, so it
            lives only on that color (a black sky, a white poster panel).
            The mask reads the pristine backdrop, so animated filters never
            flicker it, and it bakes into every export. */}
        <ToggleRow
          label="Show only on color"
          checked={visualizer.keyColorEnabled}
          onCheckedChange={(keyColorEnabled) => patchVisualizer({ keyColorEnabled })}
        />
        {visualizer.keyColorEnabled ? (
          <>
            <div className="flex h-5 items-center justify-between">
              <MicroLabel>Key color</MicroLabel>
              <ColorPickerButton
                value={visualizer.keyColor}
                onChange={(keyColor) => patchVisualizer({ keyColor })}
                ariaLabel="Key color"
                className="ml-1"
              />
            </div>
            <SliderRow
              label="Tolerance"
              value={visualizer.keyTolerance}
              min={0}
              max={100}
              step={1}
              onChange={(keyTolerance) => patchVisualizer({ keyTolerance })}
              format={(v) => (v <= 0.5 ? 'Exact match' : `±${Math.round(v)}`)}
            />
            {backgroundMode === 'transparent' ? (
              <p className="text-[10px] leading-snug text-zinc-600">
                Inert on the Alpha backdrop — alpha pixels carry no color to key
                against, so the style paints unkeyed.
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      {/* Perspective — tip the whole visualizer layer into depth, any direction */}
      <section className={sectionShell('violet')}>
        <SectionLabel accent="violet">PERSPECTIVE</SectionLabel>
        <p className="text-xs leading-relaxed text-zinc-500">
          Tip the whole visualizer into depth — Direction aims the tilt (the far edge can be the
          top, the bottom — the layer swinging toward you — either side, or any diagonal in
          between) and Depth sets how far it tips. The tilt stages the full-screen scene first —
          the near edge running past the borders like a real stage floor — and Layout&apos;s Size /
          Position then frame that scene wherever you park it (at the factory framing the stage
          fills the screen edge-to-edge, sharp at every size). Works on every style (bars, wave,
          the 3D cards, the artwork&apos;s inner spectrum) and bakes into every export.
        </p>
        {/* Tilt into depth — off the layer draws flat (zero cost, byte-identical);
            on, the composed layer tips through the keystone along the direction. */}
        <ToggleRow
          label="Tilt into depth"
          checked={visualizer.perspectiveEnabled}
          onCheckedChange={(perspectiveEnabled) => patchVisualizer({ perspectiveEnabled })}
        />
        {visualizer.perspectiveEnabled ? (
          <>
            <SliderRow
              label="Direction"
              value={visualizer.perspectiveDirection}
              min={0}
              max={1}
              step={0.01}
              onChange={(perspectiveDirection) => patchVisualizer({ perspectiveDirection })}
              format={formatTiltDirection}
            />
            <SliderRow
              label="Depth"
              value={visualizer.perspectiveTilt}
              min={0}
              max={1}
              step={0.01}
              onChange={(perspectiveTilt) => patchVisualizer({ perspectiveTilt })}
              format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
            />
          </>
        ) : null}
      </section>

      {/* Background */}
      <BackgroundSection />

      {/* Polaroid prints — the page becomes a scattered wall of instant print
          cards over a backdrop scene (its own wall image, sized and panned
          with the Image size / Position dials); the style above keeps
          playing in front of it */}
      <PolaroidFilterSection />

      {/* Album art — square cover + spinning vinyl/CD */}
      <VinylSection />

      {/* Pulse image — a logo/emblem that breathes with the music */}
      <PulseImageSection />

      {/* Corner watermark — logo or @handle above everything */}
      <WatermarkSection />
    </div>
  )
}
