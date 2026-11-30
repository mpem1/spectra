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
 * drive (horizontal-only, around the swivel's pivot — with the blur dialed
 * up it reads as the blur itself dragged sideways), and `swivel` swings the
 * whole block rotationally around its own center axis on the decorative
 * clock.
 *
 * Deterministic — a pure function of (rc, frame, title, palette).
 */
import type { AudioFrame, GradientConfig, RenderContext, TitleConfig } from './types'
import { fontStack } from './custom-fonts'
import { buildGradient, buildRadialGradient, gradientLine } from './gradients'
import { drawHollowGlow } from './hollow-glow'

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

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

  // Auto-shrink each block until its widest line fits 92% of the canvas (fit
  // is computed at the base size so layout stays stable — the pulse then
  // swells from there). Title and subtitle shrink independently.
  const fontFor = (size: number) => `${title.weight} ${size}px ${fontStack(title.font)}`
  const maxW = width * 0.92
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

  const paint = (text: string, x: number, py: number, sizePx: number, solidColor: string) => {
    ctx.save()
    ctx.font = fontFor(sizePx)
    ctx.globalAlpha = alpha
    ctx.textAlign = title.align
    ctx.textBaseline = 'middle'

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
    const m = ctx.measureText(text)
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

    // Hollow fill: no body is drawn, so the glow has to be a pure outward
    // halo baked from the full dilated glyph (see hollow-glow) — the old
    // pass's solid body would otherwise show through the empty fill.
    const hollow = title.fill === 'empty'
    const strokePx = title.outline && title.outlineWidth > 0 ? title.outlineWidth * S * pulseScale : 0

    // Glow halo: a colored pass under the crisp fill. Double-drawn so the
    // halo reads at low strengths too. Breathes with the pulse.
    if (title.glow) {
      if (hollow) {
        drawHollowGlow(
          ctx,
          boxCx,
          py,
          text,
          font,
          sizePx,
          (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale,
          title.glowColor,
          strokePx,
        )
      } else {
        ctx.save()
        ctx.shadowColor = title.glowColor
        ctx.shadowBlur = (6 + 34 * clamp01(title.glowStrength)) * S * pulseScale
        ctx.fillStyle = title.glowColor
        ctx.fillText(text, anchor, py)
        ctx.fillText(text, anchor, py)
        ctx.restore()
      }
    }

    // Outline stroke behind the fill (scales with the pulse).
    if (strokePx > 0) {
      ctx.lineWidth = strokePx
      ctx.strokeStyle = title.outlineColor
      ctx.lineJoin = 'round'
      ctx.miterLimit = 2
      ctx.strokeText(text, anchor, py)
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
        ctx.fillStyle = buildRadialGradient(
          ctx,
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
        ctx.fillStyle = buildGradient(
          ctx,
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
      ctx.fillStyle = solidColor
    }
    if (!title.glow) {
      // Base readability shadow (skipped when the glow replaces it).
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)'
      ctx.shadowBlur = 12 * S
    }
    ctx.fillText(text, anchor, py)
    ctx.restore()
  }

  // Stack the title lines and the optional subtitle block around the vertical
  // anchor so the lockup stays centered: title lines at their size, then the
  // user-dialed spacing gap (px @720p, breathing with the pulse so a swollen
  // lockup never collides), then the subtitle lines at their own smaller size.
  // With no subtitle the gap is zero and the layout is byte-identical to the
  // old single-block behavior. Horizontal placement rides ctx.textAlign —
  // every line shares one edge (center / left / right) pinned at cx.
  // Swivel: the block swings rotationally around its own center axis. Runs on
  // the decorative clock so it keeps moving while paused; exports lock it to
  // song time (see AudioFrame.styleTime) so video stays deterministic.
  if (title.swivel && title.swivelRange > 0.05) {
    const swing = (title.swivelRange * Math.PI) / 180
    const ang = swing * Math.sin(2 * Math.PI * Math.max(0.01, title.swivelSpeed) * frame.styleTime)
    ctx.translate(cx, cy)
    ctx.rotate(ang)
    ctx.translate(-cx, -cy)
  }
  // The blur filter applies to every pass below (glow, outline, fill — all
  // lines of both blocks); sub-quarter-pixel amounts skip the filter pass
  // entirely. The outer restore clears it.
  if (blurPx >= 0.25) ctx.filter = `blur(${blurPx.toFixed(2)}px)`
  // The horizontal distortion widens around the card's own center axis —
  // the same pivot the swivel swings on, and after the swivel so the smear
  // rides the text's own axis. Every pass below (glow, outline, fill, the
  // hollow-glow composite) stretches with it; sub-half-percent amounts skip
  // the transform entirely. The outer restore clears it.
  if (stretch >= 0.005) {
    ctx.translate(cx, cy)
    ctx.scale(1 + stretch, 1)
    ctx.translate(-cx, -cy)
  }
  const lineH = px * 1.25
  const subLineH = subPx * 1.25
  const blockH = (lines.length - 1) * lineH
  const subBlockH = (subLines.length - 1) * subLineH
  const gap = subLines.length > 0 ? Math.max(0, title.spacing) * S * pulseScale : 0
  const totalH = blockH + gap + subBlockH
  const top = cy - totalH / 2
  for (let i = 0; i < lines.length; i++) {
    paint(lines[i], cx, top + i * lineH, px, title.color)
  }
  const subTop = top + blockH + gap
  for (let j = 0; j < subLines.length; j++) {
    paint(subLines[j], cx, subTop + j * subLineH, subPx, title.subtitleColor)
  }
  ctx.restore()
}
