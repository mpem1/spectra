'use client'

import { Thermometer } from 'lucide-react'
import type { ThermalFilterConfig, ThermalModeId } from '@/lib/visualizer/types'
import {
  THERMAL_COLOR_LABELS,
  THERMAL_MODES,
  isThermalFactoryPalette,
  thermalRampCss,
} from '@/lib/visualizer/thermal-filter'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { MicroLabel, BeatPunchRow, SliderRow, sectionShell } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

/** The mode caption under each picker group — what the simulation does in
 *  one line, and what the three colors mean on it. */
const MODE_HINTS: Record<ThermalModeId, string> = {
  thermal: 'The heat map reads emitted heat — people and lamps flare hot, open sky sinks cold, and the low-res core melts fine texture.',
  infrared: 'The near-IR film — foliage flashes white, blue sky drops to black, skin glows smooth (chlorophyll reflects infrared like snow).',
  uv: 'The blacklight reads fluorescence — whites and bright neon pop on the violet wash; dark fabrics stay dark.',
  nightvision: 'The intensifier tube — gain lifts the dark into green phosphor, with speckle grain, blooming highlights and edge falloff.',
}

/**
 * Thermal camera card — four sensor simulations over the whole picture:
 * the ironbow heat map, the near-IR film, the UV blacklight and the
 * night-vision tube. Each one builds a temperature field from its own
 * physics (emitted heat / reflected infrared / fluorescence / tube gain)
 * on the sensor's low-res grid, diffuses it like heat does, and maps it
 * through a recolorable three-color ramp (with a live preview strip).
 * Sensor dials the melt, Contrast snaps the tones, Glow blooms the hot
 * end, React to beat surges the temperature on the song's low end.
 * Deterministic, so every export bakes the identical look; skipped on
 * transparent backgrounds.
 */
export function ThermalFilterSection() {
  const filter = useStudioStore((s) => s.config.thermalFilter)
  const patchThermalFilter = useStudioStore((s) => s.patchThermalFilter)

  const set = (key: keyof ThermalFilterConfig) => (value: number) =>
    patchThermalFilter({ [key]: value } as Partial<ThermalFilterConfig>)

  // Mode switch: while the palette is still any mode's factory set (the
  // user hasn't customized the colors yet) the picks follow the mode into
  // its own factory palette — switch to Night vision, get the green tube.
  // Customized palettes stay put (the user chose them).
  const pickMode = (mode: ThermalModeId) => {
    if (isThermalFactoryPalette(filter.colorLow, filter.colorMid, filter.colorHigh)) {
      const next = THERMAL_MODES.find((m) => m.id === mode)?.palette
      if (next) {
        patchThermalFilter({ mode, colorLow: next.low, colorMid: next.mid, colorHigh: next.high })
        return
      }
    }
    patchThermalFilter({ mode })
  }

  const labels = THERMAL_COLOR_LABELS[filter.mode]
  const pickers: { key: 'colorLow' | 'colorMid' | 'colorHigh'; label: string; value: string; aria: string }[] = [
    { key: 'colorLow', label: labels[0], value: filter.colorLow, aria: 'Low palette color' },
    { key: 'colorMid', label: labels[1], value: filter.colorMid, aria: 'Mid palette color' },
    { key: 'colorHigh', label: labels[2], value: filter.colorHigh, aria: 'High palette color' },
  ]

  return (
    <section className={sectionShell('orange', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Thermometer className="size-3.5 text-orange-500" aria-hidden />
          <MicroLabel className="text-orange-300/80">Thermal camera</MicroLabel>
        </div>
        <Switch
          aria-label="Enable thermal filter"
          checked={filter.enabled}
          onCheckedChange={(enabled) => patchThermalFilter({ enabled })}
        />
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        Sensor sims — the whole picture re-read as a temperature field from
        each sensor's physics, not its colors: the ironbow heat map, the
        near-IR film, the UV blacklight, the night-vision tube. Every look
        bakes into every export.
      </p>

      {filter.enabled ? (
        <>
          <div className="space-y-1.5">
            <MicroLabel>Sensor</MicroLabel>
            <div className="grid grid-cols-2 gap-1">
              {THERMAL_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={filter.mode === m.id}
                  onClick={() => pickMode(m.id)}
                  className={cn(
                    'flex h-11 flex-col items-center justify-center rounded-lg border px-1 transition-colors',
                    filter.mode === m.id
                      ? 'border-orange-400/80 bg-orange-500/15 text-orange-200'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100',
                  )}
                >
                  <span className="text-xs font-medium leading-none">{m.label}</span>
                  <span className="mt-1 text-[10px] leading-none opacity-60">{m.sub}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="grid grid-cols-3 gap-2">
              {pickers.map((p) => (
                <div key={p.key} className="space-y-1">
                  <div className="flex h-5 items-center justify-between gap-1">
                    <MicroLabel className="truncate">{p.label}</MicroLabel>
                    <ColorPickerButton
                      value={p.value}
                      onChange={(color) => patchThermalFilter({ [p.key]: color } as Partial<ThermalFilterConfig>)}
                      ariaLabel={`${p.label} color`}
                    />
                  </div>
                </div>
              ))}
            </div>
            <div
              className="h-2.5 w-full rounded-full border border-zinc-800"
              style={{ background: thermalRampCss(filter) }}
              role="img"
              aria-label={`Palette ramp from ${filter.colorLow} through ${filter.colorMid} to ${filter.colorHigh}`}
            />
            <p className="text-[10px] leading-snug text-zinc-600">{MODE_HINTS[filter.mode]}</p>
          </div>

          <SliderRow
            label="Strength"
            value={filter.strength}
            min={0}
            max={1}
            step={0.05}
            onChange={set('strength')}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <div className="space-y-1">
            <SliderRow
              label="Sensor"
              value={filter.sensor}
              min={0}
              max={1}
              step={0.05}
              onChange={set('sensor')}
              format={(v) => `${Math.round(v * 100)}%`}
            />
            <p className="text-[10px] leading-snug text-zinc-600">
              The core's resolution — low melts fine detail and spreads the
              heat like a cheap sensor; high keeps photo-sharp detail.
            </p>
          </div>
          <SliderRow
            label="Contrast"
            value={filter.contrast}
            min={0}
            max={1}
            step={0.05}
            onChange={set('contrast')}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Glow"
            value={filter.glow}
            min={0}
            max={1}
            step={0.05}
            onChange={set('glow')}
            format={(v) => (v <= 0.005 ? 'Off' : `${Math.round(v * 100)}%`)}
          />
          <BeatPunchRow
            on={filter.beatReactive}
            strength={filter.beatStrength}
            onToggle={(beatReactive) => patchThermalFilter({ beatReactive })}
            onStrength={(beatStrength) => patchThermalFilter({ beatStrength })}
            strengthLabel="Beat surge"
          />
          <p className="text-[10px] leading-snug text-zinc-600">
            The reading never trusts the picture's colors — skin and lamps
            read hot, sky reads cold, whatever they look like. The ramp
            runs dark → mid → hot (capped toward white); React to beat
            surges the whole frame toward the hot end on every kick.
            Skipped on transparent backgrounds so alpha recordings stay
            clean.
          </p>
        </>
      ) : null}
    </section>
  )
}
