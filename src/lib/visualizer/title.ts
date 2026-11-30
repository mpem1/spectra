/**
 * Spectra — title card rendering.
 *
 * A free-floating text card (song title, artist, channel name…) that lives in
 * its own time window: it fades in at `startTime`, holds for `duration`
 * seconds, then fades out — or, with `fullDuration`, it stays up for the
 * entire video (the fade-out never comes).
 *
 * An optional `subtitle` block sits under the title in its own smaller size
 * (the classic "big song title / small artist line" lockup), separated by a
 * dialable `spacing` gap (px @720p, breathing with the pulse). `align` lines
 * every line up on one shared edge — centered (classic), or flush left/right
 * on the painted ink (optical margin alignment: side bearings scale with
 * size and drift between fonts, so the anchor compensates per line and the
 * glyph edges land on one exact column); Position X pins the block's chosen
 * edge. Case is per block too: `uppercase` caps the title lines,
 * `subtitleUppercase` caps the subtitle lines — independently, so a caps
 * subtitle keeps its caps when the title's switch goes off and the classic
 * caps-title / mixed-case artist line is dialable. Both blocks share the
 * styling — fill sweep, outline, glow — and auto-shrink so the widest line
 * fits 92% of the canvas. Multi-line via \n in either block.
 *
 * Fill mirrors the lyrics design language: flat color, a sweep of the
 * visualizer palette, the title's own gradient (angle-aware, honors stop
 * positions and ping-pong color cycling), or empty — a see-through hollow
 * letter showing only its outline stroke and/or glow halo. The card is
 * positioned freely via positionX/positionY (0..100, 50/50 = dead center).
 *
 * Motion: `pulse` swells the px size with the track — overall loudness by
 * default, or the pulse image's bass+energy beat mix with `beatReactive`
 * (deterministic in exports either way) — `blur` smears the whole lockup
 * with that SAME drive (so React to beat kicks it into a distorted blur on
 * every hit and it relaxes between), `stretchX` smears it WIDE on that same
 * drive — every line around its OWN ink center, the exact spread center
 * alignment gives, so left/right-aligned lockups stretch identically
 * instead of sliding off their pinned edge, and near the lockup's
 * left/right edges the same drive also drags the ink vertically (the edges
 * stretch taller, ramping from zero at the middle) — and `perspective`
 * stamps the lockup tilted in fake 3D on every DETECTED kick — the side
 * toward the viewer swells, the far side shrinks — ALTERNATING sides kick
 * to kick (left big, right big, back and forth) via the shared flipGate
 * detector; canvas 2D has no projective transform, so the swing resamples
 * an offscreen render of the finished card in vertical strips, each strip
 * scaled by the perspective factor at its own x — and the glow halo is
 * applied AFTER the strip-compose (a shadow on the composed silhouette),
 * because a halo baked into the sliced layer bands: every strip scales it
 * by a slightly different factor and the smooth gradient shows each step.
 * `swivel` swings the whole block rotationally around its own center axis
 * on the decorative clock.
 *
 * Deterministic — a pure function of (rc, frame, title, palette).
 */
import type { AudioFrame, GradientConfig, RenderContext, TitleConfig } from './types'
import { fontStack } from './custom-fonts'
import { buildGradient, buildRadialGradient, gradientLine } from './gradients'
import { drawHollowGlow } from './hollow-glow'
import { flipGateKick } from './halftone-filter'

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

// Scratch layer for the perspective swing: the finished card is rendered
// offscreen once per frame, then blitted back in vertical strips with a
// per-strip perspective scale (canvas 2D has no projective transform, so
// slices fake it). One module-level canvas that only ever grows — the same
// scratch-canvas rule as hollow-glow and the pulse image stages; everything
// on it is redrawn per call, so the output stays a pure function of the
// inputs and exports render identical swings.
let swingLayer: HTMLCanvasElement | null = null
let swingCtx: CanvasRenderingContext2D | null = null

// Second scratch for the post-glow compose: when the glow rides outside
// the strip-compose (see the swing path below), the strips land here first
// and the finished distorted silhouette is shadow-drawn to the canvas
// whole — the halo then wraps the distorted shape seamlessly. Same
// grow-only rule as swingLayer; cleared and redrawn every frame.
let composeLayer: HTMLCanvasElement | null = null
let composeCtx: CanvasRenderingContext2D | null = null

// Perspective strength at |tilt| = 1: the near edge scales by 1/(1−k) ≈
// 1.72×, the far edge by 1/(1+k) ≈ 0.70× — a strong, readable 3D throw.
const TILT_K = 0.42

export function drawTitle(
  rc: RenderContext,
  frame: AudioFrame,
  title: TitleConfig,
  palette: GradientConfig,
): void {
  if (!title.enabled) return
  const upper = title.uppercase
  const raw = upper ? title.text.toUpperCase() : title.text
  const lines = raw.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length === 0) return
  // The subtitle's caps ride their own switch — independent of the title's,
  // so a capital subtitle STAYS capital when the title's switch goes off,
  // and a caps title can sit over a mixed-case artist line.
  const subRaw = title.subtitleUppercase ? title.subtitle.toUpperCase() : title.subtitle
  const subLines = subRaw.split('\n').filter((l) => l.trim().length > 0)

  const { ctx, width, height } = rc
  const S = height / 720
  const t = frame.time

  // Visibility window with soft edges. Full-duration mode holds the card up
  // until the video ends: an infinite end makes the fade-out term clamp to 1
  // forever, so only the fade-in still shapes the entrance. Strictly before
  // start → nothing to draw.
  const start = Math.max(0, title.startTime)
  const end = title.fullDuration
    ? Number.POSITIVE_INFINITY
    : start + Math.max(title.duration, 0.1)
  if (t < start) return
  const fade = Math.max(title.fade, 0.001)
  const alpha = clamp01((t - start) / fade) * clamp01((end - t) / fade)
  if (alpha <= 0.002) return

  // Gradient sweep source: the visualizer palette, or the title's own
  // gradient when the user picked Custom.
  const fillPalette =
    title.fill === 'gradient' && title.gradientMode === 'custom' ? title.gradient : palette

  const cx = (title.positionX / 100) * width
  const cy = (title.positionY / 100) * height

  // Audio-reactive size ("pulse"): the text swells with the track. The
  // default drive is overall loudness — real music RMS lands ~0.1–0.4, so
  // it's stretched to full scale by 0.5 to make the slider feel alive. React
  // to beat swaps in the pulse image's mix (0.6·bass + 0.4·energy): bass
  // gives the punch on every kick, energy the sustain between hits, so the
  // card dances like the logo layer instead of only breathing with loudness.
  // Deterministic — identical in exports.
  const level = title.beatReactive
    ? Math.min(1, 0.6 * frame.bass + 0.4 * frame.energy)
    : clamp01(frame.energy * 2)
  const pulseScale = 1 + clamp01(title.pulse) * level

  // Kick blur: smears the whole lockup with the SAME drive as the pulse —
  // with React to beat the bass+energy mix punches the blur to full on every
  // kick (the text is swelling at the same instant, so the hit reads as one
  // distorted punch) and it relaxes as the bass collapses between hits; the
  // default loudness drive breathes with the track instead. 0 keeps the
  // render byte-identical — the filter is never set. Contained by the
  // save/restore below; exports ride the same frame data, so they blur on
  // the exact same frames as the live preview.
  const blurPx = clamp01(title.blur) * 24 * S * level

  // Kick stretch: a horizontal-only distortion on the SAME drive — with
  // React to beat the bass punch smears the lockup WIDE on every hit (and
  // with the blur dial up it reads as the blur itself being dragged
  // sideways into a glitch streak), relaxing as the bass collapses between
  // hits; the default loudness drive breathes instead. 0 keeps the render
  // byte-identical — the transform is never set. Exports ride the same
  // frame data, so they stretch on the exact same frames as the preview.
  const stretch = clamp01(title.stretchX) * level

  // Kick perspective: a fake-3D swing driven by the DETECTED kick train —
  // the shared flipGate onset detector on the clean sub-band channel (its
  // own key, so the dials stay independent of every other consumer). On
  // each detected kick the card stamps tilted in perspective with ONE side
  // toward the viewer (bigger) and the other pushed back (smaller), and the
  // side ALTERNATES kick to kick: the detector's running kick count flips
  // the sign every fire, so kick N throws the left side big, kick N+1 the
  // right, back and forth. Depth rides the SAME drive as the
  // pulse/blur/stretch (level) and the detector's own envelope shapes the
  // stamp (instant on the hit, holds ~0.2 s, releases), so the card rests
  // flat between kicks. Seeks/loop restarts drop the stale count (the
  // alternation restarts) and exports replay the detector frame-exactly —
  // the same contract as the zoom motion's per-kick focus hops. Off (0)
  // never calls the detector and renders byte-identical.
  const swing = clamp01(title.perspective)
  let tilt = 0
  if (swing > 0) {
    const gate = flipGateKick(
      ctx,
      frame.sub ?? frame.bass,
      frame.time,
      0.15,
      0.2,
      'title-perspective',
    )
    const side = gate.kicks % 2 === 0 ? 1 : -1
    tilt = swing * level * gate.env * side
  }
  const useSwing = Math.abs(tilt) * TILT_K >= 0.01

  // The smear's vertical companion: near the lockup's left/right edges the
  // same drive ALSO drags the ink vertically — slices there stretch taller
  // around the card's vertical center, ramping smoothly from zero at the
  // middle (a quadratic of the horizontal position), so only the edges of
  // the text distort. It resamples the finished card in strips exactly like
  // the perspective swing, so both share the pass below; sub-2% edge growth
  // keeps the flat path.
  const edgeY = 0.4 * stretch
  const useEdgeY = edgeY >= 0.02

  // With the glow on, the halo rides OUTSIDE the strip-compose: baked into
  // the sliced layer it would band — every strip scales the smooth gradient
  // by a slightly different factor and each step shows as a vertical seam
  // (crisp ink hides the seams; a soft halo does not). The strips compose
  // into a second scratch instead, and the finished distorted silhouette is
  // shadow-drawn to the canvas whole, so the halo wraps the distorted shape
  // seamlessly. Hollow fill keeps its inline halo — it IS the ink.
  const postGlow = title.glow && title.fill !== 'empty'

  // Auto-shrink each block until its widest line fits 92% of the canvas (fit
  // is computed at the base size so layout stays stable — the pulse then
  // swells from there). Title and subtitle shrink independently.
  const fontFor = (size: number) => `${title.weight} ${size}px ${fontStack(title.font)}`
  const maxW = width * 0.92
  const shrink = () => {
    ctx.save()
    let px = title.size * S
    ctx.font = fontFor(px)
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width), 1)
    if (widest > maxW && widest > 0) {
      px = Math.max(10, px * (maxW / widest))
    }
    px *= pulseScale
    let subPx = title.subtitleSize * S
    if (subLines.length > 0) {
      ctx.font = fontFor(subPx)
      const subWidest = Math.max(...subLines.map((l) => ctx.measureText(l).width), 1)
      if (subWidest > maxW && subWidest > 0) {
        subPx = Math.max(8, subPx * (maxW / subWidest))
      }
      subPx *= pulseScale
    }
    ctx.restore()
    return { px, subPx }
  }
  const { px, subPx } = shrink()

  // The paint pass targets whichever ctx the caller hands it — the main
  // canvas directly, or the perspective swing's offscreen layer (which the
  // caller pre-translates by the layer's origin, so every coordinate here
  // stays in canvas space).
  const paint = (
    g: CanvasRenderingContext2D,
    text: string,
    x: number,
    py: number,
    sizePx: number,
    solidColor: string,
    glowInline: boolean,
  ) => {
    g.save()
    g.font = fontFor(sizePx)
    g.globalAlpha = alpha
    g.textAlign = title.align
    g.textBaseline = 'middle'

    const font = fontFor(sizePx)
    // Optical alignment: canvas anchors text on the ADVANCE box, but the
    // painted ink hides inside it behind side bearings that scale with the
    // font size — so at mixed sizes (big title, small subtitle) or fonts
    // with loose bearings (Georgia vs system-ui) the blocks' painted edges
    // land a few px apart even though their boxes share the anchor, and the
    // lockup reads slightly off. Measure the real ink box and shift each
    // line so its painted edge hangs exactly on the pinned edge — classic
    // optical margin alignment. Center keeps the advance center: uniform
    // margins read better than per-line optical centering there.
    // (Metrics are relative to the alignment point ctx.textAlign chooses,
    // so they're read after it is set — inkLeft = anchor − ABBLeft and
    // inkRight = anchor + ABBRight hold in every mode.)
    const m = g.measureText(text)
    const tw = Math.max(m.width, 1)
    const abl = m.actualBoundingBoxLeft
    const abr = m.actualBoundingBoxRight
    const hasInk =
      typeof abl === 'number' && Number.isFinite(abl) &&
      typeof abr === 'number' && Number.isFinite(abr) && abl + abr > 2
    const inkW = hasInk ? Math.max(abl + abr, 1) : tw
    // fillText's anchor, shifted so the INK lands on the pinned edge: left
    // mode backs it out by the left bearing, right mode pushes it in by the
    // right one (both reduce to the anchor itself for center, or when a
    // browser reports no usable ink metrics — the old advance-box behavior).
    const anchor =
      hasInk && title.align === 'left'
        ? x + abl
        : hasInk && title.align === 'right'
          ? x - abr
          : x
    // The fill box's horizontal center for the current alignment — the glow
    // layer and the gradients want the box's true center. Left/right hang on
    // the ink box (the sweep then starts on the first glyph's paint and ends
    // on the last's, instead of bleeding into the bearings); center keeps
    // the advance box exactly as before.
    const sweepW = hasInk && title.align !== 'center' ? inkW : tw
    const boxCx =
      title.align === 'left'
        ? x + sweepW / 2
        : title.align === 'right'
          ? x - sweepW / 2
          : x

    // Kick stretch, per line: each line widens around its OWN ink center —
    // exactly the spread the center alignment gives (there the pivot IS
    // every line's center), so a left- or right-aligned lockup smears
    // symmetrically in place too, instead of sliding sideways off its
    // pinned edge. Center keeps the old pivot (the anchor itself) so its
    // render stays byte-identical; lines without usable ink metrics fall
    // back to the anchor as well.
    if (stretch >= 0.005) {
      const pivotX =
        title.align === 'center'
          ? x
          : hasInk
            ? anchor + (abr - abl) / 2
            : anchor
      g.translate(pivotX, 0)
      g.scale(1 + stretch, 1)
      g.translate(-pivotX, 0)
    }

    // Hollow fill: no body is drawn, so the glow has to be a pure outward
    // halo baked from the full dilated glyph (see hollow-glow) — the old
    // pass's solid body would otherwise show through the empty fill.
    const hollow = title.fill === 'empty'
    const strokePx = title.outline && title.outlineWidth > 0 ? title.outlineWidth * S * pulseScale : 0

    // Glow halo: a colored pass under the crisp fill. Double-drawn so the
    // halo reads at low strengths too. Breathes with the pulse.
    if (title.glow) {
      if (hollow) {
        // Hollow's halo IS the ink — there'd be no silhouette left to
        // shadow, so it always rides inline (the slice-compose distorts it
        // like every other pass).
        drawHollowGlow(
          g,
          boxCx,
          py,
          text,
          font,
          sizePx,
          (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale,
          title.glowColor,
          strokePx,
        )
      } else if (glowInline) {
        g.save()
        g.shadowColor = title.glowColor
        g.shadowBlur = (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale
        g.fillStyle = title.glowColor
        g.fillText(text, anchor, py)
        g.fillText(text, anchor, py)
        g.restore()
      }
      // else: the halo rides OUTSIDE the strip-compose (post-glow in the
      // swing path below) — baked into the sliced layer it would band.
    }

    // Outline stroke behind the fill (scales with the pulse).
    if (strokePx > 0) {
      g.lineWidth = strokePx
      g.strokeStyle = title.outlineColor
      g.lineJoin = 'round'
      g.miterLimit = 2
      g.strokeText(text, anchor, py)
    }

    // Fill: palette sweep, flat color — or nothing at all when the fill is
    // empty and only the outline/glow should show.
    if (hollow) {
      ctx.restore()
      return
    }
    if (title.fill === 'gradient' && fillPalette.stops.length > 0) {
      const th = sizePx
      if (fillPalette.shape === 'radial') {
        // Palette radiates from the line's center out to its edges.
        g.fillStyle = buildRadialGradient(
          g,
          boxCx,
          py,
          Math.max(sweepW, th) / 2,
          fillPalette.stops,
          frame.styleTime,
          fillPalette.cycleColors,
          fillPalette.cycleSpeed,
        )
      } else {
        // Gradient line across the text's box, rotated by the palette angle —
        // same semantics as the lyrics sweep.
        const ln = gradientLine(fillPalette.angle, sweepW, th)
        g.fillStyle = buildGradient(
          g,
          boxCx + ln.x0 - sweepW / 2,
          py + ln.y0 - th / 2,
          boxCx + ln.x1 - sweepW / 2,
          py + ln.y1 - th / 2,
          fillPalette.stops,
          frame.styleTime,
          fillPalette.cycleColors,
          fillPalette.cycleSpeed,
        )
      }
    } else {
      g.fillStyle = solidColor
    }
    if (!title.glow) {
      // Base readability shadow (skipped when the glow replaces it).
      g.shadowColor = 'rgba(0, 0, 0, 0.6)'
      g.shadowBlur = 12 * S
    }
    g.fillText(text, anchor, py)
    g.restore()
  }

  // Stack the title lines and the optional subtitle block around the vertical
  // anchor so the lockup stays centered: title lines at their size, then the
  // user-dialed spacing gap (px @720p, breathing with the pulse so a swollen
  // lockup never collides), then the subtitle lines at their own smaller size.
  // With no subtitle the gap is zero and the layout is byte-identical to the
  // old single-block behavior. Horizontal placement rides ctx.textAlign —
  // every line shares one edge (center / left / right) pinned at cx.
  const lineH = px * 1.25
  const subLineH = subPx * 1.25
  const blockH = (lines.length - 1) * lineH
  const subBlockH = (subLines.length - 1) * subLineH
  const gap = subLines.length > 0 ? Math.max(0, title.spacing) * S * pulseScale : 0
  const totalH = blockH + gap + subBlockH
  const top = cy - totalH / 2
  const subTop = top + blockH + gap

  // One lockup pass — swivel and kick blur ride the target ctx exactly as
  // they always have; the caller picks the destination (the main canvas, or
  // the perspective swing's offscreen layer) and whether the glow stays
  // inline or rides outside the strip-compose (the swing path's post-glow).
  // The kick stretch lives INSIDE paint now, per line around its own ink
  // center (see there). Swivel: the block swings rotationally around its own
  // center axis. Runs on the decorative clock so it keeps moving while
  // paused; exports lock it to song time (see AudioFrame.styleTime) so video
  // stays deterministic.
  const renderLockup = (g: CanvasRenderingContext2D, glowInline: boolean) => {
    g.save()
    if (title.swivel && title.swivelRange > 0.05) {
      const swingAng = (title.swivelRange * Math.PI) / 180
      const ang =
        swingAng * Math.sin(2 * Math.PI * Math.max(0.01, title.swivelSpeed) * frame.styleTime)
      g.translate(cx, cy)
      g.rotate(ang)
      g.translate(-cx, -cy)
    }
    // The blur filter applies to every pass below (glow, outline, fill — all
    // lines of both blocks); sub-quarter-pixel amounts skip the filter pass
    // entirely. The save/restore clears it.
    if (blurPx >= 0.25) g.filter = `blur(${blurPx.toFixed(2)}px)`
    for (let i = 0; i < lines.length; i++) {
      paint(g, lines[i], cx, top + i * lineH, px, title.color, glowInline)
    }
    for (let j = 0; j < subLines.length; j++) {
      paint(g, subLines[j], cx, subTop + j * subLineH, subPx, title.subtitleColor, glowInline)
    }
    g.restore()
  }

  // Flat path — neither the perspective swing nor the edge pull is active
  // this frame: draw straight to the canvas, byte for byte the render the
  // card has always made.
  if (!useSwing && !useEdgeY) {
    ctx.save()
    renderLockup(ctx, true)
    ctx.restore()
    return
  }

  // Perspective path. The finished card is rendered to a scratch layer once,
  // then blitted back in vertical strips, each strip scaled by the
  // perspective factor at its own x: s(u) = 1 / (1 + u·tilt·k) with u ∈
  // [−1, 1] across the card — the near edge swells past 1, the far edge
  // shrinks toward it, and BOTH axes scale together around the card's own
  // center, exactly like a plane pivoting on a vertical axis in depth.
  // First the slice window: the painted extent of the finished card plus
  // spill for the glow halo / base shadow / outline / the blur filter's
  // reach, grown by the stretch transform and the perspective's near-side
  // swell, then clamped to the canvas (content outside it is clipped either
  // way — the flat render clips identically).
  ctx.save()
  ctx.font = fontFor(px)
  const titleAdv = Math.max(...lines.map((l) => ctx.measureText(l).width), 1)
  let subAdv = 1
  if (subLines.length > 0) {
    ctx.font = fontFor(subPx)
    subAdv = Math.max(...subLines.map((l) => ctx.measureText(l).width), 1)
  }
  ctx.restore()
  const maxAdv = Math.max(titleAdv, subAdv)
  const glowPx = title.glow ? (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale : 0
  const spill =
    glowPx * 1.6 +
    (title.glow ? 0 : 12 * S) +
    (title.outline && title.outlineWidth > 0 ? title.outlineWidth * S * pulseScale * 0.5 : 0) +
    blurPx * 3 +
    8 * S
  // The stretch pivots per line (see paint), so the window's horizontal
  // extents grow around the widest line's own center — for the center
  // alignment that is cx, byte-identical to the old window.
  const pivotW =
    title.align === 'left' ? cx + maxAdv / 2 : title.align === 'right' ? cx - maxAdv / 2 : cx
  const advL =
    title.align === 'left' ? cx : title.align === 'right' ? cx - maxAdv : cx - maxAdv / 2
  const advR =
    title.align === 'left' ? cx + maxAdv : title.align === 'right' ? cx : cx + maxAdv / 2
  const inkL = pivotW - (pivotW - advL) * (1 + stretch)
  const inkR = pivotW + (advR - pivotW) * (1 + stretch)
  const xL1 = inkL - spill
  const xR1 = inkR + spill
  const pvx = (xL1 + xR1) / 2
  const halfW = Math.max((xR1 - xL1) / 2, 1)
  const sNear = 1 / (1 - Math.abs(tilt) * TILT_K)
  // The window's vertical span grows for the strongest strip scale: the
  // near side's perspective swell times the edge pull's full growth.
  const vMax = sNear * (1 + edgeY)
  const lastCenter =
    subLines.length > 0 ? subTop + (subLines.length - 1) * subLineH : top + blockH
  const yT1 = top - px * 1.35 - spill
  const yB1 = lastCenter + (subLines.length > 0 ? subPx : px) * 1.35 + spill
  const yT2 = cy + (yT1 - cy) * vMax
  const yB2 = cy + (yB1 - cy) * vMax
  const bx0 = Math.max(0, Math.floor(pvx - halfW * sNear))
  const by0 = Math.max(0, Math.floor(yT2))
  const bx1 = Math.min(width, Math.ceil(pvx + halfW * sNear))
  const by1 = Math.min(height, Math.ceil(yB2))
  const bw = bx1 - bx0
  const bh = by1 - by0
  if (bw < 4 || bh < 4) return // the card sits entirely off-canvas

  if (!swingLayer) {
    swingLayer = document.createElement('canvas')
    swingCtx = swingLayer.getContext('2d')
  }
  const bctx = swingCtx
  // The post-glow compose scratch — prepared BEFORE the paint so a missing
  // context degrades to the inline glow instead of losing it.
  if (postGlow && !composeLayer) {
    composeLayer = document.createElement('canvas')
    composeCtx = composeLayer.getContext('2d')
  }
  const cctx = postGlow ? composeCtx : null
  if (cctx && composeLayer && (composeLayer.width < bw || composeLayer.height < bh)) {
    composeLayer.width = bw // realloc clears — every frame redraws from scratch anyway
    composeLayer.height = bh
  }
  const toCompose = !!(postGlow && cctx && composeLayer)
  if (!bctx || !swingLayer) {
    // No layer available — degrade to the flat render rather than skip the card.
    ctx.save()
    renderLockup(ctx, true)
    ctx.restore()
    return
  }
  if (swingLayer.width < bw || swingLayer.height < bh) {
    swingLayer.width = bw // realloc clears — every frame redraws from scratch anyway
    swingLayer.height = bh
  }
  bctx.setTransform(1, 0, 0, 1, 0, 0)
  bctx.globalAlpha = 1
  bctx.globalCompositeOperation = 'source-over'
  bctx.shadowColor = 'transparent'
  bctx.shadowBlur = 0
  bctx.filter = 'none'
  bctx.clearRect(0, 0, swingLayer.width, swingLayer.height)
  bctx.save()
  bctx.translate(-bx0, -by0)
  renderLockup(bctx, !toCompose)
  bctx.restore()
  if (cctx && composeLayer) {
    cctx.setTransform(1, 0, 0, 1, 0, 0)
    cctx.globalAlpha = 1
    cctx.globalCompositeOperation = 'source-over'
    cctx.shadowColor = 'transparent'
    cctx.shadowBlur = 0
    cctx.filter = 'none'
    cctx.clearRect(0, 0, composeLayer.width, composeLayer.height)
  }

  // Slice-compose: 48 strips across the window, each drawn at the
  // perspective scale of its own center (a ~0.75px destination overlap
  // hides the seams the differing scales would otherwise open). The strip's
  // vertical span scales around the card's center (cy) — the perspective's
  // s(u) times the edge pull's ramp, zero at the middle of the ink and
  // growing toward its left/right edges — and its horizontal center
  // converges toward the pivot on the far side, the same s(u) a real
  // perspective divide gives. The fade alpha is already baked into the
  // layer, so transparent strips composite as no-ops.
  const STRIPS = 48
  const stripW = bw / STRIPS
  const inkMid = (inkL + inkR) / 2
  const inkHalf = Math.max((inkR - inkL) / 2, 1)
  const composeDst = toCompose ? cctx : null
  const composeSrc = toCompose ? swingLayer : null
  for (let i = 0; i < STRIPS; i++) {
    const sx = i * stripW
    const xC = bx0 + sx + stripW / 2
    const uC = (xC - pvx) / halfW
    const s = 1 / (1 + uC * tilt * TILT_K)
    const uE = Math.min(1, Math.abs((xC - inkMid) / inkHalf))
    const v = s * (1 + edgeY * uE * uE)
    const dw = stripW * s + 0.75
    const dx = pvx + (xC - pvx) * s - dw / 2
    const dy = cy + (by0 - cy) * v
    const dh = bh * v
    if (composeDst && composeSrc) {
      composeDst.drawImage(composeSrc, sx, 0, stripW, bh, dx - bx0, dy - by0, dw, dh)
    } else {
      ctx.drawImage(swingLayer, sx, 0, stripW, bh, dx, dy, dw, dh)
    }
  }

  // Post-glow: the composed distorted silhouette is shadow-drawn WHOLE —
  // twice, the same double pass the inline glow uses — so the halo wraps
  // the tilted/pulled shape seamlessly instead of banding at the strip
  // seams. The fade alpha is baked into the composed ink, and the shadow
  // follows its alpha.
  if (composeDst && composeSrc) {
    ctx.save()
    ctx.filter = 'none'
    ctx.shadowColor = title.glowColor
    ctx.shadowBlur = (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale
    ctx.drawImage(composeSrc, 0, 0, bw, bh, bx0, by0, bw, bh)
    ctx.drawImage(composeSrc, 0, 0, bw, bh, bx0, by0, bw, bh)
    ctx.restore()
  }
}
