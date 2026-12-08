'use client'

import { Frame } from 'lucide-react'
import type { PosterizeFilterConfig, PosterizeLook } from '@/lib/visualizer/types'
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

/** The tool's own Comic look select, as the card's six-option chip grid. */
const LOOKS: { id: PosterizeLook; label: string; sub: string }[] = [
  { id: 'classic-comic', label: 'Classic Comic Ink', sub: 'balanced ink & color' },
  { id: 'pop-art', label: 'Pop Art Poster', sub: 'loud color, CMYK dots' },
  { id: 'manga-ink', label: 'Manga Ink', sub: 'paper whites, heavy ink' },
  { id: 'sunday-print', label: 'Sunday Paper Print', sub: 'warm pulp press' },
  { id: 'noir-pulp', label: 'Noir Pulp Cover', sub: 'deep blacks, hard contrast' },
  { id: 'neon-hero', label: 'Neon Hero Panel', sub: 'cyan & pink hero grade' },
]

/** Percent readout for the percent dials. */
const pct = (v: number) => `${Math.round(v)}%`

/**
 * Posterize card — Vayce's "Comic Book Effect" picture tool (IMG-022) as a
 * Spectra color card, labeled Posterize (the user's naming). The picture
 * re-materializes as a printed comic page: cel-shaded poster color, ink
 * outlines, halftone dots and paper grain. The site's three controls —
 * Comic look, Effect strength, Printed texture — are the card's dials.
 * Like the other filter cards, the card collapses to one line while the
 * switch is off; flipping it on opens the dial set.
 */
export function PosterizeSection() {
  const filter = useStudioStore((s) => s.config.posterizeFilter)
  const patch = useStudioStore((s) => s.patchPosterizeFilter)

  return (
    <section className={sectionShell('orange', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Frame className="size-3.5 text-orange-500" aria-hidden />
          <MicroLabel className="text-orange-300/80">Posterize</MicroLabel>
        </div>
        <Switch
          aria-label="Enable posterize"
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
            Vayce&apos;s Comic Book tool, labeled Posterize here: the frame
            re-materializes as a printed comic page — regions flatten into
            cel-shaded poster color, ink outlines trace the edges, halftone
            dots and paper grain print over the result. Each look sets the
            colors, ink, dots and print feel automatically (the site&apos;s
            own presets); Strength decides how far the look pushes — lower
            keeps more of the photo, higher goes fully illustrated — and
            Texture controls the print: dots, grain and slight ink offset
            (at 0 the print is clean and digital). It runs directly after
            the Threshold stencil, re-inking its print, and it bakes into
            every export.
          </p>

          <div className="space-y-3">
            <Group>Look</Group>
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Posterize look">
              {LOOKS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={filter.look === m.id}
                  onClick={() => patch({ look: m.id })}
                  className={cn(
                    'flex min-h-[44px] flex-col justify-center gap-0.5 rounded-lg border px-2.5 py-2 transition-colors',
                    filter.look === m.id
                      ? 'border-orange-400/70 bg-orange-500/15'
                      : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700',
                  )}
                >
                  <span
                    className={cn(
                      'text-xs font-medium',
                      filter.look === m.id ? 'text-orange-200' : 'text-zinc-300',
                    )}
                  >
                    {m.label}
                  </span>
                  <span className="text-[9px] leading-none text-zinc-500">{m.sub}</span>
                </button>
              ))}
            </div>
            <Group>Print</Group>
            <SliderRow
              label="Strength"
              value={filter.strength ?? 86}
              min={0}
              max={100}
              step={1}
              onChange={(strength) => patch({ strength })}
              format={(v) =>
                v <= 5 ? 'Photo' : v >= 95 ? 'Illustrated' : pct(v)
              }
            />
            <SliderRow
              label="Texture"
              value={filter.texture ?? 58}
              min={0}
              max={100}
              step={1}
              onChange={(texture) => patch({ texture })}
              format={(v) =>
                v <= 2 ? 'Digital' : v >= 95 ? 'Pulp print' : pct(v)
              }
            />
          </div>
        </>
      ) : null}
    </section>
  )
}
