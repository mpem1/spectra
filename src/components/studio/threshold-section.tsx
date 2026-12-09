'use client'

import { Binary } from 'lucide-react'
import type { ThresholdFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import {
  SliderRow,
  BeatPunchRow,
  ToggleRow,
  sectionShell,
  MicroLabel,
} from '@/components/studio/controls'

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
 * Threshold card — Vayce's "Image Threshold" picture tool (IMG-096) as a
 * Spectra color card. The frame cuts to a hard two-tone stencil at one
 * luminance cutoff: lighter turns white, darker turns black — the fastest
 * route from a picture to a silhouette or a mask. Like the other filter
 * cards, the card collapses to one line while the switch is off; flipping
 * it on opens the dial set.
 */
export function ThresholdSection() {
  const filter = useStudioStore((s) => s.config.thresholdFilter)
  const patch = useStudioStore((s) => s.patchThresholdFilter)

  const set = (key: keyof ThresholdFilterConfig) => (value: number) =>
    patch({ [key]: value } as Partial<ThresholdFilterConfig>)

  return (
    <section className={sectionShell('amber', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Binary className="size-3.5 text-amber-500" aria-hidden />
          <MicroLabel className="text-amber-300/80">Threshold</MicroLabel>
        </div>
        <Switch
          aria-label="Enable threshold"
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
            Vayce&apos;s Image Threshold: the frame cuts to two tones at one
            luminance cutoff — everything lighter turns white, everything
            darker turns black — turning the visualizer into stark
            silhouettes and graphic shapes. The comparison uses perceptual
            luminance (the site&apos;s own coefficients), so colors of equal
            lightness stay on the same side of the cut; Softness blends a
            narrow band of gray around the cutoff so edges stay smooth, and
            Invert flips the mapping so dark areas become white. React to
            beat sweeps the cutoff toward the white side on every kick — the
            stencil boundary breathes with the music. It runs last in the
            color stage, cutting every graded look beneath it, and it bakes
            into every export.
          </p>

          <div className="space-y-3">
            <Group>The cut</Group>
            <SliderRow
              label="Cutoff"
              value={filter.level ?? 128}
              min={0}
              max={255}
              step={1}
              onChange={set('level')}
              format={(v) =>
                v <= 8
                  ? `${Math.round(v)} · near-white`
                  : v >= 247
                    ? `${Math.round(v)} · near-black`
                    : `${Math.round(v)}`
              }
            />
            {/* The beat punch rides the cutoff — it sits directly under the
                dial it sweeps past, before the unrelated Softness row. */}
            <BeatPunchRow
              on={filter.beatReactive}
              strength={filter.beatStrength}
              onToggle={(beatReactive) => patch({ beatReactive })}
              onStrength={(beatStrength) => patch({ beatStrength })}
              strengthLabel="Cut punch"
            />
            <SliderRow
              label="Softness"
              value={filter.softness ?? 0}
              min={0}
              max={64}
              step={1}
              onChange={set('softness')}
              format={(v) => (v <= 0.5 ? 'Hard edges' : `±${Math.round(v)} band`)}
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
            {/* The beat-the-mix punch rides the Output Mix — it sits directly
                under the dial it sweeps, its own channel beside the cutoff's
                (either can run without the other). */}
            <BeatPunchRow
              on={filter.beatMix ?? false}
              strength={filter.beatMixStrength ?? 0.5}
              onToggle={(beatMix) => patch({ beatMix })}
              onStrength={(beatMixStrength) => patch({ beatMixStrength })}
              strengthLabel="Mix punch"
              title="Mix reacts to beat"
            />
            <ToggleRow
              label="Invert"
              checked={filter.invert}
              onCheckedChange={(invert) => patch({ invert })}
            />
          </div>
        </>
      ) : null}
    </section>
  )
}
