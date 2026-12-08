'use client'

import { Pencil } from 'lucide-react'
import type { SketchFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { SliderRow, sectionShell, MicroLabel } from '@/components/studio/controls'

/** Group divider inside the card — a small uppercase header with a rule. */
function Group({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 pt-1">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
        {children}
      </span>
      <span className="h-px flex-1 bg-zinc-800/80" aria-hidden />
    </div>
  )
}

/** Percent readout for the percent dials. */
const pct = (v: number) => `${Math.round(v)}%`

/** Signed readout for the tone dials. */
const signed = (v: number) => (v > 0 ? `+${Math.round(v)}` : `${Math.round(v)}`)

/**
 * Sketch card — Vayce's "Sketch Effect" picture tool (IMG-155) as a
 * Spectra color card. The picture re-draws itself as a pencil sketch:
 * color-dodge graphite shading, contour lines, a 45° hatching grain and
 * a paper tint the drawing lands on. The site's own dials — Shading,
 * Contours, Softness, Texture, Brightness, Contrast, Paper Tint and
 * Paper Mix — are the card's dial set, with the studio Mix output dial
 * under them. Like the other filter cards, the card collapses to one
 * line while the switch is off; flipping it on opens the dial set.
 */
export function SketchSection() {
  const filter = useStudioStore((s) => s.config.sketchFilter)
  const patch = useStudioStore((s) => s.patchSketchFilter)

  const set = (key: keyof SketchFilterConfig) => (value: number) =>
    patch({ [key]: value } as Partial<SketchFilterConfig>)

  return (
    <section className={sectionShell('yellow', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Pencil className="size-3.5 text-yellow-500" aria-hidden />
          <MicroLabel className="text-yellow-300/80">Sketch</MicroLabel>
        </div>
        <Switch
          aria-label="Enable sketch"
          checked={filter.enabled}
          onCheckedChange={(enabled) => patch({ enabled })}
        />
      </div>

      {/* Like the other filter cards, the card is minimized while the
          switch is off — one line keeps it discoverable, flipping the
          switch opens the full dial set. */}
      {filter.enabled ? (
        <>
          <p className="text-[11px] leading-snug text-zinc-600">
            Vayce&apos;s Sketch Effect: the frame re-draws itself as a pencil
            sketch — graphite shading from a color-dodge of the blurred
            tones, contour lines traced from the local edges, and a 45°
            hatching grain laid in like pencil strokes (it catches in the
            shading, the highlights stay clean). Shading decides how much
            of the drawing replaces the picture, Contours the line
            prominence, Softness smudges the graphite (higher = softer
            pencil, lower = crisp ink) and Texture the hatching grain;
            Brightness and Contrast finish the tones, and Paper Tint +
            Paper Mix blend the drawing onto a colored paper. Mix sets
            how much of the finished drawing lands over the picture
            (0 = untouched). It runs directly after the Posterize print —
            the pencil draws over the finished print — and it bakes into
            every export.
          </p>

          <div className="space-y-3">
            <Group>The pencil</Group>
            <SliderRow
              label="Shading"
              value={filter.shading ?? 75}
              min={0}
              max={100}
              step={1}
              onChange={set('shading')}
              format={(v) =>
                v <= 2 ? 'Contours only' : v >= 98 ? 'Full drawing' : pct(v)
              }
            />
            <SliderRow
              label="Contours"
              value={filter.contours ?? 85}
              min={0}
              max={100}
              step={1}
              onChange={set('contours')}
              format={(v) => (v <= 2 ? 'No lines' : pct(v))}
            />
            <SliderRow
              label="Softness"
              value={filter.softness ?? 3}
              min={0}
              max={12}
              step={1}
              onChange={set('softness')}
              format={(v) => (v <= 0.5 ? 'Crisp ink' : v >= 11.5 ? 'Soft charcoal' : `Smudge ${Math.round(v)}`)}
            />
            <Group>Grain</Group>
            <SliderRow
              label="Texture"
              value={filter.texture ?? 60}
              min={0}
              max={100}
              step={1}
              onChange={set('texture')}
              format={(v) => (v <= 0.5 ? 'No grain' : pct(v))}
            />
            <Group>Tone &amp; paper</Group>
            <SliderRow
              label="Brightness"
              value={filter.brightness ?? 10}
              min={-50}
              max={50}
              step={1}
              onChange={set('brightness')}
              format={signed}
            />
            <SliderRow
              label="Contrast"
              value={filter.contrast ?? 20}
              min={-50}
              max={50}
              step={1}
              onChange={set('contrast')}
              format={signed}
            />
            <div className="flex h-5 items-center justify-between">
              <MicroLabel>Paper tint</MicroLabel>
              <ColorPickerButton
                value={filter.paperColor ?? '#f7f3e8'}
                onChange={(paperColor) => patch({ paperColor })}
                ariaLabel="Paper tint"
                className="ml-1"
              />
            </div>
            <SliderRow
              label="Paper mix"
              value={filter.paperMix ?? 30}
              min={0}
              max={100}
              step={1}
              onChange={set('paperMix')}
              format={(v) => (v <= 0.5 ? 'Digital white' : pct(v))}
            />
            <Group>Output</Group>
            <SliderRow
              label="Mix"
              value={filter.mix ?? 100}
              min={0}
              max={100}
              step={1}
              onChange={set('mix')}
              format={(v) => (v <= 0.5 ? 'Untouched' : pct(v))}
            />
          </div>
        </>
      ) : null}
    </section>
  )
}
