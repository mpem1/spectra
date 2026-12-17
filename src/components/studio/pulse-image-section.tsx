'use client'

import { useRef } from 'react'
import { AudioLines, ImagePlus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useStudioStore } from '@/store/studio'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { MicroLabel, SliderRow, ImageDropzone, sectionShell } from '@/components/studio/controls'
import { formatTiltDirection } from '@/lib/visualizer/look-automation'
import { cn } from '@/lib/utils'

/**
 * Pulse image — a PNG/SVG emblem that floats over (or behind) the scene and
 * breathes with the music: it swells on the bass and energy the same way the
 * blob and radial visualizers react, with optional slow spin and a glow
 * tinted by the scene palette or by a color of its own.
 */
export function PulseImageSection() {
  const pulseImage = useStudioStore((s) => s.config.pulseImage)
  const patchPulseImage = useStudioStore((s) => s.patchPulseImage)
  const inputRef = useRef<HTMLInputElement>(null)

  const handleFile = (file: File | undefined): void => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      toast.error('That file is not an image')
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      patchPulseImage({ imageSrc: String(reader.result) })
      toast.success('Pulse image set — press play and watch it dance')
    }
    reader.onerror = () => toast.error('Could not read that image')
    reader.readAsDataURL(file)
  }

  return (
    <section className={sectionShell('fuchsia', undefined, pulseImage.enabled)}>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="hidden"
        aria-label="Pulse image file"
        onChange={(e) => {
          handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <AudioLines className="size-3.5 text-fuchsia-500" aria-hidden />
          <MicroLabel className="text-fuchsia-300/80">Pulse image</MicroLabel>
        </div>
        <Switch
          aria-label="Enable pulse image layer"
          checked={pulseImage.enabled}
          onCheckedChange={(enabled) => patchPulseImage({ enabled })}
        />
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        A logo or emblem that floats over the scene and pulses with the music
        — it swells on the bass the same way the blob and radial styles
        react. PNG with transparency works best. Turn on Beat tint to wash
        it in a color that shifts with the sound, Outline to trace its
        shape with a stroke the glow hugs, Bevel to carve embossed edges
        into the artwork itself, or Watermark to turn it into a frosted-glass
        pane that melts the colors behind it.
      </p>

      {pulseImage.enabled ? (
        <>
          {pulseImage.imageSrc ? (
            <div className="space-y-2">
              <img
                src={pulseImage.imageSrc}
                alt="Pulse image preview"
                className="h-16 w-full rounded-lg border border-zinc-800 bg-[repeating-conic-gradient(#27272a_0%_25%,#18181b_0%_50%)] bg-[length:16px_16px] object-contain p-1"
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
                  aria-label="Remove pulse image"
                  onClick={() => patchPulseImage({ imageSrc: '' })}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <ImageDropzone
              accent="fuchsia"
              label="Upload your logo / emblem"
              hint="PNG with transparency works best"
              onClick={() => inputRef.current?.click()}
            />
          )}

          <SliderRow
            label="Position X"
            value={pulseImage.x}
            min={0}
            max={100}
            step={1}
            onChange={(x) => patchPulseImage({ x })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Position Y"
            value={pulseImage.y}
            min={0}
            max={100}
            step={1}
            onChange={(y) => patchPulseImage({ y })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Size"
            value={pulseImage.size}
            min={4}
            max={100}
            step={1}
            onChange={(size) => patchPulseImage({ size })}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Pulse strength"
            value={pulseImage.pulse}
            min={0}
            max={1}
            step={0.05}
            onChange={(pulse) => patchPulseImage({ pulse })}
            format={(v) => `${Math.round(v * 100)}%`}
          />

          <div className="space-y-1.5">
            <MicroLabel>Layer</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'back', label: 'Behind vinyl' },
                  { id: 'front', label: 'In front' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={pulseImage.layer === m.id}
                  onClick={() => patchPulseImage({ layer: m.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    pulseImage.layer === m.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {(
              [
                { key: 'spin', label: 'Slow spin' },
                { key: 'glow', label: 'Glow' },
                { key: 'outline', label: 'Outline' },
                { key: 'bevel', label: 'Bevel' },
                { key: 'watermark', label: 'Watermark' },
              ] as const
            ).map(({ key, label }) => (
              <div key={key} className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5">
                <MicroLabel>{label}</MicroLabel>
                <Switch
                  aria-label={`Toggle ${label.toLowerCase()}`}
                  checked={pulseImage[key]}
                  onCheckedChange={(v) => patchPulseImage({ [key]: v })}
                />
              </div>
            ))}
          </div>

          {pulseImage.spin ? (
            <SliderRow
              label="Spin speed"
              value={pulseImage.spinSpeed}
              min={0}
              max={3}
              step={0.05}
              onChange={(spinSpeed) => patchPulseImage({ spinSpeed })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
          ) : null}

          {/* Perspective — the emblem tips into depth about its own center
              (the same in-place card tilt the vinyl & cover use) */}
          <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-2">
            <div className="flex h-6 items-center justify-between">
              <MicroLabel className="text-violet-300/80">Perspective</MicroLabel>
              <Switch
                aria-label="Tilt pulse image into depth"
                checked={pulseImage.perspectiveEnabled === true}
                onCheckedChange={(perspectiveEnabled) => patchPulseImage({ perspectiveEnabled })}
              />
            </div>
            {pulseImage.perspectiveEnabled ? (
              <>
                <SliderRow
                  label="Direction"
                  value={pulseImage.perspectiveDirection ?? 0}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(perspectiveDirection) => patchPulseImage({ perspectiveDirection })}
                  format={formatTiltDirection}
                />
                <SliderRow
                  label="Depth"
                  value={pulseImage.perspectiveTilt ?? 0.6}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(perspectiveTilt) => patchPulseImage({ perspectiveTilt })}
                  format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
                />
              </>
            ) : null}
            <p className="text-[11px] leading-snug text-zinc-600">
              Tips the emblem into depth about its own center — the far edge
              recedes while the near edge swells, and the whole composition
              (glow, outline, spin and all) rides the same tilted card. It
              tilts in place, so it never gets clipped at the screen's box
              the way the full-screen visualizer stage can.
            </p>
          </div>

          {pulseImage.bevel ? (
            <div className="space-y-1.5">
              <MicroLabel>Bevel style</MicroLabel>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                {(
                  [
                    { id: 'chiseled', label: 'Chiseled' },
                    { id: 'soft', label: 'Soft' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={pulseImage.bevelStyle === m.id}
                    onClick={() => patchPulseImage({ bevelStyle: m.id })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      pulseImage.bevelStyle === m.id
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <SliderRow
                label="Bevel depth"
                value={pulseImage.bevelDepth}
                min={0.05}
                max={1}
                step={0.05}
                onChange={(bevelDepth) => patchPulseImage({ bevelDepth })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <p className="text-[11px] leading-snug text-zinc-600">
                Carves an embossed facet into the artwork's own edge — a
                light ramp on the top-left, a shadow on the bottom-right.
                Chiseled cuts a crisp gem facet that stops hard at its inner
                edge; Soft rounds the cushion so the lighting glides into
                the face. Clipped to the image's shape, so transparent holes
                stay untouched and the wider the depth the deeper the relief.
              </p>
            </div>
          ) : null}

          {pulseImage.watermark ? (
            <div className="space-y-1.5">
              <SliderRow
                label="Opacity"
                value={pulseImage.watermarkOpacity ?? 0.3}
                min={0.05}
                max={1}
                step={0.05}
                onChange={(watermarkOpacity) => patchPulseImage({ watermarkOpacity })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <SliderRow
                label="Blur"
                value={pulseImage.watermarkBlur ?? 0.5}
                min={0}
                max={1}
                step={0.05}
                onChange={(watermarkBlur) => patchPulseImage({ watermarkBlur })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <p className="text-[11px] leading-snug text-zinc-600">
                Turns the image into a frosted-glass pane shaped like the
                artwork itself — the silhouette keeps its crisp edges while
                everything behind it melts into a blur, seen through the
                pane. Opacity sets how see-through the pane is (the blur
                shows through the transparency); Blur sets how strongly the
                colors behind it melt — at zero the backdrop stays untouched
                and only the transparency remains. Park the logo over a busy
                scene and it reads like an etched watermark.
              </p>
            </div>
          ) : null}

          {pulseImage.glow ? (
            <div className="space-y-1.5">
              <div className="flex h-5 items-center justify-between">
                <MicroLabel>Glow color</MicroLabel>
                {pulseImage.glowColorMode === 'custom' ? (
                  <ColorPickerButton
                    value={pulseImage.glowColor}
                    onChange={(glowColor) => patchPulseImage({ glowColor })}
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
                    aria-pressed={pulseImage.glowColorMode === m.id}
                    onClick={() => patchPulseImage({ glowColorMode: m.id })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      pulseImage.glowColorMode === m.id
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <SliderRow
                label="Glow strength"
                value={pulseImage.glowStrength}
                min={0}
                max={1}
                step={0.05}
                onChange={(glowStrength) => patchPulseImage({ glowStrength })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
            </div>
          ) : null}

          {pulseImage.outline ? (
            <div className="space-y-1.5">
              <div className="flex h-5 items-center justify-between">
                <MicroLabel>Outline stroke</MicroLabel>
                <ColorPickerButton
                  value={pulseImage.outlineColor}
                  onChange={(outlineColor) => patchPulseImage({ outlineColor })}
                  showAlpha
                  ariaLabel="Outline color"
                />
              </div>
              <SliderRow
                label="Outline width"
                value={pulseImage.outlineWidth}
                min={0.05}
                max={1}
                step={0.05}
                onChange={(outlineWidth) => patchPulseImage({ outlineWidth })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
              <p className="text-[11px] leading-snug text-zinc-600">
                Painted behind your logo — only the band outside its edge, so
                the artwork stays crisp at any width. With Glow on, the aura
                shines from the outline and follows its shape.
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <SliderRow
              label="Beat tint"
              value={pulseImage.tint}
              min={0}
              max={1}
              step={0.05}
              onChange={(tint) => patchPulseImage({ tint })}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            {pulseImage.tint > 0 ? (
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    { label: 'Quiet color', value: pulseImage.tintLow, aria: 'Quiet color', pick: 'tintLow' },
                    { label: 'Loud color', value: pulseImage.tintHigh, aria: 'Loud color', pick: 'tintHigh' },
                  ] as const
                ).map((c) => (
                  <div
                    key={c.pick}
                    className="flex h-8 items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5"
                  >
                    <MicroLabel>{c.label}</MicroLabel>
                    <ColorPickerButton
                      value={c.value}
                      onChange={(color) => patchPulseImage({ [c.pick]: color })}
                      showAlpha
                      ariaLabel={c.aria}
                    />
                  </div>
                ))}
              </div>
            ) : null}
            <p className="text-[11px] leading-snug text-zinc-600">
              Washes the image with a color that rides the music — the quiet
              color shows at silence and slides to the loud color on the
              biggest hits.
            </p>
          </div>
        </>
      ) : null}
    </section>
  )
}
