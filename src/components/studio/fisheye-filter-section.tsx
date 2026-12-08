'use client'

import { Fish } from 'lucide-react'
import type { FisheyeFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { MicroLabel, BeatPunchRow, SliderRow, ToggleRow, sectionShell } from '@/components/studio/controls'

/**
 * Fish-eye card — vayce's "Fisheye Video Effect" tool (VID-045) as a
 * Filters-tab lens stage. Curvature is the bulge strength; Zoom rescales
 * the image inside the lens (above 100% crops in past the stretched rim,
 * below pulls back to show more of the curve); the circular lens confines
 * the warp to a centered circle and keeps the same background in the
 * background around it (lens size dials the circle's reach), where the
 * site paints the outside black. React to beat balloons the lens on every
 * kick, resting exactly at the dialed look between kicks.
 */
export function FisheyeFilterSection() {
  const filter = useStudioStore((s) => s.config.fisheyeFilter)
  const patchFisheyeFilter = useStudioStore((s) => s.patchFisheyeFilter)

  const set = (key: keyof FisheyeFilterConfig) => (value: number) =>
    patchFisheyeFilter({ [key]: value } as Partial<FisheyeFilterConfig>)

  return (
    <section className={sectionShell('violet', undefined, filter.enabled)}>
      <div className="flex h-7 items-center justify-between">
        <div className="flex items-center gap-2">
          <Fish className="size-3.5 text-violet-500" aria-hidden />
          <MicroLabel className="text-violet-300/80">Fish-eye</MicroLabel>
        </div>
        <Switch
          aria-label="Enable fish-eye filter"
          checked={filter.enabled}
          onCheckedChange={(enabled) => patchFisheyeFilter({ enabled })}
        />
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        Fish-eye — the picture shot through a fisheye lens: the center
        swells toward the viewer and straight lines bow outward, the 1990s
        skate-video look. Zoom rescales the image inside the lens; with the
        circular lens on, the warp lives inside a centered circle and the
        same background stays in the background around it.
      </p>

      {filter.enabled ? (
        <>
          <SliderRow
            label="Curvature"
            value={filter.curvature}
            min={0}
            max={100}
            step={1}
            onChange={set('curvature')}
            format={(v) => `${Math.round(v)}%`}
          />
          <SliderRow
            label="Zoom"
            value={filter.zoom}
            min={50}
            max={200}
            step={1}
            onChange={set('zoom')}
            format={(v) => `${Math.round(v)}%`}
          />
          <ToggleRow
            label="Circular lens"
            checked={filter.circularLens}
            onCheckedChange={(circularLens) => patchFisheyeFilter({ circularLens })}
          />
          {filter.circularLens ? (
            <SliderRow
              label="Lens size"
              value={filter.lensSize}
              min={30}
              max={100}
              step={1}
              onChange={set('lensSize')}
              format={(v) => `${Math.round(v)}%`}
            />
          ) : null}
          <BeatPunchRow
            on={filter.beatReactive}
            strength={filter.beatStrength}
            onToggle={(beatReactive) => patchFisheyeFilter({ beatReactive })}
            onStrength={(beatStrength) => patchFisheyeFilter({ beatStrength })}
            strengthLabel="Beat bulge"
          />
          <p className="text-[10px] leading-snug text-zinc-600">
            Curvature is the bulge strength. Zoom rescales the picture
            inside the lens — above 100% crops in past the stretched rim,
            below pulls back to show more of the curve. With the circular
            lens on, everything outside the centered circle keeps the
            un-warped background (the site paints it black; here the same
            background stays), and lens size dials the circle&apos;s reach.
            On a beat the bulge punches deeper, resting exactly at the
            dialed look between kicks. Skipped on transparent backgrounds
            so alpha recordings stay clean.
          </p>
        </>
      ) : null}
    </section>
  )
}
