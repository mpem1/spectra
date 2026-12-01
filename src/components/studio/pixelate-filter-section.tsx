'use client'

import { Gamepad2 } from 'lucide-react'
import type { PixelateFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { MicroLabel, BeatPunchRow, SliderRow, sectionShell } from '@/components/studio/controls'

/** The console era a color-depth pick reads as — shown next to the slider's
 *  bits readout so the dial IS the generation. */
function eraFor(bits: number): string {
  if (bits >= 8) return 'full color'
  if (bits >= 6) return '16-bit era'
  if (bits >= 3) return '8-bit era'
  return 'posterized'
}

/**
 * Pixelate card — the retro game-console screen. The finished picture
 * resamples onto chunky blocks (Pixel size) and every block's color snaps
 * to a reduced bit-depth palette (Color depth: 3–4 bits/ch reads 8-bit
 * console, 5–6 the 16-bit era, 8 stays full color), with an optional
 * Bayer dither faking in-between shades the old hardware's way. Mix fades
 * the print back over the untouched frame; React to beat grows the blocks
 * chunkier on every kick.
 */
export function PixelateFilterSection() {
  const filter = useStudioStore((s) => s.config.pixelateFilter)
  const patchPixelateFilter = useStudioStore((s) => s.patchPixelateFilter)

  const set = (key: keyof PixelateFilterConfig) => (value: number) =>
    patchPixelateFilter({ [key]: value } as Partial<PixelateFilterConfig>)

  return (
    <section className={sectionShell('lime', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Gamepad2 className="size-3.5 text-lime-500" aria-hidden />
          <MicroLabel className="text-lime-300/80">Pixelate</MicroLabel>
        </div>
        <Switch
          aria-label="Enable pixelate filter"
          checked={filter.enabled}
          onCheckedChange={(enabled) => patchPixelateFilter({ enabled })}
        />
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        The retro game-console screen: the picture lands on chunky blocks
        and its colors snap to a reduced palette — the 8-bit / 16-bit look.
      </p>

      {filter.enabled ? (
        <>
          <SliderRow
            label="Pixel size"
            value={filter.pixelSize}
            min={1}
            max={32}
            step={1}
            onChange={set('pixelSize')}
            format={(v) => `${Math.round(v)} px`}
          />
          <SliderRow
            label="Color depth"
            value={filter.colorDepth}
            min={1}
            max={8}
            step={1}
            onChange={set('colorDepth')}
            format={(v) => {
              const bits = Math.round(v)
              const colors = 2 ** (3 * bits)
              return `${bits} bit${bits === 1 ? '' : 's'}/ch · ${
                colors >= 16_777_216 ? eraFor(bits) : `${colors.toLocaleString('en-US')} colors — ${eraFor(bits)}`
              }`
            }}
          />
          <SliderRow
            label="Dither"
            value={filter.dither}
            min={0}
            max={1}
            step={0.05}
            onChange={set('dither')}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <SliderRow
            label="Mix"
            value={filter.strength}
            min={0}
            max={1}
            step={0.05}
            onChange={set('strength')}
            format={(v) => `${Math.round(v * 100)}%`}
          />
          <BeatPunchRow
            on={filter.beatReactive}
            strength={filter.beatStrength}
            onToggle={(beatReactive) => patchPixelateFilter({ beatReactive })}
            onStrength={(beatStrength) => patchPixelateFilter({ beatStrength })}
            strengthLabel="Beat chunk"
          />
          <p className="text-[10px] leading-snug text-zinc-600">
            Dither is the ordered checkerboard the old consoles faked
            in-between shades with; mix fades the pixel print back over the
            untouched frame. Beat chunk grows the blocks on every kick.
          </p>
        </>
      ) : null}
    </section>
  )
}
