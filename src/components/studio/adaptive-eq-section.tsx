'use client'

import { Contrast } from 'lucide-react'
import type { AdaptiveEqFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { SliderRow, BeatPunchRow, sectionShell, MicroLabel } from '@/components/studio/controls'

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

/**
 * Adaptive Equalizer card — Vayce's "Adaptive Equalization" picture step
 * (their CLAHE video tool, the "Dive Footage Fix" workflow's second picture
 * stage) as a Spectra color card. The frame splits into tiles, each tile's
 * brightness histogram equalizes on its own with a clip-limited stretch,
 * neighboring tiles blend seamlessly, and the whole thing re-equalizes
 * every frame from that frame's own histograms — buried detail comes back
 * and the contrast pumps with the music. Like the other filter cards, the
 * card collapses to one line while the switch is off; flipping it on opens
 * the dial set.
 */
export function AdaptiveEqSection() {
  const filter = useStudioStore((s) => s.config.adaptiveEqFilter)
  const patch = useStudioStore((s) => s.patchAdaptiveEqFilter)

  const set = (key: keyof AdaptiveEqFilterConfig) => (value: number) =>
    patch({ [key]: value } as Partial<AdaptiveEqFilterConfig>)

  return (
    <section className={sectionShell('violet', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Contrast className="size-3.5 text-violet-500" aria-hidden />
          <MicroLabel className="text-violet-300/80">Adaptive Equalizer</MicroLabel>
        </div>
        <Switch
          aria-label="Enable adaptive equalizer"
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
            Vayce&apos;s Adaptive Equalization (their CLAHE video step — the
            &quot;Dive Footage Fix&quot; workflow&apos;s picture stage): the
            frame splits into tiles, each tile&apos;s brightness histogram is
            equalized on its own with a clip-limited stretch, and neighboring
            tiles blend so no seams show. Buried detail comes back — dark
            corners, hazy distances, crushed blacks — without the blown noise
            of one global equalization. Every frame equalizes from its own
            histograms, so the contrast pumps with the music; React to
            beat drives the equalization harder on every kick — the Clip
            Limit opens toward its ceiling and the stretch expands around
            the frame&apos;s own mean (bright shapes flare, dark tones
            sink) — resting back between beats. The Chroma dial decides
            how much color survives the rebuild. It
            runs first in the color stage, so every look beneath grades
            from the recovered tones, and it bakes into every export.
          </p>

          <div className="space-y-3">
            <Group>Equalization</Group>
            <SliderRow
              label="Strength"
              value={filter.strength ?? 100}
              min={0}
              max={100}
              step={1}
              onChange={set('strength')}
              format={(v) => (v <= 0.5 ? 'Untouched' : pct(v))}
            />
            <SliderRow
              label="Tile grid"
              value={filter.tiles ?? 8}
              min={1}
              max={16}
              step={1}
              onChange={set('tiles')}
              format={(v) =>
                v <= 1
                  ? 'Whole frame'
                  : `${Math.round(v)} × ${Math.round(v)} tiles`
              }
            />
            <SliderRow
              label="Clip limit"
              value={filter.clip ?? 250}
              min={100}
              max={800}
              step={10}
              onChange={set('clip')}
              format={(v) =>
                v <= 105 ? 'Gentle' : v >= 795 ? 'Dramatic' : pct(v)
              }
            />
            {/* The beat punch rides the Clip Limit — it sits directly under
                the dial it pushes past, before the unrelated Chroma row. */}
            <BeatPunchRow
              on={filter.beatReactive}
              strength={filter.beatStrength}
              onToggle={(beatReactive) => patch({ beatReactive })}
              onStrength={(beatStrength) => patch({ beatStrength })}
              strengthLabel="Clip punch"
            />
            <SliderRow
              label="Chroma"
              value={filter.chroma ?? 100}
              min={0}
              max={200}
              step={1}
              onChange={set('chroma')}
              format={(v) =>
                v <= 0.5 ? 'Grayscale' : v >= 199.5 ? 'Double' : pct(v)
              }
            />
          </div>
        </>
      ) : null}
    </section>
  )
}
