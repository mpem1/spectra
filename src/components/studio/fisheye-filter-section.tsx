'use client'

import { Fish } from 'lucide-react'
import type { FisheyeFilterConfig } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { Switch } from '@/components/ui/switch'
import { MicroLabel, BeatPunchRow, SliderRow, ToggleRow, sectionShell } from '@/components/studio/controls'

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
/** Signed percent readout for the pan dials. */
const pctSigned = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v)}%`

/**
 * Fish-eye card — vayce's "Fisheye Video Effect" tool (VID-045) as a
 * Filters-tab lens stage. Curvature is the bulge strength; Zoom rescales
 * the image inside the lens (above 100% crops in past the stretched rim,
 * below pulls back to show more of the curve); the circular lens confines
 * the warp to a circle and keeps the same background in the background
 * around it — the circle itself parks anywhere on the frame (Position X/Y)
 * and the picture inside it pans horizontally and vertically (Pan X/Y),
 * where the site paints the outside black. React to beat balloons the lens
 * on every kick, resting exactly at the dialed look between kicks.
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
        circular lens on, the warp lives inside a circle you can park
        anywhere on the frame (Position X/Y) and the same background stays
        in the background around it.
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
            format={pct}
          />
          <SliderRow
            label="Zoom"
            value={filter.zoom}
            min={50}
            max={200}
            step={1}
            onChange={set('zoom')}
            format={pct}
          />
          <ToggleRow
            label="Circular lens"
            checked={filter.circularLens}
            onCheckedChange={(circularLens) => patchFisheyeFilter({ circularLens })}
          />
          {filter.circularLens ? (
            <div className="space-y-3">
              <Group>The circle</Group>
              <SliderRow
                label="Lens size"
                value={filter.lensSize}
                min={30}
                max={100}
                step={1}
                onChange={set('lensSize')}
                format={pct}
              />
              <SliderRow
                label="Position X"
                value={filter.lensX}
                min={0}
                max={100}
                step={1}
                onChange={set('lensX')}
                format={pct}
              />
              <SliderRow
                label="Position Y"
                value={filter.lensY}
                min={0}
                max={100}
                step={1}
                onChange={set('lensY')}
                format={pct}
              />
              <Group>Inside the lens</Group>
              <SliderRow
                label="Pan X"
                value={filter.panX}
                min={-100}
                max={100}
                step={1}
                onChange={set('panX')}
                format={pctSigned}
              />
              <SliderRow
                label="Pan Y"
                value={filter.panY}
                min={-100}
                max={100}
                step={1}
                onChange={set('panY')}
                format={pctSigned}
              />
            </div>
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
            lens on, everything outside the circle keeps the un-warped
            background (the site paints it black; here the same background
            stays): lens size dials the circle&apos;s reach, Position X/Y
            move the circle anywhere on the frame, and Pan X/Y slide the
            picture inside it horizontally and vertically — the circle
            never moves, only what it shows. On a beat the bulge punches
            deeper, resting exactly at the dialed look between kicks.
            Skipped on transparent backgrounds so alpha recordings stay
            clean.
          </p>
        </>
      ) : null}
    </section>
  )
}
