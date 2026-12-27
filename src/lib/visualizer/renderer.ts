/**
 * Pulse Studio — the central pure render function.
 *
 * renderFrame(rc, frame, config) is DETERMINISTIC: no Math.random, no
 * Date.now, no state kept between calls. Same (rc, frame, config) → same
 * pixels, which is what makes the offline MP4 export frame-exact.
 *
 * All pixel metrics are designed against a 1280×720 canvas and multiplied by
 * S = height / 720 so 1080p / square / portrait exports look identical.
 */
import type {
  AudioFrame,
  BackgroundConfig,
  ColorStop,
  RenderContext,
  StudioConfig,
  VisualizerConfig,
} from './types'
import { buildGradient, buildRadialGradient, gradientLine, parseColor, sampleGradient, withAlpha } from './gradients'
import { getBackgroundImage } from './image-cache'
import { getBackgroundMedia, getGifAnimation, gifFrameAt, isGifSrc } from './animated-bg'
import { currentSeratoEnvelope } from './serato'
import { drawImageViz } from './image-viz'
import { drawLyrics } from './lyrics'
import { drawTitle } from './title'
import { drawDisc } from './disc'
import { drawWatermark } from './watermark'
import { drawPulseImage } from './pulse-image'
import { drawScreenFilter } from './screen-filter'
import { drawVhsFilter } from './vhs-filter'
import { drawCamcorderFilter } from './camcorder-filter'
import { drawFilmFilter } from './film-filter'
import { drawHalftoneFilter, flipGate, flipGateKick } from './halftone-filter'
import { drawGlitchFilter } from './glitch-filter'
import { drawAnaglyphFilter } from './anaglyph-filter'
import { drawNeonSplitFilter } from './neon-split'
import { drawColorGradeFilter } from './color-grade'
import { drawAdaptiveEqFilter } from './adaptive-eq-filter'
import { drawRetinexFilter } from './retinex-filter'
import { drawThresholdFilter } from './threshold-filter'
import { drawPosterizeFilter } from './posterize-filter'
import { drawSketchFilter } from './sketch-filter'
import { drawGradientMapFilter } from './gradient-map-filter'
import { drawHalationFilter } from './halation-filter'
import { drawExposureFilter } from './exposure-filter'
import { drawThermalFilter } from './thermal-filter'
import { drawTextureFilter } from './texture-filter'
import { drawDitherFilter } from './dither-filter'
import { applyLookTimeline } from './look-timeline'
import { drawPolaroidFilter } from './polaroid-filter'
import { drawPhosphorFilter } from './phosphor-filter'
import { drawContourFilter } from './contour-filter'
import { drawCubifyFilter } from './cubify-filter'
import { drawPixelateFilter } from './pixelate-filter'
import { drawKaleidoscopeFilter } from './kaleidoscope-filter'
import { drawFisheyeFilter } from './fisheye-filter'
import { drawWaveWarpFilter } from './wave-warp-filter'
import { drawVignetteFilter } from './vignette-filter'
import { drawShakeFilter } from './shake-filter'
import { drawStrobeFilter } from './strobe-filter'
import { drawDotSphereStyle } from './dot-sphere-style'
import { getWork, resetWork } from './filter-utils'
import {
  applyPerspectiveWarp,
  makePerspectiveMap,
  makeSharedElementWarp,
  warpPerspRect,
  type ElementWarpStage,
} from './perspective-warp'
import {
  applyVizColorKey,
  applyVizColorKeyRestore,
  parseHexRGB,
} from './viz-color-key'

/* --------------------------------- Utilities -------------------------------- */

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

function clamp01(v: number): number {
  return clamp(v, 0, 1)
}

/** Deterministic seeded PRNG (mulberry32) — replaces Math.random everywhere. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function roundRectFallback(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.arcTo(x + w, y, x + w, y + r, r)
  ctx.lineTo(x + w, y + h - r)
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r)
  ctx.lineTo(x + r, y + h)
  ctx.arcTo(x, y + h, x, y + h - r, r)
  ctx.lineTo(x, y + r)
  ctx.arcTo(x, y, x + r, y, r)
  ctx.closePath()
}

/** Fill a rounded rect using ctx.roundRect when available, else a manual path. */
function fillRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius)
  } else {
    roundRectFallback(ctx, x, y, w, h, radius)
  }
  ctx.fill()
}

/* ----------------------------- padded tilt stage -----------------------------
 * The tilt's padded stage for the circular dressing styles — the tube's
 * echo arcs and the portal's groove circles / combs / dots draw well past
 * the canvas borders, but the plain tilt stage is the CANVAS RECT exactly,
 * so every border-crossing stroke clipped mid-content at the stage edge —
 * and the tilt then showed those cuts INSIDE the frame (the far region's
 * compression pulls the clipped border toward the vanishing end), reading
 * as the style being "limited to a box". makeSharedElementWarp gives them
 * the same treatment the vinyl / cover / pulse-image element cards got
 * (the "can NO LONGER be cut off in a box at any size or park" fix): the
 * stage holds the style's FULL draw extent plus its projected bbox, the
 * map wraps the canvas-anchored projection exactly — the canvas-rect
 * pixels rasterize identically, only content the plain stage clipped is
 * added — and the workspace border crops the FINAL blit only, so the
 * dressing runs off the frame honestly with no mid-air chop anywhere.
 *
 * Returns null for the styles that fill the canvas rect (the strip styles'
 * content meets the border exactly where the warp crops the blit — no
 * visible cut to heal, and their full-bleed stage stays canvas-sized),
 * 'hidden' when neither the content nor its warp reaches the canvas (the
 * same cull a flat draw gets from the canvas clip), and the padded stage
 * otherwise. The stage cap tripping ('off') falls back to the plain
 * stage — kinder to clip at the border than to fail the draw. */
function tiltPaddedStage(
  cfg: VisualizerConfig,
  W: number,
  H: number,
  tilt: number,
  direction: number,
): ElementWarpStage | 'hidden' | null {
  if (cfg.style !== 'tube' && cfg.style !== 'portal') return null
  const minWH = Math.min(W, H)
  // the ring's rest radius with the bass/level breath headroom, then the
  // outermost dressing multiplier (tube echoes reach 1.84× + stroke;
  // portal echoes 2.2× + groove stroke) — every dial the styles read,
  // read through the same clamps the draws use
  const sizeK = clamp(cfg.style === 'tube' ? cfg.tubeSize ?? 1 : cfg.portalSize ?? 1, 0.55, 1.35)
  const ringR = minWH * (cfg.style === 'tube' ? 0.335 : 0.38) * sizeK * 1.08
  const reach = ringR * (cfg.style === 'tube' ? 1.9 : 2.3) + 32
  const res = makeSharedElementWarp(W, H, tilt, direction, {
    x: W / 2 - reach,
    y: H / 2 - reach,
    w: reach * 2,
    h: reach * 2,
  })
  if (res.kind === 'warp') return res.stage
  if (res.kind === 'hidden') return 'hidden'
  return null
}

/* --------------------------------- renderFrame ------------------------------- */

export function renderFrame(rc: RenderContext, rawFrame: AudioFrame, rawConfig: StudioConfig): void {
  // Look timeline — cue-owned sections override the panels' look from the
  // cue's start time on. A pure function of song time (frame.time), so the
  // live preview and every offline export switch looks frame-exactly; the
  // no-timeline path hands back the same object untouched.
  const frame = rawFrame
  const config = applyLookTimeline(rawConfig, frame.time)
  const S = rc.height / 720
  rc.ctx.save()
  // Per-frame anchor state: the Image-visualizer artwork re-records its
  // footprint below (drawImageViz); resetting here keeps a stale rect from a
  // previous frame/style from feeding the filter chain.
  rc.imageVizRect = null
  // Full-frame filter chain gate: transparent backgrounds skip them all so
  // alpha recordings stay clean.
  const transparent = config.background?.mode === 'transparent'
  // "Invert over media" — the Style tab's stencil look: over an uploaded
  // image or video backdrop the visualizer layer flips into a difference
  // stencil that INVERTS the picture it covers. Only meaningful when real
  // media sits beneath (solid / gradient / transparent backdrops have
  // nothing to invert), and it pins the visualizer to the frame: a
  // difference composite against the transparent "layers stay colored"
  // overlay would be a silent no-op, so while the look is on the bars draw
  // straight onto the backdrop (riding through the filter chain like the
  // classic path) while every other lifted layer keeps the overlay.
  const invertOverlap =
    !transparent &&
    (config.background?.mode === 'image' || config.background?.mode === 'video') &&
    (config.visualizer as VisualizerConfig | undefined)?.invertOverlap === true
  // "Layers stay colored" — the moving layers (visualizer, pulse image,
  // vinyl disc) AND the text overlays render into their own transparent
  // overlay canvas instead of the main frame, and the overlay is drawn back
  // after the ENTIRE full-frame filter chain. Every filter then only ever
  // textures the background picture — the layers keep their full color on
  // top of screen, VHS, film, halftone print, glitch and 3D glasses alike —
  // and the layer order (text above everything) is preserved because the
  // text rides the same overlay.
  const stayColored = !transparent && !!config.layers?.stayColored
  // "Text stays legible" — the lighter sibling: ONLY the text overlays
  // (lyrics, titles, watermark) skip the filter chain while the moving
  // layers keep riding through it and take the full look. Inert while
  // stayColored is on (that already lifts the text above everything) and on
  // transparent backgrounds (those skip the filters anyway).
  const textClear = !transparent && !stayColored && !!config.layers?.textClear
  // "Background stays untouched" — the INVERSE sibling: the background
  // picture skips every filter while the moving layers ride through and take
  // the full look. The layers (and the text, when textClear isn't lifting it
  // separately) render into their own transparent lift that is composited
  // onto the frame BEFORE the chain — so every filter still textures the
  // full picture, layers included — and after the chain the pre-filter
  // background snapshot is painted back through the lift's exact coverage:
  // every pixel the layers never covered returns pristine, while the
  // filtered layers keep showing through the mask's holes. Inert while
  // stayColored is on (that already decides who the filters touch) and
  // while the invert-over-media stencil is on (a difference composite
  // against the transparent lift would be a silent no-op, so the stencil
  // keeps the classic path). No-op on transparent backgrounds (those skip
  // the filters anyway).
  const bgUntouched =
    !transparent && !stayColored && !invertOverlap && !!config.layers?.bgUntouched
  // Polaroid wall = a background scene: while the wall covers the page (the
  // filter on, Mix above zero, not a transparent background), the Style tab
  // stays in front of it — the moving layers and the text overlays are
  // re-drawn above the finished wall after the chain, so the user's style
  // keeps playing over the backdrop instead of being swallowed by it. The
  // wall's photo windows still hold their prints of the picture (drawn
  // before the chain, layers included); the stayColored/textClear toggles
  // keep their own meanings untouched.
  const polaroidWall =
    !transparent &&
    !!config.polaroidFilter?.enabled &&
    clamp01(config.polaroidFilter.strength ?? 1) > 0.001
  let ovCanvas: HTMLCanvasElement | null = null
  let layersRc: RenderContext = rc
  if (stayColored || textClear) {
    ovCanvas = getWork('layers:stayColored', rc.width, rc.height)
    const ovCtx = resetWork(ovCanvas.getContext('2d')!)
    ovCtx.clearRect(0, 0, rc.width, rc.height)
    layersRc = { ...rc, ctx: ovCtx }
  }
  // The bgUntouched lift: a transparent work canvas the moving layers (and
  // the text overlays, when only the background is protected) render into.
  // Its alpha doubles as the coverage mask after the chain, and the
  // pre-filter background gets its own snapshot work.
  let bgLiftCanvas: HTMLCanvasElement | null = null
  let bgLiftRc: RenderContext = rc
  let bgSafeCanvas: HTMLCanvasElement | null = null
  if (bgUntouched) {
    bgLiftCanvas = getWork('layers:bgUntouchedLift', rc.width, rc.height)
    const liftCtx = resetWork(bgLiftCanvas.getContext('2d')!)
    liftCtx.clearRect(0, 0, rc.width, rc.height)
    bgLiftRc = { ...rc, ctx: liftCtx }
    bgSafeCanvas = getWork('layers:bgUntouchedBg', rc.width, rc.height)
  }
  // Where the moving layers draw: into the overlay while stayColored lifts
  // everything, into the bgUntouched lift while the background is protected
  // (the chain still textures them through the pre-chain composite), onto
  // the frame when only the text is protected (the filters then texture
  // them along with the background) — and onto the frame too when neither
  // bypass is on (the classic path). The text overlays follow the same
  // routing minus stayColored's lift: the overlay whenever stayColored or
  // textClear is on, the bgUntouched lift when only the background is
  // protected (the words then ride the mask with the layers, so the filters
  // texture them too), the frame itself on the classic path.
  const movingRc = stayColored ? layersRc : bgUntouched ? bgLiftRc : rc
  const textRc = stayColored || textClear ? layersRc : bgUntouched ? bgLiftRc : rc
  // The layer passes, as one reusable block: the lift below re-renders the
  // exact same draws above the polaroid wall (same order, same targets), so
  // the wall acts as a background scene with the style playing in front.
  const drawMovingLayers = (target: RenderContext): void => {
    // Layer order vs. the album art layer: 'back' tucks the bars behind the
    // vinyl & cover, 'front' (the default, and what very old saves merge to)
    // keeps them on top. Lyrics/title always stay above everything.
    const vizBehind = (config.visualizer as VisualizerConfig | undefined)?.layer === 'back'
    // The invert-overlap stencil must composite against the backdrop (or the
    // vinyl riding under front-layer bars), never against a transparent
    // overlay — so while the look is on the visualizer's target pins to the
    // frame. Every other layer keeps its own target, untouched.
    const vizTarget = invertOverlap ? rc : target
    // The visualizer draw, keyed when "Show only on color" is on: the layer
    // is clipped to the backdrop's key color before it lands on its target
    // — the frame (classic path), the stayColored overlay and the
    // bgUntouched lift all take the same background-defined mask.
    const drawVizLayer = (): void => {
      if (!vizKeyColor || !vizKeyBgCanvas) {
        drawVisualizer(vizTarget, frame, config.visualizer, S, transparent, invertOverlap)
        return
      }
      drawKeyedVisualizer(
        vizTarget,
        frame,
        config.visualizer,
        S,
        transparent,
        invertOverlap,
        vizKeyBgCanvas,
        vizKeyColor,
      )
    }
    // Pulse image behind everything except the background (pre-disc saves
    // merge layer='front', so this only runs when the user asks for it).
    if (config.pulseImage?.enabled && config.pulseImage.layer === 'back') {
      drawPulseImage(target, frame, config.pulseImage, config.visualizer.gradient, S)
    }
    if (vizBehind) drawVizLayer()
    // Album art layer (square cover + spinning vinyl/CD) — above the
    // visualizer, below the text overlays. Optional chaining keeps very old
    // saves (pre-disc) renderable even before the store merge runs.
    if (config.disc?.enabled) {
      // The visualizer config rides along for the 'visualizer' perspective
      // link — the vinyl & cover then ride the exact stage tilt.
      drawDisc(target, frame, config.disc, config.visualizer)
    }
    if (!vizBehind) drawVizLayer()
    // Pulse image in front of the bars & vinyl (the default placement).
    if (config.pulseImage?.enabled && config.pulseImage.layer !== 'back') {
      drawPulseImage(target, frame, config.pulseImage, config.visualizer.gradient, S)
    }
  }
  const drawTextOverlays = (target: RenderContext): void => {
    if (config.lyrics.enabled && config.lyrics.lines.length > 0) {
      drawLyrics(target, frame, config.lyrics, config.visualizer.gradient)
    }
    // Optional chaining: configs from very old saves (pre-title) merge over
    // defaults in setConfig, but stay defensive here anyway.
    if (config.title?.enabled && config.title.text.trim().length > 0) {
      drawTitle(target, frame, config.title, config.visualizer.gradient)
    }
    // Corner watermark — the very top layer, above lyrics/title, so posted
    // videos always carry the credit. Optional chaining: pre-watermark saves.
    if (config.watermark?.enabled) {
      drawWatermark(target, config.watermark, S)
    }
  }
  drawBackground(rc, frame, config.background, S)
  // "Background stays untouched": snapshot the pristine background before
  // anything lands on it — this exact picture is painted back through the
  // lift's coverage after the chain.
  if (bgSafeCanvas) {
    const safeCtx = resetWork(bgSafeCanvas.getContext('2d')!)
    safeCtx.clearRect(0, 0, rc.width, rc.height)
    safeCtx.drawImage(rc.ctx.canvas, 0, 0)
  }
  // "Show only on color" — the Layout section's key: the visualizer layer
  // is clipped to the backdrop pixels matching the picked color. The
  // pristine background snapshots NOW (right after the backdrop paints,
  // before any layer or filter) — the mask reads this exact picture, so
  // animated filters (grain, VHS noise, strobe) never flicker it and the
  // preview and exports stay frame-exact. Inert on the transparent
  // backdrop (alpha carries no color to key against); an unparsable key
  // hex paints the layer unkeyed rather than erasing the whole style.
  const vizKeyCfg = config.visualizer as VisualizerConfig | undefined
  const vizKeyColor =
    vizKeyCfg?.keyColorEnabled === true && !transparent
      ? parseHexRGB(vizKeyCfg.keyColor ?? '')
      : null
  let vizKeyBgCanvas: HTMLCanvasElement | null = null
  if (vizKeyColor) {
    vizKeyBgCanvas = getWork('viz:keyBg', rc.width, rc.height)
    const keyBgCtx = resetWork(vizKeyBgCanvas.getContext('2d')!)
    keyBgCtx.clearRect(0, 0, rc.width, rc.height)
    keyBgCtx.drawImage(rc.ctx.canvas, 0, 0)
  }
  drawMovingLayers(movingRc)
  drawTextOverlays(textRc)
  // The bgUntouched lift lands on the frame NOW — the chain must texture the
  // full picture (background + layers + text) exactly like the classic path,
  // and the lift's alpha stays behind on its canvas as the coverage mask.
  if (bgLiftCanvas) {
    rc.ctx.drawImage(bgLiftCanvas, 0, 0)
  }
  // "Filter alpha" — a single transparency dial on top of the ENTIRE filter
  // chain. Below 100% the pre-filter frame (background + moving layers +
  // text — exactly what the filters are about to texture) is snapshotted
  // here, and after the chain it is drawn back over the filtered result at
  // (1 − alpha): out = filtered·alpha + unfiltered·(1 − alpha). 100% keeps
  // the classic path byte-identical (no snapshot, no extra draw); 0% hides
  // every filter without touching their switches. Skipped on transparent
  // backgrounds (the filters don't run there anyway).
  const filterAlpha = transparent ? 1 : clamp01(config.layers?.filterAlpha ?? 1)
  let alphaSnapshot: HTMLCanvasElement | null = null
  if (filterAlpha < 1) {
    alphaSnapshot = getWork('layers:filterAlpha', rc.width, rc.height)
    const snapCtx = resetWork(alphaSnapshot.getContext('2d')!)
    snapCtx.clearRect(0, 0, rc.width, rc.height)
    snapCtx.drawImage(rc.ctx.canvas, 0, 0)
  }
  // Full-frame filter chain — the outermost passes, ON TOP of everything
  // above (the watermark included). Fixed order, each filter processes the
  // previous one's output: VHS distorts the picture → CRT displays it →
  // film damage scratches the display → halftone prints the result → glitch
  // corrupts the digital copy of it all → 3D glasses re-project the whole
  // mess for the paper-glasses viewer.
  // Optional chaining keeps very old saves renderable before the merge.
  drawScreenFilter(rc, config.screenFilter, frame, transparent)
  drawVhsFilter(rc, config.vhsFilter, frame, transparent)
  // Camcorder — effect.app's Backrooms preset as the tape sibling: the same
  // slot in the chain (right after VHS, before film damage grades the look).
  drawCamcorderFilter(rc, config.camcorderFilter, frame, transparent)
  drawFilmFilter(rc, config.filmFilter, frame, transparent)
  drawHalftoneFilter(rc, config.halftoneFilter, frame, transparent)
  drawGlitchFilter(rc, config.glitchFilter, frame, transparent)
  drawAnaglyphFilter(rc, config.anaglyphFilter, frame, transparent)
  // Water wave — the picture ripples like a reflection on water (thin-strip
  // sine displacement, drifts with the style clock). A re-projection stage:
  // it runs before the color grades so everything after it tones the
  // rippled picture.
  drawWaveWarpFilter(rc, config.waveWarpFilter, frame, transparent)
  // Kaleidoscope — the picture mirrored through a radial array of wedge
  // slices around a center point, spinning slowly. Also re-projection:
  // before the color stages, which grade the mirrored print.
  drawKaleidoscopeFilter(rc, config.kaleidoscopeFilter, frame, transparent)
  // Fish-eye — vayce's "Fisheye Video Effect" tool (VID-045): the picture
  // shot through a fisheye lens, the center swelling toward the viewer and
  // straight lines bowing outward. A re-projection stage like the wave
  // warp and kaleidoscope: before the color stages, which grade the bent
  // picture. With the circular lens on, the warp lives inside a centered
  // circle and the same background stays in the background around it.
  drawFisheyeFilter(rc, config.fisheyeFilter, frame, transparent)
  // Adaptive equalizer — Vayce's "Adaptive Equalization" step (their CLAHE
  // video tool): the frame splits into tiles, each tile's brightness
  // histogram equalizes clip-limited and per frame, so buried detail comes
  // back and the contrast pumps with the music. First in the color stage —
  // the buried-detail recovery every look beneath (neon split, grade,
  // gradient map, film stock, halation) grades from.
  drawAdaptiveEqFilter(rc, config.adaptiveEqFilter, frame, transparent)
  // Retinex — Vayce's "Retinex Filter (Multiscale Retinex)" picture tool:
  // the lighting divided out of the frame at three blur sizes (surfaces vs
  // light — dark areas come up, bright surroundings come down), kept in the
  // original colours or pulled toward neutral, per frame. Second in the
  // color stage, right after the adaptive equalizer — both are Vayce's
  // recovery steps, and every look beneath (neon split, grade, gradient
  // map, film stock, halation) grades from the recovered tones.
  drawRetinexFilter(rc, config.retinexFilter, transparent)
  // Neon split — recolors the whole finished picture through the neon ramp
  // (gradient map + film grain + bloom). Before the color grade, which tones
  // whatever sits beneath it, so the two stack.
  drawNeonSplitFilter(rc, config.neonSplitFilter, frame, transparent)
  // Color grade — the black & white / sepia tone stage. Directly after Neon
  // Split (it grades the neon look when both are on), before the halation /
  // phosphor / contour / dither stages, which stay the outermost layers.
  drawColorGradeFilter(rc, config.colorGradeFilter, frame, transparent)
  // Gradient map — effect.app's Gradient Map as its own stage: every pixel's
  // luminance re-reads through a gradient ramp (blend / opacity / shift /
  // repeat dialable, the window cyclable continuously or on kicks). After
  // the color grade (a B&W/sepia grade feeds the ramp) and before the film
  // stock / halation stages grade and glow the mapped tones.
  drawGradientMapFilter(rc, config.gradientMapFilter, frame, transparent)
  // Exposure — the instant-film stock grade (effect.app's Instant Film
  // effect): the finished picture graded through a real Polaroid/Instax/
  // FP-100C LUT with the Oklab Color/Light mix. After the color stage so
  // a B&W/sepia grade feeds the film stock, before the halation glow so
  // highlights bloom over the graded tones.
  drawExposureFilter(rc, config.exposureFilter, frame, transparent)
  // Thermal camera — four sensor simulations built from each sensor's own
  // physics (the ironbow heat map reads emitted heat — skin/lamps hot, sky
  // cold; the near-IR film reads reflected infrared — foliage glows, sky
  // black; the blacklight reads fluorescence; the night-vision tube
  // amplifies into green phosphor with speckle and edge falloff) — a
  // temperature field on the sensor's low-res grid, diffused like heat,
  // mapped through a recolorable ramp, with a hot-end bloom. A color/grade
  // stage after the film stock: the halation glow lands ON the sensor
  // print, and the texture / poster layers that follow sit over it.
  drawThermalFilter(rc, config.thermalFilter, frame, transparent)
  // Halation — the film highlight-bleed glow (effect.app's Halation effect):
  // bright spots of the GRADED picture bloom red/orange halos. After the
  // color stage so the glow lands on the finished tones, before the
  // re-materialized poster layers (phosphor / contour / dither).
  drawHalationFilter(rc, config.halationFilter, frame, transparent)
  // Threshold — Vayce's "Image Threshold" picture tool: the finished picture
  // cut to a hard two-tone stencil at one perceptual-luminance cutoff
  // (above white, below black), softened edges dialable, invertible, with
  // the cutoff sweeping toward the white side on every kick when React to
  // beat is on. Last in the color stage — every grading look beneath it
  // (neon split, grade, gradient map, film stock, halation) gets cut to the
  // stencil — and before the poster layers (texture / phosphor / contour /
  // dither), which re-materialize the stencil print.
  drawThresholdFilter(rc, config.thresholdFilter, frame, transparent)
  // Posterize — Vayce's "Comic Book Effect" tool (labeled Posterize here):
  // the finished picture re-materializes as a printed comic page — a
  // Kuwahara smooth flattens regions into cel-shaded blocks, the look's
  // palette grades them, every channel posterizes to the look's level
  // count, ink outlines trace the edges, halftone dots and paper grain
  // print over the result. Directly after the threshold — the ink, poster
  // color and dots re-materialize the stencil print (and every graded look
  // beneath); the texture / phosphor / contour / dither layers that follow
  // stay the outermost print.
  drawPosterizeFilter(rc, config.posterizeFilter, transparent)
  // Sketch — Vayce's "Sketch Effect" picture tool: the finished picture
  // re-draws itself as a pencil sketch — the inverted tones color-dodge
  // into graphite shading, a difference-of-box-blurs traces the contour
  // lines, a seeded 45° hatching grain reads as pencil strokes, and the
  // whole drawing lands on a paper tint. Directly after the posterize
  // print, the last color stage — the pencil draws over the finished
  // print (and every look beneath); the texture / phosphor / contour /
  // dither layers that follow stay the outermost print.
  drawSketchFilter(rc, config.sketchFilter, transparent)
  // Texture — the finished picture printed onto a physical material (film
  // grain, paper, canvas, concrete, glass, crumpled foil, rust, dirt): the
  // surface's bumps DISPLACE the picture (the flaws warp it), shade it like
  // a lit relief and blend the material's tone over it, so the texture
  // reads through the image. After the color stages (the material keeps its
  // own tone over graded pictures) and before the re-materialized poster
  // layers (phosphor / contour / cubify / dither), which stay the outermost
  // looks.
  drawTextureFilter(rc, config.textureFilter, frame, transparent)
  // Lo-fi phosphor monitor — repoints the finished picture into columns of
  // glowing dashes on a dark tube. Before the dither, which stays the
  // outermost poster layer.
  drawPhosphorFilter(rc, config.phosphorFilter, frame, transparent)
  // Contour threads — re-materializes the picture as glowing horizontal
  // lines that bend around its bright shapes and ripple with the music (the
  // woven waveform look). Before the dither, which stays the outermost
  // poster layer.
  drawContourFilter(rc, config.contourFilter, frame, transparent)
  // Cubify — the picture resampled into glossy 3D cube tiles (effect.app's
  // Cubify): one global light direction bevels every averaged-color cell.
  // Before the dither, which stays the outermost poster layer.
  drawCubifyFilter(rc, config.cubifyFilter, frame, transparent)
  // Pixelate — the picture resampled onto a chunky block grid and snapped
  // to a reduced bit-depth palette (the 8-bit / 16-bit console look, an
  // optional Bayer dither riding the grid). Before the dither, which
  // stays the outermost poster layer.
  drawPixelateFilter(rc, config.pixelateFilter, frame, transparent)
  // Retro dither last — it re-quantizes the finished picture (glitches
  // included) into chunky Bayer dot patterns, so it always reads as the
  // outermost poster layer.
  drawDitherFilter(rc, config.ditherFilter, frame, transparent)
  // Vignette — the lens darkens toward the frame's edges (an elliptical
  // falloff, tintable). After the poster layers so their prints read
  // through the lens too, before the camera shake / polaroid scene.
  drawVignetteFilter(rc, config.vignetteFilter, frame, transparent)
  // Camera shake — the whole finished picture reframed like handheld
  // footage (smooth wander + roll wobble + beat jolt). The last optical
  // step before the polaroid wall, which stays the outermost scene.
  drawShakeFilter(rc, config.shakeFilter, frame, transparent)
  // Polaroid wall — the outermost re-materialization: the finished picture is
  // printed onto a page of scattered instant prints, every photo window
  // showing the whole picture through it (grid split drifts the sections
  // inside each frame). After the dither so the wall always reads as the
  // outermost scene — the white cards never get re-postered by anything.
  drawPolaroidFilter(rc, config.polaroidFilter, frame, transparent)
  // Strobe — the screen flashes to its negative at random intervals (beat
  // flashes opt-in, tintable negative). The very outermost filter: a strobe
  // light fires in front of the camera, so it lights up every scene it
  // finds there — the wall included. Before the filter-alpha blend, so the
  // lifted layers (stayColored / textClear) still escape the flash.
  drawStrobeFilter(rc, config.strobeFilter, frame, transparent)
  // Filter alpha: fade the unfiltered snapshot back over the finished chain
  // BEFORE the layer overlay returns, so the lifted layers/text (stayColored
  // / textClear) still land at full strength above the blend.
  if (alphaSnapshot) {
    rc.ctx.save()
    rc.ctx.globalAlpha = 1 - filterAlpha
    rc.ctx.drawImage(alphaSnapshot, 0, 0)
    rc.ctx.restore()
  }
  // "Background stays untouched": paint the pristine background back through
  // the lift's coverage. Erasing the lift's exact alpha shape from the
  // pre-filter snapshot leaves the untouched picture everywhere the layers
  // and text never covered; drawn over the finished chain it swaps every one
  // of those pixels back to pre-filter while the filtered layers (the mask's
  // holes) keep showing through. Runs after the filter-alpha blend so a
  // dialed-down chain still can't reach the wall behind the style, and
  // before the polaroid re-draw / overlay return so every later pass keeps
  // its own meaning.
  if (bgSafeCanvas && bgLiftCanvas) {
    const safeCtx = resetWork(bgSafeCanvas.getContext('2d')!)
    safeCtx.globalCompositeOperation = 'destination-out'
    safeCtx.drawImage(bgLiftCanvas, 0, 0)
    safeCtx.globalCompositeOperation = 'source-over'
    rc.ctx.drawImage(bgSafeCanvas, 0, 0)
  }
  // The polaroid wall as a background scene: with the wall covering the
  // page, re-draw the moving layers (and the text overlays, unless the text
  // already rides the overlay below) straight on top of it — the Style tab
  // stays in front. The draws are pure (deterministic from the same frame),
  // so this costs one extra layer pass and changes nothing else; when
  // stayColored is on the overlay below already carries everything.
  if (polaroidWall && !stayColored) {
    drawMovingLayers(rc)
    if (!textClear) drawTextOverlays(rc)
  }
  // "Layers stay colored" / "Text stays legible": bring the overlay back on
  // top of the finished filter chain — the very last pass, so every filter
  // (screen through 3D glasses) only ever textures whatever stayed below it
  // (the background alone, plus the moving layers when only the text is
  // protected).
  if (ovCanvas) {
    rc.ctx.drawImage(ovCanvas, 0, 0)
  }
  rc.ctx.restore()
}

/* --------------------------------- Background ------------------------------- */

/**
 * The per-frame zoom-motion state handed to drawMediaCover: the sweep's
 * extra zoom and drift focus, plus the flicker's held point and its random
 * depth. Zoom 1 = no extra zoom; focus points are picture fractions 0..1
 * (0.5 / 0.5 = centered, no pan).
 */
interface ZoomMotionDraw {
  zoom: number
  /** The current sweep cycle's focus region — the drift target. */
  driftFx: number
  driftFy: number
  /** How far into the push the sweep is (0..1, the cosine cycle) — the
   *  drift pan rides this, so the region hand-off at the push's bottom
   *  lands with exactly zero pan. 0 while the flicker holds a point — the
   *  flick's pan owns the frame and the drift stands down. */
  driftEase: number
  /** 1 while the flicker holds its point (from each hit until the next hit
   *  jumps), 0 before the first hit / flicker off. */
  punch: number
  punchFx: number
  punchFy: number
}

/** A focus region 0..8 (a 3×3 grid, 4 = center) → the picture point it names. */
function regionPoint(region: number): { fx: number; fy: number } {
  const r = Math.min(8, Math.max(0, Math.round(region)))
  return { fx: (r % 3) / 2, fy: Math.floor(r / 3) / 2 }
}

/** The selected focus regions, sanitized — a non-empty ascending subset of
 *  0..8 (factory: just the center). Empty / corrupted selections fall back
 *  to the center so the sweep always has a target. */
function regionPool(regions: number[] | undefined): number[] {
  const pool = Array.from(
    new Set((regions ?? []).map((r) => Math.min(8, Math.max(0, Math.round(r))))),
  ).sort((a, b) => a - b)
  return pool.length > 0 ? pool : [4]
}

/**
 * The flicker's raw seeded point for hit #n — the position stream's first
 * two draws, before any anti-repeat shaping (the shaping compares against
 * this raw draw, so it never cascades from hit to hit).
 */
function flickPointAt(n: number): { fx: number; fy: number } {
  const rnd = mulberry32((n + 1) * 0x9e3779b1)
  return { fx: rnd(), fy: rnd() }
}

/**
 * One deterministic flicker draw for hit #n (audio mode) / slot #n (timer
 * mode): a RANDOM point ANYWHERE in the picture (0..1 fractions — not the
 * 3×3 focus grid; the flicker is unlinked from the sweep's regions) at a
 * RANDOM punch depth (20–90% extra zoom). Position and depth come from
 * INDEPENDENT seeded streams — how deep a flick goes has nothing to do
 * with where it lands — and the position re-rolls when it lands too close
 * to the previous hit's spot (position only; the depth never moves because
 * of it). Same n in, same draw out — exports replay exactly the hops and
 * punch sizes the preview landed.
 */
function flickDrawAt(n: number): { fx: number; fy: number; punchZoom: number } {
  const rnd = mulberry32((n + 1) * 0x9e3779b1)
  let fx = rnd()
  let fy = rnd()
  if (n > 0) {
    const prev = flickPointAt(n - 1)
    for (
      let tries = 0;
      tries < 3 && Math.hypot(fx - prev.fx, fy - prev.fy) < 0.28;
      tries++
    ) {
      fx = rnd()
      fy = rnd()
    }
  }
  return { fx, fy, punchZoom: 0.2 + mulberry32((n + 1) * 0x27d4eb2f)() * 0.7 }
}

/** The timer flicker's random gap for slot #n — 50–150% of the dialed mean
 *  Interval, so the flicks never fall into a steady rhythm. Deterministic
 *  per slot, so exports replay the exact flicker times. */
function flickerGap(n: number, mean: number): number {
  return mean * (0.5 + mulberry32((n + 1) * 0x85ebca6b)())
}

/**
 * The timer flicker's slot containing styleTime — flicks fire at slot
 * boundaries with randomized gaps in between (the dialed Interval is the
 * AVERAGE gap), all deterministic so exports replay the exact flicker
 * times. The first gap leads the clock, so nothing fires at t = 0.
 */
function flickerSlotAt(styleTime: number, mean: number): { slot: number; start: number } {
  let slot = 0
  let start = flickerGap(0, mean)
  for (let guard = 0; guard < 10000 && styleTime >= start + flickerGap(slot + 1, mean); guard++) {
    start += flickerGap(slot + 1, mean)
    slot++
  }
  return { slot, start }
}

/**
 * The background zoom motion (image + video media backgrounds), per frame:
 *
 *  · The sweep — a slow Ken Burns push: the zoom rises past cover-fit and
 *    settles back on a cosine-eased ping-pong, a full in-and-out cycle every
 *    32 s (Speed 0) to 6 s (Speed 1); Depth sets how far past cover-fit the
 *    push travels (0.06..0.35). It runs on styleTime — the decorative clock,
 *    alive while the preview is paused, equal to song time in exports.
 *  · The focus — EACH sweep drifts toward one of the selected focus regions,
 *    alternating through the selection in order; the hand-off happens at the
 *    cycle's bottom, where the drift pan is exactly zero (driftEase), so
 *    moving to the next region never jumps the frame. The drift eases in
 *    with the push itself.
 *  · The flicker — every hit snaps to a RANDOM point ANYWHERE in the
 *    picture at a RANDOM depth (20–90% punch — position and depth are
 *    independent seeded draws, a fresh pair every hit, never landing on the
 *    previous hit's spot; unlinked from the 3×3 focus regions, those belong
 *    to the sweep alone), in one of two styles: Continuous — the zoom
 *    motion becomes a chain of
 *    instant hops, the picture STAYS parked on each hit's point until the
 *    next hit jumps straight to the next draw (never easing back toward the
 *    standard framing; while it holds, the flick owns the frame and the
 *    sweep's push and drift stand down entirely, so each hold is perfectly
 *    still) — or the original punch, which holds a beat at the hit and then
 *    eases back into the smooth sweep. Two drives: audio-reactive — its own
 *    kick detector ('bgZoom' state) on the clean sub band, dials independent
 *    of Flip on kick and every other card, sensitivity sets how sharp an
 *    onset must be — or its own clock (flickerAudio off), fully independent
 *    of audio, firing on RANDOMIZED gaps around the dialed Interval average
 *    (each actual gap 50–150% of it, so the timing never falls into a
 *    rhythm).
 *
 * Returns null when the motion is off — drawMediaCover then draws exactly
 * as it always has.
 */
function computeZoomMotion(
  ctx: CanvasRenderingContext2D,
  bg: BackgroundConfig,
  styleTime: number,
  songTime: number,
  sub: number,
): ZoomMotionDraw | null {
  const speed = clamp01(bg.zoomSpeed ?? 0.35)
  const depth = clamp01(bg.zoomDepth ?? 0.4)
  const period = 32 - 26 * speed
  const cycle = 0.5 - 0.5 * Math.cos((2 * Math.PI * styleTime) / period)
  const travel = 0.06 + 0.29 * depth
  // The sweep's focus — one selected region per full sweep, alternating in
  // selection order (the modulo never goes negative for negative clocks).
  const pool = regionPool(bg.zoomRegions)
  const step = ((Math.floor(styleTime / period) % pool.length) + pool.length) % pool.length
  const drift = regionPoint(pool[step])
  // The flicker — a random point anywhere in the picture at a random depth
  // on every hit, whether the hits come from the kick detector or the
  // randomized timer. hit -1 =
  // the flicker hasn't fired yet (the sweep still owns the frame).
  let punch = 0
  let punchFx = 0.5
  let punchFy = 0.5
  let punchZoom = 0.5
  let holds = false
  if (bg.zoomFlicker) {
    let hit = -1
    let hitAt = 0 // when the current hit landed (timer drive)
    let env = 0 // the kick gate's stamp-in envelope (audio drive)
    if (bg.flickerAudio ?? true) {
      // The kick detector's running count IS the hit index — each detected
      // kick fires the next random draw.
      const gate = flipGateKick(
        ctx,
        clamp01(sub),
        songTime,
        clamp01(bg.flickerSensitivity ?? 0.1),
        0.18,
        'bgZoom',
      )
      env = gate.env
      if (gate.kicks > 0) hit = gate.kicks
    } else {
      // Randomized gaps around the dialed Interval AVERAGE — each actual
      // gap lands anywhere from half to 1.5× it (deterministic per slot, so
      // exports replay the exact flicker times). Nothing fires before the
      // first gap.
      const mean = clamp(bg.flickerInterval ?? 2.5, 0.2, 15)
      const { slot, start } = flickerSlotAt(styleTime, mean)
      if (styleTime >= start) {
        hit = slot
        hitAt = start
      }
    }
    if (hit >= 0) {
      const draw = flickDrawAt(hit)
      punchFx = draw.fx
      punchFy = draw.fy
      punchZoom = draw.punchZoom
      if (bg.flickerContinuous ?? true) {
        // Continuous: the frame parks on the hit's point until the next hit
        // jumps it straight to a new draw — the flick owns the frame.
        punch = 1
        holds = true
      } else {
        // The original flicker: pinned at the hit for a 0.18 s hold, then a
        // 0.25 s linear release easing the punch's zoom and pan back into
        // the smooth sweep (audio drive: the kick gate's own envelope is
        // the same shape).
        holds = false
        if (bg.flickerAudio ?? true) {
          punch = env
        } else {
          const dt = styleTime - hitAt
          punch = dt < 0.18 ? 1 : dt < 0.43 ? 1 - (dt - 0.18) / 0.25 : 0
        }
      }
    }
  }
  return {
    // While the flicker holds a point it OWNS the frame — the sweep's push
    // and drift stand down (zoom contribution 1, drift pan 0), so each hold
    // is perfectly still on its point and every flick is a clean jump from
    // one point straight to the next, never a glide back to the standard
    // framing.
    zoom: (holds ? 1 : 1 + travel * cycle) * (1 + punchZoom * punch),
    driftFx: drift.fx,
    driftFy: drift.fy,
    driftEase: holds ? 0 : cycle,
    punch,
    punchFx,
    punchFy,
  }
}

/**
 * Cover-fit draw shared by the image AND video/GIF backgrounds: fills the
 * canvas (cropping overflow), centered, with the user's pan/zoom, mirrors,
 * beat motion (bounce zoom / shake jitter / blur swell), the static media
 * blur and the zoom motion's push + focus drift. Blur + shake overscan the
 * draw so softened or shifted edges never reveal the canvas beneath.
 */
function drawMediaCover(
  ctx: CanvasRenderingContext2D,
  media: CanvasImageSource,
  naturalW: number,
  naturalH: number,
  bg: BackgroundConfig,
  W: number,
  H: number,
  S: number,
  /**
   * Beat-motion driver 0..1 — what the With the beat motions ride. Flip on
   * kick off: the live bass envelope, so the motions follow the bass
   * continuously. Flip on kick on: the flip gate's stamp-in envelope, so
   * the motions flip ON on each detected kick and the background rests
   * still between them.
   */
  beat = 0,
  /** Song time — keeps the beat shake's jitter direction deterministic. */
  time = 0,
  /** Zoom motion (see computeZoomMotion): extra zoom + the picture point the
   *  draw drifts toward. null = the plain framing. */
  motion: ZoomMotionDraw | null = null,
): void {
  if (naturalW <= 0 || naturalH <= 0) return
  const fit = Math.max(W / naturalW, H / naturalH)
  const zoom = Math.max(0.05, bg.scale ?? 1)
  const beatLevel = clamp01(beat)
  // Beat bounce: the media breathes with the beat driver — at most +8% on
  // a full hit at pulse = 1. It only ever GROWS past the cover-fit base,
  // so the canvas is never left uncovered, and pulse = 0 is an exact no-op.
  const bounce = 1 + clamp01(bg.pulse ?? 0) * beatLevel * 0.08
  // Beat shake: deterministic jitter — a fresh pseudo-random direction every
  // 1/30 s of song time, scaled by strength × the beat driver, so it pulses
  // with the kick and freezes when the driver sits still. The seed is the
  // song clock, not the wall clock, so exported frames stay pixel-exact.
  const shakeAmt = clamp01(bg.shake ?? 0)
  let sx = 0
  let sy = 0
  if (shakeAmt > 0.001 && beatLevel > 0.001) {
    const rnd = mulberry32(Math.floor(time * 30))
    const amp = shakeAmt * beatLevel * Math.min(W, H) * 0.016
    sx = (rnd() * 2 - 1) * amp
    sy = (rnd() * 2 - 1) * amp
  }
  const scale = fit * zoom * bounce * (motion ? motion.zoom : 1)
  const dw = naturalW * scale
  const dh = naturalH * scale
  // Zoom motion pan, in two parts, always clamped to the zoom's coverage
  // slack so the picture keeps covering the frame:
  //  · the sweep's drift toward this cycle's focus region — eased by the
  //    push itself (driftEase), so the hand-off to the next region at the
  //    push's bottom lands with exactly zero pan and never jumps;
  //  · the flicker's instant pan toward its random point — full strength
  //    from the hit and for the whole hold: the frame stays parked on its
  //    point until the next flick jumps straight to a new draw (the drift
  //    stands down while it holds — driftEase 0).
  let mx = 0
  let my = 0
  if (motion) {
    const slackX = Math.max(0, (dw - W) / 2)
    const slackY = Math.max(0, (dh - H) / 2)
    const clampTo = (v: number, s: number) => Math.min(s, Math.max(-s, v))
    if (motion.driftEase > 0.001 && motion.zoom > 1.0005) {
      mx = clampTo((0.5 - motion.driftFx) * dw * motion.driftEase, slackX)
      my = clampTo((0.5 - motion.driftFy) * dh * motion.driftEase, slackY)
    }
    if (motion.punch > 0.001) {
      mx = clampTo(mx + motion.punch * clampTo((0.5 - motion.punchFx) * dw, slackX), slackX)
      my = clampTo(my + motion.punch * clampTo((0.5 - motion.punchFy) * dh, slackY), slackY)
    }
  }
  const cx = W / 2 + (bg.x ?? 0) * W + sx + mx
  const cy = H / 2 + (bg.y ?? 0) * H + sy + my
  // Static blur (the Blur slider) + beat blur (Blur pulse swells with the
  // beat driver on top of it — up to ~30px more on a full hit at strength 1).
  const blurPx =
    'filter' in ctx
      ? clamp01(bg.blur ?? 0) * 40 * S + clamp01(bg.blurPulse ?? 0) * beatLevel * 30 * S
      : 0
  // Overscan so blurred edges AND the shake offsets never reveal the canvas
  // beneath — check both axes, the widest margin wins.
  const marginX = blurPx + Math.abs(sx)
  const marginY = blurPx + Math.abs(sy)
  const grow =
    marginX > 0.01 || marginY > 0.01 ? 1 + 2 * Math.max(marginX / dw, marginY / dh) : 1
  ctx.save()
  if (blurPx > 0.01) ctx.filter = `blur(${blurPx.toFixed(1)}px)`
  ctx.translate(cx, cy)
  ctx.scale(bg.flipX ? -1 : 1, bg.flipY ? -1 : 1)
  ctx.drawImage(media, (-dw * grow) / 2, (-dh * grow) / 2, dw * grow, dh * grow)
  ctx.restore()
}

function drawBackground(
  rc: RenderContext,
  frame: AudioFrame,
  bg: BackgroundConfig,
  S: number,
): void {
  const { ctx, width: W, height: H } = rc

  // Flip on kick — the same clean sub-band onset detector the halftone
  // print and the 3D glasses flips use, with its own 'bg' state so the
  // background's dials stay independent of every other card. While it's
  // on, the With the beat motions flip ON on each fired kick: the
  // background rests still between kicks, the bounce/shake/blur swell
  // stamp in at their dialed strength, hold for the hold dial, then ease
  // back to still. OFF (or non-media backgrounds) never touches the gate
  // and the motions keep riding the live bass continuously. The detector
  // listens to frame.sub — the clean 30–130 Hz RMS — falling back to the
  // clipped bass meter for pre-sub frame sources.
  const flipOn = (bg.mode === 'image' || bg.mode === 'video') && !!bg.beatFlip
  const flipT = flipOn
    ? flipGate(
        ctx,
        clamp01(frame.sub ?? frame.bass),
        frame.time,
        clamp01(bg.flipSensitivity ?? 0.1),
        clamp01(bg.flipHold ?? 0.2) * 2,
        'bg',
      )
    : 0
  // The beat-motion driver: with the flip on, the gate's stamp-in envelope
  // (0 at rest → 1 while a kick holds → eases back to still); without it,
  // the live bass meter exactly as before.
  const beat = flipOn ? flipT : frame.bass

  // Zoom motion (media backgrounds only) — the slow push + focus drift, and
  // the flicker's punch when its own kick detector fires. null = off, and
  // drawMediaCover draws exactly the plain framing.
  const motion =
    (bg.mode === 'image' || bg.mode === 'video') && !!bg.zoomMotion
      ? computeZoomMotion(ctx, bg, frame.styleTime, frame.time, clamp01(frame.sub ?? frame.bass))
      : null

  if (bg.mode === 'image') {
    // Zoomed-out / panned images and transparent PNGs don't necessarily
    // repaint the whole canvas. Always lay a dark base first so uncovered
    // areas never keep stale pixels from the previous frame (ghost trails
    // smearing the visualizer + imagery, looking like a broken alpha
    // filter) — in the live preview AND in every export path.
    ctx.fillStyle = '#0a0a0a'
    ctx.fillRect(0, 0, W, H)
    /* ---- the Background lane: scheduled image changes ----
     * The timeline's Background cue list hands the picture along the
     * song: the FIRST cue transitions from the base image (the
     * Background tab's own upload), each later cue from the previous
     * cue's image. Resolution is a pure function of frame.time (song
     * time — the same clock the look timeline and the lyrics ride), so
     * the preview, the scrub and every export frame land on the exact
     * same picture. During a cue's transition window the PREVIOUS
     * picture keeps playing the stage (the shared pan / zoom / beat /
     * zoom-motion transforms — one background stage, two pictures),
     * while the new picture arrives with its picked transition:
     * fade = crossfade, zoom = settles from a 1.22× push, blur = pulls
     * into focus, slides = a true push (old exits one way, new enters
     * from the other, the seam never gaps at cover-fit). An image that
     * is still decoding just doesn't draw yet — the previous picture
     * holds the stage until it's ready (no dark flash). */
    const changes = [...(bg.imageChanges ?? [])].sort((a, b) => a.time - b.time)
    let active: (typeof changes)[number] | null = null
    let activeIdx = -1
    for (let i = 0; i < changes.length; i++) {
      if (changes[i].time <= frame.time + 1e-6) {
        active = changes[i]
        activeIdx = i
      }
    }
    // One stage, many pictures — but every picture frames ITSELF: the base
    // upload rides the Background tab's own x / y / scale, each cue's
    // picture rides its own (undefined fields inherit the base's, so old
    // cues read unchanged). The beat / zoom-motion / media-blur stage
    // effects still ride every picture the same way — only the focal
    // point (pan + zoom) is per picture.
    const framingFor = (cue: (typeof changes)[number] | null): BackgroundConfig =>
      cue && (cue.x !== undefined || cue.y !== undefined || cue.scale !== undefined)
        ? { ...bg, x: cue.x ?? bg.x, y: cue.y ?? bg.y, scale: cue.scale ?? bg.scale }
        : bg
    // A shared draw for any image in the chain, with per-call overrides
    // for the transitions (pan offset as a canvas fraction, extra scale,
    // extra blur on top of the dial, draw alpha) stacked on top of the
    // picture's own framing.
    const drawLayer = (
      src: string,
      framing: BackgroundConfig,
      o?: { dx?: number; dy?: number; scaleMul?: number; alpha?: number; blurAdd?: number },
    ): void => {
      const img = getBackgroundImage(src)
      if (!img) return
      const overridden =
        o && ((o.dx ?? 0) !== 0 || (o.dy ?? 0) !== 0 || o.scaleMul !== undefined || o.blurAdd)
      const layerBg = overridden
        ? {
            ...framing,
            x: framing.x + (o?.dx ?? 0),
            y: framing.y + (o?.dy ?? 0),
            scale: framing.scale * (o?.scaleMul ?? 1),
            // drawMediaCover maps blur 0..1 → up to 40px·S; the transition's
            // extra blur rides the same dial space (0.9 ≈ 36px at e = 0).
            blur: Math.min(1, framing.blur + (o?.blurAdd ?? 0)),
          }
        : framing
      if (o?.alpha !== undefined) {
        ctx.save()
        ctx.globalAlpha = clamp01(o.alpha)
        drawMediaCover(ctx, img, img.naturalWidth, img.naturalHeight, layerBg, W, H, S, beat, frame.time, motion)
        ctx.restore()
      } else {
        drawMediaCover(ctx, img, img.naturalWidth, img.naturalHeight, layerBg, W, H, S, beat, frame.time, motion)
      }
    }
    if (!active) {
      // The base picture — exactly the plain image background as always.
      drawLayer(bg.imageSrc, bg)
    } else if (!active.imageSrc) {
      // A picture-less cue holds the previous picture on the stage (the
      // Remove control's own promise) instead of dropping the frame dark.
      drawLayer(activeIdx > 0 ? changes[activeIdx - 1].imageSrc : bg.imageSrc, framingFor(activeIdx > 0 ? changes[activeIdx - 1] : null))
    } else {
      const prev = activeIdx > 0 ? changes[activeIdx - 1] : null
      const prevSrc = prev ? prev.imageSrc : bg.imageSrc
      // Smoothstep — one easing for every transition (fast ramp mid-way,
      // soft landings at both ends).
      const p = clamp01((frame.time - active.time) / Math.max(0.05, active.duration))
      const e = p * p * (3 - 2 * p)
      const tr = active.transition
      if (e >= 1) {
        drawLayer(active.imageSrc, framingFor(active))
      } else if (tr === 'slide-left' || tr === 'slide-right' || tr === 'slide-up' || tr === 'slide-down') {
        // The push: both pictures translate together so the seam between
        // them sweeps across the frame — cover-fit means no gap ever opens.
        const oldDx = tr === 'slide-left' ? -e : tr === 'slide-right' ? e : 0
        const oldDy = tr === 'slide-up' ? -e : tr === 'slide-down' ? e : 0
        const newDx = tr === 'slide-left' ? 1 - e : tr === 'slide-right' ? -(1 - e) : 0
        const newDy = tr === 'slide-up' ? 1 - e : tr === 'slide-down' ? -(1 - e) : 0
        drawLayer(prevSrc, framingFor(prev), { dx: oldDx, dy: oldDy })
        drawLayer(active.imageSrc, framingFor(active), { dx: newDx, dy: newDy })
      } else {
        // The overlays: the previous picture stays put underneath while
        // the new one arrives over it.
        drawLayer(prevSrc, framingFor(prev))
        if (tr === 'zoom') drawLayer(active.imageSrc, framingFor(active), { alpha: e, scaleMul: 1 + (1 - e) * 0.22 })
        else if (tr === 'blur') drawLayer(active.imageSrc, framingFor(active), { alpha: e, blurAdd: (1 - e) * 0.9 })
        else drawLayer(active.imageSrc, framingFor(active), { alpha: e })
      }
    }
    // Shade fader — darkens the photo so the visualizer pops.
    const shade = clamp01(bg.shade ?? 0)
    if (shade > 0) {
      ctx.fillStyle = `rgba(0, 0, 0, ${shade})`
      ctx.fillRect(0, 0, W, H)
    }
    // A picture still decoding (base or cue) simply doesn't draw yet —
    // the dark base above shows and the next frame picks it up.
  } else if (bg.mode === 'video') {
    // Animated background — looping muted video, or a GIF decoded into
    // deterministic frames. Both use the same cover-fit media transform as
    // the image background; the shade fader sits on top identically.
    // Same dark base as image mode: a zoomed-out video/GIF must not leave
    // stale pixels outside its drawn rect.
    ctx.fillStyle = '#0a0a0a'
    ctx.fillRect(0, 0, W, H)
    const src = bg.videoSrc
    let drawn = false
    if (src && isGifSrc(src)) {
      const anim = getGifAnimation(src)
      if (anim) {
        const gifFrame = gifFrameAt(anim, frame.styleTime * 1000)
        if (gifFrame) {
          drawMediaCover(
            ctx,
            gifFrame,
            anim.width,
            anim.height,
            bg,
            W,
            H,
            S,
            beat,
            frame.time,
            motion,
          )
          drawn = true
        }
      }
    } else if (src) {
      const media = getBackgroundMedia(src)
      if (media) {
        drawMediaCover(
          ctx,
          media.media,
          media.width,
          media.height,
          bg,
          W,
          H,
          S,
          beat,
          frame.time,
          motion,
        )
        drawn = true
      }
    }
    if (drawn) {
      const shade = clamp01(bg.shade ?? 0)
      if (shade > 0) {
        ctx.fillStyle = `rgba(0, 0, 0, ${shade})`
        ctx.fillRect(0, 0, W, H)
      }
    }
    // Still decoding / missing — the base fill above is the dark fallback.
  } else if (bg.mode === 'solid') {
    ctx.fillStyle = bg.color
    ctx.fillRect(0, 0, W, H)
  } else if (bg.mode === 'gradient') {
    const g = bg.gradient
    if (g.shape === 'radial') {
      // Palette radiates from the canvas center out to the farthest corner.
      ctx.fillStyle = buildRadialGradient(
        ctx,
        W / 2,
        H / 2,
        Math.hypot(W, H) / 2,
        g.stops,
        frame.styleTime,
        g.cycleColors,
        g.cycleSpeed,
      )
    } else {
      const line = gradientLine(g.angle, W, H)
      ctx.fillStyle = buildGradient(
        ctx,
        line.x0,
        line.y0,
        line.x1,
        line.y1,
        g.stops,
        frame.styleTime,
        g.cycleColors,
        g.cycleSpeed,
      )
    }
    ctx.fillRect(0, 0, W, H)
  }
  // 'transparent': leave the canvas alpha untouched.

  // Vignette overlay (skip when strength is 0).
  const vignette = clamp01(bg.vignette)
  if (vignette > 0) {
    const cx = W / 2
    const cy = H / 2
    const inner = Math.min(W, H) * 0.35
    const outer = Math.hypot(W, H) * 0.6
    const grad = ctx.createRadialGradient(cx, cy, inner, cx, cy, outer)
    grad.addColorStop(0, 'rgba(0, 0, 0, 0)')
    grad.addColorStop(0.55, `rgba(0, 0, 0, ${vignette * 0.35})`)
    grad.addColorStop(1, `rgba(0, 0, 0, ${vignette})`)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, W, H)
  }

  // Film grain (skip when 0) — deterministic per frame index.
  const grain = clamp01(bg.grain)
  if (grain > 0) drawGrain(rc, grain, S)
}

function drawGrain(rc: RenderContext, grain: number, S: number): void {
  const { ctx, width: W, height: H, frame } = rc
  const rand = mulberry32(frame)
  const alpha = grain * 0.15
  const count = 2000
  const size = Math.max(1, Math.round(S))
  ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`
  for (let i = 0; i < count; i++) {
    const x = Math.floor(rand() * W)
    const y = Math.floor(rand() * H)
    ctx.fillRect(x, y, size, size)
  }
}

/* --------------------------------- Visualizer -------------------------------- */

/** Whole-layer alpha for the visualizer: 1 − the Transparency dial, with
 *  missing/garbage values (very old raw configs that skipped the store
 *  merge) reading as 0 transparency — the classic fully-solid look. Shared
 *  by every style draw so the dial scales even the passes that set their
 *  own absolute globalAlpha (radial's inner ring, grid's frontier dots). */
function visualizerLayerAlpha(cfg: VisualizerConfig): number {
  const t = cfg.transparency
  return 1 - (typeof t === 'number' && Number.isFinite(t) ? clamp01(t) : 0)
}

function drawVisualizer(
  rc: RenderContext,
  frame: AudioFrame,
  cfg: VisualizerConfig,
  S: number,
  transparent: boolean,
  /** The invert-overlap stencil: the style's exact draws land in an
   *  offscreen canvas, get whitened into an alpha stencil and composite
   *  with 'difference' — every pixel the layer covers flips. */
  invert = false,
): void {
  const { ctx, width: W, height: H } = rc
  // Layer transparency — the Style tab's Transparency dial fades the ENTIRE
  // visualizer (every style pass, the glow backdrop included) into whatever
  // sits behind it. Invisible layers skip all the work, like the lyrics
  // layer does at opacity 0. Setting globalAlpha here (inside save/restore)
  // also pins the baseline at 1 for the fully-solid path, so every pass
  // below inherits exactly the layer alpha.
  const layerAlpha = visualizerLayerAlpha(cfg)
  if (layerAlpha <= 0.002) return
  ctx.save()
  ctx.globalAlpha = layerAlpha
  // The caller-space matrix, captured BEFORE the layout transform below —
  // the stencil pass composites back in this space at the end.
  const entry = ctx.getTransform()
  // Layer layout (move + resize): the canvas-center point of the visualizer
  // layer is re-anchored at (positionX%, positionY%) and everything scales
  // away from that anchor — resize in place, then slide. At the defaults
  // (50 / 50 / 1) the transform is the identity, so classic layouts render
  // pixel-identical to before. Pure math → deterministic in exports.
  // APPLIED PER PATH below: the flat path bakes it into the style draw as
  // before; the tilt path FRAMES THE WARPED STAGE with it (stage-then-frame
  // — see the perspMap comment) instead of baking it into the warp source.
  const zoom = clamp(cfg.scale ?? 1, 0.05, 4)
  const posX = (clamp(cfg.positionX ?? 50, 0, 100) / 100) * W
  const posY = (clamp(cfg.positionY ?? 50, 0, 100) / 100) * H
  const applyLayout = (c: CanvasRenderingContext2D): void => {
    if (zoom !== 1 || posX !== W / 2 || posY !== H / 2) {
      c.translate(posX, posY)
      c.scale(zoom, zoom)
      c.translate(-W / 2, -H / 2)
    }
  }
  // The style dispatch, parameterized by target so the stencil pass can run
  // the EXACT same draws into an offscreen canvas. The vertical-orientation
  // branch rotates the target's own context; everything else is passthrough.
  const runStyleDirect = (target: RenderContext): void => {
    const tctx = target.ctx
    switch (cfg.style) {
      case 'bars':
      case 'wave':
      case 'grid':
      case 'ribbon':
      case 'perspective':
      case 'terrain':
      case 'serato':
      case 'spectrum':
      case 'prism':
      case 'signal': {
        // These styles draw a classic left→right strip (the perspective road
        // included — its vanishing point then sits past the right edge, and
        // the terrain landscape's horizon runs through the middle — the
        // spectrum's row stack: horizontal streaks stacking top→bottom, and
        // the prism / signal map light styles: streaks and dot fields
        // spreading along the strip around their waist lines).
        // Vertical orientation rotates that strip 90° counter-clockwise into a
        // top→bottom column: bass stays at the bottom, bars/wave grow sideways
        // from the layer's right edge (the perspective road points its
        // vanishing point at the bottom edge, and the spectrum stack rotates
        // rigidly — vertical streaks rising from the bottom edge, the bass
        // rows landing on the left). The style code keeps drawing in
        // its own left→right space — we hand it a swapped (H×W) canvas and
        // rotate it into place, so every slider (count, mirror, glow, position,
        // size) keeps behaving exactly as in horizontal mode, and the strip
        // always fits the canvas without cropping (a plain rotation of a wide
        // strip would overflow). anchor = 'left' mirrors the rotated strip
        // horizontally: same math, flipped around the canvas' vertical center
        // line, so the bars hang from the LEFT edge and grow rightward instead.
        const vertical = (cfg.orientation ?? 'horizontal') === 'vertical'
        if (vertical) {
          tctx.translate(0, H)
          tctx.rotate(-Math.PI / 2)
          if ((cfg.anchor ?? 'right') === 'left') {
            // In the strip's own space the canvas mirror is a vertical flip:
            // shape (x, y) → (W − y, H − x) on the canvas.
            tctx.translate(0, W)
            tctx.scale(1, -1)
          }
        }
        const styleRc: RenderContext = vertical ? { ...target, width: H, height: W } : target
        if (cfg.style === 'bars') drawBars(styleRc, frame, cfg, S)
        else if (cfg.style === 'wave') drawWave(styleRc, frame, cfg, S)
        else if (cfg.style === 'ribbon') drawRibbon(styleRc, frame, cfg, S)
        else if (cfg.style === 'perspective') drawPerspective(styleRc, frame, cfg, S)
        else if (cfg.style === 'terrain') drawTerrain(styleRc, frame, cfg, S)
        else if (cfg.style === 'serato') drawSerato(styleRc, frame, cfg, S)
        else if (cfg.style === 'spectrum') drawSpectrumStyle(styleRc, frame, cfg, S)
        else if (cfg.style === 'prism') drawPrismStyle(styleRc, frame, cfg, S)
        else if (cfg.style === 'signal') drawSignalMapStyle(styleRc, frame, cfg, S)
        else drawGrid(styleRc, frame, cfg, S)
        break
      }
      case 'sphere':
        drawSphere(target, frame, cfg, S)
        break
      case 'dotsphere':
        // The 3D LED ball floating over the user's untouched background. Not
        // a strip: it skips the vertical-orientation branch (same as the
        // image style below).
        drawDotSphereStyle(target, frame, cfg, transparent)
        break
      case 'veintunnel':
        // The head-on tunnel of glowing organic veins flying at the camera.
        // A round/3D style like the sphere — it skips the vertical-orientation
        // branch and answers no Mirror family (the mirrored tunnel just
        // doubled the web into mush; the core stays singular).
        drawVeinTunnel(target, frame, cfg, S)
        break
      case 'tube':
        // The tube-viz neon ring — a centered circular look like the vein
        // tunnel: it skips the vertical-orientation branch (a ring is
        // symmetric — nothing to rotate) and answers no Mirror family (a
        // mirrored ring is the same ring).
        drawTubeStyle(target, frame, cfg, S)
        break
      case 'portal':
        // The tube-viz tunnel take — the second port of the same bbpixel
        // reference, following its actual 3D design (the dash-rung flight
        // down a glowing tube). A centered circular look like the tube: it
        // skips the vertical-orientation branch (a tunnel is symmetric —
        // nothing to rotate) and answers no Mirror family (a mirrored
        // tunnel is the same tunnel).
        drawPortalStyle(target, frame, cfg, S)
        break
      case 'imgviz':
        // The custom PNG style — centered artwork + inner spectrum mask, glow
        // and bolts. Not a strip: it skips the vertical-orientation branch.
        drawImageViz(target, frame, cfg, S)
        break
      case 'radial':
        drawRadial(target, frame, cfg, S)
        break
      case 'particles':
        drawParticles(target, frame, cfg, S)
        break
      case 'blob':
        drawBlob(target, frame, cfg, S)
        break
      default:
        break
    }
  }
  // The Perspective parameter — "Tilt into depth": when on, the composed
  // style draw lands in an offscreen canvas, tips into depth through the
  // sliced keystone (or the triangle mesh on diagonal directions —
  // perspective-warp.ts), and blits back onto the real target FRAMED BY THE
  // LAYOUT TRANSFORM (stage-then-frame). Wrapping the dispatch keeps the
  // warp orthogonal to every style and every downstream path — the color
  // key and the invert stencil run their own work canvases THROUGH this
  // dispatch, so they key/stencil the tilted silhouette; the filters then
  // texture whatever landed. Tilt 0 / the toggle off takes this branch's
  // early return and stays byte-identical to the classic draw.
  //
  // STAGE-THEN-FRAME — the tilt's 3D plane is the FULL CANVAS and the
  // style draws FULL-BLEED into the warp source (the Layout transform is
  // NOT baked in): the full-resolution stage tips through the keystone
  // (its near edge running past the borders like a real stage floor), and
  // Layout's Size/Position then FRAME that stage. This composition is what
  // kills the parked box for good: every earlier attempt warped the
  // layer's parked footprint, which either magnified low-resolution
  // content into a blocky slab (small sizes) or sampled an empty clipped
  // sliver at edge parks (the visualizer vanished). Here a parked layer
  // shows a sharp, correctly-keystoned frame of the full-screen stage at
  // exactly the place and scale the Layout dials chose, and at the factory
  // framing (50/50/1) the map, the draw and the blit are byte-identical to
  // the pre-plane full-bleed stage.
  const tilt = cfg.perspectiveEnabled === true ? (cfg.perspectiveTilt ?? 0) : 0
  const direction = cfg.perspectiveEnabled === true ? (cfg.perspectiveDirection ?? 0) : 0
  const perspMap = makePerspectiveMap(W, H, tilt, direction)
  const runStyle = (target: RenderContext): void => {
    if (!perspMap) {
      // The classic flat look: the layout transform bakes into the style
      // draw exactly as it always has.
      applyLayout(target.ctx)
      runStyleDirect(target)
      return
    }
    const TW = target.width
    const TH = target.height
    // 1 — the PADDED stage for the circular dressing styles (tube, portal —
    // see tiltPaddedStage): the stage holds the style's whole draw extent
    // (its dressing decorates past the canvas borders), so nothing clips
    // mid-content at the stage edge and the border crops the FINAL blit
    // only. Everything else keeps the canvas-rect stage — the strip
    // styles' content meets the border exactly where the blit crops.
    // 'hidden' means neither the content nor its warp reaches the canvas —
    // the same cull a flat draw gets from the canvas clip.
    const pad = tiltPaddedStage(cfg, TW, TH, tilt, direction)
    if (pad === 'hidden') return
    const SW = pad ? pad.w : TW
    const SH = pad ? pad.h : TH
    // 2 — the FULL-BLEED stage draw into a copy of the target (its live
    // transform — the caller's space, NO layout — and its baseline alpha
    // carried over, so the Transparency baseline behaves identically). The
    // padded stage draws with the style's own W/H coordinates translated
    // by the stage origin, so the style code is untouched — its content
    // just lands centered in the bigger surface with the padding catching
    // what used to clip.
    const src = getWork('viz:perspSrc', SW, SH)
    const srcCtx = resetWork(src.getContext('2d')!)
    srcCtx.clearRect(0, 0, SW, SH)
    const t = target.ctx.getTransform()
    srcCtx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
    if (pad) srcCtx.translate(-pad.ox, -pad.oy)
    srcCtx.globalAlpha = target.ctx.globalAlpha
    const srcRc: RenderContext = { ...target, ctx: srcCtx }
    runStyleDirect(srcRc)
    // 3 — the keystone: slice the stage into depth (the padded path warps
    // through the stage-wrapped map, which reproduces the canvas-anchored
    // projection exactly — only the previously-clipped content is added).
    const out = getWork('viz:perspDst', SW, SH)
    const outCtx = resetWork(out.getContext('2d')!)
    outCtx.clearRect(0, 0, SW, SH)
    applyPerspectiveWarp(src, outCtx, SW, SH, pad ? pad.map : perspMap)
    // 4 — blit the tilted stage FRAMED BY THE LAYOUT (the stage fills the
    // canvas; the layout transform parks and scales it — at the factory
    // framing that composes to the identity and the blit is canvas-space
    // exactly like the pre-plane path). The padded stage blits at its
    // origin so stage pixels land on their canvas coordinates. The layer
    // alpha rides INSIDE the captured draw, so the blit is opaque;
    // save/restore leaves every caller state (the vertical branch's
    // rotation included) untouched.
    target.ctx.save()
    target.ctx.globalAlpha = 1
    applyLayout(target.ctx)
    target.ctx.drawImage(out, pad ? pad.ox : 0, pad ? pad.oy : 0)
    target.ctx.restore()
    // The Image style's artwork footprint follows the tilt AND the framing
    // (the camcorder tape-frame anchor stays on the picture): the warp
    // moves the rect in stage space, the layout transform then maps it
    // into the layer's displayed space (a uniform scale about the anchor
    // keeps the rect axis-aligned).
    if (srcRc.imageVizRect) {
      const wr = warpPerspRect(srcRc.imageVizRect, perspMap)
      target.imageVizRect = {
        x: posX + zoom * (wr.x - W / 2),
        y: posY + zoom * (wr.y - H / 2),
        w: wr.w * zoom,
        h: wr.h * zoom,
      }
    }
  }
  if (!invert) {
    runStyle(rc)
    ctx.restore()
    return
  }
  // Invert-overlap — the difference-blend stencil. The style's full draw
  // (layout transform included, read straight off the live context) lands
  // in an offscreen canvas; a 'source-in' white fill turns that result into
  // a stencil carrying the layer's exact alpha shape — fills, glow halos,
  // anti-aliasing and the Transparency dial all survive as PARTIAL
  // inversion. Compositing the stencil with 'difference' flips every
  // covered pixel: |backdrop − white| = the inverted picture, fading
  // gracefully at the layer's soft edges. Deterministic — exports stay
  // pixel-exact.
  const work = getWork('viz:invert', W, H)
  const wctx = resetWork(work.getContext('2d')!)
  wctx.clearRect(0, 0, W, H)
  const here = ctx.getTransform()
  wctx.setTransform(here.a, here.b, here.c, here.d, here.e, here.f)
  const workRc: RenderContext = { ...rc, ctx: wctx }
  runStyle(workRc)
  // The Image style records its artwork footprint on the rc it draws into —
  // carry a stencil-run record back so the filter chain keeps its anchor.
  rc.imageVizRect = workRc.imageVizRect
  // Whiten in canvas space: the stencil is the layer's alpha, filled white.
  wctx.setTransform(1, 0, 0, 1, 0, 0)
  wctx.globalCompositeOperation = 'source-in'
  wctx.fillStyle = '#ffffff'
  wctx.fillRect(0, 0, W, H)
  // Composite in the caller's space — the layer alpha set above scales the
  // inversion exactly like it scales the classic draw. restore() puts every
  // state (transform, alpha, composite op) back for the caller.
  ctx.globalCompositeOperation = 'difference'
  ctx.setTransform(entry.a, entry.b, entry.c, entry.d, entry.e, entry.f)
  ctx.drawImage(work, 0, 0)
  ctx.restore()
}

/**
 * "Show only on color" — the visualizer layer keyed against the pristine
 * background snapshot (see viz-color-key.ts for the mask math). The
 * style's exact draws reach their target through two paths:
 *
 *  - normal: the layer draws into its own transparent work canvas (the
 *    target is never touched mid-draw), keyed there pixel-by-pixel, and
 *    the surviving keyed layer composites onto the target. The mask is
 *    defined against the BACKGROUND snapshot — not against whatever
 *    happens to sit under the layer — so the same mask applies on the
 *    frame (classic path), the stayColored overlay and the bgUntouched
 *    lift, and the filters still texture whatever the key let through.
 *  - invert-overlap: the difference stencil must composite against the
 *    LIVE frame (a stencil over a transparent canvas is a silent no-op —
 *    see drawVisualizer), so the draw stays on the frame and the key runs
 *    as a restore pass: the pre-stencil frame is snapshotted, the stencil
 *    lands exactly like the unkeyed look, and every pixel whose backdrop
 *    misses the key is written back — the stencil survives only over the
 *    key color.
 *
 * Deterministic end to end: the mask is pure per-pixel math on the
 * snapshotted background, so the preview and every export agree
 * frame-exactly.
 */
function drawKeyedVisualizer(
  target: RenderContext,
  frame: AudioFrame,
  cfg: VisualizerConfig,
  S: number,
  transparent: boolean,
  invert: boolean,
  keyBgCanvas: HTMLCanvasElement,
  key: { r: number; g: number; b: number },
): void {
  const { ctx, width: W, height: H } = target
  const tolerance = clamp(cfg.keyTolerance ?? 10, 0, 100)
  if (invert) {
    const pre = getWork('viz:keyPre', W, H)
    const preCtx = resetWork(pre.getContext('2d')!)
    preCtx.clearRect(0, 0, W, H)
    preCtx.drawImage(ctx.canvas, 0, 0)
    drawVisualizer(target, frame, cfg, S, transparent, invert)
    const frameData = ctx.getImageData(0, 0, W, H)
    const preData = preCtx.getImageData(0, 0, W, H)
    const bgData = resetWork(keyBgCanvas.getContext('2d')!).getImageData(0, 0, W, H)
    applyVizColorKeyRestore(frameData.data, preData.data, bgData.data, key, tolerance)
    ctx.putImageData(frameData, 0, 0)
    return
  }
  const work = getWork('viz:keyLayer', W, H)
  // CPU-backed: the keyed layer is read back pixel-by-pixel below, every
  // frame — the style draws onto CPU raster and the read is a memcpy.
  const workCtx = resetWork(work.getContext('2d', { willReadFrequently: true })!)
  workCtx.clearRect(0, 0, W, H)
  const workRc: RenderContext = { ...target, ctx: workCtx }
  drawVisualizer(workRc, frame, cfg, S, transparent, false)
  // The Image style records its artwork footprint on the rc it draws into
  // — carry the record back so the camcorder's tape-frame anchor survives
  // (the same carry the stencil path does inside drawVisualizer).
  target.imageVizRect = workRc.imageVizRect
  const vizData = workCtx.getImageData(0, 0, W, H)
  const bgData = resetWork(keyBgCanvas.getContext('2d')!).getImageData(0, 0, W, H)
  applyVizColorKey(vizData.data, bgData.data, key, tolerance)
  workCtx.putImageData(vizData, 0, 0)
  ctx.drawImage(work, 0, 0)
}

/** Shared bar-color sampler: gradient sampled at a canvas point (glow tints).
 *  Radial shape: the point's distance from the canvas center picks the palette
 *  position (concentric color rings). Linear shape: the point is PROJECTED
 *  onto the gradient line, so glow tints sweep at the same angle as the fill —
 *  without this, glows always swept left→right and at 180° the "top" palette
 *  color leaked into the bottom glow. Falls back to index-based sampling when
 *  no point is given. */
function barColorAt(
  cfg: VisualizerConfig,
  frame: AudioFrame,
  index: number,
  count: number,
  at?: { x: number; y: number; W: number; H: number },
): string {
  const g = cfg.gradient
  let t = count > 1 ? index / (count - 1) : 0
  if (at) {
    if (g.shape === 'radial') {
      const maxR = Math.hypot(at.W, at.H) / 2
      t = clamp01(Math.hypot(at.x - at.W / 2, at.y - at.H / 2) / maxR)
    } else {
      // Same direction + length math as gradientLine, evaluated as a scalar
      // projection: t = 0 at the gradient line's start, 1 at its end.
      const rad = (g.angle * Math.PI) / 180
      const dx = Math.sin(rad)
      const dy = -Math.cos(rad)
      const len = Math.abs(at.W * dx) + Math.abs(at.H * dy)
      const proj = (at.x - at.W / 2) * dx + (at.y - at.H / 2) * dy
      t = clamp01(proj / len + 0.5)
    }
  }
  return sampleGradient(g.stops, t, frame.styleTime, g.cycleColors, g.cycleSpeed)
}

/**
 * Gradient fill across the whole canvas for every visualizer style: LINEAR
 * sweeps at the configured angle, RADIAL radiates from the canvas center —
 * which is what makes the Shape switch visibly restyle the coloring.
 */
function visualizerFill(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig): CanvasGradient {
  const { ctx, width: W, height: H } = rc
  const g = cfg.gradient
  if (g.shape === 'radial') {
    return buildRadialGradient(
      ctx,
      W / 2,
      H / 2,
      Math.hypot(W, H) / 2,
      g.stops,
      frame.styleTime,
      g.cycleColors,
      g.cycleSpeed,
    )
  }
  const line = gradientLine(g.angle, W, H)
  return buildGradient(
    ctx,
    line.x0,
    line.y0,
    line.x1,
    line.y1,
    g.stops,
    frame.styleTime,
    g.cycleColors,
    g.cycleSpeed,
  )
}

/* ------------------------------------ bars ---------------------------------- */

/** The 7 strip/center styles below are also reused by the Image (PNG) style
 *  as the inner visualizer (clipped to the artwork's alpha shape), so they
 *  are exported. image-viz.ts imports them — a module cycle that is safe:
 *  every cross-referenced binding is a hoisted function declaration used at
 *  call time only, never at module-evaluation time. */
export function drawBars(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const n = Math.max(1, Math.floor(cfg.barCount))
  const freq = frame.freq
  const gap = clamp01(cfg.gap)
  const slot = W / n
  const barW = Math.max(1, slot * (1 - gap))
  const maxH = H * 0.72
  const minH = 3 * S
  const radius = clamp01(cfg.roundness) * (barW / 2)
  const sens = clamp(cfg.sensitivity, 0, 3)
  // Mirror/center anchor: H * mirrorOffset (0 = top edge, 0.5 = middle, 1 = bottom).
  const anchor = H * clamp01(cfg.mirrorOffset ?? 0.5)
  // Mirror mode's copy travel: the mirrored band hangs from ONE line (the
  // true rigid flip of the whole column) and the offset dial slides that
  // line in ONE direction — 0 hangs it from the ceiling (the classic
  // full-height flip), 1 sets it at the lowest fully in-frame position.
  // The travel is exactly one maxH of headroom, so the band — and every
  // copied bar in it — stays fully on-canvas at EVERY dial position and
  // bar height, and the line never depends on the music. The old folded
  // map (|2·offset − 1|) reversed the copy's direction past the midpoint —
  // the dial read like it moved back on itself — so it's monotonic now,
  // matching the wave's copy travel (slider up = copy down). Mirror first
  // enables at 0.5, a short step below the ceiling.
  const mirrorK = clamp01(cfg.mirrorOffset ?? 0.5)
  // One canvas-space gradient for all bars → the Angle slider rotates the
  // coloring across the whole visualizer (fill is continuous in canvas space).
  const fill = visualizerFill(rc, frame, cfg)
  ctx.fillStyle = fill

  for (let i = 0; i < n; i++) {
    const v = clamp01((i < freq.length ? freq[i] : 0) * sens)
    const h = Math.max(minH, v * maxH)
    const x = i * slot + (slot - barW) / 2
    const color = barColorAt(cfg, frame, i, n, {
      x: x + barW / 2,
      y: cfg.mirror === 'center' ? anchor : H - h / 2,
      W,
      H,
    })

    if (cfg.glow) {
      ctx.shadowColor = color
      ctx.shadowBlur = 18 * S
    } else {
      ctx.shadowBlur = 0
    }

    if (cfg.mirror === 'center') {
      // Bars grow from the anchor line both ways.
      fillRoundRect(ctx, x, anchor - h, barW, h * 2, radius)
    } else {
      // Bottom bars grow up from the floor.
      fillRoundRect(ctx, x, H - h, barW, h, radius)
      if (cfg.mirror === 'mirror') {
        // Flipped copy of the bars — the whole mirrored band hangs from ONE
        // line that the offset dial slides in one direction: the ceiling at
        // 0 (the classic symmetric flip), the lowest fully in-frame position
        // at 1. Travel mirrorK·(H − maxH) reserves one max-height bar of
        // headroom, so every copied bar is fully on-canvas at EVERY dial
        // position and bar height, and the line never moves with the music
        // (the old pivot around the axis threw the copy off the frame at
        // off-center axes — the vanishing mirrored side).
        fillRoundRect(ctx, x, mirrorK * (H - maxH), barW, h, radius)
      }
    }
  }
  ctx.shadowBlur = 0
}

/* ------------------------------------ wave ---------------------------------- */

export function drawWave(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const wave = frame.wave
  const count = wave.length
  if (count < 2) return
  // Mirror/center anchor. Center: the figure grows BOTH ways from the dial's
  // axis (H * mirrorOffset), so the axis moves the figure — the intended
  // center semantics. Mirror/none: the original wave stays PINNED at the
  // canvas center, its factory position (exactly like the bars' floor) —
  // the dial never moves the original.
  const centerY =
    cfg.mirror === 'center' ? H * clamp01(cfg.mirrorOffset ?? 0.5) : H / 2
  // Mirror mode's copy travel: the mirrored line hangs from ONE center the
  // dial slides — 50% reproduces the classic symmetric fold byte-for-byte
  // (copy center = H/2, the exact mirror of the original), and away from
  // 0.5 the copy slides up/down CREATING A REAL OFFSET between the two
  // lines (up to ±0.28H). The travel is engineered like the bars': at the
  // default amplitude (amp ≤ 0.22H) the copy stays fully on-canvas at
  // EVERY dial position (0.22H headroom each way — 0.22 + 0.56·offset
  // spans 0.22H..0.78H), and at extreme Sensitivity the peaks clip the
  // frame edge gracefully — a wave line clips, it never vanishes.
  const copyCenter = H * (0.22 + 0.56 * clamp01(cfg.mirrorOffset ?? 0.5))
  const amp = Math.min(H * 0.22 * clamp(cfg.sensitivity, 0, 3), H * 0.42)
  const g = cfg.gradient
  const stroke = visualizerFill(rc, frame, cfg)

  const tracePath = (sign: number, center: number): void => {
    ctx.beginPath()
    for (let i = 0; i < count; i++) {
      const x = (i / (count - 1)) * W
      const y = center + wave[i] * amp * sign
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
  }

  ctx.lineWidth = 3 * S
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.strokeStyle = stroke
  if (cfg.glow) {
    ctx.shadowColor = sampleGradient(g.stops, 0.5, frame.styleTime, g.cycleColors, g.cycleSpeed)
    ctx.shadowBlur = 18 * S
  } else {
    ctx.shadowBlur = 0
  }

  tracePath(1, centerY)
  ctx.stroke()
  if (cfg.mirror === 'mirror') {
    // Mirror: the trace plus its vertical reflection — two mirrored lines
    // that the offset dial SEPARATES. The original rides its pinned center;
    // the copy hangs from the dialed copyCenter, so sliding the dial opens
    // a real gap between the lines (50% = the factory symmetric fold).
    tracePath(-1, copyCenter)
    ctx.stroke()
  } else if (cfg.mirror === 'center') {
    // Center: the wave FOLDS around the dial's axis — the trace plus its
    // exact mirror across centerY, two STROKED lines kissing at the axis
    // (the pre-'Mirror vs Center' look; the filled-envelope experiment read
    // as a broken solid blob, so it's back to lines). What still makes
    // center read differently from mirror: there the original is PINNED and
    // the dial slides the copy open (a real offset); here the whole
    // symmetric figure travels WITH the axis — center is a position dial,
    // mirror is a separation dial.
    tracePath(-1, centerY)
    ctx.stroke()
  }
  ctx.shadowBlur = 0
}

/* ----------------------------------- radial ---------------------------------- */

export function drawRadial(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  // The Transparency dial's layer alpha — scales the inner ring pass below,
  // which otherwise pins its own absolute globalAlpha.
  const la = visualizerLayerAlpha(cfg)
  const n = Math.max(1, Math.floor(cfg.barCount))
  const freq = frame.freq
  const cx = W / 2
  const cy = H / 2
  const baseRadius = H * 0.18
  const maxLen = H * 0.48 - baseRadius
  const rotation = frame.styleTime * 0.15
  const sens = clamp(cfg.sensitivity, 0, 3)
  const lineWidth = Math.max(2, 3 * S)

  const drawSpoke = (angle: number, len: number): void => {
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    ctx.beginPath()
    ctx.moveTo(cx + cos * baseRadius, cy + sin * baseRadius)
    ctx.lineTo(cx + cos * (baseRadius + len), cy + sin * (baseRadius + len))
    ctx.stroke()
  }

  ctx.lineWidth = lineWidth
  ctx.lineCap = 'round'
  // Angle-aware gradient across the canvas (rotates with the Angle slider).
  ctx.strokeStyle = visualizerFill(rc, frame, cfg)

  for (let i = 0; i < n; i++) {
    const t = i / n
    const angle = rotation + t * Math.PI * 2
    const v = clamp01((i < freq.length ? freq[i] : 0) * sens)
    const len = Math.min(4 * S + v * H * 0.22, maxLen)
    const color = barColorAt(cfg, frame, i, n, {
      x: cx + Math.cos(angle) * (baseRadius + len / 2),
      y: cy + Math.sin(angle) * (baseRadius + len / 2),
      W,
      H,
    })

    if (cfg.glow) {
      ctx.shadowColor = color
      ctx.shadowBlur = 18 * S
    } else {
      ctx.shadowBlur = 0
    }

    drawSpoke(angle, len)
    if (cfg.mirror === 'mirror') {
      // Reflected across the vertical axis for left/right symmetry.
      drawSpoke(Math.PI - angle, len)
    } else if (cfg.mirror === 'center') {
      // Inward copy of the same spoke.
      const cos = Math.cos(angle)
      const sin = Math.sin(angle)
      ctx.beginPath()
      ctx.moveTo(cx + cos * baseRadius, cy + sin * baseRadius)
      ctx.lineTo(cx + cos * (baseRadius - len), cy + sin * (baseRadius - len))
      ctx.stroke()
    }
  }
  ctx.shadowBlur = 0

  // Thin inner ring + center dot (signature radial look).
  const midColor = sampleGradient(
    cfg.gradient.stops,
    0.5,
    frame.styleTime,
    cfg.gradient.cycleColors,
    cfg.gradient.cycleSpeed,
  )
  ctx.globalAlpha = 0.85 * la
  ctx.lineWidth = Math.max(1, 1.5 * S)
  ctx.strokeStyle = midColor
  ctx.beginPath()
  ctx.arc(cx, cy, baseRadius * 0.82, 0, Math.PI * 2)
  ctx.stroke()
  ctx.globalAlpha = la
  ctx.fillStyle = midColor
  ctx.beginPath()
  ctx.arc(cx, cy, Math.max(2, 3.5 * S), 0, Math.PI * 2)
  ctx.fill()
}

const PARTICLE_COUNT = 90

export function drawParticles(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const cx = W / 2
  const cy = H / 2
  const g = cfg.gradient
  const sens = clamp(cfg.sensitivity, 0, 3)
  const energy = clamp01(frame.energy)
  const bass = clamp01(frame.bass)
  // Mirror family: 'mirror' gives every particle a left/right twin across
  // the canvas' vertical axis (a two-fold kaleidoscope); 'center' gives it
  // a point-reflected twin through the canvas center (the 180° opposite).
  // Pure math — deterministic in exports.
  const reflect = (cfg.mirror ?? 'none') === 'mirror'
  const pointSym = (cfg.mirror ?? 'none') === 'center'
  // Angle-aware canvas gradient — particle colors follow their position.
  const fill = visualizerFill(rc, frame, cfg)
  const midColor = sampleGradient(g.stops, 0.5, frame.styleTime, g.cycleColors, g.cycleSpeed)
  ctx.fillStyle = fill

  const dot = (dx: number, dy: number, ds: number): void => {
    ctx.shadowColor = midColor
    ctx.shadowBlur = cfg.glow ? 12 * S : 0
    ctx.beginPath()
    ctx.arc(dx, dy, ds, 0, Math.PI * 2)
    ctx.fill()
  }

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    // Seeded constants per particle — identical every frame.
    const rnd = mulberry32(i * 1013 + 7)
    const baseAngle = rnd() * Math.PI * 2
    const baseR = (0.2 + rnd() * 0.28) * H
    const speed = (rnd() - 0.5) * 0.9
    const size = (1.5 + rnd() * 2.5) * S

    const angle = baseAngle + frame.styleTime * speed * (0.2 + energy * 1.5)
    const r = baseR * (1 + bass * 0.25 * sens)
    const x = cx + Math.cos(angle) * r
    const y = cy + Math.sin(angle) * r

    dot(x, y, size)
    if (reflect) dot(2 * cx - x, y, size)
    else if (pointSym) dot(2 * cx - x, 2 * cy - y, size)
  }

  // Soft center glow reacting to overall energy.
  ctx.shadowBlur = 0
  const glowRadius = Math.max(1, H * (0.06 + energy * 0.12 * sens))
  const glowColor = midColor
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowRadius)
  glow.addColorStop(0, withAlpha(glowColor, 0.5))
  glow.addColorStop(1, withAlpha(glowColor, 0))
  ctx.fillStyle = glow
  ctx.fillRect(cx - glowRadius, cy - glowRadius, glowRadius * 2, glowRadius * 2)
}

/* ------------------------------------ blob ----------------------------------- */

/**
 * Organic audio blob — a liquid, breathing form. The spectrum is folded into
 * six zones, each driving one LOW-order harmonic (k = 2..7) around the
 * outline, which keeps the silhouette smooth and elegant instead of spiky.
 * Harmonic phases drift slowly so the deformation travels around the body,
 * an idle wobble keeps it alive in silence, and the whole shape rotates
 * gently. The body carries the full palette as a linear sweep (angle-aware)
 * or a radial center-out fade, finished with a soft aura, one halo echo, rim
 * shading, a specular highlight and a rim light. Mirror family: 'mirror'
 * redraws the whole body flipped across the vertical axis (a two-lobed
 * symmetric form), 'center' grows an inner concentric core inside the body.
 * Fully deterministic — every
 * phase derives from frame.styleTime (song time in exports, wall clock in
 * preview).
 */
export function drawBlob(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const cx = W / 2
  const cy = H / 2
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bass = clamp01(frame.bass)
  const energy = clamp01(frame.energy)
  const g = cfg.gradient
  const t = frame.styleTime

  /* ---- fold the (log) spectrum into six zones → harmonic amplitudes ---- */
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const HARMONICS = [
    { k: 2, drift: 0.55, amp: 0.5 }, // bass zone — the biggest, slowest swell
    { k: 3, drift: -0.75, amp: 0.42 },
    { k: 4, drift: 0.95, amp: 0.34 },
    { k: 5, drift: -1.15, amp: 0.26 },
    { k: 6, drift: 1.3, amp: 0.18 },
    { k: 7, drift: -1.5, amp: 0.12 }, // treble zone — fine shimmer
  ]
  const zones = new Float32Array(HARMONICS.length)
  for (let z = 0; z < HARMONICS.length; z++) {
    const a = Math.floor((z / HARMONICS.length) * len)
    const b = Math.max(a + 1, Math.floor(((z + 1) / HARMONICS.length) * len))
    let sum = 0
    for (let i = a; i < b; i++) sum += freq[i] ?? 0
    zones[z] = clamp01((sum / (b - a)) * sens)
  }

  /* ---- radial deformation at angle a: harmonics + idle breathing ---- */
  const sampleDef = (a: number): number => {
    let def = 0
    for (let z = 0; z < HARMONICS.length; z++) {
      const h = HARMONICS[z]
      def += zones[z] * h.amp * Math.cos(h.k * a + t * h.drift)
    }
    // The blob stays alive even in total silence.
    def += 0.045 * Math.sin(2 * a + t * 0.8)
    def += 0.03 * Math.sin(3 * a - t * 0.5)
    def += 0.018 * Math.sin(5 * a + t * 0.33)
    return clamp(def, -0.35, 0.6)
  }

  const baseR = H * (0.185 + bass * 0.05 * sens + energy * 0.025)
  const rot = t * 0.1

  /* ---- smooth closed spline through K samples (quadratic midpoints) ---- */
  const K = 140
  const buildPath = (scale: number): Path2D => {
    const pts: Array<[number, number]> = []
    for (let i = 0; i < K; i++) {
      const a = (i / K) * Math.PI * 2
      const r = Math.min(baseR * (1 + sampleDef(a)), H * 0.44) * scale
      const ang = a + rot
      pts.push([cx + Math.cos(ang) * r, cy + Math.sin(ang) * r])
    }
    const p = new Path2D()
    const mx = (pts[K - 1][0] + pts[0][0]) / 2
    const my = (pts[K - 1][1] + pts[0][1]) / 2
    p.moveTo(mx, my)
    for (let i = 0; i < K; i++) {
      const cur = pts[i]
      const nxt = pts[(i + 1) % K]
      p.quadraticCurveTo(cur[0], cur[1], (cur[0] + nxt[0]) / 2, (cur[1] + nxt[1]) / 2)
    }
    p.closePath()
    return p
  }

  const cMid = sampleGradient(g.stops, 0.5, t, g.cycleColors, g.cycleSpeed)
  const cHigh = sampleGradient(g.stops, 0.9, t, g.cycleColors, g.cycleSpeed)

  /* ---- soft aura behind everything (painted ONCE — it's symmetric, so
   *  the Mirror twin must never double it) ---- */
  const auraR = baseR * 2.1
  const aura = ctx.createRadialGradient(cx, cy, baseR * 0.35, cx, cy, auraR)
  aura.addColorStop(0, withAlpha(cMid, 0.2))
  aura.addColorStop(0.55, withAlpha(cMid, 0.07))
  aura.addColorStop(1, withAlpha(cMid, 0))
  ctx.fillStyle = aura
  ctx.fillRect(cx - auraR, cy - auraR, auraR * 2, auraR * 2)

  // Mirror family: 'mirror' = the blob and its left/right mirror image —
  // the whole body pass redraws flipped across the vertical axis (a
  // two-lobed symmetric form); 'center' = the blob grows from its own
  // middle — an inner concentric core rides inside the body (the family's
  // grow-from-the-axis semantic). Deterministic either way.
  const mirrorMode = cfg.mirror ?? 'none'
  const reflect = mirrorMode === 'mirror'

  /* ---- the body passes: halo echo, palette fill, rim depth, sheen and
   *  rim light. Pure local math, so it can simply run twice for Mirror. ---- */
  const paintBody = (): void => {
    /* ---- single halo echo — clean depth without a blurry mess ---- */
    ctx.fillStyle = withAlpha(cMid, 0.1)
    ctx.fill(buildPath(1.16))

    /* ---- main body: the full palette across the blob — LINEAR sweeps it at
     * the configured angle (gradient line spans the body's bounding square) so
     * the Angle slider rotates the colors; RADIAL radiates from the blob's
     * center out to its rim (stop 0 = core, stop 100 = edge). ---- */
    const bodyPath = buildPath(1)
    const bodySpan = Math.min(baseR * 1.35, H * 0.44)
    if (cfg.glow) {
      ctx.shadowColor = withAlpha(cMid, 0.8)
      ctx.shadowBlur = 30 * S
    } else {
      ctx.shadowBlur = 0
    }
    if (g.shape === 'radial') {
      ctx.fillStyle = buildRadialGradient(ctx, cx, cy, bodySpan, g.stops, t, g.cycleColors, g.cycleSpeed)
    } else {
      const line = gradientLine(g.angle, bodySpan * 2, bodySpan * 2)
      ctx.fillStyle = buildGradient(
        ctx,
        cx - bodySpan + line.x0,
        cy - bodySpan + line.y0,
        cx - bodySpan + line.x1,
        cy - bodySpan + line.y1,
        g.stops,
        t,
        g.cycleColors,
        g.cycleSpeed,
      )
    }
    ctx.fill(bodyPath)
    ctx.shadowBlur = 0

    /* ---- rim shading for sphere-like depth ---- */
    const depth = ctx.createRadialGradient(cx, cy, baseR * 0.2, cx, cy, baseR * 1.02)
    depth.addColorStop(0.6, 'rgba(0, 0, 0, 0)')
    depth.addColorStop(1, withAlpha(cHigh, 0.4))
    ctx.fillStyle = depth
    ctx.fill(bodyPath)

    /* ---- specular highlight ---- */
    const sheen = ctx.createRadialGradient(
      cx - baseR * 0.22,
      cy - baseR * 0.28,
      0,
      cx,
      cy,
      baseR * 1.1,
    )
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.26)')
    sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0.07)')
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)')
    ctx.fillStyle = sheen
    ctx.fill(bodyPath)

    /* ---- rim light ---- */
    ctx.lineWidth = Math.max(1, 1.8 * S)
    ctx.strokeStyle = withAlpha(cHigh, 0.8)
    ctx.stroke(bodyPath)
  }

  paintBody()
  if (reflect) {
    // The mirrored twin: the identical scene under a horizontal flip
    // around the blob's center — gradients and highlights flip with it.
    ctx.save()
    ctx.translate(2 * cx, 0)
    ctx.scale(-1, 1)
    paintBody()
    ctx.restore()
  } else if (mirrorMode === 'center') {
    // The inner core: the same deformation field scaled into the middle,
    // with its own halo, palette fill and rim — a nucleus the body grows
    // around (Center's grow-from-the-middle look).
    const coreScale = 0.55
    const coreSpan = Math.min(baseR * 1.35, H * 0.44) * coreScale
    ctx.fillStyle = withAlpha(cMid, 0.1)
    ctx.fill(buildPath(coreScale * 1.16))
    if (g.shape === 'radial') {
      ctx.fillStyle = buildRadialGradient(ctx, cx, cy, coreSpan, g.stops, t, g.cycleColors, g.cycleSpeed)
    } else {
      const line = gradientLine(g.angle, coreSpan * 2, coreSpan * 2)
      ctx.fillStyle = buildGradient(
        ctx,
        cx - coreSpan + line.x0,
        cy - coreSpan + line.y0,
        cx - coreSpan + line.x1,
        cy - coreSpan + line.y1,
        g.stops,
        t,
        g.cycleColors,
        g.cycleSpeed,
      )
    }
    if (cfg.glow) {
      ctx.shadowColor = withAlpha(cMid, 0.8)
      ctx.shadowBlur = 16 * S
    }
    ctx.fill(buildPath(coreScale))
    ctx.shadowBlur = 0
    ctx.lineWidth = Math.max(1, 1.4 * S)
    ctx.strokeStyle = withAlpha(cHigh, 0.8)
    ctx.stroke(buildPath(coreScale))
  }
}

/* ---------------------------------- ribbon ----------------------------------- */

/**
 * Liquid neon ribbon — the layered glow-wave poster look: a horizontal band
 * of translucent wave envelopes stacked around the canvas center, each layer
 * carrying the palette as its own drifting color sweep, finished with a
 * white-hot filament tracing the middle. The spectrum folds into a heavily
 * smoothed envelope (slightly log-spaced bins + two binomial smoothing
 * passes + quadratic midpoints), slow per-layer phase drift keeps the lobes
 * traveling like liquid, an idle triple-sine keeps it alive in total
 * silence, and the bass swells the whole band. Every number derives from
 * frame.styleTime / frame.freq — no randomness, fully deterministic in
 * exports. Mirror: 'none' = the classic symmetric ribbon (the reference
 * look), 'mirror' = additionally folded around the canvas' vertical center
 * line, 'center' = the lower half carries the phase-inverted envelope
 * (organic asymmetry). The strip joins the bars/wave/grid vertical-
 * orientation transform, so it can also run as a full-height column.
 */
const RIBBON_POINTS = 64
const RIBBON_CURVE = 96
const RIBBON_LAYERS = 4
/** Outer→inner amplitude scales — the wide soft bands sit behind, the tight
 *  saturated lobes ride in front, and the filament hugs the center. */
const RIBBON_AMP = [1.0, 0.8, 0.62, 0.45]
/** Outer→inner fill alphas — translucent bands stacking into a hot core. */
const RIBBON_ALPHA = [0.42, 0.55, 0.7, 0.88]

/** One binomial [1 4 6 4 1]/16 smoothing pass with edge clamping. */
function ribbonSmooth(src: Float32Array, dst: Float32Array): void {
  const n = src.length
  for (let i = 0; i < n; i++) {
    const a = src[Math.max(0, i - 2)] ?? 0
    const b = src[Math.max(0, i - 1)] ?? 0
    const c = src[i] ?? 0
    const d = src[Math.min(n - 1, i + 1)] ?? 0
    const e = src[Math.min(n - 1, i + 2)] ?? 0
    dst[i] = (a + 4 * b + 6 * c + 4 * d + e) / 16
  }
}

export function drawRibbon(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const g = cfg.gradient
  const sens = clamp(cfg.sensitivity, 0, 3)
  const energy = clamp01(frame.energy)
  const bass = clamp01(frame.bass)
  // The whole-layer alpha (Transparency dial) — every pass multiplies it,
  // exactly like the radial inner ring does.
  const la = visualizerLayerAlpha(cfg)
  const cy = cfg.mirror !== 'none' ? H * clamp01(cfg.mirrorOffset ?? 0.5) : H / 2
  const maxAmp = Math.min(H * 0.21 * sens * (1 + bass * 0.3), H * 0.3)
  const minAmp = 1.2 * S

  /* ---- spectrum → twice-smoothed envelope control points ---- */
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const raw = new Float32Array(RIBBON_POINTS)
  for (let i = 0; i < RIBBON_POINTS; i++) {
    // Slightly log-spaced bins — the bass owns less of the ribbon than a
    // plain linear map would give it.
    const bin = Math.min(len - 1, Math.floor(((i + 0.5) / RIBBON_POINTS) ** 1.25 * len))
    raw[i] = clamp01((freq[bin] ?? 0) * sens)
  }
  const pass1 = new Float32Array(RIBBON_POINTS)
  const env = new Float32Array(RIBBON_POINTS)
  ribbonSmooth(raw, pass1)
  ribbonSmooth(pass1, env)

  /** Envelope at x (0..1) — interpolated control points + the idle
   *  triple-sine that keeps the ribbon dancing in total silence. */
  const envAt = (x01: number): number => {
    const f = clamp01(x01) * (RIBBON_POINTS - 1)
    const i = Math.floor(f)
    const fr = f - i
    const a = env[i] ?? 0
    const b = env[Math.min(RIBBON_POINTS - 1, i + 1)] ?? 0
    const base = a + (b - a) * fr
    const idle =
      0.1 * (0.5 + 0.5 * Math.sin(x01 * 3.4 + t * 0.55)) +
      0.05 * (0.5 + 0.5 * Math.sin(x01 * 5.1 - t * 0.4))
    return base + idle
  }

  /** Horizontal fold for Mirror = 'mirror' — continuous, smooth at the seam. */
  const fold = (x01: number): number => (cfg.mirror === 'mirror' ? 1 - Math.abs(1 - 2 * x01) : x01)

  /** Layer i's amplitude at x — envelope × traveling wobble. `flip`
   *  phase-inverts the wobble (Mirror = 'center' organic bottom half). */
  const layerAmp = (x01: number, i: number, flip: boolean): number => {
    const wobble =
      0.82 +
      0.18 * Math.sin(fold(x01) * (2.2 + i * 1.7) + t * (0.5 + i * 0.23) + (i + (flip ? 0.5 : 0)) * 1.9)
    return Math.max(minAmp, envAt(fold(x01)) * wobble * RIBBON_AMP[i] * maxAmp)
  }

  /** Smooth open spline through pts (quadratic midpoints, blob's technique). */
  const traceSpline = (pts: Array<[number, number]>): void => {
    ctx.beginPath()
    ctx.moveTo(pts[0][0], pts[0][1])
    for (let k = 1; k < pts.length - 1; k++) {
      const mx = (pts[k][0] + pts[k + 1][0]) / 2
      const my = (pts[k][1] + pts[k + 1][1]) / 2
      ctx.quadraticCurveTo(pts[k][0], pts[k][1], mx, my)
    }
    const last = pts[pts.length - 1]
    ctx.lineTo(last[0], last[1])
  }

  const buildCurve = (i: number, sign: number, flip: boolean): Array<[number, number]> => {
    const pts: Array<[number, number]> = []
    for (let k = 0; k <= RIBBON_CURVE; k++) {
      const x01 = k / RIBBON_CURVE
      pts.push([x01 * W, cy + sign * layerAmp(x01, i, flip)])
    }
    return pts
  }

  /** Layer i's fill: the palette swept along the configured gradient angle,
   *  with the sampling window rotated by the layer's slow phase drift — the
   *  hues travel through the band like the reference's liquid color wash. */
  const layerFill = (i: number): CanvasGradient => {
    const phase = (i / (RIBBON_LAYERS + 1) + t * 0.035 * (i % 2 === 0 ? 1 : -1) + 1) % 1
    const line = gradientLine(g.angle, W, H)
    const gr = ctx.createLinearGradient(line.x0, line.y0, line.x1, line.y1)
    const K = 6
    for (let j = 0; j <= K; j++) {
      const p = j / K
      gr.addColorStop(p, sampleGradient(g.stops, (p + phase) % 1, t, g.cycleColors, g.cycleSpeed))
    }
    return gr
  }

  const midColor = sampleGradient(g.stops, 0.5, t, g.cycleColors, g.cycleSpeed)

  /* ---- ambient aura — the soft color wash the band glows into ---- */
  if (cfg.glow) {
    const auraR = H * 0.8
    const aura = ctx.createRadialGradient(W / 2, cy, 0, W / 2, cy, auraR)
    aura.addColorStop(0, withAlpha(midColor, 0.12 * la))
    aura.addColorStop(0.5, withAlpha(midColor, 0.05 * la))
    aura.addColorStop(1, withAlpha(midColor, 0))
    ctx.fillStyle = aura
    ctx.fillRect(W / 2 - auraR, cy - auraR, auraR * 2, auraR * 2)
  }

  /* ---- the stacked wave layers, outermost first ---- */
  for (let i = 0; i < RIBBON_LAYERS; i++) {
    const top = buildCurve(i, -1, false)
    const bottom = buildCurve(i, 1, cfg.mirror === 'center')
    const closed: Array<[number, number]> = [...top, ...bottom.slice().reverse()]
    ctx.globalAlpha = RIBBON_ALPHA[i] * la
    ctx.fillStyle = layerFill(i)
    if (cfg.glow) {
      ctx.shadowColor = withAlpha(midColor, 0.85)
      ctx.shadowBlur = 24 * S
    } else {
      ctx.shadowBlur = 0
    }
    traceSpline(closed)
    ctx.closePath()
    ctx.fill()
    ctx.shadowBlur = 0
  }

  /* ---- white-hot filament along the middle of the band ---- */
  const filament = buildCurve(RIBBON_LAYERS - 1, -1, false).map(([x, y]) => [x, cy - (cy - y) * 0.45] as [number, number])
  ctx.globalAlpha = la
  ctx.lineWidth = Math.max(1.5, 2.6 * S)
  ctx.lineCap = 'round'
  ctx.strokeStyle = `rgba(255, 255, 255, ${(0.42 + 0.4 * energy).toFixed(3)})`
  if (cfg.glow) {
    ctx.shadowColor = 'rgba(255, 255, 255, 0.9)'
    ctx.shadowBlur = 14 * S
  } else {
    ctx.shadowBlur = 0
  }
  traceSpline(filament)
  ctx.stroke()
  ctx.shadowBlur = 0
  ctx.globalAlpha = 1
}

/* ------------------------------------ grid ----------------------------------- */

/**
 * Dot-matrix equalizer (the original "Matrix" look): small round dots in a
 * square grid, one column per spectrum band. Columns light bottom-up — or
 * outward from the vertical center when Mirror = center (as in the
 * reference screenshot). Dot colors come from the angle-based canvas
 * gradient; unlit cells are skipped entirely so the background shows through.
 */
export function drawGrid(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const cols = Math.round(clamp(cfg.barCount, 8, 256))
  const marginX = W * 0.045
  const cell = (W - marginX * 2) / cols
  const rows = Math.max(4, Math.floor((H * 0.9) / cell))
  const gridW = cols * cell
  const gridH = rows * cell
  const x0 = (W - gridW) / 2
  const y0 = (H - gridH) / 2
  const sens = clamp(cfg.sensitivity, 0, 3)
  const radius = cell * (0.1 + 0.18 * clamp01(cfg.roundness)) * (1 - 0.5 * clamp01(cfg.gap))
  const freq = frame.freq
  // Mirror/center axis row: (rows-1) * mirrorOffset (0 = top row, 0.5 = middle).
  const axisRow = (rows - 1) * clamp01(cfg.mirrorOffset ?? 0.5)
  // Mirror mode's copy travel: the whole top-down reflection hangs from ONE
  // row (the true rigid flip of the grid) and the offset dial slides that
  // row in ONE direction — 0 hangs it from the ceiling (the classic copy),
  // 1 sets it 28% of the grid down toward the bars (sized like the bars'
  // travel so every dial position keeps the copied dots in view). The old
  // folded map reversed the copy past the midpoint — the dial read like it
  // moved back on itself — so it's monotonic now, matching the wave and the
  // bars. Tall columns whose copies would run past the grid's bottom edge
  // just clip there — the same way the terrain's lake runs past the frame.
  // The row never depends on the music, so no copy can wobble or pop out
  // of view.
  const mirrorD = clamp01(cfg.mirrorOffset ?? 0.5) * rows * 0.28
  const fill = visualizerFill(rc, frame, cfg)
  // The Transparency dial's layer alpha — scales the frontier-dot fade
  // below, which otherwise pins its own absolute globalAlpha.
  const la = visualizerLayerAlpha(cfg)

  ctx.fillStyle = fill

  for (let c = 0; c < cols; c++) {
    const bin = Math.min(freq.length - 1, Math.floor((c / cols) * freq.length))
    const v = clamp01((freq[bin] ?? 0) * sens)
    if (v <= 0.001) continue
    const level = v * rows

    if (cfg.glow) {
      // Sample the glow tint at the center of this column's LIT extent (not
      // the canvas middle) so it matches the dots that are actually showing —
      // e.g. at 180° the bottom-lit columns glow with their own fill color.
      let midRow: number
      if (cfg.mirror === 'none') {
        midRow = (Math.max(0, rows - 1 - level) + (rows - 1)) / 2
      } else if (cfg.mirror === 'mirror') {
        // Lit extent: the bottom-up bars plus the slid top-down copy above
        // them — sample the glow at the union's middle.
        midRow = clamp((mirrorD + rows - 1) / 2, 0, rows - 1)
      } else {
        // Center: the lit extent is symmetric around the axis.
        midRow = clamp(axisRow, 0, rows - 1)
      }
      ctx.shadowColor = barColorAt(cfg, frame, c, cols, {
        x: x0 + c * cell + cell / 2,
        y: y0 + midRow * cell + cell / 2,
        W,
        H,
      })
      ctx.shadowBlur = 7 * S
    } else {
      ctx.shadowBlur = 0
    }

    // Batch all fully-lit dots of this column into one path; the frontier
    // dot(s) fade in smoothly via globalAlpha.
    const path = new Path2D()
    const frontier: Array<{ x: number; y: number; alpha: number }> = []

    for (let r = 0; r < rows; r++) {
      // coverage: ≥1 fully lit · 0..1 frontier fade · ≤0 dark
      let coverage: number
      if (cfg.mirror === 'center') {
        coverage = level / 2 - Math.abs(r - axisRow)
      } else if (cfg.mirror === 'mirror') {
        // Bottom-up growth plus its top-down reflection. The offset dial
        // slides the whole copied silhouette (all columns hang from the one
        // mirrorD row) in ONE direction: the ceiling at 0 (the classic
        // top-down copy), 28% of the grid down at 1. The row never depends
        // on the music, so the mirrored half can never slide off the grid
        // or pop when Sensitivity moves the levels: the old pivot across
        // the axis row threw the copy off the grid at off-center axes —
        // the vanishing mirrored half.
        coverage = Math.max(level - (rows - 1 - r), r >= mirrorD ? level - (r - mirrorD) : 0)
      } else {
        coverage = level - (rows - 1 - r)
      }
      if (coverage <= 0) continue
      const x = x0 + c * cell + cell / 2
      const y = y0 + r * cell + cell / 2
      if (coverage >= 1) {
        path.moveTo(x + radius, y)
        path.arc(x, y, radius, 0, Math.PI * 2)
      } else {
        frontier.push({ x, y, alpha: coverage })
      }
    }

    ctx.fill(path)
    for (const f of frontier) {
      ctx.globalAlpha = clamp01(f.alpha) * la
      ctx.beginPath()
      ctx.arc(f.x, f.y, radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = la
  }
  ctx.shadowBlur = 0
}
/* -------------------------------- perspective -------------------------------- */

/**
 * Perspective equalizer — the "sound waveform, seamlessly looped audio
 * equalizer isolated on black solid, moving red and blue" reference look.
 * A real one-point-perspective road (x, width and height all ∝ 1/depth):
 * bars stream from the vanishing point at the right edge toward the camera,
 * bass owns the near field, treble the far texture, and the flow phase
 * derives purely from frame.styleTime so exports stay frame-exact. The
 * road is tuned LONG — chunky near pills that overflow the frame like the
 * reference, a gentle perspective squeeze (R=18) so the strip reads as one
 * long receding wall, and the Bar count dial feeds it at half weight
 * (perspective spacing eats slots: 64 bars → a 32-slot road) — and it
 * rotates with the shared Orientation switch (vertical = the road running
 * top→bottom, vanishing point at the top edge, near pills at the bottom). Its visual language:
 *
 * - STRICT two-color split at every depth — the up side is always the
 *   Up color (hot red), the down side always the Down color (electric
 *   blue). No palette sweep, no converging middle hue; only a mild depth
 *   dim so the far texture sinks into the black.
 * - Echo trails: a dimmer ghost extends past each pill's cap — filling
 *   exactly where the bar stood a moment ago (up side: vertical rib
 *   combs, down side: a dot matrix, like the reference's LED trails).
 *   Fully deterministic: the ghost's length rides a traveling wave over
 *   (styleTime, depth, slot), so identical inputs still give identical
 *   pixels.
 * - LED segment texture: fine vertical ribs inside the solid pills (near
 *   slots only — the far texture is thinner than a rib pitch), selling the
 *   LED-matrix read of the reference.
 * - Fully-rounded capsules with soft bloom, a faint idle traveling wave in
 *   silence, and a bass swell that pushes the whole road up on a hit.
 *
 * Shared dials: Bar count (road density), Orientation + Side, Gap,
 * Roundness, Glow, Horizon (the up/down meeting line), Flow speed,
 * Sensitivity, Smoothing, Transparency, Position/Size, Layer.
 */
function drawPerspective(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bass = clamp01(frame.bass)
  const la = visualizerLayerAlpha(cfg)
  const cy = H * clamp01(cfg.mirrorOffset ?? 0.5)
  // Mirror family: 'mirror' slides a faded reflection of the up bars out
  // from under the road — a red twin that is the bars' exact 1:1 flip
  // across the water line (the Mirror offset dial moves that line lower;
  // the reflection keeps the bars' true height, so it always matches
  // point for point); 'center' runs a twin road entering from the
  // left edge, so the tunnel converges dead-center, symmetric both ways.
  // 'none' is the untouched classic.
  const mirrorMode = cfg.mirror ?? 'none'
  const centerSym = mirrorMode === 'center'
  const reflect = mirrorMode === 'mirror'
  const drop = clamp01(cfg.perspMirrorDrop ?? 0) * H * 0.2
  const round = clamp01(cfg.roundness)
  const gap = clamp01(cfg.gap)
  // Strict two-color split — flat colors, depth only dims them.
  const upColor = typeof cfg.perspUp === 'string' && cfg.perspUp ? cfg.perspUp : '#ff1f1f'
  const downColor = typeof cfg.perspDown === 'string' && cfg.perspDown ? cfg.perspDown : '#1e6bff'
  const texture = clamp01(cfg.perspTexture ?? 0.45)
  const echo = clamp01(cfg.perspEcho ?? 0.55)

  /* ---- road geometry: real perspective, tuned long like the reference ----
   * Bar count feeds the road at half weight — perspective spacing eats
   * slots (they stretch apart toward the camera), so 64 bars gives the
   * reference's ~32-slot road of chunky near pills. */
  const M = Math.round(clamp(cfg.barCount * 0.5, 16, 128))
  const flow = clamp(cfg.flowSpeed ?? 0.5, 0, 1)
  const d0 = -0.16
  const R = 18 // zFar / zNear — the long read: a gentle, receding squeeze
  const XV = centerSym ? W * 0.5 : W * 1.04 // vanishing point: dead ahead in Center mode
  // x(d) = XV − A·R^(−d). Classic: A·R is sized so x(1) = 0.93W — the road
  // sweeps the whole canvas. Center: the near edge lands just past the
  // right edge and the far end a hair past the middle (the twin road
  // paints the mirrored left half, so the tunnel fills the canvas).
  const A = centerSym ? XV - W * 1.06 : (XV - W * 0.93) * R
  const HNEAR = H * 2.45 // height at depth 0, amp = 1 — the near pills overflow
  const WNEAR = W * 0.34 // width ceiling at depth 0 (spacing usually binds first)
  const phase = (t * flow * 2) % 1

  const depthAt = (p: number): number => d0 + (1 - d0) * p
  const xAt = (d: number): number => XV - A * Math.pow(R, -d)

  const xs = new Float64Array(M)
  const ws = new Float64Array(M)
  const hs = new Float64Array(M)
  const dNs = new Float64Array(M)
  const ps = new Float64Array(M)
  for (let j = 0; j < M; j++) {
    const p = ((((j - phase) % M) + M) % M) / M
    const d = depthAt(p)
    ps[j] = p
    dNs[j] = (d - d0) / (1 - d0)
    xs[j] = xAt(d)
    // Frequency bin — bass near, treble far, slightly log-spaced. An idle
    // traveling wave keeps the road breathing in total silence.
    const bin = Math.min(len - 1, Math.floor(Math.pow(dNs[j], 1.12) * len))
    const amp0 = clamp01((freq[bin] ?? 0) * sens)
    const idle = 0.05 + 0.04 * Math.sin(dNs[j] * 16.5 - t * 1.9) + 0.025 * Math.sin(dNs[j] * 27.3 + t * 1.25)
    const amp = Math.max(amp0, idle)
    hs[j] = HNEAR * Math.pow(R, -d) * (0.085 + 0.915 * amp) * (1 + bass * 0.22)
    const dxFar = xs[(j + 1) % M] - xs[j]
    const dxNear = xs[j] - xs[(j - 1 + M) % M]
    // |·| — the Center road runs A < 0 (x decreases with depth), so the
    // raw deltas are negative there; the gap itself is what matters.
    const spacing = Math.abs(dxFar > 0 ? dxFar : dxNear)
    ws[j] = Math.min(WNEAR * Math.pow(R, -d), spacing * (1 - gap * 0.85))
  }

  /** Solid capsule pass, shared by both sides. */
  const pill = (
    x: number,
    w: number,
    h: number,
    sign: number,
    color: string,
    alpha: number,
    base: number = cy,
  ): void => {
    if (w <= 0.05 || h <= 0.05) return
    ctx.globalAlpha = alpha
    ctx.fillStyle = color
    if (cfg.glow) {
      ctx.shadowColor = color
      ctx.shadowBlur = w * 1.1 + 2 * S
    } else {
      ctx.shadowBlur = 0
    }
    const r = (w / 2) * (0.25 + 0.75 * round)
    fillRoundRect(ctx, x - w / 2, sign < 0 ? base - h : base, w, h, r)
    ctx.fill()
    ctx.shadowBlur = 0
  }

  /**
   * Echo ghost — the extension region beyond the pill's cap (up: from the
   * cap upward, down: from the cap downward), i.e. where the bar stood a
   * moment ago. Length rides a deterministic traveling wave, so the trails
   * breathe and slide as the road streams, like the reference's looping
   * history. Up side draws vertical rib combs; down side draws the LED dot
   * matrix. Both fade to nothing at their far end.
   */
  const drawEcho = (x: number, w: number, h: number, j: number, sign: number, color: string, fade: number): void => {
    if (echo <= 0.01 || w < 1.5) return
    // Where the bar "stood a moment ago": 0..1.35× beyond the current cap.
    const wave01 = 0.5 + 0.5 * Math.sin(t * 2.2 + dNs[j] * 13.0 + ps[j] * Math.PI * 4)
    const extra = h * echo * (0.25 + 1.1 * wave01)
    if (extra < 0.5) return
    const alpha = 0.32 * echo * fade
    const capY = sign < 0 ? cy - h : cy + h // pill's outer edge
    const farY = sign < 0 ? capY - extra : capY + extra
    // Clip the trail to what's on screen (near bars can overflow hard).
    const fromY = capY
    const toY = sign < 0 ? Math.max(farY, -2) : Math.min(farY, H + 2)
    if (Math.abs(toY - fromY) < 0.5) return
    if (sign < 0) {
      // Up side — vertical rib combs: 4 thin stripes in the bar color.
      const n = 4
      const sw = (w / n) * 0.55
      const grad = ctx.createLinearGradient(0, fromY, 0, toY)
      grad.addColorStop(0, color)
      grad.addColorStop(1, withAlpha(color, 0))
      ctx.globalAlpha = alpha * la
      ctx.fillStyle = grad
      for (let k = 0; k < n; k++) {
        const xr = x - w / 2 + (w * (k + 0.5)) / n - sw / 2
        ctx.fillRect(xr, Math.min(fromY, toY), sw, Math.abs(toY - fromY))
      }
    } else {
      // Down side — LED dot matrix: chunky cells fading toward the tip.
      const cell = Math.max(2.5 * S, w / 3.2)
      const cols = Math.max(1, Math.floor(w / cell))
      const rows = Math.min(160, Math.ceil(Math.abs(toY - fromY) / cell))
      const x0 = x - (cols * cell) / 2
      const y0 = Math.min(fromY, toY)
      for (let r = 0; r < rows; r++) {
        const ry = y0 + r * cell
        const k = 1 - r / rows // fade toward the tip
        ctx.globalAlpha = alpha * la * (0.35 + 0.65 * k)
        ctx.fillStyle = color
        for (let c = 0; c < cols; c++) {
          ctx.fillRect(x0 + c * cell + cell * 0.2, ry + cell * 0.2, cell * 0.6, cell * 0.6)
        }
      }
    }
  }

  /** LED segment ribs inside a solid pill (near slots only). */
  const drawRibs = (x: number, w: number, h: number, sign: number, base: number = cy): void => {
    if (texture <= 0.03 || w < 5) return
    ctx.globalAlpha = 0.22 * texture * la
    ctx.fillStyle = '#000000'
    const n = 4 // ~4 LED segments across a near pill
    const sw = Math.max(1, w * 0.07)
    for (let k = 1; k < n; k++) {
      const xr = x - w / 2 + (w * k) / n - sw / 2
      const yTop = sign < 0 ? base - h : base
      ctx.fillRect(xr, yTop + h * 0.08, sw, h * 0.84)
    }
  }

  // Painter's order: far first, near last (near pills overlap the far
  // texture, exactly like the reference). Center mode paints the road
  // twice — the twin enters from the left edge, so the tunnel converges
  // dead-center with both halves filled.
  const order = Array.from({ length: M }, (_, j) => j).sort((a, b) => dNs[b] - dNs[a])
  const paintRoad = (flip: boolean): void => {
    for (const j of order) {
      const x = flip ? W - xs[j] : xs[j]
      const w = ws[j]
      if (x + w < -2 || x - w > W + 2) continue
      const h = hs[j]
      const dN = dNs[j]
      const fade = 1 - 0.38 * dN // far texture sinks gently into the black
      // Echo first (it lives behind the solid pill, beyond its cap).
      drawEcho(x, w, h, j, -1, upColor, fade)
      drawEcho(x, w, h, j, 1, downColor, fade)
      pill(x, w, h, -1, upColor, la * fade)
      drawRibs(x, w, h, -1)
      if (reflect) {
        // The reflection: the up bar's TRUE 1:1 mirror across the water
        // line (cy + drop) — a bar spanning [cy − h, cy] flips to
        // [cy + 2·drop, cy + 2·drop + h], gap and all, so the twin always
        // matches its bar exactly. A touch wider than its bar so a red
        // fringe peeks around the blue even at 0, and faded to half
        // strength so it reads as wet pavement.
        pill(x, w * 1.18, h, 1, upColor, la * fade * 0.5, cy + 2 * drop)
      }
      pill(x, w, h, 1, downColor, la * fade)
      drawRibs(x, w, h, 1)
    }
  }
  paintRoad(false)
  if (centerSym) paintRoad(true)
  ctx.shadowBlur = 0
  ctx.globalAlpha = la
}

/* ---------------------------------- Terrain ---------------------------------- */

/**
 * Terrain — the 3D wireframe landscape. A perspective ground-plane mesh of
 * spectrum ridges rolling toward the camera: real pinhole projection with
 * geometric depth steps (u = focal / z, so the rows bunch at the horizon
 * exactly like a receding ground plane), columns converging on the
 * vanishing point, and row heights riding the music with bass near the
 * camera and treble far — the same bin mapping the road uses. The whole
 * surface streams toward the viewer with the Flow speed dial, the palette
 * sweeps left→right across the columns, and depth fog sinks the far rows
 * into the black. Deterministic: every height is a pure function of
 * (column, depth-row, styleTime) — smooth value noise + traveling phases,
 * no stored history — so exports render frame-exact pixels.
 *
 * Visual language:
 * - Solid earth: each depth row fills the band between its ridge line and
 *   the flat ground below it (the Fill dial; 0 = the pure wireframe).
 *   Painter's order far → near makes the fills double as the occlusion.
 * - Glow underlay: the near rows get one soft shadowed stroke behind the
 *   crisp lines (a single stroke per row — cheap, unlike per-segment blur).
 * - Wireframe: ridge lines stroked with the per-column palette color; faint
 *   column curtains run into the depth and sell the 3D grid.
 * - Idle: in total silence a slow rolling-hills wave keeps it alive.
 *
 * Shared dials: Bar count (feeds the columns at 3/4 weight), Orientation +
 * Side, Horizon (the vanishing line), Flow speed, Glow, Sensitivity,
 * Smoothing, Transparency, Position/Size, Layer — plus the full Gradient
 * palette (this style sweeps it across the columns, unlike the road's
 * strict two-color split).
 */
function drawTerrain(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bass = clamp01(frame.bass)
  const la = visualizerLayerAlpha(cfg)
  const hy = H * clamp01(cfg.mirrorOffset ?? 0.5) // the vanishing line (Horizon dial)
  const flow = clamp(cfg.flowSpeed ?? 0.5, 0, 1)
  const fill = clamp01(cfg.terrainFill ?? 0.4)
  // Mirror family: 'mirror' keeps the range at its FULL height (the near
  // rows run past the bottom edge exactly like None mode — deeper Horizon
  // settings stretch the landscape longer across the frame) and lays a
  // true lake under it: the whole above-water landscape flipped across ONE
  // water line, the land CLIPPED at that line (below it there is only the
  // reflection — never dimmed strokes tangling with the mirrored hills),
  // so the copy reads as a mirror; 'center' grows the range symmetrically
  // around each row's ground line with its OWN hills below (a
  // phase-shifted noise field), so the two modes read completely differently.
  const mirrorMode = cfg.mirror ?? 'none'
  const centerSym = mirrorMode === 'center'
  const reflect = mirrorMode === 'mirror'

  // Mesh density — columns ride Bar count at 3/4 weight (a near edge denser
  // than ~128 lines turns to mush); rows are fixed at a good depth read.
  const COLS = Math.round(clamp(cfg.barCount * 0.75, 24, 128))
  const ROWS = 22

  /* ---- pinhole projection ----
   * u = focal / z with GEOMETRIC depth steps (each row sits a constant
   * world-ratio deeper: the road's spacing family). u decays from 1 at the
   * near edge to uFar at the horizon, so screen gaps shrink toward the
   * horizon — real receding-ground bunching. The camera rides at world
   * height CAM above the ground so the near edge lands just past the bottom
   * edge; world peaks reach HPEAK (screen height at u = 1). */
  const uFar = 1 / 9
  const uAt = (r: number): number => Math.pow(uFar, 1 - r / ROWS) // r: 0 far → ROWS near
  const CAM = H * 1.12 - hy
  const XW = W * 0.78 // world half-width — the near edge overflows the sides
  const HPEAK = H * 0.3

  // Smooth value noise over a hashed integer lattice — pure, so identical
  // (column, v) always yields the same hill. Two octaves for ridge character.
  const hash2 = (ix: number, iy: number): number => {
    const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453
    return s - Math.floor(s)
  }
  const noise2 = (x: number, y: number): number => {
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    const fx = x - ix
    const fy = y - iy
    const sx = fx * fx * (3 - 2 * fx)
    const sy = fy * fy * (3 - 2 * fy)
    const a = hash2(ix, iy)
    const b = hash2(ix + 1, iy)
    const c = hash2(ix, iy + 1)
    const d = hash2(ix + 1, iy + 1)
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy
  }

  // Palette swept left→right across the columns (the Gradient section shows
  // for this style — same sampler the bars use).
  const colColor = (c: number): string => barColorAt(cfg, frame, c, COLS)

  // Per-row audio: bass near the camera, treble far (the road's bin map).
  // The idle wave varies with column AND depth so silent hills still roll.
  const rowAmp = (r: number, c: number): number => {
    const dN = 1 - r / ROWS
    const bin = Math.min(len - 1, Math.floor(Math.pow(dN, 1.12) * len))
    const amp0 = clamp01((freq[bin] ?? 0) * sens)
    const idle =
      0.06 +
      0.05 * Math.sin(c * 0.31 + (ROWS - r) * 0.42 - t * 1.35) +
      0.03 * Math.sin(c * 0.13 - (ROWS - r) * 0.71 + t * 0.85)
    return Math.max(amp0, idle)
  }

  /** World-space elevation at (depth row, column). The noise field flows:
   *  v = distance-from-camera minus a flow phase, so as t advances the same
   *  hill lands on nearer rows — the terrain streams toward the viewer. */
  const worldH = (r: number, c: number): number => {
    const v = (ROWS - r) * 0.42 - t * flow * 2.2
    const n = noise2(c * 0.33, v) * 0.72 + noise2(c * 0.71 + 37.2, v * 1.9 + 11.4) * 0.28
    return HPEAK * (0.12 + 0.88 * rowAmp(r, c)) * (0.22 + 0.78 * n) * (1 + bass * 0.25)
  }

  /** The Center mode's underside elevation: the SAME amplitude envelope
   *  (rowAmp drives both halves with the same band energy) over a
   *  phase-shifted noise field, so the lower hills are the terrain's own —
   *  an organic inverted range, not the mirror's copy. */
  const worldHLow = (r: number, c: number): number => {
    const v = (ROWS - r) * 0.42 - t * flow * 2.2
    const n = noise2(c * 0.33 + 137.1, v + 71.3) * 0.72 + noise2(c * 0.71 + 91.2, v * 1.9 + 5.8) * 0.28
    return HPEAK * (0.12 + 0.88 * rowAmp(r, c)) * (0.22 + 0.78 * n) * (1 + bass * 0.25)
  }

  // Precompute the mesh's screen positions (world height × u = screen rise).
  // rowTop[r] = the row's highest ridge point (min screen y) — the lake's
  // fully-submerged test.
  const px = new Float64Array((ROWS + 1) * COLS)
  const py = new Float64Array((ROWS + 1) * COLS)
  const gy = new Float64Array(ROWS + 1)
  const rowTop = new Float64Array(ROWS + 1)
  for (let r = 0; r <= ROWS; r++) {
    const u = uAt(r)
    gy[r] = hy + CAM * u
    let top = Infinity
    for (let c = 0; c < COLS; c++) {
      const xw = (c / (COLS - 1) - 0.5) * 2 * XW
      const idx = r * COLS + c
      px[idx] = W / 2 + xw * u
      py[idx] = gy[r] - worldH(r, c) * u
      if (py[idx] < top) top = py[idx]
    }
    rowTop[r] = top
  }

  /* ---- Mirror mode: a true lake on its own axis ----
   * Folding each row across its OWN ground line interleaves ghost ridges
   * with the hills — the far rows bunch at the horizon and their copies
   * stack between them, so the reflection reads as layered strokes, not a
   * mirror. A lake needs ONE water line: the reflection is the whole
   * above-water landscape flipped across a single line the dial controls,
   * so land and lake match point for point and the copy reads as water.
   * The range keeps its FULL height (the near rows run past the bottom
   * edge exactly like None mode, and deeper Horizon settings stretch the
   * landscape longer — the lengthening the old compressed shore squashed
   * away), so the water line cuts THROUGH the range — and the land is
   * CLIPPED at it, never dimmed: ridges end at the shore (a fully
   * submerged segment draws nothing, a crossing one truncates at the
   * exact crossing), so below the line there is ONLY the reflection.
   * Dimmed submerged strokes used to tangle with the mirrored hills under
   * the surface — the "overlap in a weird way"; a lake hides what it
   * covers. The factory line sits 72% down the canvas (the same on-canvas
   * anchor the old compressed shore ended at); the dial slides ONLY the
   * line. Positive sinks it toward the bottom edge — the lake shrinks
   * toward a sliver (the flipped peaks may honestly run past the bottom
   * edge, like a real lake bigger than the frame) and the drowned
   * foreground resurfaces. Negative raises it INTO the range — high
   * water: the flooded foothills vanish under the surface and the lake
   * reflects the peaks still above the line, the travel spanning the dry
   * land's full height (stopping just short of the highest ridge so
   * something dry always remains to reflect). Center mode keeps the
   * full-height range and pins its fold to the ground line; its dial
   * (Spread) scales how deep the range's own underside grows. Pure math
   * → deterministic. */
  const dropV = clamp(cfg.terrainMirrorDrop ?? 0, -1, 1)
  const spread = centerSym ? 1 + dropV : 1
  let rpy: Float64Array | null = null
  let waterY = 0
  if (reflect) {
    // The factory water line: 72% down the canvas at the default horizon —
    // the anchor the old compressed shore ended at. Raising the Horizon
    // (the lengthening direction) keeps the line there so the whole gain
    // goes to dry land; lowering it rides the span instead (35.5% of the
    // range stays dry) so the distant landscape never drowns completely.
    const base = Math.max(H * 0.72, hy + (gy[ROWS] - hy) * 0.355)
    // The dry land's top — the negative travel must always leave something
    // above the line to reflect.
    let topY = Infinity
    for (let i = 0; i < py.length; i++) topY = Math.min(topY, py[i])
    const dry = Math.max(1e-6, base - topY)
    waterY =
      dropV >= 0
        ? base + dropV * (H - base) * 0.85
        : Math.max(base + dropV * Math.max(H * 0.02, dry - H * 0.02), topY + H * 0.01)
    // The exact 1:1 flip across the water line; points below the line
    // (submerged) fold flat onto it — the reflection fills rely on that
    // clamp so the lake never paints above its own surface.
    rpy = new Float64Array(py.length)
    for (let i = 0; i < py.length; i++) rpy[i] = 2 * waterY - Math.min(py[i], waterY)
  }

  /** The lower half's screen Y at (row, col): the lake reflection in Mirror
   *  mode (the whole range flipped across the single water line), the
   *  organic underside in Center mode at the Spread dial's depth. */
  const lowY = (r: number, c: number): number => {
    if (centerSym) return gy[r] + worldHLow(r, c) * uAt(r) * spread
    return rpy ? rpy[r * COLS + c] : py[r * COLS + c]
  }

  const rowPath = (r: number): void => {
    ctx.beginPath()
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c
      if (c === 0) ctx.moveTo(px[idx], py[idx])
      else ctx.lineTo(px[idx], py[idx])
    }
  }

  /** The land fill's top edge: every ridge point clamped onto the water
   *  line in mirror mode — dry points keep their y, submerged points sit
   *  ON the shore — so a row's band fills only its dry pocket and never
   *  paints under the water. None/center: the raw path. */
  const rowFillPath = (r: number): void => {
    ctx.beginPath()
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c
      const y = reflect ? Math.min(py[idx], waterY) : py[idx]
      if (c === 0) ctx.moveTo(px[idx], y)
      else ctx.lineTo(px[idx], y)
    }
  }

  /** The ridge as a STROKE clipped to the dry side of the water line in
   *  mirror mode: dry points in order, ending at the exact crossing where
   *  the ridge dives under (linear interp on the segment) — clamping
   *  would paint a flat run ALONG the shore instead of ending at the dive
   *  point. False when the row is fully submerged. */
  const rowDryPath = (r: number): boolean => {
    if (!reflect) {
      rowPath(r)
      return true
    }
    ctx.beginPath()
    let open = false
    for (let c = 0; c < COLS; c++) {
      const idx = r * COLS + c
      const y = py[idx]
      if (y >= waterY) {
        if (open && c > 0) {
          const yp = py[idx - 1]
          const f = (waterY - yp) / Math.max(1e-9, y - yp)
          ctx.lineTo(px[idx - 1] + (px[idx] - px[idx - 1]) * f, waterY)
        }
        break
      }
      if (!open) {
        ctx.moveTo(px[idx], y)
        open = true
      } else ctx.lineTo(px[idx], y)
    }
    return open
  }

  // Pass 1 — solid earth: each row fills its ridge-to-ground band, far →
  // near, so nearer bands overlap farther ones like real hills. Center
  // mode fills the symmetric band between the ridge and its mirror below
  // the ground line instead.
  if (fill > 0.01) {
    for (let r = 0; r <= ROWS; r++) {
      const dN = 1 - r / ROWS
      const fade = 1 - 0.68 * dN
      // Mirror lake: the land is CLIPPED at the water line, not dimmed —
      // a fully submerged row fills nothing, a crossing row fills only
      // its dry pocket (the ridge clamps onto the shore), so no submerged
      // earth ever paints under the reflection.
      const submerged = reflect && rowTop[r] >= waterY
      if (!submerged) {
        rowFillPath(r)
        if (centerSym) {
          for (let c = COLS - 1; c >= 0; c--) {
            ctx.lineTo(px[r * COLS + c], lowY(r, c))
          }
        } else {
          const ground = reflect ? Math.min(gy[r], waterY) : gy[r]
          ctx.lineTo(px[r * COLS + COLS - 1], ground)
          ctx.lineTo(px[r * COLS], ground)
        }
        ctx.closePath()
        ctx.globalAlpha = la * fill * fade
        ctx.fillStyle = withAlpha(colColor(COLS >> 1), 0.24)
        ctx.fill()
        if (reflect) {
          // The lake: the same band flipped across the water line, faded
          // so it reads as water. Far rows sit highest above the line, so
          // their inverted bands land deepest — an upside-down range.
          ctx.beginPath()
          for (let c = 0; c < COLS; c++) {
            const idx = r * COLS + c
            if (c === 0) ctx.moveTo(px[idx], lowY(r, c))
            else ctx.lineTo(px[idx], lowY(r, c))
          }
          // The row's ground edge flips too — clamped at the line for
          // submerged rows, so the lake never paints above its own
          // surface.
          const flipGy = 2 * waterY - Math.min(gy[r], waterY)
          ctx.lineTo(px[r * COLS + COLS - 1], flipGy)
          ctx.lineTo(px[r * COLS], flipGy)
          ctx.closePath()
          ctx.globalAlpha = la * fill * fade * 0.55
          ctx.fill()
        }
      }
    }
  }

  // Pass 2 — column curtains: faint lines running into the depth at every
  // few columns; they converge on the vanishing point and sell the grid.
  const colStep = Math.max(1, Math.round(COLS / 18))
  ctx.lineWidth = Math.max(1, 1.05 * S)
  ctx.globalAlpha = la * 0.15
  for (let c = 0; c < COLS; c += colStep) {
    ctx.beginPath()
    for (let r = 0; r <= ROWS; r++) {
      const idx = r * COLS + c
      // Mirror: the real curtain dives at the shore too — everything
      // deeper is under the lake (the reflected copy below stops at the
      // same point, so the pair stays symmetric about the line).
      if (reflect && py[idx] >= waterY) break
      if (r === 0) ctx.moveTo(px[idx], py[idx])
      else ctx.lineTo(px[idx], py[idx])
    }
    ctx.strokeStyle = colColor(c)
    ctx.stroke()
    if (centerSym || reflect) {
      // The lower copy: Center's own hills below the ground line, or the
      // lake's inverted range below the water line. The reflected curtain
      // STOPS at the first submerged point — everything deeper would clamp
      // onto the water line, and every curtain's clamped tail would pile
      // into one solid stripe across the lake.
      ctx.beginPath()
      let open = false
      for (let r = 0; r <= ROWS; r++) {
        const idx = r * COLS + c
        if (reflect && py[idx] >= waterY) break
        if (!open) {
          ctx.moveTo(px[idx], lowY(r, c))
          open = true
        } else ctx.lineTo(px[idx], lowY(r, c))
      }
      ctx.stroke()
    }
  }

  // Pass 3 — glow underlay: one soft shadowed stroke per near row (cheap —
  // ~14 shadowed strokes), sitting behind the crisp ridge lines.
  if (cfg.glow) {
    const mid = colColor(COLS >> 1)
    ctx.strokeStyle = mid
    ctx.shadowColor = mid
    ctx.shadowBlur = 13 * S
    ctx.lineWidth = 3 * S
    ctx.globalAlpha = la * 0.42
    for (let r = Math.floor(ROWS * 0.35); r <= ROWS; r++) {
      // Mirror: the glow clips at the shore with the ridges (a glowing
      // line sweeping through the lake was part of the overlap mess).
      if (rowDryPath(r)) ctx.stroke()
    }
    ctx.shadowBlur = 0
  }

  // Pass 4 — the crisp ridge lines: per-segment palette colors, fog-dimmed
  // with depth, thinner as they recede. Center/mirror modes add the lower
  // copy: the symmetric range's underside, or the lake reflection.
  for (let r = 0; r <= ROWS; r++) {
    const dN = 1 - r / ROWS
    const fade = 1 - 0.62 * dN
    ctx.lineWidth = Math.max(1, (1.7 - 0.95 * dN) * S)
    ctx.globalAlpha = la * fade
    for (let c = 0; c < COLS - 1; c++) {
      const i0 = r * COLS + c
      const x0 = px[i0]
      const x1 = px[i0 + 1]
      const y0 = py[i0]
      const y1 = py[i0 + 1]
      // Mirror: the land side is CLIPPED at the water line — a segment
      // fully under the surface draws nothing (dimmed strokes used to
      // tangle with the mirrored hills below the shore), a crossing one
      // truncates at the exact shore point. None/center: the raw segment.
      const dry0 = !reflect || y0 < waterY
      const dry1 = !reflect || y1 < waterY
      if (dry0 || dry1) {
        let lx0 = x0
        let ly0 = y0
        let lx1 = x1
        let ly1 = y1
        if (!dry0 || !dry1) {
          const g = (waterY - y0) / (y1 - y0)
          const shoreX = x0 + (x1 - x0) * g
          if (dry0) {
            lx1 = shoreX
            ly1 = waterY
          } else {
            lx0 = shoreX
            ly0 = waterY
          }
        }
        ctx.beginPath()
        ctx.moveTo(lx0, ly0)
        ctx.lineTo(lx1, ly1)
        ctx.strokeStyle = colColor(c)
        ctx.stroke()
        if (centerSym || reflect) {
          // Center: the underside's own segment at full strength. Mirror:
          // the lake reflection, faded to half strength so it reads as
          // water — the dry endpoints flip across the line, and a crossing
          // segment's wet end snaps onto the line at the SAME shore point
          // the land truncates at, so the pair meets point for point on
          // the water (a fully submerged segment mirrors nothing).
          ctx.globalAlpha = la * fade * (reflect ? 0.55 : 1)
          ctx.beginPath()
          if (centerSym) {
            ctx.moveTo(px[i0], lowY(r, c))
            ctx.lineTo(px[i0 + 1], lowY(r, c + 1))
          } else {
            let shoreX = 0
            if (!dry0 || !dry1) {
              const g = (waterY - y0) / (y1 - y0)
              shoreX = x0 + (x1 - x0) * g
            }
            ctx.moveTo(dry0 ? x0 : shoreX, dry0 ? 2 * waterY - y0 : waterY)
            ctx.lineTo(dry1 ? x1 : shoreX, dry1 ? 2 * waterY - y1 : waterY)
          }
          ctx.stroke()
        }
        ctx.globalAlpha = la * fade
      }
    }
  }
}

/* ---------------------------------- serato ----------------------------------- */

/**
 * Serato — the turntable strip. The whole song's amplitude waveform scrolls
 * under a fixed needle (dead center): past to the left, future to the right,
 * exactly like the DJ deck's main wave. Columns are colored Serato-style —
 * bassy passages print green, crisp ones yellow→red→pink (mapped from the
 * track's own zero-crossing rate), or the palette/solid modes. The envelope
 * comes from the decoded PCM (see serato.ts) so preview and export show the
 * identical scroll; while no envelope is ready the strip shows its needle
 * placeholder. Every value derives from frame.time + the envelope →
 * deterministic exports.
 */
function drawSerato(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const stripH = H * clamp(cfg.seratoHeight ?? 0.62, 0.3, 1)
  const cy = H / 2
  const cx = W / 2
  const half = stripH / 2
  const env = currentSeratoEnvelope()

  if (!env || env.peak.length === 0) {
    // Placeholder — needle + dim center line while the track decodes or no
    // audio is loaded yet. Same deterministic shape every frame.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)'
    ctx.fillRect(cx - S, cy - half, 2 * S, stripH)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)'
    ctx.fillRect(0, cy - S / 2, W, S)
    return
  }

  const winSec = clamp(cfg.seratoWindow ?? 12, 4, 30)
  const t0 = frame.time - winSec / 2
  const cps = env.columnsPerSec
  const cols = env.peak.length
  const loudRef = env.loudRef > 1e-4 ? env.loudRef : 1
  const sens = clamp(cfg.sensitivity ?? 1, 0.1, 3)
  const colors = cfg.seratoColors ?? 'rainbow'
  const roundness = clamp01(cfg.roundness ?? 0)

  // Chunky Serato columns: a 3px bar + 1px gap slot at 720p, scaled for
  // export resolutions. Each slot aggregates the envelope columns it covers
  // (max peak — transients must not vanish at deep zoom-outs).
  const slot = Math.max(2, Math.round(4 * S))
  const barW = Math.max(1, slot - Math.max(1, Math.round(S)))
  const nSlots = Math.max(1, Math.ceil(W / slot))

  const glow = !!cfg.glow
  const grad = cfg.gradient
  const firstColor = sampleGradient(grad.stops, 0, 0, false, 0)

  // Column index range covered by slot i — shared by both passes.
  const colRange = (i: number): [number, number] => {
    const a = Math.floor((t0 + (i * slot * winSec) / W) * cps)
    const b = Math.ceil((t0 + (((i + 1) * slot) / W) * winSec) * cps)
    return [Math.max(0, a), Math.min(cols, Math.max(a + 1, b))]
  }

  // Aggregate per slot once: peak (max) + brightness (mean ZCR) + the
  // slot's first column (the deterministic hue-jitter seed).
  const peaks = new Float32Array(nSlots)
  const brights = new Float32Array(nSlots)
  const firsts = new Int32Array(nSlots)
  for (let i = 0; i < nSlots; i++) {
    const [a, b] = colRange(i)
    let peak = 0
    let zsum = 0
    for (let c = a; c < b; c++) {
      if (env.peak[c] > peak) peak = env.peak[c]
      zsum += env.zcr[c]
    }
    peaks[i] = peak
    brights[i] = b > a ? zsum / (b - a) : 0
    firsts[i] = a
  }

  const drawPass = (alphaScale: number, heightScale: number): void => {
    for (let i = 0; i < nSlots; i++) {
      const ampN = clamp(peaks[i] / loudRef, 0, 1)
      if (ampN <= 0.004) continue
      const h = Math.min(half, Math.sqrt(ampN) * half * sens * heightScale)
      if (h < 0.5) continue
      const x = i * slot
      let color: string
      if (colors === 'rainbow') {
        const b = clamp01(brights[i] / 0.12)
        // Serato's spectral sweep: green (bassy) → yellow → red → pink.
        const hue =
          b < 0.4
            ? 140 - 90 * (b / 0.4)
            : 50 - 90 * ((b - 0.4) / 0.6) // 50 → −40 (≡ 320, magenta)
        const jitter = (mulberry32(firsts[i] + 0x9e37)() - 0.5) * 18
        const hueJ = ((hue + jitter) % 360 + 360) % 360
        const light = (0.32 + 0.38 * ampN) * alphaScale
        color = `hsl(${hueJ.toFixed(0)}, 90%, ${(clamp01(light) * 100).toFixed(0)}%)`
      } else if (colors === 'palette') {
        color = sampleGradient(
          grad.stops,
          (x + slot / 2) / W,
          frame.styleTime,
          grad.cycleColors,
          grad.cycleSpeed,
        )
      } else {
        color = firstColor
      }
      ctx.fillStyle = color
      const bh = h * 2
      const y = cy - h
      if (roundness > 0.01) {
        ctx.beginPath()
        const r = Math.min(roundness * barW * 0.5, barW / 2, bh / 2)
        if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, barW, bh, r)
        else roundRectFallback(ctx, x, y, barW, bh, r)
        ctx.fill()
      } else {
        ctx.fillRect(x, y, barW, bh)
      }
    }
  }

  // Bloom pass first (the Serato wave has a slight halo), then the core.
  if (glow) {
    const prevAlpha = ctx.globalAlpha
    ctx.globalAlpha = prevAlpha * 0.3
    drawPass(0.85, 1.4)
    ctx.globalAlpha = prevAlpha
  }
  drawPass(1, 1)

  // The needle — a white blade dead center with small deck flags top and
  // bottom, riding over the strip like the turntable's tonearm marker.
  const needleW = Math.max(2, 2 * S)
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
  ctx.fillRect(cx - needleW / 2, cy - half, needleW, stripH)
  const flagW = Math.max(6, 10 * S)
  const flagH = Math.max(6, 10 * S)
  ctx.beginPath()
  ctx.moveTo(cx - needleW / 2 - flagW, cy - half)
  ctx.lineTo(cx + needleW / 2, cy - half)
  ctx.lineTo(cx + needleW / 2, cy - half + flagH)
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(cx + needleW / 2 + flagW, cy + half)
  ctx.lineTo(cx - needleW / 2, cy + half)
  ctx.lineTo(cx - needleW / 2, cy + half - flagH)
  ctx.closePath()
  ctx.fill()
}

/* ---------------------------------- sphere ----------------------------------- */

/**
 * Sphere — a 3D dot-matrix planet. A latitude/longitude grid of dots on a
 * sphere that spins around a tilted axis; every latitude ring rides its own
 * frequency band (bass at the equator, treble toward the poles), and each
 * dot grows an audio "quill" outward with its band's energy. A pinhole
 * projection plus depth shading (the back hemisphere prints dimmer, smaller
 * and behind the front dots) sells the 3D; a palette halo breathes with the
 * bass behind it. Pure styleTime math → deterministic exports.
 */
/* ------------------------------- vein tunnel -------------------------------- */

/** Mix two flat hex colors (parse failure on either side falls back to the
 *  other — a half-typed picker value never crashes the frame). */
function veinMix(a: string, b: string, t: number): string {
  const ca = parseHexRGB(a)
  const cb = parseHexRGB(b)
  if (!ca && !cb) return '#3ff2d8'
  if (!ca) return b
  if (!cb) return a
  const k = clamp01(t)
  const r = Math.round(ca.r + (cb.r - ca.r) * k)
  const g = Math.round(ca.g + (cb.g - ca.g) * k)
  const bl = Math.round(ca.b + (cb.b - ca.b) * k)
  return `rgb(${r},${g},${bl})`
}

/* ------------------------- Spectrum (the light style) ------------------------- */

/**
 * Spectrum — the light-style look from the marialiscano waveform-video-maker
 * reference: soft horizontal gradient rows breathing on a dark ink ground.
 * Each row is a horizontal streak whose hot tip (cream → orange → crimson)
 * tracks that row's slice of the spectrum, trailing back through teal into
 * a deep blue that dissolves off the left edge — low bands park their tips
 * near the middle, loud ones stretch them toward the right border, and the
 * whole stack sways sideways with a slow sine drift.
 *
 * Pipeline (the reference's exact recipe): the rows paint into TWO low-res
 * work buffers — a body (⅓ scale, the readable streaks) and a halo (⅛ scale,
 * whose upscale IS the bloom blur) — both edge-feathered, then composited
 * ADDITIVELY ('lighter') onto the project's own background inside a clip
 * that lets the rows' glow bleed 15% past the box. The film grain (a seeded
 * 256² noise tile, 'overlay' blend) finishes the surface.
 *
 * Audio: rows map their band with the reference's power curve (bin =
 * (r/rows)^1.35 × 45% of the spectrum — bass rows left, treble rows right)
 * and an edge envelope that lifts the outer rows; the sensitivity dial
 * multiplies the punch, and a faint shimmer keeps the rows breathing at
 * true silence. Paused / no track falls back to the reference's idle sculpt
 * (slow-drifting, so the preview stays alive).
 *
 * Shared Shape & motion dials (answered like the bars do): Roundness caps
 * each row's hot tip into a pill, Gap spreads the stack's breathing room
 * symmetrically inside every row slot, and the Mirror family re-lays the
 * stack — Mirror FOLDS it around a dial line (the rows compress above the
 * line and their exact flip fills below; 50% is the symmetric butterfly,
 * 100% the factory stack), Center PARTS it around the axis (the rows above
 * the split re-lay upward, the rest downward; 50% is the factory layout).
 * Orientation rides the shared strip branch — vertical rotates the whole
 * stack 90° into a column, Side flips which edge the bass rows land on.
 *
 * Colors: 'signature' keeps the reference's own ramp (the factory look);
 * 'palette' paints every row with the user's gradient — first stop at the
 * dissolving tail, last at the burning tip — sampled through the shared
 * machinery so the palette's cycle sweep rides along.
 *
 * Determinism: the grain tile is mulberry32-seeded, every clock reads
 * styleTime — same config + frame → same pixels in preview and export.
 */
const SPECTRUM_STOPS: Array<[number, string]> = [
  [0.22, 'rgb(12,52,92)'],
  [0.45, 'rgb(20,105,150)'],
  [0.58, 'rgb(90,190,180)'],
  [0.68, 'rgb(240,226,200)'],
  [0.8, 'rgb(255,130,45)'],
  [0.92, 'rgb(190,10,60)'],
]

let spectrumGrainTile: HTMLCanvasElement | null = null
const spectrumGrainPatterns = new Map<CanvasRenderingContext2D, CanvasPattern | null>()

/** The film-grain tile — one seeded 256×256 noise canvas, built lazily and
 *  tiled as a repeat pattern; patterns cache per context. */
function spectrumGrainPattern(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  if (!spectrumGrainTile) {
    const n = 256
    const c = document.createElement('canvas')
    c.width = n
    c.height = n
    const g = c.getContext('2d')
    if (!g) return null
    const img = g.createImageData(n, n)
    const rng = mulberry32(918273)
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.floor(rng() * 255)
      img.data[i] = v
      img.data[i + 1] = v
      img.data[i + 2] = v
      img.data[i + 3] = 255
    }
    g.putImageData(img, 0, 0)
    spectrumGrainTile = c
  }
  if (!spectrumGrainPatterns.has(ctx)) {
    spectrumGrainPatterns.set(ctx, ctx.createPattern(spectrumGrainTile, 'repeat'))
  }
  return spectrumGrainPatterns.get(ctx) ?? null
}

/** Soft-fade a buffer's edges (destination-in gradients) so the rows
 *  dissolve into the ground instead of ending on a hard rectangle — the
 *  reference's 12% horizontal / 10% vertical feather. */
function spectrumFadeEdges(tCtx: CanvasRenderingContext2D, tw: number, th: number): void {
  tCtx.save()
  tCtx.globalCompositeOperation = 'destination-in'
  const gx = tCtx.createLinearGradient(0, 0, tw, 0)
  gx.addColorStop(0, 'rgba(0,0,0,0)')
  gx.addColorStop(0.12, 'rgba(0,0,0,1)')
  gx.addColorStop(0.88, 'rgba(0,0,0,1)')
  gx.addColorStop(1, 'rgba(0,0,0,0)')
  tCtx.fillStyle = gx
  tCtx.fillRect(0, 0, tw, th)
  const gy = tCtx.createLinearGradient(0, 0, 0, th)
  gy.addColorStop(0, 'rgba(0,0,0,0)')
  gy.addColorStop(0.1, 'rgba(0,0,0,1)')
  gy.addColorStop(0.9, 'rgba(0,0,0,1)')
  gy.addColorStop(1, 'rgba(0,0,0,0)')
  tCtx.fillStyle = gy
  tCtx.fillRect(0, 0, tw, th)
  tCtx.restore()
}

function drawSpectrumStyle(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const sens = clamp(cfg.sensitivity, 0, 3)
  const la = visualizerLayerAlpha(cfg)

  // Dials — every read through ?? so a stale raw config never NaNs the draw.
  const rows = Math.round(clamp(cfg.spectrumRows ?? 7, 3, 12))
  const glowAmt = clamp(cfg.spectrumGlow ?? 0.72, 0, 1)
  const swayAmt = clamp(cfg.spectrumSway ?? 0.5, 0, 1)
  const speed = clamp(cfg.spectrumSpeed ?? 0.5, 0.05, 1)
  const grainAmt = clamp(cfg.spectrumGrain ?? 0.18, 0, 0.5)
  // The shared Shape & motion dials the style answers like the bars do:
  // Roundness caps the row tips, Gap spreads the breathing room inside each
  // row slot, and the Mirror family re-lays the whole stack (fold / split).
  const roundAmt = clamp01(cfg.roundness ?? 0)
  // The light styles' Gap answers are normalized around the app's factory
  // 0.35 — that state IS the reference's own breathing room (a faithful
  // port), so the shipped look stays reference-true while the dial still
  // slides: fatter rows at 0, thinner at 0.8.
  const gapK = clamp(1 - ((cfg.gap ?? 0) - 0.35), 0.4, 1.6)
  const mirrorMode = cfg.mirror ?? 'none'
  const mirrorK = clamp01(cfg.mirrorOffset ?? 0.5)
  const paletteMode = (cfg.spectrumColors ?? 'signature') === 'palette'

  // The rows' box: full stage width with small vertical margins; the spill
  // (15% of the box, top and bottom) is the reach the rows' glow may bleed
  // past before the canvas border crops it honestly.
  const bw = W
  const by = H * 0.07
  const bh = H * 0.86
  const spill = bh * 0.15
  const reach = bh + spill * 2

  // Sway clock — Speed 0.5 rides the reference's own pace (its t·0.5 sine).
  const speedT = t * (0.2 + speed * 0.6)
  const active = frame.energy > 0.002

  /** Row r's band 0..1: bass rows left, treble rows right (the reference's
   *  power-curve bin map), an edge envelope lifting the outer rows, the
   *  sensitivity dial multiplying the punch, a faint shimmer keeping the
   *  stack alive at true silence. Paused / no track falls back to the
   *  reference's idle sculpt, its seed drifting with the clock. */
  const bandAt = (r: number): number => {
    if (active) {
      const bin = Math.min(len - 1, Math.floor(Math.pow(r / rows, 1.35) * len * 0.45))
      const env = 0.55 + 0.45 * Math.sin((Math.PI * (r + 0.5)) / rows)
      const idle = 0.03 + 0.04 * Math.sin(r * 0.61 + t * 0.8)
      return clamp01((freq[bin] ?? 0) * sens * (0.85 + 0.35 * env) + idle)
    }
    const ienv = 0.3 + 0.7 * Math.sin((Math.PI * (r + 0.5)) / rows)
    const seed = 1.9 + speedT * 0.35
    return clamp01(0.08 + ienv * 0.72 * Math.abs(Math.sin(r * 0.61 + seed) * Math.sin(r * 0.19 + seed * 2)))
  }

  /* The rows' color ramp, tail → tip. Signature = the reference's own
   * blue→teal→cream→orange→crimson ramp, ANCHORED AT 22%..92% of the row
   * line (the transparent ends live outside those anchors — the tail and
   * the tip both dissolve). Palette mode paints the user's gradient into
   * the same anchors — palette start at the dissolving tail, last stop at
   * the burning tip — sampled through the shared machinery so the cycle
   * sweep rides along, then cached once per frame (every row shares the
   * same anatomy, exactly like the reference's single ramp). */
  const rowStops: Array<[number, string]> = paletteMode
    ? SPECTRUM_STOPS.map(([at], i): [number, string] => [
        at,
        sampleGradient(
          cfg.gradient.stops,
          i / Math.max(1, SPECTRUM_STOPS.length - 1),
          frame.styleTime,
          cfg.gradient.cycleColors,
          cfg.gradient.cycleSpeed,
        ),
      ])
    : SPECTRUM_STOPS

  /* ---- pass 1 — the rows, painted twice (body + bloom halo) ----
   * The reference paints the SAME rows into a ⅓-scale body buffer (the
   * readable streaks) and a ⅛-scale halo buffer (whose upscale IS the
   * bloom blur). Each row: a horizontal streak from off the left edge to
   * its tip at xe = 0.38..0.93 of the width (+ the sway), painted with a
   * gradient ANCHORED AT THE TIP — the hot colors ride the row's head, the
   * blue tail dissolves leftward, whatever the tip does. */
  const bodyW = Math.max(32, Math.round(bw / 3))
  const bodyH = Math.max(24, Math.round(reach / 3))
  const haloW = Math.max(16, Math.round(bw / 8))
  const haloH = Math.max(12, Math.round(reach / 8))
  const body = getWork('viz:specBody', bodyW, bodyH)
  const halo = getWork('viz:specHalo', haloW, haloH)
  const bodyCtx = resetWork(body.getContext('2d')!)
  const haloCtx = resetWork(halo.getContext('2d')!)

  const paintRows = (tCtx: CanvasRenderingContext2D, tw: number, th: number, padFrac: number): void => {
    tCtx.clearRect(0, 0, tw, th)
    const padY = th * (spill / reach)
    const innerH = th - padY * 2
    /* Row slots — where each row's band sits inside the stack, per mirror
     * mode. A slot list (not a fixed layout) because the fold paints every
     * row TWICE: once above the fold line, once flipped below it. Every
     * mode is a pure re-layout — the bands, colors and tips belong to the
     * row index and never re-map. */
    const slots: Array<{ r: number; y: number; h: number }> = []
    if (mirrorMode === 'mirror') {
      // The fold: the stack compresses into the segment above the fold line
      // (the dial sets it — 1 = factory stack only, 0.5 = symmetric
      // butterfly, 0 = flipped stack only) and its exact flip fills below.
      const topSeg = innerH * mirrorK
      const rhTop = topSeg / rows
      const rhBot = (innerH - topSeg) / rows
      for (let r = 0; r < rows; r++) {
        if (rhTop > 0.5) slots.push({ r, y: padY + r * rhTop, h: rhTop })
        if (rhBot > 0.5) slots.push({ r, y: padY + topSeg + (rows - 1 - r) * rhBot, h: rhBot })
      }
    } else if (mirrorMode === 'center') {
      // Center: the stack parts around the axis — the top rows re-lay
      // upward, the rest downward, each segment fitted to its share (50%
      // reproduces the factory layout; the extremes squeeze one side). The
      // split index never reaches 0 or rows, so both segments stay live.
      const kIdx = Math.min(rows - 1, Math.max(1, Math.round(rows * mirrorK)))
      const topSeg = innerH * mirrorK
      const rhTop = topSeg / kIdx
      const rhBot = (innerH - topSeg) / (rows - kIdx)
      for (let r = 0; r < rows; r++) {
        const above = r < kIdx
        slots.push({ r, y: above ? padY + r * rhTop : padY + topSeg + (r - kIdx) * rhBot, h: above ? rhTop : rhBot })
      }
    } else {
      const rh = innerH / rows
      for (let r = 0; r < rows; r++) slots.push({ r, y: padY + r * rh, h: rh })
    }
    for (const { r, y, h } of slots) {
      const sway = Math.sin(r * 1.3 + speedT) * (tw * 0.04 * swayAmt)
      const xe = tw * (0.38 + bandAt(r) * 0.55) + sway
      const xs = xe - tw * 0.84
      // The band centers in its slot; Gap slides the row thickness around
      // the shipped look (the factory 0.35 IS the reference's own breathing
      // room — 0 packs the rows fatter, 0.8 thins them). Sub-pixel bands
      // drop out instead of printing ghost lines.
      const hh = h * (1 - padFrac * 2) * gapK
      if (hh < 0.75) continue
      const yy = y + (h - hh) / 2
      // Rounded tips: the radius caps the row's RIGHT end (the hot tip)
      // into a pill; the shape starts a radius off-buffer so the dissolving
      // tail stays exactly the factory fade. Sub-half-pixel radii keep the
      // plain square fill (the halo buffer's tiny rows included).
      const rad = roundAmt * (hh / 2)
      const g = tCtx.createLinearGradient(xs, 0, xe, 0)
      g.addColorStop(0, 'rgba(0,0,0,0)')
      for (const [at, col] of rowStops) g.addColorStop(at, col)
      g.addColorStop(1, 'rgba(0,0,0,0)')
      tCtx.fillStyle = g
      if (rad > 0.5) fillRoundRect(tCtx, -rad, yy, Math.max(4, xe) + rad, hh, rad)
      else tCtx.fillRect(0, yy, Math.max(4, xe), hh)
    }
  }
  paintRows(bodyCtx, body.width, body.height, 0.1)
  paintRows(haloCtx, halo.width, halo.height, 0.06)

  /* ---- pass 2 — the additive composite ----
   * Edge-feather both buffers, then stack them additively ('lighter' — the
   * rows burn over whatever's beneath, like a light style should) inside a
   * clip that bounds the spill. The halo runs at the Glow dial's alpha (0.72
   * is the reference's own bloom) and ONLY under the shared Glow switch,
   * exactly like the vein tunnel's bloom; the body at the reference's 0.92. */
  spectrumFadeEdges(haloCtx, halo.width, halo.height)
  spectrumFadeEdges(bodyCtx, body.width, body.height)
  // The composite stages through a full-res snapshot of the style's own
  // content (see lightContent): the rows sum additively in the snapshot and
  // blit back with the same burn as drawing straight onto the layer — and
  // the grain paints THROUGH the snapshot's alpha. Over the perspective
  // warp's transparent stage copy an unmasked 'overlay' fill would slab the
  // whole tilted frame (the user's "ugly box"); masked, the grain rides the
  // rows exactly like it does on the composed canvas.
  const content = lightContent(ctx, 'viz:specContent')
  const cCtx = content.ctx
  cCtx.save()
  cCtx.beginPath()
  cCtx.rect(0, by - spill, bw, reach)
  cCtx.clip()
  cCtx.imageSmoothingEnabled = true
  cCtx.imageSmoothingQuality = 'high'
  cCtx.globalCompositeOperation = 'lighter'
  if (cfg.glow && glowAmt > 0.004) {
    cCtx.globalAlpha = la * glowAmt
    cCtx.drawImage(halo, 0, by - spill, bw, reach)
  }
  cCtx.globalAlpha = la * 0.92
  cCtx.drawImage(body, 0, by - spill, bw, reach)
  cCtx.restore()
  blitLightContent(ctx, content.canvas)

  /* ---- pass 3 — the film grain (masked to the rows) ----
   * The reference finishes the light style with an 'overlay' grain — the
   * seeded tile keeps exports pixel-exact, and it now dresses the rows
   * through their own alpha so the tilted stage never slabs. 0 = clean. */
  lightDressing(ctx, content.canvas, grainAmt, (dctx) => {
    const pat = spectrumGrainPattern(dctx)
    if (pat) {
      dctx.fillStyle = pat
      dctx.fillRect(0, 0, W, H)
    }
  })
}

/* --------------- Prism & Signal Map (the two other light styles) --------------- */

/**
 * The light styles' shared band sampler — the reference's sampleBands, port
 * exactly: every band maps its slice of the RAW LINEAR spectrum (frame.rawFreq,
 * the 1024-bin analyser range the bars were resampled from) through the power
 * curve (bin = (i/n)^1.35 × 45% of the bins — bass streaks left, treble right,
 * the full musical range like the reference), the edge envelope lifts the
 * outer bands (0.55 + 0.45·sin), Sensitivity multiplies the punch, and the
 * attack/decay smoothing (fast up 0.5, slow down 0.12) gives the streaks
 * their flare-and-fall feel. Paused / silent tracks fall back to the
 * reference's idle sculpt (its |sin·sin| pattern, the seed drifting with the
 * style's speed clock so the preview stays alive).
 *
 * State lives per style slot so switching styles never bleeds, and the
 * frame's styleTime guards it: the dispatch re-runs the draw for the invert
 * stencil, and a second run in the SAME frame must read the same bands —
 * not step the smoothing twice — or the stencil wouldn't match the layer.
 */
const lightBandState = new Map<string, { stamp: number; data: Float32Array }>()

function lightBands(slot: string, n: number, frame: AudioFrame, sens: number, seed: number): Float32Array {
  let st = lightBandState.get(slot)
  if (!st || st.data.length !== n) {
    st = { stamp: NaN, data: new Float32Array(n) }
    lightBandState.set(slot, st)
  }
  if (st.stamp === frame.styleTime) return st.data
  st.stamp = frame.styleTime
  // The reference maps its bands over the RAW linear byte spectrum — one bin
  // per band, 0..45% of the range. frame.freq is the LOG-resampled bars, so
  // re-squeezing those would read only the bass/low-mid region (the whole
  // wall throbbing with the kick instead of a spectrum-shaped field).
  const raw = frame.rawFreq && frame.rawFreq.length > 0 ? frame.rawFreq : frame.freq
  const len = Math.max(1, raw.length)
  const active = frame.energy > 0.002
  for (let i = 0; i < n; i++) {
    let target: number
    if (active) {
      const bin = Math.min(len - 1, Math.floor(Math.pow(i / n, 1.35) * len * 0.45))
      const env = 0.55 + 0.45 * Math.sin((Math.PI * (i + 0.5)) / n)
      target = clamp01((raw[bin] ?? 0) * sens * (0.85 + 0.35 * env))
    } else {
      const env = 0.3 + 0.7 * Math.sin((Math.PI * (i + 0.5)) / n)
      target = clamp01(0.08 + env * 0.72 * Math.abs(Math.sin(i * 0.61 + seed) * Math.sin(i * 0.19 + seed * 2)))
    }
    if (!active) {
      st.data[i] = target
    } else {
      const prev = st.data[i]
      const rate = target > prev ? 0.5 : 0.12
      st.data[i] = prev + (target - prev) * rate
    }
  }
  return st.data
}

/** A vertical flip about the line y = L (the caller's current space): every
 *  draw after it lands mirrored around that line — the Mirror family's
 *  flipped twin for the light styles whose content rides a waist line. */
function flipAroundLine(c: CanvasRenderingContext2D, L: number): void {
  c.translate(0, 2 * L)
  c.scale(1, -1)
}

/** A full-resolution snapshot canvas in the style's own draw space: the
 *  layer context's live transform baked in, so rc-space coordinates land on
 *  the same device pixels whether the strip branch rotated the canvas, the
 *  layout parked it, or the perspective warp handed the draw a stage copy.
 *  The light styles sum their additive content here and blit it back with
 *  blitLightContent, so the full-stage dressing passes (grain, scanlines)
 *  can mask through the snapshot's alpha — see lightDressing. */
function lightContent(
  ctx: CanvasRenderingContext2D,
  key: string,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = getWork(key, ctx.canvas.width, ctx.canvas.height)
  const c = resetWork(canvas.getContext('2d')!)
  c.clearRect(0, 0, canvas.width, canvas.height) // resetWork resets state, not pixels
  const t = ctx.getTransform()
  c.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
  return { canvas, ctx: c }
}

/** The content snapshot blitted back onto the layer additively ('lighter' —
 *  additive is associative, so the pre-summed snapshot burns exactly like
 *  the same draws landing straight on the canvas), pixel-aligned through an
 *  identity transform. The caller's globalAlpha rides the blit — drawVisualizer
 *  sets it to the Transparency dial's layer alpha, and the tilt's stage copy
 *  carries the same baseline — so the dial fades the snapshot styles (spectrum,
 *  prism, signal, tube, portal) exactly like it fades the straight-draw styles.
 *  Forcing 1 here used to bypass the dial for every snapshot style (the user:
 *  "the transparency doesnt change for portal or tube ... basically on off").
 *  Every other context state left untouched. */
function blitLightContent(ctx: CanvasRenderingContext2D, content: HTMLCanvasElement): void {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalCompositeOperation = 'lighter'
  ctx.drawImage(content, 0, 0)
  ctx.restore()
}

/** The light styles' full-stage dressing passes (the film grain, the CRT
 *  scanlines) staged through the style's own content alpha.
 *
 *  The reference composites these 'overlay' fills over an OPAQUE ink ground,
 *  and in the flat path they land on the composed canvas the same way — but
 *  the perspective tilt runs the whole style draw through a TRANSPARENT
 *  stage copy, where a blend fill degenerates to a plain paint: the grain
 *  tile / scanline rows would slab the entire tilted frame (the user's
 *  "ugly box"). So the dressing paints into a scratch in the layer's own
 *  transform, is erased everywhere the style drew nothing ('destination-in'
 *  with the content snapshot), and lands with the same blend — modulating
 *  the style's own light where it exists and leaving the rest of the frame
 *  untouched, identically in the flat and the tilted path. alpha rides the
 *  raw dial: the mask already carries the layer alpha baked into the
 *  snapshot. */
function lightDressing(
  ctx: CanvasRenderingContext2D,
  content: HTMLCanvasElement,
  alpha: number,
  paint: (dctx: CanvasRenderingContext2D) => void,
): void {
  if (alpha <= 0.004 || content.width < 2 || content.height < 2) return
  const buf = getWork('viz:dressing', content.width, content.height)
  const dctx = resetWork(buf.getContext('2d')!)
  dctx.clearRect(0, 0, buf.width, buf.height) // resetWork resets state, not pixels
  const dt = ctx.getTransform()
  dctx.setTransform(dt.a, dt.b, dt.c, dt.d, dt.e, dt.f)
  paint(dctx)
  dctx.setTransform(1, 0, 0, 1, 0, 0)
  dctx.globalCompositeOperation = 'destination-in'
  dctx.drawImage(content, 0, 0)
  dctx.globalCompositeOperation = 'source-over'
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.globalAlpha = alpha
  ctx.globalCompositeOperation = 'overlay'
  ctx.drawImage(buf, 0, 0)
  ctx.restore()
}

/**
 * Prism — the light-style look from the marialiscano waveform-video-maker
 * reference: a row of vertical rainbow light streaks riding the waveform
 * around the stage's waist, a single soft white filament running through
 * them (built from stacked additive strokes — a Gaussian cross-section with
 * eased ends, the same fade language as the streaks and the bloom; its
 * prism dispersion only a whisper — two faint red/blue fringes hug the
 * core, never three separate beams), white-hot peak flares over
 * the loudest streaks, pixel blocks and
 * sparks snapping to a coarse grid along the line, CRT scanlines and film
 * grain finishing the broadcast look.
 *
 * Pipeline (the reference's exact recipe): the streaks paint into TWO
 * low-res work buffers — body (⅓ scale, the readable bars) + halo (⅛ scale,
 * whose upscale IS the bloom, carrying the white peak flares) — both
 * edge-feathered, composited ADDITIVELY ('lighter') inside a clip that lets
 * the glow spill 15% past the box; the split line + pixel blocks draw into
 * the same clipped composite, staged through a full-res snapshot of the
 * style's own content (lightContent) so the CRT scanlines and grain dress
 * the wall THROUGH its alpha (lightDressing) — over the perspective warp's
 * transparent stage copy an unmasked 'overlay' fill would slab the whole
 * tilted frame.
 *
 * Audio: the streaks' heights track the smoothed spectrum bands (Sensitivity
 * scales the punch), their centers ride the raw waveform (the reference's
 * taper shaping the ends), the rainbow hue sweeps with the clock (Speed dials
 * the pace), and a flicker shimmers every streak while the track plays.
 * Paused / silent tracks fall back to the reference's idle sculpt.
 *
 * Shared Shape & motion dials (answered like the bars do): Gap shrinks every
 * streak's width symmetrically inside its slot, and the Mirror family
 * re-homes the look — Mirror hangs a flipped twin from the offset dial's
 * line (50% the classic symmetric fold), Center moves the whole waist to the
 * axis. Orientation rides the shared strip branch. Roundness stays hidden
 * (the streaks' gradient ends fade out — there is nothing to cap).
 *
 * Colors: 'signature' keeps the reference's own rainbow sweep; 'palette'
 * paints every streak with the user's gradient sampled along the strip (the
 * cycle sweep rides along) and tints the white line's faint fringes — the
 * white-hot core, the flares and the CRT dressing keep the reference look.
 *
 * Determinism: the sparks' rng is seeded per frame (mulberry32 from the
 * styleTime), the grain tile is seeded, every clock reads styleTime — same
 * config + frame → same pixels in preview and export.
 */
function drawPrismStyle(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const sens = clamp(cfg.sensitivity, 0, 3)
  const la = visualizerLayerAlpha(cfg)

  // Dials — every read through ?? so a stale raw config never NaNs the draw.
  const n = Math.round(clamp(cfg.prismStreaks ?? 40, 12, 64))
  const glowAmt = clamp(cfg.prismGlow ?? 0.72, 0, 1)
  const speed = clamp(cfg.prismSpeed ?? 0.5, 0.05, 1)
  const grainAmt = clamp(cfg.prismGrain ?? 0.14, 0, 0.5)
  const scanAmt = clamp01(cfg.prismScan ?? 1)
  // The light styles' Gap answers are normalized around the app's factory
  // 0.35 — that state IS the reference's own spacing (a faithful port), so
  // the shipped look stays reference-true while the dial still slides:
  // denser/fatter at 0, sparser/thinner at 0.8.
  const gapK = clamp(1 - ((cfg.gap ?? 0) - 0.35), 0.4, 1.6)
  const mirrorMode = cfg.mirror ?? 'none'
  const axisK = clamp01(cfg.mirrorOffset ?? 0.5)
  const paletteMode = (cfg.prismColors ?? 'signature') === 'palette'

  // Speed 0.5 rides the reference's own clocks (its t·40 hue sweep and
  // t·13 flicker); the dial scales both together.
  const speedRate = speed
  const hueClock = t * 80 * speedRate
  const flickClock = t * 26 * speedRate

  // The rows' box (the light-style geometry, same as the spectrum's): full
  // stage width, small vertical margins, and the 15% spill the glow may
  // bleed past before the canvas border crops it honestly.
  const bw = W
  const by = H * 0.07
  const bh = H * 0.86
  const spill = bh * 0.15
  const reach = bh + spill * 2

  const bands = lightBands('prism', n, frame, sens, 7.3 + t * (0.2 + speed * 0.6) * 0.35)
  const active = frame.energy > 0.002
  const wave = frame.wave

  /** The waveform displacement at strip position u — the raw sample while
   *  the track plays (the reference's taper easing the ends, Sensitivity
   *  scaling the ride), the bands-driven sine weave when paused. */
  const waveYNorm = (u: number): number => {
    const idxFloat = u * (n - 1)
    const i = Math.max(0, Math.min(n - 2, Math.floor(idxFloat)))
    const frac = idxFloat - i
    if (active && wave.length > 0) {
      const ti = Math.min(wave.length - 1, Math.floor(u * (wave.length - 1)))
      const taper = 0.35 + 0.65 * Math.sin(Math.PI * u)
      return (wave[ti] ?? 0) * 1.45 * taper * sens
    }
    const s0 = Math.sin(i * 1.3 + 2.1)
    const s1 = Math.sin((i + 1) * 1.3 + 2.1)
    return ((bands[i] ?? 0) * s0 * (1 - frac) + (bands[i + 1] ?? 0) * s1 * frac) * 0.85
  }

  // Mirror geometry (canvas space): the waist line the content rides, and
  // the flipped twin's travel line (50% the classic symmetric fold — the
  // copy line sweeps 22%..78% of the canvas like the wave's does).
  const midY = by + bh * 0.5
  const waistY = mirrorMode === 'center' ? H * axisK : midY
  const copyLine = H * (0.22 + 0.56 * axisK)
  const toBufY = (yCanvas: number, th: number): number => ((yCanvas - (by - spill)) / reach) * th

  /* ---- pass 1 — the streaks, painted twice (body + bloom halo) ----
   * The reference paints the SAME streaks into a ⅓-scale body buffer and a
   * ⅛-scale halo buffer that also carries the white peak flares (the top-3
   * loudest bands). Each streak: a vertical gradient bar centered on the
   * waveform line, hue sweeping across the strip with the clock, width
   * breathing with its band, Gap sliding the width around the shipped look
   * (the factory 0.35 is the reference's own spacing). Mirror hangs
   * the exact flipped twin alongside (painted into the same buffers). */
  const bodyW = Math.max(32, Math.round(bw / 3))
  const bodyH = Math.max(24, Math.round(reach / 3))
  const haloW = Math.max(16, Math.round(bw / 8))
  const haloH = Math.max(12, Math.round(reach / 8))
  const body = getWork('viz:prismBody', bodyW, bodyH)
  const halo = getWork('viz:prismHalo', haloW, haloH)
  const bodyCtx = resetWork(body.getContext('2d')!)
  const haloCtx = resetWork(halo.getContext('2d')!)

  /** The streak's color family at strip position u — signature rides the
   *  hue clock (the hot core one lightness up, the +40° companion shading
   *  the lower half); palette samples the user's gradient along the strip
   *  with the cycle sweep riding along. Both keep a white-hot core. */
  const streakStops = (u: number): [string, string, string, string, string] => {
    if (paletteMode) {
      const g = cfg.gradient
      const c = sampleGradient(g.stops, u, t, g.cycleColors, g.cycleSpeed)
      const c2 = sampleGradient(g.stops, (u + 0.06) % 1, t, g.cycleColors, g.cycleSpeed)
      return [withAlpha(c, 0), withAlpha(c, 0.75), 'rgba(255,255,255,0.95)', withAlpha(c2, 0.75), withAlpha(c2, 0)]
    }
    const hue = ((u * 300 + hueClock) % 360 + 360) % 360
    return [
      `hsla(${hue},100%,60%,0)`,
      `hsla(${hue},100%,62%,0.75)`,
      `hsla(${hue},100%,88%,0.95)`,
      `hsla(${(hue + 40) % 360},100%,62%,0.75)`,
      `hsla(${hue},100%,60%,0)`,
    ]
  }

  const paintStreaks = (tCtx: CanvasRenderingContext2D, tw: number, th: number, includeFlares: boolean): void => {
    tCtx.clearRect(0, 0, tw, th)
    const waistBuf = toBufY(waistY, th)
    const copyBuf = toBufY(copyLine, th)
    const passes = mirrorMode === 'mirror' ? [0, copyBuf] : [0]
    for (const flipY of passes) {
      tCtx.save()
      if (flipY !== 0) flipAroundLine(tCtx, flipY)
      tCtx.globalCompositeOperation = 'lighter'
      for (let i = 0; i < n; i++) {
        const u = i / (n - 1)
        const a = bands[i] ?? 0
        const x = u * tw
        const cy = waistBuf - waveYNorm(u) * (th * 0.22)
        const flicker = active ? 0.82 + 0.18 * Math.sin(flickClock + i * 2.1) : 1
        const h = th * (0.16 + a * 0.72) * flicker
        const [e0, ca, core, cb, e1] = streakStops(u)
        const g = tCtx.createLinearGradient(0, cy - h / 2, 0, cy + h / 2)
        g.addColorStop(0, e0)
        g.addColorStop(0.42, ca)
        g.addColorStop(0.5, core)
        g.addColorStop(0.58, cb)
        g.addColorStop(1, e1)
        tCtx.fillStyle = g
        // Gap slides the streak width around the shipped look — the factory
        // 0.35 IS the reference's own breathing room (its streaks already
        // overlap their slot additively); 0 packs them fatter, 0.8 thins
        // them. Sub-pixel streaks drop out.
        const sw = Math.max(2, (tw / n) * (0.65 + a * 0.65) * gapK)
        if (sw >= 1) tCtx.fillRect(x - sw / 2, cy - h / 2, sw, h)
      }
      if (includeFlares) {
        // The top-3 loudest bands get white vertical flares (the reference's
        // running scan) — the halo pass carries them, so the Glow dial
        // scales the flares with the bloom.
        let p0 = 0
        let p1 = 1
        let p2 = 2
        for (let i = 0; i < n; i++) {
          if ((bands[i] ?? 0) > (bands[p0] ?? 0)) {
            p2 = p1
            p1 = p0
            p0 = i
          } else if ((bands[i] ?? 0) > (bands[p1] ?? 0)) {
            p2 = p1
            p1 = i
          } else if ((bands[i] ?? 0) > (bands[p2] ?? 0)) {
            p2 = i
          }
        }
        for (const pk of [p0, p1, p2]) {
          const u = pk / (n - 1)
          const px = u * tw
          const py = waistBuf - waveYNorm(u) * (th * 0.22)
          const ph = th * (0.45 + (bands[pk] ?? 0) * 0.5)
          const fg = tCtx.createLinearGradient(0, py - ph / 2, 0, py + ph / 2)
          fg.addColorStop(0, 'rgba(255,255,255,0)')
          fg.addColorStop(0.5, `rgba(255,240,255,${(0.55 + (bands[pk] ?? 0) * 0.4).toFixed(3)})`)
          fg.addColorStop(1, 'rgba(255,255,255,0)')
          tCtx.fillStyle = fg
          tCtx.fillRect(px - tw * 0.02, py - ph / 2, tw * 0.04, ph)
        }
      }
      tCtx.restore()
    }
  }
  paintStreaks(bodyCtx, body.width, body.height, false)
  paintStreaks(haloCtx, halo.width, halo.height, true)

  /* ---- pass 2 — the composite + the white signal line + pixel blocks ----
   * Edge-feather both buffers and stack them additively inside the spill
   * clip (the halo at the Glow dial's alpha — 0.72 is the reference's bloom
   * — gated by the shared Glow switch, the body at the reference's 0.88),
   * then the white signal line (core + its whisper fringes) and the 72 grid-
   * snapped pixel blocks with their sparks, all 'lighter'. */
  spectrumFadeEdges(haloCtx, halo.width, halo.height)
  spectrumFadeEdges(bodyCtx, body.width, body.height)
  // The whole wall stages through a full-res snapshot of the style's own
  // content (see lightContent): buffers, line and blocks sum additively in
  // the snapshot and blit back with the same burn — and the CRT dressing
  // masks through the snapshot's alpha, so the tilted stage never slabs.
  const content = lightContent(ctx, 'viz:prismContent')
  const pCtx = content.ctx
  pCtx.save()
  pCtx.beginPath()
  pCtx.rect(0, by - spill, bw, reach)
  pCtx.clip()
  pCtx.imageSmoothingEnabled = true
  pCtx.imageSmoothingQuality = 'high'
  pCtx.globalCompositeOperation = 'lighter'
  if (cfg.glow && glowAmt > 0.004) {
    pCtx.globalAlpha = la * glowAmt
    pCtx.drawImage(halo, 0, by - spill, bw, reach)
  }
  pCtx.globalAlpha = la * 0.88
  pCtx.drawImage(body, 0, by - spill, bw, reach)

  const unit = Math.max(2, Math.round(bw / 160))
  const edgeFade = (u: number): number => Math.max(0, Math.min(1, u / 0.18, (1 - u) / 0.18))
  const drawSplitLine = (ctx: CanvasRenderingContext2D): void => {
    // The signal line is a soft glowing filament, not a vector stroke —
    // the same fade language as the rest of the wall: each pass stacks
    // additive strokes of falling width and rising alpha (a Gaussian
    // cross-section, the bloom's own falloff — no hard edges anywhere),
    // and the lengthwise envelope eases in and out over the outer thirds
    // so the ends dissolve like the buffers' feathered edges. ONE white
    // filament; the prism's dispersion stays a whisper — two faint tight
    // fringes (red lags, blue leads) riding just under the core.
    const steps = 96
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    const fringeOff = Math.max(1, unit * 0.22)
    const traceLine = (off: number, col: string, layers: Array<[number, number]>): void => {
      for (const [wK, a] of layers) {
        const lg = ctx.createLinearGradient(0, 0, bw, 0)
        lg.addColorStop(0, withAlpha(col, 0))
        lg.addColorStop(0.14, withAlpha(col, a * 0.3))
        lg.addColorStop(0.3, withAlpha(col, a))
        lg.addColorStop(0.7, withAlpha(col, a))
        lg.addColorStop(0.86, withAlpha(col, a * 0.3))
        lg.addColorStop(1, withAlpha(col, 0))
        ctx.strokeStyle = lg
        ctx.lineWidth = Math.max(1, unit * wK)
        ctx.beginPath()
        for (let j = 0; j <= steps; j++) {
          const u = j / steps
          const x = u * bw + off
          const y = waistY - waveYNorm(u) * (bh * 0.36)
          if (j === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.stroke()
      }
    }
    // Palette fringes take the user's gradient's own ends (same whisper),
    // signature keeps the reference's red/blue dispersion.
    const fringeCols: [string, string] = paletteMode
      ? [
          sampleGradient(cfg.gradient.stops, 0.22, t, cfg.gradient.cycleColors, cfg.gradient.cycleSpeed),
          sampleGradient(cfg.gradient.stops, 0.78, t, cfg.gradient.cycleColors, cfg.gradient.cycleSpeed),
        ]
      : ['rgb(255,60,90)', 'rgb(70,130,255)']
    traceLine(-fringeOff, fringeCols[0], [
      [0.85, 0.05],
      [0.3, 0.16],
    ])
    traceLine(fringeOff, fringeCols[1], [
      [0.85, 0.05],
      [0.3, 0.16],
    ])
    traceLine(0, 'rgb(255,255,255)', [
      [1.5, 0.07],
      [0.85, 0.18],
      [0.4, 0.42],
      [0.14, 0.78],
    ])
  }
  const drawPixelBlocks = (ctx: CanvasRenderingContext2D): void => {
    // 72 white squares snapping to the unit grid along the center line, the
    // loudest zones brightest (the edge fade keeps the ends quiet); the
    // sparks are seeded per frame — same frame, same sparks, exports exact.
    const rng = mulberry32((Math.floor(t * 120) ^ 0x51ab3c) >>> 0)
    const blockCount = 72
    for (let b = 0; b < blockCount; b++) {
      const u = b / blockCount
      const x = u * bw
      const y = waistY - waveYNorm(u) * (bh * 0.36)
      const bi = Math.min(n - 1, Math.floor(u * n))
      const a = bands[bi] ?? 0
      const ef = edgeFade(u)
      if (ef <= 0) continue
      const gx = Math.round(x / unit) * unit
      const gy = Math.round(y / unit) * unit
      ctx.fillStyle = `rgba(255,255,255,${((0.55 + a * 0.45) * ef).toFixed(3)})`
      ctx.fillRect(gx, gy - unit / 2, unit, unit)
      if (active && rng() < a * 0.32 * ef) {
        const sy = gy + (rng() - 0.5) * bh * 0.25 * a
        const sc = paletteMode
          ? sampleGradient(cfg.gradient.stops, rng(), t, cfg.gradient.cycleColors, cfg.gradient.cycleSpeed)
          : `hsl(${Math.floor(rng() * 360)},100%,75%)`
        ctx.fillStyle = withAlpha(sc, 0.9)
        ctx.fillRect(gx, Math.round(sy / unit) * unit, unit, unit)
      }
    }
  }
  drawSplitLine(pCtx)
  drawPixelBlocks(pCtx)
  if (mirrorMode === 'mirror') {
    // The flipped twin of the line + blocks (the streaks' twin is already
    // in the buffers).
    pCtx.save()
    flipAroundLine(pCtx, copyLine)
    drawSplitLine(pCtx)
    drawPixelBlocks(pCtx)
    pCtx.restore()
  }
  pCtx.restore()
  blitLightContent(ctx, content.canvas)

  /* ---- pass 3 — the CRT scanlines + film grain (masked to the wall) ----
   * The reference finishes the broadcast look with an 'overlay' scanline
   * field (the Scan dial scales it, 1 = the factory texture) and the seeded
   * grain tile — both painted through the wall's own alpha (lightDressing):
   * on the flat canvas they modulate the light exactly like the reference's
   * ink-ground composite, and over the perspective warp's transparent stage
   * copy they can't slab the tilted frame. The scanline density tracks the
   * look's own box height (its wh), not the frame. */
  lightDressing(ctx, content.canvas, 0.32 * scanAmt, (dctx) => {
    const scanStep = Math.max(4, Math.round(bh / 40))
    const scanH = Math.max(1, Math.round(scanStep * 0.3))
    dctx.fillStyle = '#ffffff'
    for (let ly = 0; ly < H; ly += scanStep) dctx.fillRect(0, ly, W, scanH)
  })
  lightDressing(ctx, content.canvas, grainAmt, (dctx) => {
    const pat = spectrumGrainPattern(dctx)
    if (pat) {
      dctx.fillStyle = pat
      dctx.fillRect(0, 0, W, H)
    }
  })
}

/**
 * Signal Map — the light-style look from the marialiscano waveform-video-
 * maker reference: a dot matrix hugging a drifting signal curve — a dense
 * white core tracing the line, an orange fringe hugging it from below, and
 * blue levels fading upward like a field of signal strength — over soft
 * glow ribbons, film grain finishing the surface.
 *
 * Pipeline (the reference's exact recipe): the glow ribbons paint into TWO
 * low-res work buffers (body ⅓ + halo ⅛, edge-feathered, composited
 * ADDITIVELY — no clip: the ribbons' own feather bounds the spill); the dot
 * field builds four Path2D levels (core / edge / 3+ blue bands) sampled on
 * the grid and fills them additively straight onto the canvas.
 *
 * Audio: the curve is a two-sine drift whose amplitudes ride the average
 * level and the local band (Sensitivity scales the band punch through the
 * smoothed sampler); each column's dot reach breathes with its band.
 * Paused / silent tracks fall back to the reference's idle sculpt.
 *
 * Shared Shape & motion dials (answered like the bars do): Gap spreads the
 * dot grid's pitch (sparser, more delicate field), and the Mirror family
 * re-homes the map — Mirror hangs a flipped twin from the offset dial's
 * line (50% the classic symmetric fold), Center moves the curve's waist to
 * the axis. Orientation rides the shared strip branch. Roundness stays
 * hidden (the field is built from dots — already round).
 *
 * Colors: 'signature' keeps the reference's own deep-blue field rising to
 * the white-hot core with its orange edge; 'palette' paints the ribbons and
 * the dot levels with the user's gradient — first stop deep in the field,
 * last at the burning core, the cycle sweep riding along.
 */
function drawSignalMapStyle(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const sens = clamp(cfg.sensitivity, 0, 3)
  const la = visualizerLayerAlpha(cfg)

  // Dials — every read through ?? so a stale raw config never NaNs the draw.
  const n = 16 // the reference's own band count
  const density = Math.round(clamp(cfg.signalDensity ?? 64, 32, 96))
  const glowAmt = clamp(cfg.signalGlow ?? 0.55, 0, 1)
  const speed = clamp(cfg.signalSpeed ?? 0.5, 0.05, 1)
  const grainAmt = clamp(cfg.signalGrain ?? 0.16, 0, 0.5)
  const gapAmt = clamp01(cfg.gap ?? 0)
  // Gap slides the dot grid's pitch around the shipped look (the factory
  // 0.35 IS the reference's own spacing): denser field at 0, sparser at 0.8.
  const gapPitchK = clamp(1 + (gapAmt - 0.35) * 1.5, 0.55, 2)
  const mirrorMode = cfg.mirror ?? 'none'
  const axisK = clamp01(cfg.mirrorOffset ?? 0.5)
  const paletteMode = (cfg.signalColors ?? 'signature') === 'palette'

  const bw = W
  const by = H * 0.07
  const bh = H * 0.86
  const spill = bh * 0.15
  const reach = bh + spill * 2

  const speedT = t * (0.2 + speed * 0.6)
  const bands = lightBands('signal', n, frame, sens, 6.1 + speedT * 0.35)
  let sum = 0
  for (let i = 0; i < n; i++) sum += bands[i] ?? 0
  const lev = sum / n

  // Speed 0.5 rides the reference's own clocks (its t·1.1 / t·1.7 drift).
  const speedRate = speed

  /** The signal curve at strip position u: a slow carrier sine riding the
   *  average level plus a fast shimmer riding the local band. */
  const curveNorm = (u: number): number => {
    const k = bands[Math.min(n - 1, Math.floor(u * n))] ?? 0
    return (
      Math.sin(u * Math.PI * 2.4 + t * 2.2 * speedRate + 0.9) * (0.24 + lev * 0.7) +
      Math.sin(u * Math.PI * 5.8 - t * 3.4 * speedRate - 1.1) * (0.06 + k * 0.16)
    )
  }

  // Mirror geometry (canvas space) — same family as the prism's.
  const midY = by + bh * 0.5
  const waistY = mirrorMode === 'center' ? H * axisK : midY
  const copyLine = H * (0.22 + 0.56 * axisK)
  const toBufY = (yCanvas: number, th: number): number => ((yCanvas - (by - spill)) / reach) * th

  /* ---- pass 1 — the glow ribbons, painted twice (body + bloom halo) ----
   * Column gradients hanging from the curve — deep blue at the top fading
   * to the hot orange under the line — into the ⅓ body + ⅛ halo buffers.
   * Mirror hangs the exact flipped twin (painted into the same buffers). */
  const bodyW = Math.max(32, Math.round(bw / 3))
  const bodyH = Math.max(24, Math.round(reach / 3))
  const haloW = Math.max(16, Math.round(bw / 8))
  const haloH = Math.max(12, Math.round(reach / 8))
  const body = getWork('viz:sigBody', bodyW, bodyH)
  const halo = getWork('viz:sigHalo', haloW, haloH)
  const bodyCtx = resetWork(body.getContext('2d')!)
  const haloCtx = resetWork(halo.getContext('2d')!)

  const ribbonStops = (k: number): [string, string, string, string] => {
    if (paletteMode) {
      const g = cfg.gradient
      const top = sampleGradient(g.stops, 0.2, t, g.cycleColors, g.cycleSpeed)
      const mid = sampleGradient(g.stops, 0.5, t, g.cycleColors, g.cycleSpeed)
      const low = sampleGradient(g.stops, 0.8, t, g.cycleColors, g.cycleSpeed)
      const tip = sampleGradient(g.stops, 0.9, t, g.cycleColors, g.cycleSpeed)
      return [withAlpha(top, 0), withAlpha(mid, 0.3 + k * 0.35), withAlpha(low, 0.6), withAlpha(tip, 0)]
    }
    return ['rgba(30,70,255,0)', `rgba(50,110,255,${(0.3 + k * 0.35).toFixed(3)})`, 'rgba(255,90,40,0.6)', 'rgba(255,80,40,0)']
  }

  const paintGlow = (tCtx: CanvasRenderingContext2D, tw: number, th: number): void => {
    tCtx.clearRect(0, 0, tw, th)
    const waistF = (waistY - (by - spill)) / reach
    const copyF = (copyLine - (by - spill)) / reach
    const passes = mirrorMode === 'mirror' ? [0, copyF] : [0]
    for (const flipF of passes) {
      tCtx.save()
      if (flipF !== 0) flipAroundLine(tCtx, flipF * th)
      tCtx.globalCompositeOperation = 'lighter'
      const cols = Math.max(24, Math.round(tw / 2))
      const colW = tw / cols
      const padY = th * (spill / reach)
      const innerH = th - padY * 2
      const ribH = innerH * 0.6
      for (let c = 0; c < cols; c++) {
        const u = c / (cols - 1)
        const y = padY + innerH * waistF - curveNorm(u) * (innerH * 0.32)
        const k = bands[Math.min(n - 1, Math.floor(u * n))] ?? 0
        const [e0, mid, low, e1] = ribbonStops(k)
        const g = tCtx.createLinearGradient(0, y - ribH * 0.75, 0, y + ribH * 0.2)
        g.addColorStop(0, e0)
        g.addColorStop(0.6, mid)
        g.addColorStop(0.88, low)
        g.addColorStop(1, e1)
        tCtx.fillStyle = g
        tCtx.fillRect(c * colW, y - ribH * 0.75, Math.max(1.5, colW + 0.5), ribH * 0.95)
      }
      tCtx.restore()
    }
  }
  paintGlow(bodyCtx, body.width, body.height)
  paintGlow(haloCtx, halo.width, halo.height)

  /* ---- pass 2 — the additive composite ----
   * Edge-feather both buffers and stack them additively — the halo at the
   * Glow dial's alpha (0.55 is the reference's bloom, gated by the shared
   * Glow switch), the body at the reference's 0.6. No spill clip: the
   * buffers' own feather bounds the glow, exactly like the reference. */
  spectrumFadeEdges(haloCtx, halo.width, halo.height)
  spectrumFadeEdges(bodyCtx, body.width, body.height)
  // The map stages through a full-res snapshot of the style's own content
  // (see lightContent): ribbons and dots sum additively in the snapshot and
  // blit back with the same burn — and the grain masks through the
  // snapshot's alpha, so the tilted stage never slabs.
  const content = lightContent(ctx, 'viz:sigContent')
  const sCtx = content.ctx
  sCtx.imageSmoothingEnabled = true
  sCtx.imageSmoothingQuality = 'high'
  sCtx.globalCompositeOperation = 'lighter'
  if (cfg.glow && glowAmt > 0.004) {
    sCtx.globalAlpha = la * glowAmt
    sCtx.drawImage(halo, 0, by - spill, bw, reach)
  }
  sCtx.globalAlpha = la * 0.6
  sCtx.drawImage(body, 0, by - spill, bw, reach)

  /* ---- pass 3 — the dot field ----
   * The reference's grid: every column samples the curve and builds dots —
   * the white core ON the line, the orange fringe just under it, blue
   * levels fading upward through the reach (each column's reach breathes
   * with its band), the edge fade keeping both ends quiet. Gap slides the
   * grid's pitch around the shipped look. Mirror hangs the exact flipped
   * twin. */
  const step = Math.max(4, Math.round(bw / density)) * gapPitchK
  const dotR = step * 0.22
  const top = by - spill * 0.6
  const bottom = by + bh + spill * 0.6
  const levelsN = 4
  const paths = {
    core: new Path2D(),
    edge: new Path2D(),
    blue: Array.from({ length: levelsN }, () => new Path2D()),
  }
  const addDot = (p: Path2D, x: number, y: number, r: number): void => {
    p.moveTo(x + r, y)
    p.arc(x, y, r, 0, Math.PI * 2)
  }
  for (let x = step / 2; x < bw; x += step) {
    const u = x / bw
    const fade = Math.min(1, u / 0.22, (1 - u) / 0.22)
    if (fade <= 0.18) continue
    const yc = waistY - curveNorm(u) * (bh * 0.32)
    const k = bands[Math.min(n - 1, Math.floor(u * n))] ?? 0
    const reachY = bh * (0.35 + k * 0.45)
    for (let y = top; y <= bottom; y += step) {
      const d = y - yc
      if (Math.abs(d) < step * 0.6) {
        addDot(paths.core, x, y, dotR * 1.35 * fade + 0.4)
      } else if (d > 0 && d < step * 1.6) {
        addDot(paths.edge, x, y, dotR * 1.2 * fade + 0.3)
      } else if (d < 0 && -d < reachY) {
        const strength = 1 + d / reachY
        const li = Math.min(levelsN - 1, Math.floor(strength * fade * levelsN))
        addDot(paths.blue[li], x, y, dotR * (0.8 + strength * 0.4))
      }
    }
  }
  const g = cfg.gradient
  const levelCol = (i: number): string =>
    paletteMode
      ? withAlpha(
          sampleGradient(g.stops, (i / (levelsN - 1)) * 0.8, t, g.cycleColors, g.cycleSpeed),
          0.18 + (i / (levelsN - 1)) * 0.72,
        )
      : `rgba(90,140,255,${(0.18 + (i / (levelsN - 1)) * 0.72).toFixed(2)})`
  const edgeCol = paletteMode
    ? withAlpha(sampleGradient(g.stops, 0.88, t, g.cycleColors, g.cycleSpeed), 0.95)
    : 'rgba(255,120,70,0.95)'
  const coreCol = paletteMode
    ? withAlpha(sampleGradient(g.stops, 1, t, g.cycleColors, g.cycleSpeed), 0.98)
    : 'rgba(255,245,235,0.98)'
  const drawDots = (ctx: CanvasRenderingContext2D): void => {
    for (let i = 0; i < levelsN; i++) {
      ctx.fillStyle = levelCol(i)
      ctx.fill(paths.blue[i])
    }
    ctx.fillStyle = edgeCol
    ctx.fill(paths.edge)
    ctx.fillStyle = coreCol
    ctx.fill(paths.core)
  }
  sCtx.save()
  sCtx.globalCompositeOperation = 'lighter'
  drawDots(sCtx)
  if (mirrorMode === 'mirror') {
    sCtx.save()
    flipAroundLine(sCtx, copyLine)
    drawDots(sCtx)
    sCtx.restore()
  }
  sCtx.restore()
  blitLightContent(ctx, content.canvas)

  /* ---- pass 4 — the film grain (masked to the map) ---- */
  lightDressing(ctx, content.canvas, grainAmt, (dctx) => {
    const pat = spectrumGrainPattern(dctx)
    if (pat) {
      dctx.fillStyle = pat
      dctx.fillRect(0, 0, W, H)
    }
  })
}

/**
 * Tube — the neon-ring look from the videobolt bbpixel TUBE Viz reference:
 * a glowing neon tube breathing around the stage's center, dotted equalizer
 * rays reaching in from the ring (each riding its own slice of the spectrum,
 * the four cardinal streams running nearly to the center), concentric echo
 * arcs rippling outward behind it like a tunnel receding into the dark —
 * the whole stage pulsing to the beat over the project's own background.
 *
 * Pipeline (the neon language the reference burns with, straight additive —
 * no backdrop, the ring needs the user's dark space): the ring is 72 arc
 * segments each colored by its own position on the circular ramp (signature:
 * the reference's magenta→teal sweep — hot pink at the top flowing to teal
 * at the bottom through the sides), stacked in the wall's own fade language
 * — halo / body / core strokes of falling width and rising alpha (a Gaussian
 * cross-section, no hard edges), with a white-hot inner sheen; on a hard
 * bass hit the ring fractures into four arcs whose rotating gaps widen with
 * the punch (the reference's beat strobe), the ends dissolving like the
 * buffers' feathered edges. The rays are columns of dots from just inside
 * the ring inward, each dot's size and alpha falling toward the center, the
 * N/E/S/W accents running longer and fatter. The tunnel echoes spawn at the
 * ring and cycle outward, fading as they expand (the 3D depth cue), their
 * spans breathing with the clock.
 *
 * Audio: the rays map the smoothed spectrum bands (Sensitivity scales the
 * punch, the idle sculpt keeps the field alive while paused), the ring's
 * radius breathes with the bass and its brightness with the smoothed level,
 * the beat envelope (fast attack, slow release) drives the arc fracture,
 * and the echoes brighten with the energy. Paused / silent tracks fall back
 * to the idle sculpt — the ring hums, the rays sway, the tunnel still
 * drifts.
 *
 * Shape & motion: tube answers the shared Sensitivity and Glow switch (the
 * bloom layers ride the dial) — no Mirror family (a mirrored ring is the
 * same ring), no Orientation (a ring is symmetric), no Roundness / Gap (the
 * neon is strokes and dots — already soft and spaced).
 *
 * Colors: 'signature' keeps the reference's own magenta→teal circular sweep;
 * 'palette' samples the user's gradient around the ring — first stop at the
 * top, last at the bottom, the cycle sweep riding along. The white-hot
 * cores and the grain keep the reference look either way.
 *
 * Determinism: the beat envelope lives in a stamp-guarded per-style slot
 * (the dispatch re-runs the draw for the invert stencil, and a second run
 * in the SAME frame must read the same pulse — not step it twice); every
 * clock reads styleTime — same config + frame → same pixels in preview and
 * export.
 */
const tubePulseState = new Map<string, { stamp: number; glow: number }>()

function drawTubeStyle(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { width: W, height: H } = rc
  const t = frame.styleTime
  const sens = clamp(cfg.sensitivity, 0, 3)
  const la = visualizerLayerAlpha(cfg)
  if (la <= 0.002) return
  // The whole neon stage sums through a full-res snapshot of its own
  // content (see lightContent): ring, rays and echoes land in the snapshot
  // with the layer context's live transform baked in, then blit back
  // additively — the same burn as drawing straight onto the layer — and the
  // film grain masks through the snapshot's alpha. Over the perspective
  // warp's transparent stage copy an unmasked 'overlay' grain would slab
  // the whole tilted frame (the user's "ugly box"); masked, it rides the
  // neon exactly like it does on the composed canvas. The snapshot's
  // context is the same object every frame, so the kick detector's
  // per-canvas envelope state rides it unchanged.
  const content = lightContent(rc.ctx, 'viz:tubeContent')
  const ctx = content.ctx

  // Dials — every read through ?? so a stale raw config never NaNs the draw.
  const rays = Math.round(clamp(cfg.tubeRays ?? 56, 24, 96))
  const glowAmt = clamp(cfg.tubeGlow ?? 0.7, 0, 1)
  const speed = clamp(cfg.tubeSpeed ?? 0.5, 0.05, 1)
  const thickK = clamp(cfg.tubeThickness ?? 1, 0.4, 2.2)
  const sizeK = clamp(cfg.tubeSize ?? 1, 0.55, 1.35)
  const grainAmt = clamp(cfg.tubeGrain ?? 0.1, 0, 0.5)

  // The rays' spectrum (the light styles' smoothed sampler — idle sculpt
  // included); level reads off the same bands to steer the ring's glow.
  const bands = lightBands('tube', rays, frame, sens, 3.1 + t * (0.2 + speed * 0.6) * 0.35)
  let sum = 0
  for (let i = 0; i < rays; i++) sum += bands[i] ?? 0
  const level = clamp01(sum / rays)

  // The ring's brightness rides a smoothed level (stamp-guarded like the
  // bands, so the invert stencil's second run reads the same pulse).
  let ps = tubePulseState.get('tube')
  if (!ps || ps.stamp !== t) {
    const prev = ps ?? { stamp: NaN, glow: 0.35 }
    const tgtGlow = clamp01(0.2 + level * 0.85)
    ps = { stamp: t, glow: prev.glow + (tgtGlow - prev.glow) * 0.2 }
    tubePulseState.set('tube', ps)
  }
  const glowLevel = ps.glow

  // Geometry — the ring centers on the canvas at a FIXED radius (the size
  // dial, nothing else). The bass/level scale pump is gone: it read as the
  // WHOLE visual bouncing with the beat (the user: "i dont like how you
  // tube and portal whole visual bounces with the beat still") — the size
  // is not the reaction; the reaction lives in the ring's own fracture and
  // the ray dots' band responses (pass 2 / pass 3).
  const cx = W / 2
  const cy = H / 2
  const R = Math.min(W, H) * 0.335 * sizeK
  const tubeW = Math.max(3, R * 0.062) * thickK
  const TAU = Math.PI * 2

  // The beat — the app's own kick-onset detector (the same one the
  // background zoom flicker rides) listening to the clean sub channel,
  // paced by the Sensitivity dial (same mapping as the portal ring): a
  // real low-end SLAM fires the envelope (hold 0.3s, then a 0.25s linear
  // release — the reference's arc strobe holds the beat), while sustained
  // bass and the idle sculpt's hum never fire (their level is flat — no
  // rise, no fracture, the ring stays whole). State lives per canvas + key,
  // and a time regression (seek / loop restart) resets it.
  const beat = flipGateKick(
    ctx,
    clamp01(frame.sub),
    frame.time,
    clamp01((cfg.sensitivity ?? 1.2) / 2.2),
    0.3,
    'tubeRing',
  ).env

  /* ---- colors ----
   * The circular ramp, three sources, one orientation format — a pole at
   * the TOP of the ring (u=0), the other at the BOTTOM (u=0.5), the sides
   * the blend, the loop closing seamlessly at 12 o'clock. Signature: the
   * reference's magenta→teal arc. Custom: the two picked tube colors
   * blended the same way. Palette: the user's gradient folded symmetric
   * around the circle (first stop at the top, last at the bottom, no
   * seam). The hot variants push toward white for the core passes. */
  const rgbAt = circularRampRGB(
    cfg.tubeColors ?? 'signature',
    cfg.tubeColorTop ?? '#ff29a6',
    cfg.tubeColorBottom ?? '#29ffe2',
    cfg.gradient.stops,
    t,
    cfg.gradient.cycleColors,
    cfg.gradient.cycleSpeed,
  )
  const mixWhite = (rgb: [number, number, number], k: number): [number, number, number] => [
    rgb[0] + (255 - rgb[0]) * k,
    rgb[1] + (255 - rgb[1]) * k,
    rgb[2] + (255 - rgb[2]) * k,
  ]
  const rgbaAt = (u: number, hot: number, a: number): string => {
    const [r, g, b] = mixWhite(rgbAt(u), hot)
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${clamp(a, 0, 1).toFixed(3)})`
  }

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'

  /* ---- pass 1 — the tunnel echo arcs ----
   * Three echoes cycle outward from just past the ring (the 3D tunnel
   * receding), fading as they expand; their spans breathe with the clock
   * and their brightness rides the smoothed level — a whisper when the
   * stage is quiet, a visible depth on the drop. One faint inner echo
   * hugs inside the ring the same way. */
  const echoK = 0.35 + glowLevel * 0.65
  const drawEcho = (rE: number, fade: number, span: number, a0: number, wK: number, hot: number): void => {
    const midU = (((a0 + span / 2 + Math.PI / 2) / TAU) % 1 + 1) % 1
    ctx.lineWidth = Math.max(1, tubeW * wK)
    // the echo's own halo + core (the tube's fade language, thinner)
    ctx.strokeStyle = rgbaAt(midU, hot, fade * 0.35)
    ctx.beginPath()
    ctx.arc(cx, cy, rE, a0, a0 + span)
    ctx.stroke()
    ctx.strokeStyle = rgbaAt(midU, hot + 0.25, fade)
    ctx.beginPath()
    ctx.arc(cx, cy, rE, a0, a0 + span)
    ctx.stroke()
  }
  for (let e = 0; e < 3; e++) {
    const prog = (t * (0.09 + speed * 0.16) + e / 3) % 1
    const rE = R * (1.24 + prog * 0.6)
    const fade = (1 - prog) * (1 - prog) * 0.22 * echoK
    const span = TAU * (0.18 + 0.09 * Math.sin(e * 2.1 + t * 0.18 * (0.4 + speed)))
    const a0 = t * (0.16 + e * 0.08) * (0.4 + speed) * (e % 2 === 0 ? 1 : -1) + e * 1.7
    drawEcho(rE, fade, span, a0, 0.42, 0)
  }
  // ...and the faint inner echo hugging inside the ring
  drawEcho(R * 0.78, 0.09 * echoK, TAU * 0.24, t * 0.1 * (0.4 + speed) + 2.2, 0.4, 0)

  /* ---- pass 2 — the neon ring ----
   * 72 arc segments, each colored by its own position on the circular
   * ramp, stacked halo→body→core (falling width, rising alpha — the
   * Gaussian cross-section, no hard edges). On a hard bass hit the ring
   * fractures into four arcs whose gaps widen with the punch and drift
   * with the clock; the ends taper out over the gap's shoulder so nothing
   * cuts hard. Brightness rides the smoothed level — faint in the quiet,
   * blazing on the drop. */
  const segN = 72
  const arcRot = t * 0.3 * (0.3 + speed)
  const gapAng = beat * (0.13 + 0.2 * beat)
  const ringA = 0.24 + 0.76 * Math.pow(glowLevel, 1.2)
  const drawRingPass = (wK: number, aK: number, hot: number): void => {
    ctx.lineWidth = Math.max(1, tubeW * wK)
    for (let s = 0; s < segN; s++) {
      const a0 = (s / segN) * TAU
      const u = ((((a0 + Math.PI / 2) / TAU) % 1) + 1) % 1
      let env = 1
      if (gapAng > 0.005) {
        // distance from this segment to the nearest gap center (four,
        // spaced a quarter turn, drifting with arcRot)
        let d = Math.abs(a0 - arcRot) % (Math.PI / 2)
        if (d > Math.PI / 4) d = Math.PI / 2 - d
        if (d < gapAng) continue
        env = Math.min(1, (d - gapAng) / (gapAng * 1.6))
      }
      ctx.strokeStyle = rgbaAt(u, hot, ringA * aK * env)
      ctx.beginPath()
      ctx.arc(cx, cy, R, a0, a0 + TAU / segN)
      ctx.stroke()
    }
  }
  if (cfg.glow && glowAmt > 0.004) drawRingPass(3.4, 0.17 * glowAmt, 0)
  drawRingPass(1.9, 0.34, 0)
  drawRingPass(0.85, 0.9, 0.28)
  drawRingPass(0.32, 0.55, 0.75)

  /* ---- pass 3 — the dotted equalizer rays ----
   * Columns of dots from just inside the ring reaching in toward the
   * center, each ray riding its own band: the dot run's length grows with
   * the band, dots shrinking and fading toward the middle. The four
   * cardinal streams (the reference's long N/S/E/W dotted lines through
   * the level layout) run longer, fatter and brighter. */
  const rOut = R - tubeW * 1.5 - R * 0.03
  const pitch = Math.max(4, R * 0.058)
  for (let i = 0; i < rays; i++) {
    const u = i / rays
    // The spectrum reads mirrored around the vertical axis — bass at the
    // top, treble at the bottom, both sides reading the same band (the
    // reference's symmetric circular spectrum).
    const band = bands[Math.round(Math.abs(2 * u - 1) * (rays - 1))] ?? 0
    // the four cardinals (u = 0, .25, .5, .75 — top / right / bottom / left)
    const dq = Math.abs(u * 4 - Math.round(u * 4)) * rays
    const cardinal = dq < 0.4
    const ang = u * TAU - Math.PI / 2
    const len = R * (0.30 + band * 0.56) * (cardinal ? 1.35 : 1)
    const rIn = Math.max(R * 0.12, rOut - len)
    const steps = Math.max(1, Math.round((rOut - rIn) / pitch))
    const bright = 0.3 + 0.7 * band
    const sizeK2 = cardinal ? 1.3 : 1
    for (let d = 0; d <= steps; d++) {
      const r = rOut - ((rOut - rIn) * d) / steps
      const f = d / steps
      const ds = Math.max(0.8, pitch * (0.3 - 0.12 * f)) * sizeK2
      const x = cx + Math.cos(ang) * r
      const y = cy + Math.sin(ang) * r
      const aDot = (0.62 - 0.34 * f) * bright
      if (cfg.glow && glowAmt > 0.004) {
        ctx.fillStyle = rgbaAt(u, 0, aDot * 0.18 * glowAmt * (cardinal ? 1.4 : 1))
        ctx.beginPath()
        ctx.arc(x, y, ds * 2.2, 0, TAU)
        ctx.fill()
      }
      ctx.fillStyle = rgbaAt(u, f * 0.22, aDot)
      ctx.beginPath()
      ctx.arc(x, y, ds, 0, TAU)
      ctx.fill()
    }
  }

  ctx.restore()
  blitLightContent(rc.ctx, content.canvas)

  /* ---- pass 4 — the film grain (masked to the neon) ---- */
  lightDressing(rc.ctx, content.canvas, grainAmt, (dctx) => {
    const pat = spectrumGrainPattern(dctx)
    if (pat) {
      dctx.fillStyle = pat
      dctx.fillRect(0, 0, W, H)
    }
  })
}

/** HSL → rgb for the tube/portal signature ramp (the factory call uses
 *  full saturation and the neon lightness) — a local helper so the ramp
 *  needs no color parsing. */
function hslToRgbLocal(hue: number, sat = 1, lig = 0.58): [number, number, number] {
  const h = ((hue % 360) + 360) % 360 / 360
  const s = sat
  const l = lig
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const chan = (tt: number): number => {
    let tc = tt
    if (tc < 0) tc += 1
    if (tc > 1) tc -= 1
    if (tc < 1 / 6) return p + (q - p) * 6 * tc
    if (tc < 1 / 2) return q
    if (tc < 2 / 3) return p + (q - p) * (2 / 3 - tc) * 6
    return p
  }
  return [chan(h + 1 / 3) * 255, chan(h) * 255, chan(h - 1 / 3) * 255]
}

/** rgb (0–255) → hsl — the Custom poles' parse step (pairs with
 *  hslToRgbLocal so the picked colors blend in the ramp's own space). */
function rgbToHslLocal(rgb: [number, number, number]): [number, number, number] {
  const r = rgb[0] / 255
  const g = rgb[1] / 255
  const b = rgb[2] / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const c = max - min
  if (c < 0.0001) return [0, 0, l]
  let h: number
  if (max === r) h = 60 * (((g - b) / c) % 6)
  else if (max === g) h = 60 * ((b - r) / c + 2)
  else h = 60 * ((r - g) / c + 4)
  if (h < 0) h += 360
  const s = c / (1 - Math.abs(2 * l - 1))
  return [h, Math.min(1, Math.max(0, s)), l]
}

/** The circular color ramp the tube and portal stages burn — ONE
 *  orientation format, whichever mode paints it: a pole at the top of
 *  the ring (u=0), the other pole at the bottom (u=0.5), the sides the
 *  blend, so the loop closes seamlessly at 12 o'clock.
 *
 *  - Signature: the reference's magenta→teal hue arc (325° → 172°
 *    through the violet-blue sides, the exact colors the template
 *    preview shows).
 *  - Custom: the two picked colors blended the same way — shortest hue
 *    path between the poles, saturation and lightness lerped along it
 *    (the factory pickers hold the signature poles, so untouched Custom
 *    is the Signature look; picking two near colors collapses the sweep
 *    into that family).
 *  - Palette: the user's gradient folded SYMMETRICALLY around the
 *    circle — first stop at the top, last at the bottom, the ramp's
 *    middle on BOTH sides (u mirrors 1-|2u-1|) — so the ring closes
 *    seamlessly even though a linear gradient's ends don't match; the
 *    cycle sweep rides along inside the fold.
 *
 *  Returns the rgb sampler every element of the style reads. */
function circularRampRGB(
  mode: 'signature' | 'custom' | 'palette',
  topColor: string,
  bottomColor: string,
  stops: ColorStop[],
  time: number,
  cycle: boolean,
  cycleSpeed: number,
): (u: number) => [number, number, number] {
  const TAU = Math.PI * 2
  // The signature arc — shared by both styles, u=0 the top pole.
  const sigRGB = (u: number): [number, number, number] => {
    const k = (1 - Math.cos(u * TAU)) / 2
    return hslToRgbLocal(325 - 153 * k)
  }
  if (mode === 'palette') {
    return (u: number): [number, number, number] => {
      const folded = 1 - Math.abs(2 * u - 1)
      const c = parseColor(sampleGradient(stops, folded, time, cycle, cycleSpeed))
      return c ? [c.r, c.g, c.b] : sigRGB(u)
    }
  }
  if (mode === 'custom') {
    const top = parseColor(topColor)
    const bottom = parseColor(bottomColor)
    if (top && bottom) {
      const [h1, s1, l1] = rgbToHslLocal([top.r, top.g, top.b])
      const [h2, s2, l2] = rgbToHslLocal([bottom.r, bottom.g, bottom.b])
      // shortest hue path between the poles (the signature's own arc is
      // exactly this: 325° → 172° runs -153°, through the violet side)
      let dh = h2 - h1
      if (dh > 180) dh -= 360
      if (dh < -180) dh += 360
      return (u: number): [number, number, number] => {
        const f = 1 - Math.abs(2 * u - 1)
        return hslToRgbLocal(h1 + dh * f, s1 + (s2 - s1) * f, l1 + (l2 - l1) * f)
      }
    }
    return sigRGB
  }
  return sigRGB
}

/**
 * Portal — the second take at the videobolt bbpixel TUBE Viz reference
 * (the user liked the flat-ring "Tube" port but asked for another style
 * that follows the actual design: "try on another visualizer to get
 * closer to the style in tube-viz, just make a new name for it"). The
 * design was cracked from the template's own DASH preview stream
 * (reassembled + every frame pulled): it is a STAGE, not a flight —
 * the user said it outright ("it's not a tunnel as you're showing"):
 *
 *  - THE PORTAL RING — the smooth neon tube at its fixed radius, pink
 *    at the top flowing to teal at the bottom through the violet-blue
 *    sides; it rests BROKEN into four arcs (the cuts drift with the
 *    clock) and every kick slides the four arcs TOWARDS EACH OTHER
 *    until they complete the circle, then they ease back open (the
 *    secondary beat response — the combs below are the main stage);
 *  - THE COMBS — four mirror-symmetric combs growing out of the four
 *    cardinal axes (the colored 4-split the user calls "the tunnel
 *    part"): a ladder of tick rows on FIXED concentric circles
 *    (log-spaced, bunching toward the center like the frame), every
 *    tick TANGENTIAL to its circle — horizontal at the N/S axes,
 *    VERTICAL at the E/W waists, perpendicular to its radius (the
 *    design's real tell; the first builds' all-horizontal rungs were a
 *    misread of the top strip only). Slots mirror across each axis so
 *    the combs stay symmetric, the fan opens with radius, and the
 *    diagonals stay nearly empty (a sprinkle of lone dots);
 *  - THE BEAT — one detector, two geometric responses, zero brightness
 *    changes: the kick's closure envelope slides the ring's four cuts
 *    shut AND fans the four combs further open toward each other (the
 *    user: "the 4 areas of broken circle to expand toward eachother with
 *    the beat" — the slots slide around the circle into the diagonal
 *    gaps, the four areas reaching toward one another, then easing back
 *    open on the release; the ticks themselves never stretch — see THE
 *    REACH below);
 *  - THE REACH — the music's shape and the Sensitivity dial drive how
 *    far each comb fans AROUND its axis toward the next color (GEOMETRY,
 *    never brightness — the user, after the beat landed: "sensitivity
 *    doesnt change how far the lines go towards the color next to it,
 *    the way you have it is the pieces of the same color just overlap"):
 *    the dial sets the resting spread, each row's spectrum band (outer
 *    rows = bass, what slams on the drop) widens it with the music, the
 *    kick fans all four further toward each other — and the spread
 *    re-spaces the slots as it grows, so ticks never stretch into their
 *    same-color neighbors;
 *  - THE STILLNESS — everything else the user pinned: no level pump, no
 *    level→glow, no per-band alphas — every brightness is a fixed
 *    constant, the remaining idle motion rides the clock (a slow
 *    per-row shimmer keeps the ladder alive while paused).
 *  - the dressing: faint groove circles filling the frame out past the
 *    corners, huge echo arcs cycling through them, film grain finishing.
 *
 * Audio: TWO listeners, both GEOMETRY-only — the clean sub channel's
 * onset detector (the ring closure + the comb reach fan, paced by
 * Sensitivity) and the per-row spectrum sampler (each row's REACH widens
 * with its band, scaled by Sensitivity). Brightness never reacts,
 * paused or playing.
 *
 * Shape & motion: a centered circular look like the vein tunnel / tube —
 * skips the vertical-orientation branch, answers no Mirror family /
 * Roundness / Gap; shares the Glow switch (the halo passes ride
 * portalGlow).
 *
 * Colors: 'signature' keeps the reference's magenta→teal sweep (the same
 * ramp the Tube burns); 'palette' samples the user's gradient around the
 * circle — first stop at the top, last at the bottom, the cycle sweep
 * riding along.
 *
 * Determinism: rung jitter / skip come from mulberry32 pulled in a fixed
 * per-frame order (no Math.random), the closure smoother lives in a
 * stamp-guarded slot (the invert stencil's second run in the same frame
 * reads the same closure, not a second step), the kick detector keys on
 * the content snapshot's context, and every clock reads styleTime —
 * same config + frame → same pixels in preview and export.
 */
/** The ring-closure smoother's per-frame state (see drawPortalStyle). */
const portalCloseState = new Map<string, { stamp: number; close: number }>()

function drawPortalStyle(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { width: W, height: H } = rc
  const t = frame.styleTime
  const la = visualizerLayerAlpha(cfg)
  if (la <= 0.002) return
  // The whole neon stage sums through a full-res snapshot of its own
  // content (see lightContent — the same language the tube answers the
  // perspective tilt with): rungs, ring and echoes land in the snapshot
  // with the layer context's live transform baked in, then blit back
  // additively — the same burn as drawing straight onto the layer — and
  // the film grain masks through the snapshot's alpha.
  const content = lightContent(rc.ctx, 'viz:portalContent')
  const ctx = content.ctx

  // Dials — every read through ?? so a stale raw config never NaNs the draw.
  const rows = Math.round(clamp(cfg.portalRows ?? 26, 12, 36))
  const glowAmt = clamp(cfg.portalGlow ?? 0.7, 0, 1)
  const speed = clamp(cfg.portalSpeed ?? 0.5, 0.05, 1)
  const thickK = clamp(cfg.portalThickness ?? 1, 0.4, 2.2)
  const sizeK = clamp(cfg.portalSize ?? 1, 0.55, 1.35)
  const grainAmt = clamp(cfg.portalGrain ?? 0.1, 0, 0.5)

  // AUDIO CONTRACT — the user pinned it down across several rounds: the
  // level pump, the level→glow coupling and the per-band comb alphas all
  // read as unwanted reactions ("why is it still just getting brighter
  // with the music"), the beat gesture was re-aimed twice onto the right
  // element ("i just want it to have the 4 areas of broken circle to
  // expand toward eachother with the beat" — the colored 4-split comb
  // ladder, "the tunnel part"), and the pendulum over-corrected —
  // "now shape and motion dont have an affect in the visualizer": the
  // b5150ba strip left the combs deaf to everything but the kick. The
  // settled contract: the music's SHAPE and MOTION drive GEOMETRY only,
  // brightness never moves —
  //   1. the per-row spectrum sampler below (each row's REACH widens with
  //      its band, outer rows = bass) answers the music's shape;
  //   2. the kick detector answers its motion — the ring's four cuts
  //      slide closed AND the four comb fans spread further toward each
  //      other (the reach extending around the circle) on the hit;
  // and every alpha / hot value stays a fixed constant. The SENSITIVITY
  // dial (0.1..3) does double duty: raw value scales the spectrum into
  // the rows' reach, and its /2.2 mapping paces the kick detector's
  // strictness curve AND sets the resting spread (the 1.2 default lands
  // on the historical hard-coded 0.55 strictness and the historical
  // full 0.5-rad fan).
  // The wall's spectrum — the light styles' smoothed sampler (the idle
  // sculpt keeps the ladder breathing while paused, its pattern morphing
  // on a Speed-paced clock). Slot 'portal' is stamp-guarded per frame,
  // so the invert stencil's second run reads the same bands.
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bands = lightBands('portal', 48, frame, sens, 2.4 + t * (0.2 + speed * 0.6) * 0.3)
  const bn = bands.length
  // The Sensitivity dial sets how far each comb fans around its axis toward
  // the next color at rest (see pass 2's REACH note): mapped onto the same
  // 0..1 curve the kick detector uses (the 1.2 default lands on the
  // historical full 0.5-rad spread) — 0.54× of it at the dial floor, 1.73×
  // at the top, where the combs reach past the diagonals toward each other.
  const reachK = 0.5 + 0.9 * clamp01(sens / 2.2)

  const cx = W / 2
  const cy = H / 2
  const R = Math.min(W, H) * 0.38 * sizeK
  const tubeW = Math.max(3, R * 0.058) * thickK
  const TAU = Math.PI * 2

  // The kick — the app's own onset detector on the clean sub channel (the
  // same one the tube ring's fracture rides), paced by the Sensitivity
  // dial (see the audio contract): a real low-end SLAM pulls the mouth
  // ring's four arcs towards each other until they touch — a seamless
  // full circle — then the cuts ease back open. The envelope is SHORT on
  // purpose (0.14s hold, then a 0.2s release): on four-on-the-floor music
  // a kick lands every ~0.5s, and the old 0.26s+0.25s envelope was still
  // ~90% open when the next kick arrived — the circle SAT complete and
  // nothing visibly moved (the user: "you not having the proper part i
  // want moving you are only moving the part i dont care whether or not
  // it moves"). Short enough that the broken circle re-opens between
  // every kick and the four arcs read expanding toward each other per
  // beat. State lives per canvas + key; a time regression (seek / loop
  // restart) resets it.
  const beat = flipGateKick(
    ctx,
    clamp01(frame.sub),
    frame.time,
    clamp01((cfg.sensitivity ?? 1.2) / 2.2),
    0.14,
    'portalRing',
    0.2,
  ).env
  // The completion motion gets a ~50ms exponential attack of its own: the
  // kick env SNAPS to 1 on the fire frame, and an instant snap would read
  // as a strobe, not as the arcs SLIDING towards each other. The smoother
  // is stamp-guarded (the invert stencil's second run in the same frame
  // must read the same closure, not a second step); the release rides the
  // env's own linear fall back down through the same curve, so the cuts
  // ease open again and the resting broken circle is back before the
  // next kick.
  let cs = portalCloseState.get('portal')
  if (!cs || cs.stamp !== t) {
    const prev = cs ?? { stamp: NaN, close: 0 }
    const dt = Number.isFinite(prev.stamp) ? clamp(t - prev.stamp, 0.001, 0.1) : 0.016
    cs = { stamp: t, close: prev.close + (beat - prev.close) * (1 - Math.exp(-dt / 0.05)) }
    portalCloseState.set('portal', cs)
  }
  const close = cs.close

  /* ---- colors ----
   * The tube's circular ramp, three sources, one orientation format — a
   * pole at the TOP of the ring (u=0), the other at the BOTTOM (u=0.5),
   * the sides the blend, the loop closing seamlessly at 12 o'clock.
   * Signature: the reference's magenta→teal arc. Custom: the two picked
   * portal colors blended the same way. Palette: the user's gradient
   * folded symmetric around the circle (first stop at the top, last at
   * the bottom, no seam). The hot variants push toward white for the
   * cores and the near ticks. */
  const rgbAt = circularRampRGB(
    cfg.portalColors ?? 'signature',
    cfg.portalColorTop ?? '#ff29a6',
    cfg.portalColorBottom ?? '#29ffe2',
    cfg.gradient.stops,
    t,
    cfg.gradient.cycleColors,
    cfg.gradient.cycleSpeed,
  )
  const mixWhite = (rgb: [number, number, number], k: number): [number, number, number] => [
    rgb[0] + (255 - rgb[0]) * k,
    rgb[1] + (255 - rgb[1]) * k,
    rgb[2] + (255 - rgb[2]) * k,
  ]
  const rgbaAt = (u: number, hot: number, a: number): string => {
    const [r, g, b] = mixWhite(rgbAt(u), hot)
    return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${clamp(a, 0, 1).toFixed(3)})`
  }

  ctx.save()
  ctx.globalCompositeOperation = 'lighter'
  ctx.lineCap = 'round'

  /* ---- pass 1 — the echo arcs outside the mouth ----
   * Three huge faint arcs cycle outward past the ring (the tunnel wall
   * nearer than the mouth — the depth cue the reference's corners carry),
   * fading as they expand, their spans breathing with the clock. Fixed
   * brightness — no level coupling (see the audio contract). */
  const echoK = 0.72
  const drawEcho = (rE: number, fade: number, span: number, a0: number, wK: number): void => {
    const midU = ((((a0 + span / 2 + Math.PI / 2) / TAU) % 1) + 1) % 1
    ctx.lineWidth = Math.max(1, tubeW * wK)
    ctx.strokeStyle = rgbaAt(midU, 0, fade * 0.35)
    ctx.beginPath()
    ctx.arc(cx, cy, rE, a0, a0 + span)
    ctx.stroke()
    ctx.strokeStyle = rgbaAt(midU, 0.2, fade)
    ctx.beginPath()
    ctx.arc(cx, cy, rE, a0, a0 + span)
    ctx.stroke()
  }
  for (let e = 0; e < 3; e++) {
    const prog = (t * (0.08 + speed * 0.14) + e / 3) % 1
    const rE = R * (1.25 + prog * 0.95)
    const fade = (1 - prog) * (1 - prog) * 0.26 * echoK
    const span = TAU * (0.16 + 0.08 * Math.sin(e * 2.3 + t * 0.16 * (0.4 + speed)))
    const a0 = t * (0.14 + e * 0.07) * (0.4 + speed) * (e % 2 === 0 ? 1 : -1) + e * 1.9
    drawEcho(rE, fade, span, a0, 0.5)
  }

  /* ---- pass 2 — the combs: the colored 4-split, the BEAT's main stage ----
   * NOT a tunnel flight (the user: "it's not a tunnel as you're showing";
   * the frame-diff correlation confirmed zero drift — rows sit still).
   * Four mirror-symmetric combs grow out of the four cardinal axes: a
   * ladder of tick rows on FIXED concentric circles (log-spaced —
   * bunching toward the center like the frame), every tick TANGENTIAL to
   * its circle (horizontal at the N/S axes, VERTICAL at the E/W waists —
   * perpendicular to its radius). Slots mirror across each axis (one
   * seeded decision per slot shared by ± sides) so the combs stay
   * symmetric, the fan opens with radius, the diagonals stay nearly
   * empty, and the ladder fades in from the vanishing point and dies
   * past the ring at the frame edge. THE MUSIC moves them, GEOMETRY
   * only (alpha and hot stay fixed — no brightness pumping, see the
   * audio contract):
   *  - REACH: how far each comb fans AROUND its axis toward the next
   *    color is the reaction the user dialed Sensitivity for ("sensitivity
   *    doesnt change how far the lines go towards the color next to it"):
   *    the Sensitivity dial sets the resting spread, the row's band
   *    (outer rows = bass, what slams) widens it with the music's shape,
   *    and the kick closure envelope fans all four combs further toward
   *    each other on the hit (the "4 areas of broken circle expanding
   *    toward eachother" gesture), easing back open on the release. The
   *    spread re-spaces the slots as it grows — the ticks NEVER stretch
   *    into each other (the user: "the way you have it is the pieces of
   *    the same color just overlap" — the old beat stretched every tick
   *    along its circle until same-color neighbors piled up; a capped
   *    spread keeps the reach a real reach, not a pile-up);
   *  - IDLE: a slow per-row clock sine (radius phases it, the Speed dial
   *    paces it) breathes every tick's length while paused — and the idle
   *    sculpt's pattern (the paused bands) morphs on the same clock. */
  const rowsN = rows
  const rIn = R * 0.16
  const rOut = R * 1.5
  const growth = Math.pow(rOut / rIn, 1 / Math.max(1, rowsN - 1))
  const axes = [-Math.PI / 2, 0, Math.PI / 2, Math.PI]
  const SLOTS = 6
  const rnd = mulberry32(0x5eed | 0)
  for (let k = 0; k < rowsN; k++) {
    // NOTE: rowT, NOT t — t is styleTime (the clock); the old loop-local
    // `t` shadowed it and froze the whole ladder's idle breathing (the
    // Speed dial paced nothing on the combs).
    const rowT = rowsN <= 1 ? 1 : k / (rowsN - 1)
    const r = rIn * Math.pow(growth, k)
    // radial envelope: near the vanishing point the ladder is barely a
    // hint (the frame's inner ticks are dim dots — the combs really start
    // past the inner third), and it dies past the ring at the frame edge
    // — the outer band is the show
    const env = clamp01((r - R * 0.3) / (R * 0.28)) * (r > R * 1.32 ? clamp01((R * 1.5 - r) / (R * 0.18)) : 1)
    if (env < 0.02) continue
    // this row's spectrum band: outer rows carry the bass (the big bars
    // beyond the ring are what slam on the drop), inner rows the highs —
    // it widens the row's REACH below, never the tick length
    const band = bands[Math.round((1 - rowT) * (bn - 1))] ?? 0
    // the clock-driven shimmer: a slow sine per circle (radius phases it,
    // the speed dial paces it) — the combs' idle breathing; the BAND
    // (shape) and the BEAT (closure fan) sit on top of this below
    const breath = 0.5 + 0.5 * Math.sin(t * (0.5 + speed) + r * 0.02)
    // the faint structural grooves — every few radii a full circle fills
    // the frame out past the corners (24 segments so the groove carries
    // the circular ramp like everything else)
    if (k % 3 === 0) {
      const aRib = env * 0.08
      if (aRib > 0.004) {
        ctx.lineWidth = Math.max(0.6, 2.2 * S * thickK)
        for (let sg = 0; sg < 24; sg++) {
          const a0 = (sg / 24) * TAU
          const u = ((((a0 + Math.PI / 2) / TAU) % 1) + 1) % 1
          ctx.strokeStyle = rgbaAt(u, 0, aRib)
          ctx.beginPath()
          ctx.arc(cx, cy, r, a0, a0 + TAU / 24)
          ctx.stroke()
        }
      }
    }
    // the comb: opening angle widens with radius (the fan the frame
    // shows) — and the REACH is the reaction the user asked for: the
    // Sensitivity dial sets the resting spread toward the next color, the
    // row's band widens it with the music's shape and the BEAT fans all
    // four combs further toward each other on the closure envelope, then
    // everything eases back with the release. Capped just past the
    // diagonal: the combs reach TOWARD their neighbor and may just touch
    // it at the extremes — the spread re-spaces the slots as it grows, so
    // the ticks keep their separation instead of piling up (the old beat
    // stretched every tick into its same-color neighbors instead).
    const spread = Math.min(
      (0.15 + 0.35 * rowT) * reachK * (0.78 + 0.32 * band) * (1 + 0.4 * close),
      0.95,
    )
    for (let sIdx = 0; sIdx <= SLOTS; sIdx++) {
      // two pulls per slot in a fixed order — deterministic per frame,
      // shared by both mirror sides so the combs stay symmetric
      const keepRoll = rnd()
      const jit = (rnd() - 0.5) * 0.5
      const keepP = sIdx === 0 ? 0.92 : 0.44 + 0.4 * (1 - sIdx / SLOTS)
      if (keepRoll > keepP) continue
      const dOff = spread * (sIdx / SLOTS) + jit * (spread / SLOTS)
      // the tick: a TANGENTIAL chord (perpendicular to the radius —
      // vertical at the waists), arc length FIXED to the frame's dash
      // scale and breathing only on the clock's shimmer — the reach moves
      // the slots around the circle, the length never pumps (the user:
      // "the pieces of the same color just overlap" — stretching was the
      // pile-up). Brightness stays fixed too.
      const half = r * (0.032 + 0.036 * rowT) * (0.62 + 0.42 * breath)
      if (half < 0.7) continue
      const lw = Math.max(1, R * 0.017 * (0.55 + 0.55 * rowT) * thickK)
      const hot = 0.15 * rowT + 0.08 * breath
      const a = env * (0.64 + 0.2 * breath) * (0.42 + 0.58 * rowT) * 0.95
      if (a < 0.004) continue
      for (const sgn of [1, -1]) {
        for (const ax of axes) {
          const theta = ax + sgn * dOff
          const u = ((((theta + Math.PI / 2) / TAU) % 1) + 1) % 1
          const ca = Math.cos(theta)
          const sa = Math.sin(theta)
          const x = cx + ca * r
          const y = cy + sa * r
          const tx = -sa
          const ty = ca
          if (cfg.glow && glowAmt > 0.004) {
            ctx.strokeStyle = rgbaAt(u, hot, a * 0.16 * glowAmt)
            ctx.lineWidth = lw * 2.2
            ctx.beginPath()
            ctx.moveTo(x - tx * half * 1.15, y - ty * half * 1.15)
            ctx.lineTo(x + tx * half * 1.15, y + ty * half * 1.15)
            ctx.stroke()
          }
          ctx.strokeStyle = rgbaAt(u, hot, a)
          ctx.lineWidth = lw
          ctx.beginPath()
          ctx.moveTo(x - tx * half, y - ty * half)
          ctx.lineTo(x + tx * half, y + ty * half)
          ctx.stroke()
        }
      }
    }
  }
  // the lone diagonal dots — a sparse fixed sprinkle between the combs
  // (the frame's scattered sparkles, static and dim)
  const rndDots = mulberry32(0xd07 | 0)
  for (let d = 0; d < 16; d++) {
    const diag = (d % 4) * (TAU / 4) + TAU / 8 + (rndDots() - 0.5) * 0.55
    const rD = R * (0.45 + rndDots() * 0.85)
    const u = ((((diag + Math.PI / 2) / TAU) % 1) + 1) % 1
    const ds = Math.max(0.8, R * 0.011)
    const a = 0.22
    const x = cx + Math.cos(diag) * rD
    const y = cy + Math.sin(diag) * rD
    if (cfg.glow && glowAmt > 0.004) {
      ctx.fillStyle = rgbaAt(u, 0.1, a * 0.3 * glowAmt)
      ctx.beginPath()
      ctx.arc(x, y, ds * 2.1, 0, TAU)
      ctx.fill()
    }
    ctx.fillStyle = rgbaAt(u, 0.15, a)
    ctx.beginPath()
    ctx.arc(x, y, ds, 0, TAU)
    ctx.fill()
  }

  /* ---- pass 3 — the portal ring ----
   * The neon tube at its fixed radius, the anchor the combs grow past:
   * each pass strokes FOUR continuous
   * arcs (between the four drifting gaps) with a CONIC GRADIENT carrying
   * the circular ramp — one smooth tube per pass (no segment seams: 72
   * short strokes either bead like pills or hairline-crack, both read
   * wrong at this line width; the conic sweep paints the exact ramp),
   * stacked halo→body→core→sheath in the wall's fade language (falling
   * width, rising alpha — the Gaussian cross-section, no hard edges).
   * The gap centers drift with the clock and the ring is BROKEN by default
   * (the video's quiet frames show stacked arcs) and every kick pulls both
   * ends of each cut TOWARDS EACH OTHER until they meet — a seamless full
   * circle at the slam, held, then easing back open (the user: "the
   * circular lines moving towards eachother to complete the circle with
   * the beat"); the round caps soften every cut; the waist stops keep
   * their pale sheen at a FIXED blend — nothing in this pass brightens
   * with the music (see the audio contract), the beat only moves the
   * cuts. */
  const arcRot = t * 0.22 * (0.3 + speed)
  // The completion gesture — the ring rests BROKEN into four arcs (wide
  // fixed cuts — the video's quiet frames' stacked arcs) and the BEAT is
  // the only thing that closes it: the smoothed closure (see the kick
  // block) pulls both ends of every cut towards each other, the ends
  // ACCELERATING as they approach (the 1.6 power — slow departure, fast
  // meet) until they touch at a seamless full circle through the slam (a
  // −0.006 closed bias lets the quarters overlap past a hairline seam),
  // then the cuts ease back open on the release. The resting width is
  // FIXED — no level mixing (the old gate let loud passages pre-close the
  // circle, and the beat had nothing left to do).
  const GAP_REST = 0.34 // rad of cut on EACH end — a ~39° gap per cut
  const GAP_CLOSED = -0.006
  const edge = GAP_CLOSED + (GAP_REST - GAP_CLOSED) * Math.pow(1 - close, 1.6)
  // Fixed brightness — no level coupling AND no beat coupling (the user:
  // "i just want it to have the 4 areas of broken circle to expand toward
  // eachother with the beat"): the ONLY audio-driven change in this style
  // is the arc geometry above. The waists keep their pale sheen at a
  // constant — the completion reads as MOTION alone.
  const waistBlaze = 0.3
  const ringA = 0.85
  // the conic ramp: u=0 at the TOP (start angle −π/2, sweeping clockwise
  // — the same u every other element reads), one stop pair at each waist
  // pushed toward white (the reference's pale side segments)
  const ringGradient = (hot: number, a: number, waistHot: number): CanvasGradient => {
    const g = ctx.createConicGradient(-Math.PI / 2, cx, cy)
    const K = 24
    for (let k = 0; k <= K; k++) {
      const u = k / K
      const waist = Math.pow(Math.cos((u - 0.25) * TAU / 2), 6) + Math.pow(Math.cos((u - 0.75) * TAU / 2), 6)
      const [r, gg, b] = mixWhite(rgbAt(u), hot + waistHot * waist)
      g.addColorStop(u, `rgba(${Math.round(r)}, ${Math.round(gg)}, ${Math.round(b)}, ${clamp(a, 0, 1).toFixed(3)})`)
    }
    return g
  }
  const drawRingPass = (wK: number, aK: number, hot: number, waistHot: number): void => {
    ctx.lineWidth = Math.max(1, tubeW * wK)
    ctx.strokeStyle = ringGradient(hot, ringA * aK, waistHot)
    // the four arcs between the gaps — each gap center drifts with the
    // clock, the cuts resting wide and sliding CLOSED on the kick (see
    // edge above); the −0.006 closed bias overlaps the quarters past a
    // hairline seam when they meet
    for (let q = 0; q < 4; q++) {
      const gc = arcRot + q * (Math.PI / 2)
      ctx.beginPath()
      ctx.arc(cx, cy, R, gc + edge, gc + Math.PI / 2 - edge)
      ctx.stroke()
    }
  }
  if (cfg.glow && glowAmt > 0.004) drawRingPass(3.4, 0.15 * glowAmt, 0, 0)
  drawRingPass(1.9, 0.32, 0, waistBlaze * 0.4)
  drawRingPass(0.85, 0.88, 0.22, 0.3 + waistBlaze * 0.55)
  drawRingPass(0.32, 0.5, 0.7, 0.25 + waistBlaze * 0.35)

  ctx.restore()
  blitLightContent(rc.ctx, content.canvas)

  /* ---- pass 4 — the film grain (masked to the neon) ---- */
  lightDressing(rc.ctx, content.canvas, grainAmt, (dctx) => {
    const pat = spectrumGrainPattern(dctx)
    if (pat) {
      dctx.fillStyle = pat
      dctx.fillRect(0, 0, W, H)
    }
  })
}

/**
 * Vein Tunnel — the head-on flight through a tunnel whose walls are wrapped
 * in smooth, glowing organic veins (the visuval.io reference look): deep
 * near-black space, luminous teal/amber ribbons winding around the axis,
 * faint structural rings receding into a hot breathing core.
 *
 * Geometry: a log-polar tunnel — everything on the wall lives at depth d
 * (the eye sits at d = 0) and lands at screen radius r = K / d, so veins
 * stream outward toward the camera and vanish past the frame edge exactly
 * like flying forward. Each vein is a rail in (angle, depth) space that
 * coils with the Twist dial (deeper coils tighter), bends with a traveling
 * wave the bass boosts, and carries per-depth spectrum energy: the near
 * walls answer the low end, the deep walls the highs (same near = bass
 * mapping the perspective road uses). The flight itself is pure time —
 * head depth slides from far to near and wraps — so exports stay
 * deterministic and the tunnel keeps flying while the track is paused.
 *
 * Determinism: the strand layout (rail angles, phase offsets, tail lengths,
 * color family) comes from mulberry32 on the strand index — no Math.random,
 * no Date.now, same config → same pixels in preview and export.
 */
function drawVeinTunnel(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bass = clamp01(frame.bass)
  const energy = clamp01(frame.energy)
  const treble = clamp01(frame.treble)
  const la = visualizerLayerAlpha(cfg)

  const cx = W / 2
  const cy = H / 2
  // Projection constant: r(d) = K / d. At the nearest wall (d = 0.62) a
  // vein's radius already equals the short side — the near web wraps past
  // the frame edges like a real tunnel around the eye.
  const K = Math.min(W, H) * 0.62

  // Dials (every one read through ?? so a stale raw config never NaNs the draw).
  const speed = clamp(cfg.veinSpeed ?? 0.5, 0, 1)
  const density = Math.round(clamp(cfg.veinDensity ?? 18, 4, 44))
  const wobbleAmt = clamp(cfg.veinWobble ?? 0.45, 0, 1)
  const twistAmt = clamp(cfg.veinTwist ?? 0.55, 0, 1)
  const thickness = clamp(cfg.veinThickness ?? 1, 0.4, 2.5)
  const glowAmt = clamp(cfg.veinGlow ?? 0.6, 0, 1)
  const coreAmt = clamp(cfg.veinCore ?? 0.7, 0, 1)
  const ringsAmt = clamp(cfg.veinRings ?? 0.5, 0, 1)
  const backdropAmt = clamp01(cfg.veinBackdrop ?? 0.85)
  const c1 = typeof cfg.veinColor1 === 'string' && cfg.veinColor1 ? cfg.veinColor1 : '#3ff2d8'
  const c2 = typeof cfg.veinColor2 === 'string' && cfg.veinColor2 ? cfg.veinColor2 : '#ffb347'

  // Depth window: the nearest wall the eye can see → the far dark end.
  // dMin is chosen so the nearest projected radius clears the canvas
  // CORNER (K / dMin > √(W²+H²)/2 at every aspect) — a vein's head wraps
  // around fully off-screen, so the flight loop never pops inside frame.
  const dMin = 0.42
  const dFar = 13
  const span = dFar - dMin
  // Flight rate: head depths slide far → near; 1/rate is a full traversal
  // in seconds (speed 1 = a vein passes every ~2.4s, speed 0 = a crawl).
  const flowRate = 0.04 + speed * 0.38
  const frac = (x: number): number => ((x % 1) + 1) % 1

  /** Spectrum energy for a wall depth: near = bass bins, far = treble bins
   *  (slightly log-spaced, same curve as the perspective road), with a
   *  small idle shimmer so the tunnel breathes even in total silence. */
  const bandAt = (d: number): number => {
    const dN = clamp01((d - dMin) / span)
    const bin = Math.min(len - 1, Math.floor(Math.pow(dN, 1.12) * len))
    const idle = 0.04 + 0.05 * Math.sin(d * 16.5 - t * 1.9) + 0.03 * Math.sin(d * 27.3 + t * 1.25)
    return clamp01((freq[bin] ?? 0) * sens + idle)
  }

  const mixBase = veinMix(c1, c2, 0.5)

  /* ---- pass 1 — the tunnel's own dark space ----
   * The deep warm near-black the reference's glow lives on. Radial: the
   * center lifts a touch (warm brown-mauve like the reference's haze), and
   * the pool eases out to fully transparent BEFORE the stage borders — the
   * old full-bleed fill held its dark to the canvas edge, so the
   * perspective tilt showed the stage's own border as a hard dark box
   * floating on the project background (the user's "ugly box"). On the
   * default ink look the fade is invisible — the pool's outer colors sit on
   * the same near-black — and on any other background the tunnel reads as a
   * soft pool of depth, not a slab. The fade completes by a third of the
   * gradient radius, inside the nearest border at every sane aspect. 0 on
   * the dial keeps the project background bare. Painted under the layer
   * alpha, so Transparency fades it with the rest of the style. */
  if (backdropAmt > 0.004) {
    ctx.globalAlpha = la
    ctx.globalCompositeOperation = 'source-over'
    const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(W, H) * 0.62)
    bg.addColorStop(0, withAlpha('#170c0a', backdropAmt))
    bg.addColorStop(0.13, withAlpha('#150a09', backdropAmt * 0.85))
    bg.addColorStop(0.22, withAlpha('#0c0506', backdropAmt * 0.45))
    bg.addColorStop(0.3, withAlpha('#060203', 0))
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, W, H)
  }

  // Everything luminous below composites additively — overlapping halos
  // bloom instead of stacking like paint.
  ctx.globalCompositeOperation = 'lighter'

  /* ---- pass 2 — the structural rings ----
   * Faint circles streaming out of the depth toward the camera — the
   * tunnel's scaffolding, treble glints them. */
  if (ringsAmt > 0.004) {
    const RING_COUNT = 9
    for (let k = 0; k < RING_COUNT; k++) {
      const dRing = dMin + span * frac(k / RING_COUNT - t * flowRate * 0.8)
      const dN = clamp01((dRing - dMin) / span)
      const r = K / dRing
      const a = la * ringsAmt * 0.13 * Math.pow(1 - dN, 1.6) * (0.75 + 0.25 * treble)
      if (a < 0.004 || r < 2) continue
      ctx.globalAlpha = a
      ctx.strokeStyle = mixBase
      ctx.lineWidth = clamp(2.6 * S / dRing, 0.6, 5 * S)
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, Math.PI * 2)
      ctx.stroke()
    }
  }

  /* ---- pass 3 — the vanishing-point core ----
   * Hot white light at the far end, tinted between the two vein hues,
   * flaring with the overall energy and the low end. */
  if (coreAmt > 0.004) {
    const audioPulse = clamp01(energy * sens) * 0.5 + bass * 0.5
    const coreR = K * (0.18 + 0.12 * audioPulse)
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR)
    core.addColorStop(0, withAlpha('#ffffff', coreAmt * (0.5 + 0.5 * audioPulse)))
    core.addColorStop(0.3, withAlpha(mixBase, coreAmt * (0.3 + 0.25 * audioPulse)))
    core.addColorStop(1, withAlpha(mixBase, 0))
    ctx.globalAlpha = la
    ctx.fillStyle = core
    ctx.beginPath()
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2)
    ctx.fill()
    // Ambient halo — the far half of the tunnel glows faintly warm.
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, K * 0.85)
    halo.addColorStop(0, withAlpha(mixBase, coreAmt * (0.1 + bass * 0.08)))
    halo.addColorStop(1, withAlpha(mixBase, 0))
    ctx.fillStyle = halo
    ctx.beginPath()
    ctx.arc(cx, cy, K * 0.85, 0, Math.PI * 2)
    ctx.fill()
  }

  /* ---- pass 4 — the veins ----
   * Each strand is a rail: a chain of segments from its head depth (which
   * slides far → near with the flow, wrapping) running BACK into depth —
   * an organic ribbon that streams toward the eye and unspools behind.
   * Segments draw far → near, each with its own width (perspective), its
   * own spectrum punch and its own depth-faded alpha; the halo pass under
   * the core stroke is the bloom. */
  const SEGS = 44
  const golden = Math.PI * (3 - Math.sqrt(5)) // the golden angle — evenly spread rails

  // Per-strand static layout, seeded once: rail angle, color family between
  // the two hues, tail reach, flight phase. mulberry32 → deterministic.
  // Head depths are LOG-uniform across the window (uniform in screen radius
  // — the reference spreads its ribbons across every radius band, not
  // bunched mid-frame), so the walls wrap the frame at all times.
  const baseAngles = new Float64Array(density)
  const mixTs = new Float64Array(density)
  const tails = new Float64Array(density)
  const headDepth = new Float64Array(density)
  const lnMin = Math.log(dMin)
  const lnSpan = Math.log(dFar) - lnMin
  for (let j = 0; j < density; j++) {
    const seed = mulberry32(0x9e37 + j * 7919)
    baseAngles[j] = golden * j + (seed() - 0.5) * 0.9
    // Color families: mostly the two pure hues (the reference's teal and
    // amber ribbons), every 4th strand a genuine blend of the two.
    const fam = j % 4
    mixTs[j] =
      fam === 0
        ? 0.5 + (seed() - 0.5) * 0.3
        : fam === 1
          ? 0.08 + seed() * 0.16
          : fam === 2
            ? 0.76 + seed() * 0.16
            : seed() < 0.5
              ? 0.04
              : 0.96
    tails[j] = span * (0.42 + 0.3 * seed())
    headDepth[j] = Math.exp(lnMin + lnSpan * frac(seed() - t * flowRate))
  }

  // Painter's order: strands with the DEEPEST heads first, so near strands
  // land their bright strokes last. Deterministic stable sort.
  const order = Array.from({ length: density }, (_, k) => k)
  order.sort((a, b) => headDepth[b] - headDepth[a])

  // Fill-based ribbons: each vein is ONE polygon (offset outline along the
  // sampled rail) painted with a multi-stop linear gradient from its head
  // (bright, wide) to its tail end (dim, hair-thin). No stroke seams, no
  // cap nodes — the taper and the audio brightness ride the gradient stops.
  for (let oi = 0; oi < order.length; oi++) {
    const j = order[oi]
    const baseAngle = baseAngles[j]
    const mixT = mixTs[j]
    const tailReach = tails[j]
    const head = headDepth[j]
    const rail = (d: number): number =>
      baseAngle +
      twistAmt * 1.9 * Math.log(d + 1) + // deep coils tighter
      wobbleAmt * 0.2 * (1 + bass * 1.6) * Math.sin(d * 1.35 - t * (0.9 + speed * 0.8) + j * 2.4)

    // Sample the rail: the strand's whole tail from the head deeper into
    // the tunnel (segments past the far wall wrapped out of view).
    const SEEN = SEGS + 1
    const sx = new Float64Array(SEEN)
    const sy = new Float64Array(SEEN)
    const sd = new Float64Array(SEEN)
    const sa = new Float64Array(SEEN)
    let last = 0
    for (let k = 0; k <= SEGS; k++, last++) {
      const d = head + (tailReach * k) / SEGS
      if (d > dFar) break
      const amp = bandAt(d)
      const r = (K / d) * (1 + amp * 0.13) // the vein's own band bulges its wall
      const ang = rail(d)
      sx[k] = cx + Math.cos(ang) * r
      sy[k] = cy + Math.sin(ang) * r
      sd[k] = d
      sa[k] = amp
    }
    if (last < 3) continue
    last -= 1 // the last filled sample index

    // Per-point width + depth alpha.
    const widths = new Float64Array(SEEN)
    const alphas = new Float64Array(SEEN)
    for (let k = 0; k <= last; k++) {
      const dN = clamp01((sd[k] - dMin) / span)
      widths[k] = clamp((thickness * 24 * S) / Math.max(sd[k], 0.42), 0.6, 46 * S)
      alphas[k] = (0.28 + 0.5 * Math.pow(1 - dN, 1.2)) * (0.5 + 0.5 * sa[k])
    }

    /** One fill of the ribbon outline, grown by widthScale (the halo pass
     *  paints a fatter, fainter copy of the same rail). `bloom` adds a
     *  canvas shadow glow in the strand's own hue — the luminous soft edge
     *  the reference wears on every vein. */
    const strandColor = veinMix(c1, c2, mixT)
    const fillRibbon = (widthScale: number, alphaScale: number, bloom: number): void => {
      // Recompute the offset outline at this width (halo scales it up).
      ctx.beginPath()
      for (let k = 0; k <= last; k++) {
        const kPrev = Math.max(0, k - 1)
        const kNext = Math.min(last, k + 1)
        let tx = sx[kNext] - sx[kPrev]
        let ty = sy[kNext] - sy[kPrev]
        const tl = Math.hypot(tx, ty) || 1
        tx /= tl
        ty /= tl
        const hw = (widths[k] * widthScale) * 0.5
        if (k === 0) {
          ctx.moveTo(sx[0] - ty * hw, sy[0] + tx * hw)
        } else {
          ctx.lineTo(sx[k] - ty * hw, sy[k] + tx * hw)
        }
      }
      for (let k = last; k >= 0; k--) {
        const kPrev = Math.max(0, k - 1)
        const kNext = Math.min(last, k + 1)
        let tx = sx[kNext] - sx[kPrev]
        let ty = sy[kNext] - sy[kPrev]
        const tl = Math.hypot(tx, ty) || 1
        tx /= tl
        ty /= tl
        const hw = (widths[k] * widthScale) * 0.5
        ctx.lineTo(sx[k] + ty * hw, sy[k] - tx * hw)
      }
      ctx.closePath()
      // Multi-stop gradient head → tail: audio brightness and the depth
      // fade ride the stops, so the ribbon dims smoothly into the dark.
      const grad = ctx.createLinearGradient(sx[0], sy[0], sx[last], sy[last])
      const STOPS = 7
      for (let s = 0; s <= STOPS; s++) {
        const k = Math.round((s / STOPS) * last)
        const col = veinMix(c1, c2, clamp01(mixT + (sa[k] - 0.5) * 0.3))
        grad.addColorStop(s / STOPS, withAlpha(col, Math.min(1, alphas[k] * la * alphaScale)))
      }
      ctx.fillStyle = grad
      if (bloom > 0.4) {
        ctx.shadowColor = withAlpha(strandColor, 0.85)
        ctx.shadowBlur = bloom
      }
      ctx.fill()
      ctx.shadowBlur = 0
    }

    // Wide soft aura — the outer bloom skirt around every vein.
    if (cfg.glow && glowAmt > 0.004) {
      fillRibbon(2.6 + glowAmt * 2.2, 0.14 * (0.4 + glowAmt * 0.6), 0)
    }
    // Core ribbon with the shadow-bloom edge.
    fillRibbon(1, 0.95, cfg.glow ? (10 + glowAmt * 30) * S : 0)
  }

  ctx.globalCompositeOperation = 'source-over'
  ctx.globalAlpha = la
}

function drawSphere(rc: RenderContext, frame: AudioFrame, cfg: VisualizerConfig, S: number): void {
  const { ctx, width: W, height: H } = rc
  const t = frame.styleTime
  const freq = frame.freq
  const len = Math.max(1, freq.length)
  const sens = clamp(cfg.sensitivity, 0, 3)
  const bass = clamp01(frame.bass)
  const la = visualizerLayerAlpha(cfg)
  const spin = clamp01(cfg.sphereSpin ?? 0.35)
  const quills = clamp01(cfg.sphereQuills ?? 0.6)

  // Mesh density — rings ride Bar count at 1/5 weight (poles would mush
  // past ~26 rings), dots-per-ring at 4/5. Bar count 64 → a 13 × 54 planet.
  const LAT = Math.round(clamp(cfg.barCount * 0.2, 10, 26))
  const LON = Math.round(clamp(cfg.barCount * 0.85, 24, 88))

  const cx = W / 2
  const cy = H / 2
  const R = Math.min(W, H) * 0.3
  const CAM = R * 3.4 // pinhole distance — p = CAM / (CAM + z), z ∈ [-1.6R .. R]

  // Spin around the Y axis + a gentle axial wobble, both pure styleTime.
  // The fixed tilt leans the north pole toward the camera so the top of the
  // planet reads as a ball, not a flat disc.
  const ang = t * (0.2 + spin * 1.3)
  const ca = Math.cos(ang)
  const sa = Math.sin(ang)
  const tilt = -0.42 + 0.05 * Math.sin(t * 0.45)
  const ct = Math.cos(tilt)
  const st = Math.sin(tilt)

  // Orientation: 'vertical' quarter-rolls the whole planet about the view
  // axis (the same CCW turn the strip styles use) — the pole-to-pole axis
  // swings from screen-vertical to screen-horizontal. Exact 0/1 constants
  // keep the roll deterministic.
  const vertical = (cfg.orientation ?? 'horizontal') === 'vertical'
  const crz = vertical ? 0 : 1
  const srz = vertical ? 1 : 0
  // (The Mirror family was reverted here on purpose: a mirrored twin just
  // doubled the dot shell into mush — the planet reads best as one clean
  // orb, so the sphere ignores the Mirror dropdown entirely.)

  const shell = 1 + bass * 0.16 // the whole planet breathes with the low end

  // Per-ring constants: trig, the ring's frequency bin (equator = bass,
  // poles = treble) and its palette color (swept south pole → north pole).
  const sinT = new Float64Array(LAT)
  const cosT = new Float64Array(LAT)
  const bins = new Int32Array(LAT)
  const colors: string[] = new Array(LAT)
  for (let i = 0; i < LAT; i++) {
    const theta = (Math.PI * (i + 0.5)) / LAT // mid-ring, avoids the exact poles
    sinT[i] = Math.sin(theta)
    cosT[i] = Math.cos(theta)
    const latN = Math.abs(theta / Math.PI - 0.5) * 2
    bins[i] = Math.min(len - 1, Math.floor(Math.pow(latN, 1.15) * len))
    colors[i] = barColorAt(cfg, frame, i, LAT)
  }

  const total = LAT * LON
  // Screen-space point records — collected unsorted, painted far → near.
  const px = new Float64Array(total) // dot (quill tip) position
  const py = new Float64Array(total)
  const pa = new Float64Array(total) // depth-shaded alpha
  const pr = new Float64Array(total) // dot radius (px)
  const qx0 = new Float64Array(total) // quill root, on the shell
  const qy0 = new Float64Array(total)
  const qx1 = new Float64Array(total) // quill tip
  const qy1 = new Float64Array(total)
  const pc: string[] = new Array(total)
  const zs = new Float64Array(total) // view depth for the painter's sort

  let n = 0
  for (let i = 0; i < LAT; i++) {
    const ringPhase = i * 0.35 // stagger rings so longitude columns don't line up
    for (let j = 0; j < LON; j++, n++) {
      const phi = (2 * Math.PI * j) / LON + ringPhase
      // This dot's band energy + the idle shimmer (alive in silence).
      const amp0 = clamp01((freq[bins[i]] ?? 0) * sens)
      const idle = 0.05 + 0.05 * Math.sin(phi * 3 + t * 1.2 + i * 0.7)
      const amp = Math.max(amp0, idle)

      // Unit-sphere point → spin → tilt. Rotation preserves the length, so
      // (x1, y2, z2) is still the radial direction for the displacement.
      const x0 = sinT[i] * Math.cos(phi)
      const y0 = cosT[i]
      const z0 = sinT[i] * Math.sin(phi)
      const x1 = x0 * ca + z0 * sa
      const z1 = -x0 * sa + z0 * ca
      const y2 = y0 * ct - z1 * st
      const z2 = y0 * st + z1 * ct
      // Orientation quarter-roll about the view axis (depth is untouched).
      const xr = x1 * crz - y2 * srz
      const yr = x1 * srz + y2 * crz

      const surface = R * shell
      const tip = surface * (1 + amp * 0.5 * quills)

      // Pinhole projection of the quill root (on the shell) and tip.
      const pR = CAM / (CAM + z2 * surface)
      const pT = CAM / (CAM + z2 * tip)
      qx0[n] = cx + xr * surface * pR
      qy0[n] = cy - yr * surface * pR
      qx1[n] = cx + xr * tip * pT
      qy1[n] = cy - yr * tip * pT
      px[n] = qx1[n]
      py[n] = qy1[n]

      // Depth shading: 1 at the near pole, fading to a dim print on the
      // back hemisphere — the see-through far side is the 3D read.
      const front = clamp01((R - z2 * surface) / (2 * R))
      pa[n] = 0.2 + 0.8 * Math.pow(front, 1.35)
      pr[n] = (0.9 + 1.5 * front + amp * 1.2) * S
      pc[n] = colors[i]
      zs[n] = z2 * surface
    }
  }

  // Painter's order: the far hemisphere first, the near hemisphere last, so
  // front dots overlap the dim back print. Stable sort → deterministic.
  const order = Array.from({ length: total }, (_, k) => k)
  order.sort((a, b) => zs[b] - zs[a])

  // Pass 1 — the atmosphere: a soft palette halo that swells with the bass
  // (the Glow switch) + a faint core disc so the planet has body behind the
  // dot shell even where the far side thins out.
  const mid = colors[LAT >> 1]
  ctx.globalAlpha = la
  const halo = ctx.createRadialGradient(cx, cy, R * 0.4, cx, cy, R * 1.55)
  halo.addColorStop(0, withAlpha(mid, 0))
  halo.addColorStop(0.55, withAlpha(mid, 0.02 + bass * 0.05))
  halo.addColorStop(0.8, withAlpha(mid, 0.1 + bass * 0.13))
  halo.addColorStop(1, withAlpha(mid, 0))
  if (cfg.glow) {
    ctx.fillStyle = halo
    ctx.beginPath()
    ctx.arc(cx, cy, R * 1.55, 0, Math.PI * 2)
    ctx.fill()
  }
  const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.02)
  core.addColorStop(0, withAlpha(mid, 0.14 + bass * 0.1))
  core.addColorStop(1, withAlpha(mid, 0))
  ctx.fillStyle = core
  ctx.beginPath()
  ctx.arc(cx, cy, R * 1.02, 0, Math.PI * 2)
  ctx.fill()

  // Pass 2 — the dot shell: quill stroke (root → tip) + the tip dot, far →
  // near. Quills skip when they'd be sub-pixel (quills at 0 / a still shell).
  ctx.lineWidth = Math.max(0.75, 1.1 * S)
  for (let k = 0; k < total; k++) {
    const idx = order[k]
    const dx = qx1[idx] - qx0[idx]
    const dy = qy1[idx] - qy0[idx]
    if (dx * dx + dy * dy > 0.64) {
      ctx.globalAlpha = la * pa[idx] * 0.85
      ctx.strokeStyle = pc[idx]
      ctx.beginPath()
      ctx.moveTo(qx0[idx], qy0[idx])
      ctx.lineTo(qx1[idx], qy1[idx])
      ctx.stroke()
    }
    ctx.globalAlpha = la * pa[idx]
    ctx.fillStyle = pc[idx]
    ctx.beginPath()
    ctx.arc(px[idx], py[idx], pr[idx], 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = la
}
