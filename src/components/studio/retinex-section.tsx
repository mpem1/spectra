'use client'

import { SunDim } from 'lucide-react'
import type { RetinexFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { SliderRow, sectionShell, MicroLabel } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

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

/** The tool's own Colour select, as the card's two-option chip pair. */
const MODES: { id: RetinexFilterConfig['mode']; label: string; sub: string }[] = [
  { id: 'keep', label: 'Original colours', sub: 'hue & saturation survive' },
  { id: 'cast', label: 'Colour cast fix', sub: 'pulls a tint toward neutral' },
]

/** Percent readout for the percent dials. */
const pct = (v: number) => `${Math.round(v)}%`

/**
 * Retinex card — Vayce's "Retinex Filter (Multiscale Retinex)" picture
 * tool (IMG-146) as a Spectra color card. The picture reads as surfaces
 * × light: each pixel is divided by a blurred copy of its surroundings at
 * three blur sizes, so most of the light divides out and the surfaces stay
 * — dark areas come up, bright surroundings come down, buried detail gains
 * contrast. Like the other filter cards, the card collapses to one line
 * while the switch is off; flipping it on opens the dial set.
 */
export function RetinexSection() {
  const filter = useStudioStore((s) => s.config.retinexFilter)
  const patch = useStudioStore((s) => s.patchRetinexFilter)

  return (
    <section className={sectionShell('teal', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <SunDim className="size-3.5 text-teal-500" aria-hidden />
          <MicroLabel className="text-teal-300/80">Retinex</MicroLabel>
        </div>
        <Switch
          aria-label="Enable retinex"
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
            Vayce&apos;s Multiscale Retinex (their picture tool for
            underexposed, backlit, foggy and unevenly lit images): every
            pixel is compared with its surroundings at three blur sizes —
            small pulls out texture, large evens out the lighting — so most
            of the light divides out and the surfaces stay. Every frame
            measures its own lighting, so the recovery rides the music; the
            Colour pick keeps the original colours or lets each channel be
            corrected on its own to remove a cast. It runs right after the
            Adaptive Equalizer, so every look beneath grades from the
            recovered tones, and it bakes into every export.
          </p>

          <div className="space-y-3">
            <Group>Recovery</Group>
            <div className="space-y-1.5">
              <MicroLabel>Colour</MicroLabel>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Retinex colour mode">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    aria-pressed={filter.mode === m.id}
                    onClick={() => patch({ mode: m.id })}
                    className={cn(
                      'flex min-h-[44px] flex-col justify-center gap-0.5 rounded-lg border px-2.5 py-2 transition-colors',
                      filter.mode === m.id
                        ? 'border-teal-400/70 bg-teal-500/15'
                        : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700',
                    )}
                  >
                    <span
                      className={cn(
                        'text-xs font-medium',
                        filter.mode === m.id ? 'text-teal-200' : 'text-zinc-300',
                      )}
                    >
                      {m.label}
                    </span>
                    <span className="text-[9px] leading-none text-zinc-500">{m.sub}</span>
                  </button>
                ))}
              </div>
            </div>
            <SliderRow
              label="Strength"
              value={filter.strength ?? 80}
              min={0}
              max={100}
              step={1}
              onChange={(strength) => patch({ strength })}
              format={(v) => (v <= 0.5 ? 'Untouched' : pct(v))}
            />
            <SliderRow
              label="Scale"
              value={filter.scale ?? 20}
              min={2}
              max={40}
              step={1}
              onChange={(scale) => patch({ scale })}
              format={(v) =>
                v <= 10 ? `${Math.round(v)}% · texture` : v >= 25 ? `${Math.round(v)}% · lighting` : `${Math.round(v)}%`
              }
            />
            <SliderRow
              label="Contrast"
              value={filter.contrast ?? 50}
              min={0}
              max={100}
              step={1}
              onChange={(contrast) => patch({ contrast })}
              format={(v) => (v <= 5 ? 'Soft' : v >= 95 ? 'Clipping' : pct(v))}
            />
          </div>
        </>
      ) : null}
    </section>
  )
}
