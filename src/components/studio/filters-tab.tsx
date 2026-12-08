'use client'

import { ScreenFilterSection } from '@/components/studio/screen-filter-section'
import { VhsFilterSection } from '@/components/studio/vhs-filter-section'
import { CamcorderFilterSection } from '@/components/studio/camcorder-filter-section'
import { FilmFilterSection } from '@/components/studio/film-filter-section'
import { TextureFilterSection } from '@/components/studio/texture-filter-section'
import { HalftoneFilterSection } from '@/components/studio/halftone-filter-section'
import { GlitchFilterSection } from '@/components/studio/glitch-filter-section'
import { AnaglyphFilterSection } from '@/components/studio/anaglyph-filter-section'
import { WaveWarpFilterSection } from '@/components/studio/wave-warp-filter-section'
import { KaleidoscopeFilterSection } from '@/components/studio/kaleidoscope-filter-section'
import { FisheyeFilterSection } from '@/components/studio/fisheye-filter-section'
import { PhosphorFilterSection } from '@/components/studio/phosphor-section'
import { ContourFilterSection } from '@/components/studio/contour-filter-section'
import { CubifyFilterSection } from '@/components/studio/cubify-filter-section'
import { DitherFilterSection } from '@/components/studio/dither-filter-section'
import { PixelateFilterSection } from '@/components/studio/pixelate-filter-section'
import { VignetteFilterSection } from '@/components/studio/vignette-filter-section'
import { ShakeFilterSection } from '@/components/studio/shake-filter-section'
import { StrobeFilterSection } from '@/components/studio/strobe-filter-section'
import { ThermalFilterSection } from '@/components/studio/thermal-filter-section'
import { LayersSection } from '@/components/studio/layers-section'

/**
 * Filters tab — finishing looks laid over the ENTIRE composed picture
 * (visualizer, disc, lyrics, watermark included). One card per filter,
 * each with its own enable switch and sliders; new filters slot in as
 * additional cards below. Every filter is deterministic, so previews and
 * exports bake the identical look. The color tools (Neon Split, black &
 * white / sepia grade) live in their own Color tab.
 */
export function FiltersTab() {
  return (
    <div className="space-y-5">
      <p className="px-1 text-xs leading-relaxed text-zinc-500">
        Finishing looks drawn over the whole picture — like putting the finished
        video behind a special screen or lens. Turn one on, dial it in, and it
        gets baked into every export.
      </p>

      {/* CRT — scanlines + RGB phosphor mask + color split + glow */}
      <ScreenFilterSection />

      {/* VHS tape — wobble + tracking noise + dropouts */}
      <VhsFilterSection />

      {/* Camcorder — effect.app's Backrooms preset: the analog-tape
          camcorder look (lo-fi resample, PAL chroma decode, wobble, crease,
          tracking, jumps + the preset's yellow-green grade and haze) */}
      <CamcorderFilterSection />

      {/* Film reel — scratches + dust & hair + flicker */}
      <FilmFilterSection />

      {/* Texture — the picture printed onto a physical material (grain,
          paper, canvas, concrete, glass, foil, rust, dirt): the surface's
          flaws displace the picture so the texture reads through it */}
      <TextureFilterSection />

      {/* Halftone print — 45° dots on darker tones only */}
      <HalftoneFilterSection />

      {/* Glitch — blocky corruption bursts + shifted slices + color bars */}
      <GlitchFilterSection />

      {/* 3D glasses — red/cyan anaglyph re-projection with beat pop */}
      <AnaglyphFilterSection />

      {/* Water wave — the picture ripples like a reflection on water */}
      <WaveWarpFilterSection />

      {/* Kaleidoscope — the picture mirrored through radial wedge slices */}
      <KaleidoscopeFilterSection />

      {/* Fish-eye — vayce's Fisheye Video Effect: the lens bulge (curvature
          + zoom inside the lens), circular lens keeping the same background
          around a movable circle (Position X/Y) whose picture pans inside
          (Pan X/Y), beat-reactive bulge punch */}
      <FisheyeFilterSection />

      {/* Phosphor monitor — the lo-fi sci-fi video tube: columns of glowing
          dashes on a dark tube, shade ladder recolorable */}
      <PhosphorFilterSection />

      {/* Contour threads — the picture woven into glowing horizontal lines
          that bend with its shapes and ripple with the music */}
      <ContourFilterSection />

      {/* Cubify — the picture rebuilt as big glossy 3D cubes (averaged
          colors with a beveled face under one light) */}
      <CubifyFilterSection />

      {/* Pixelate — the retro game-console screen: chunky blocks + reduced
          bit-depth palette (the 8-bit / 16-bit look) with an optional
          Bayer dither riding the grid */}
      <PixelateFilterSection />

      {/* Retro dither — chunky Bayer dot patterns (glowing blue poster,
          1-bit B&W, retro color, or custom duotone) with a bright-dot bloom */}
      <DitherFilterSection />

      {/* Vignette — the lens darkens toward the frame's edges */}
      <VignetteFilterSection />

      {/* Camera shake — handheld drift + roll wobble + beat jolt */}
      <ShakeFilterSection />

      {/* Strobe — random-interval color inversion + beat flashes + tintable negative */}
      <StrobeFilterSection />

      {/* Thermal camera — four sensor simulations (thermal / infrared /
          UV light / night vision) over a recolorable temperature ramp */}
      <ThermalFilterSection />

      {/* Layers — keep the moving layers colored above every filter.
          (The Polaroid wall lives in the Style tab: it is a background
          scene, and the style always plays in front of it.) */}
      <LayersSection />
    </div>
  )
}
