'use client'

import { AdaptiveEqSection } from '@/components/studio/adaptive-eq-section'
import { RetinexSection } from '@/components/studio/retinex-section'
import { NeonSplitFilterSection } from '@/components/studio/neon-split-filter-section'
import { ColorGradeSection } from '@/components/studio/color-grade-section'
import { GradientMapSection } from '@/components/studio/gradient-map-section'
import { HalationSection } from '@/components/studio/halation-section'
import { ThresholdSection } from '@/components/studio/threshold-section'
import { PosterizeSection } from '@/components/studio/posterize-section'
import { SketchSection } from '@/components/studio/sketch-section'
import { ExposureSection } from '@/components/studio/exposure-section'

/**
 * Color tab — everything that recolors the whole finished picture, in one
 * place: the Adaptive Equalizer (Vayce's CLAHE "Adaptive Equalization"
 * step — per-tile clip-limited brightness equalization, per frame), the
 * Retinex lighting recovery (Vayce's "Retinex Filter (Multiscale
 * Retinex)" tool — the lighting divided out at three blur sizes, per
 * frame), the Neon Split look (effect.app's preset with every parameter
 * dialable), the classic black & white / sepia grades, the Gradient Map
 * stage (effect.app's Gradient Map effect), the Exposure instant-film
 * stock grade (effect.app's Instant Film effect), the Halation film
 * glow (effect.app's Halation effect), the Threshold stencil cut
 * (Vayce's "Image Threshold" tool), the Posterize print (Vayce's
 * "Comic Book Effect" tool) and the Sketch pencil drawing (Vayce's
 * "Sketch Effect" tool). These are the color stage of the filter
 * chain — the equalizer recovers buried detail first, the retinex evens
 * the lighting, the color grade tones whatever is beneath it, the gradient
 * map re-reads it through a ramp, the film stock grades over it, the
 * halation glows whatever is beneath it, the threshold cuts it all to a
 * stencil, the posterize re-inks the print and the sketch draws over it,
 * so they stack in that order.
 */
export function ColorTab() {
  return (
    <div className="space-y-5">
      <p className="px-1 text-xs leading-relaxed text-zinc-500">
        Color tools for the whole finished picture — the Adaptive Equalizer
        and Retinex from Vayce&apos;s tools (per-tile brightness equalization
        and multiscale lighting recovery that both re-read every frame), the
        Neon Split look from effect.app with every parameter on a dial, the
        classic black &amp; white and sepia grades, the Gradient Map stage,
        the Exposure instant-film stock grade, the film Halation glow,
        the Threshold stencil cut, the Posterize print (Vayce&apos;s
        Comic Book tool) and the Sketch pencil drawing (Vayce&apos;s
        Sketch Effect tool). Everything here is baked into every export.
      </p>

      {/* Adaptive equalizer — Vayce's "Adaptive Equalization" step (their
          CLAHE video tool): per-tile clip-limited brightness equalization,
          re-equalized every frame, first so every look beneath grades from
          the recovered tones */}
      <AdaptiveEqSection />

      {/* Retinex — Vayce's "Retinex Filter (Multiscale Retinex)" tool:
          the lighting divided out at three blur sizes, per frame, second
          so the equalized tones even out before the looks beneath grade */}
      <RetinexSection />

      {/* Neon split — the effect.app preset: gradient map + bloom + film
          grain, all parameters dialable */}
      <NeonSplitFilterSection />

      {/* Color grade — black & white / sepia tone shaping, stacks over (or
          under) the neon look */}
      <ColorGradeSection />

      {/* Gradient map — the effect.app Gradient Map effect: every pixel's
          luminance re-reads through a gradient ramp (blend / opacity /
          shift / repeat dialable, the window cyclable continuously or on
          kicks) */}
      <GradientMapSection />

      {/* Exposure — the instant-film stock grade (effect.app's Instant
          Film effect): real Polaroid / Instax / FP-100C LUTs over the
          graded picture */}
      <ExposureSection />

      {/* Halation — the film highlight-bleed glow (effect.app's Halation
          effect), glowing the finished tones beneath it */}
      <HalationSection />

      {/* Threshold — Vayce's "Image Threshold" tool: the finished picture
          cut to two tones at one luminance cutoff, last so every graded
          look beneath it gets cut to the stencil */}
      <ThresholdSection />

      {/* Posterize — Vayce's "Comic Book Effect" tool: cel-shaded poster
          color + ink outlines + halftone dots + paper grain, directly
          after the stencil so it re-inks the print */}
      <PosterizeSection />

      {/* Sketch — Vayce's "Sketch Effect" tool: the finished print
          re-draws itself as a pencil sketch on a paper tint, last so the
          pencil draws over everything beneath it */}
      <SketchSection />
    </div>
  )
}
