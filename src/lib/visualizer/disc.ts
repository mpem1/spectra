/**
 * Spectra — album art layer: square cover + spinning disc.
 *
 * The "record out of its sleeve" look: a square cover image with a black
 * vinyl disc slid out from behind it (or a CD with the art across its whole
 * face). The cover carries the album art, and the disc carries the same art
 * either on the vinyl's center label (black grooved face around it) or
 * across the full face like a CD — unless a separate disc image is set, in
 * which case the disc face shows that instead. Purely decorative:
 * deterministic spin on the style clock, optional audio pulse. Behaviors:
 *
 * - spins deterministically on the decorative clock (styleTime) at a set RPM
 *   — free-running in the live preview (keeps spinning while paused), locked
 *   to song time in exports so video stays frame-exact;
 * - optionally pulses its size with the track's loudness (same energy
 *   calibration as the title pulse);
 * - in vinyl mode carries the art on the center label with grooved black
 *   vinyl around it and a spindle hole; in CD mode the art covers the whole
 *   face with a real punched center hole (evenodd clip) and an iridescent
 *   sheen.
 *
 * The square cover is drawn AFTER the disc by default so the sleeve overlaps
 * the record; `discInFront` flips the order so the record rides on top of
 * the sleeve. Deterministic — a pure function of (rc, frame, disc).
 *
 * Perspective — each element (cover, disc) can tip into depth: its own
 * angle ('own'), one shared angle ('sync'), or the main visualizer's tilt
 * angle ('visualizer'). Every mode uses the IN-PLACE ELEMENT CARD model:
 * the element draws into a full-bleed copy of the canvas, the copy
 * keystones through the slice warp with the element's own footprint as the
 * 3D plane and NO fill normalization — the card pivots about its own
 * center and tilts where it was drawn, and the CONTAIN factor scales the
 * projection by exactly the amount that keeps the whole projected card
 * inside the canvas (the pinhole's near-half swell — up to ~8% of the
 * span in the tilt axis around the mid dials, ~52% across the near edge's
 * width at full tilt — can never chop the card at the display box again,
 * at ANY size or park position). (The visualizer's own tilt keeps the
 * fill framing: that one draws a full-bleed STAGE, where running past the
 * borders is the point.) Elements resolving to the same plane (same angle
 * AND same footprint) share one warp pass.
 */
import type { AudioFrame, DiscConfig, RenderContext, VisualizerConfig } from './types'
import { getBackgroundImage } from './image-cache'
import { drawImageCover, paintFaceShadow } from './cover-fit'
import { drawCassette } from './cassette'
import { applyPerspectiveWarp, makePerspectiveMap } from './perspective-warp'
import type { PerspectivePlane } from './perspective-warp'
import { getWork, resetWork } from './filter-utils'
import { ASPECT as CASSETTE_ASPECT } from './cassette'

const TWO_PI = Math.PI * 2

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** One element's resolved stage tilt — null renders the element flat. */
interface ElementTilt {
  tilt: number
  direction: number
}

/**
 * Resolve the per-element tilt from the link mode: 'own' reads each
 * element's own pair, 'sync' shares the cover's pair (the canonical source
 * — the panel mirrors every edit to both), 'visualizer' rides the main
 * visualizer's stage tilt (flat when that tilt is off). Values are clamped
 * defensively so hand-edited presets can't produce NaN maps.
 */
function resolveTilts(
  disc: DiscConfig,
  viz: VisualizerConfig | undefined,
): { cover: ElementTilt | null; disc: ElementTilt | null } {
  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback
  const mode = disc.perspectiveMode ?? 'own'
  if (mode === 'visualizer') {
    if (viz?.perspectiveEnabled !== true) return { cover: null, disc: null }
    const shared = {
      tilt: num(viz.perspectiveTilt, 0.6),
      direction: num(viz.perspectiveDirection, 0),
    }
    return { cover: shared, disc: shared }
  }
  if (mode === 'sync') {
    if (disc.coverPerspectiveEnabled !== true && disc.discPerspectiveEnabled !== true) {
      return { cover: null, disc: null }
    }
    const shared = {
      tilt: num(disc.coverPerspectiveTilt, 0.6),
      direction: num(disc.coverPerspectiveDirection, 0),
    }
    return { cover: shared, disc: shared }
  }
  return {
    cover:
      disc.coverPerspectiveEnabled === true
        ? {
            tilt: num(disc.coverPerspectiveTilt, 0.6),
            direction: num(disc.coverPerspectiveDirection, 0),
          }
        : null,
    disc:
      disc.discPerspectiveEnabled === true
        ? {
            tilt: num(disc.discPerspectiveTilt, 0.6),
            direction: num(disc.discPerspectiveDirection, 0),
          }
        : null,
  }
}

export function drawDisc(
  rc: RenderContext,
  frame: AudioFrame,
  disc: DiscConfig,
  viz?: VisualizerConfig,
): void {
  if (!disc.enabled || (!disc.showCover && !disc.showDisc)) return
  const { ctx, width: W, height: H } = rc
  const S = H / 720
  // Two images: the sleeve always shows the shared album art, while the disc
  // face (vinyl label / CD face / cassette label) can carry its own picture —
  // falling back to the shared art when no separate one is set.
  const coverImg = disc.imageSrc ? getBackgroundImage(disc.imageSrc) : null
  const faceSrc = disc.discImageSrc ?? ''
  const faceImg = faceSrc ? getBackgroundImage(faceSrc) : coverImg

  // Shared pulse calibration with the title card: real-music RMS lands
  // ~0.1–0.4, stretched to full scale by 0.5 so the slider feels alive.
  const pulseScale = 1 + clamp01(disc.pulse) * clamp01(frame.energy * 2)

  // Each element's own footprint — the 3D card the in-place tilt pivots
  // about (computed from the same geometry the draws use, pulse included,
  // so the tilted card follows the audio swell).
  const coverSide = (disc.coverSize / 100) * H
  const coverRect: PerspectivePlane = {
    x: (disc.coverX / 100) * W - coverSide / 2,
    y: (disc.coverY / 100) * H - coverSide / 2,
    w: coverSide,
    h: coverSide,
  }
  const discCx = (disc.discX / 100) * W
  const discCy = (disc.discY / 100) * H
  const discR = ((disc.discSize / 100) * H / 2) * pulseScale
  const discRect: PerspectivePlane = {
    x: discCx - discR,
    y: discCy - discR,
    w: discR * 2,
    h: discR * 2,
  }
  // The cassette body (same CW/CH geometry drawCassette uses).
  const casW = (disc.discSize / 100) * H * pulseScale
  const casH = casW / CASSETTE_ASPECT
  const cassetteRect: PerspectivePlane = {
    x: discCx - casW / 2,
    y: discCy - casH / 2,
    w: casW,
    h: casH,
  }

  const drawDiscArt = (c: CanvasRenderingContext2D): void => {
    /* ------------------------------- The disc ------------------------------- */
    if (disc.showDisc && disc.mode === 'cassette') {
      // A whole cassette tape — turning sprocket hubs instead of a spinning
      // circle. The square cover composes with it like the vinyl.
      drawCassette({ ...rc, ctx: c }, frame, disc)
    } else if (disc.showDisc) {
      const cx = (disc.discX / 100) * W
      const cy = (disc.discY / 100) * H
      const R = ((disc.discSize / 100) * H / 2) * pulseScale
      if (R > 1) {
        // Spin angle — deterministic from the decorative clock. In exports
        // styleTime === song time, so every frame lands on the same pixels.
        const angle = disc.direction * TWO_PI * (disc.rpm / 60) * frame.styleTime

        // Two-layer drop shadow for depth against the cover (depth/angle from
        // the panel) — contact layer + main throw so it reads on any background.
        paintFaceShadow(
          c,
          () => {
            c.beginPath()
            c.arc(cx, cy, R, 0, TWO_PI)
          },
          '#0b0b0b',
          disc.shadowColor ?? '#000000',
          disc.shadowDepth ?? 55,
          disc.shadowAngle ?? 90,
          S,
        )

        if (disc.mode === 'label') {
          drawVinylFace(c, disc, faceImg, cx, cy, R, angle, S)
        } else {
          drawCdFace(c, disc, faceImg, cx, cy, R, angle, S)
        }

        // Static light sheen — fixed to the viewer (the light source doesn't
        // spin with the record).
        if (disc.sheen > 0.01) {
          c.save()
          c.beginPath()
          c.arc(cx, cy, R, 0, TWO_PI)
          c.clip()
          const sheen = c.createLinearGradient(cx - R, cy - R, cx + R * 0.4, cy + R)
          const a = 0.16 * clamp01(disc.sheen)
          sheen.addColorStop(0, `rgba(255, 255, 255, ${a})`)
          sheen.addColorStop(0.45, 'rgba(255, 255, 255, 0)')
          sheen.addColorStop(1, 'rgba(255, 255, 255, 0)')
          c.fillStyle = sheen
          c.fillRect(cx - R, cy - R, R * 2, R * 2)
          c.restore()
        }

        // Crisp rim so the disc reads on any background.
        c.save()
        c.beginPath()
        c.arc(cx, cy, R, 0, TWO_PI)
        c.strokeStyle = 'rgba(255, 255, 255, 0.12)'
        c.lineWidth = 1 * S
        c.stroke()
        c.restore()
      }
    }
  }

  const drawCoverArt = (c: CanvasRenderingContext2D): void => {
    /* --------------------------- The square cover --------------------------- */
    if (disc.showCover) {
      const side = (disc.coverSize / 100) * H
      if (side > 2) {
        const x = (disc.coverX / 100) * W - side / 2
        const y = (disc.coverY / 100) * H - side / 2
        const r = 6 * S

        c.save()
        // Sleeve shadow (drawn before the art so it hugs the square).
        paintFaceShadow(
          c,
          () => {
            c.beginPath()
            if (typeof c.roundRect === 'function') c.roundRect(x, y, side, side, r)
            else c.rect(x, y, side, side)
          },
          '#101010',
          disc.shadowColor ?? '#000000',
          disc.shadowDepth ?? 55,
          disc.shadowAngle ?? 90,
          S,
        )
        c.restore()

        if (coverImg) {
          c.save()
          c.beginPath()
          if (typeof c.roundRect === 'function') c.roundRect(x, y, side, side, r)
          else c.rect(x, y, side, side)
          c.clip()
          drawImageCover(
            c,
            coverImg,
            x,
            y,
            side,
            side,
            disc.coverArtZoom ?? 1,
            (disc.coverArtX ?? 50) / 100,
            (disc.coverArtY ?? 50) / 100,
          )
          c.restore()
        }
      }
    }
  }

  // Layer order: by default the record peeks out from behind its sleeve
  // (disc first, cover over it). `discInFront` flips the pass order so the
  // record rides on top of the sleeve — both passes are self-contained, so
  // swapping them is pixel-identical apart from the overlap.
  const tilts = resolveTilts(disc, viz)
  const cassette = disc.mode === 'cassette'
  const passes: {
    tilt: ElementTilt | null
    rect: PerspectivePlane
    draw: (c: CanvasRenderingContext2D) => void
  }[] = disc.discInFront
    ? [
        { tilt: tilts.cover, rect: coverRect, draw: drawCoverArt },
        { tilt: tilts.disc, rect: cassette ? cassetteRect : discRect, draw: drawDiscArt },
      ]
    : [
        { tilt: tilts.disc, rect: cassette ? cassetteRect : discRect, draw: drawDiscArt },
        { tilt: tilts.cover, rect: coverRect, draw: drawCoverArt },
      ]
  let i = 0
  while (i < passes.length) {
    const pass = passes[i]
    // The in-place element-card warp: the element's own footprint is the
    // 3D plane, pivoting about the element's center with no fill
    // normalization. The map's CONTAIN factor measures both overflow
    // sources — the projection's near-half swell and the element's own
    // flat footprint — against the canvas; when either overflows, the
    // element's rect shrinks by exactly that factor about its center and
    // the map rebuilds from the scaled footprint. The element then DRAWS
    // (scaled) fully inside the canvas, so the warp source holds the whole
    // artwork — the tilted card lands whole, no floating crop line, no
    // box cut-off, any size, any park.
    const map0 = pass.tilt
      ? makePerspectiveMap(W, H, pass.tilt.tilt, pass.tilt.direction, pass.rect, {
          fit: 'inPlace',
        })
      : null
    const kFit = map0?.contain ?? 1
    const pivotX = pass.rect.x + pass.rect.w / 2
    const pivotY = pass.rect.y + pass.rect.h / 2
    const rect: PerspectivePlane =
      map0 && kFit < 1
        ? {
            x: pivotX - (pass.rect.w * kFit) / 2,
            y: pivotY - (pass.rect.h * kFit) / 2,
            w: pass.rect.w * kFit,
            h: pass.rect.h * kFit,
          }
        : pass.rect
    const map =
      map0 && kFit < 1
        ? makePerspectiveMap(W, H, pass.tilt!.tilt, pass.tilt!.direction, rect, {
            fit: 'inPlace',
          })
        : map0
    // Consecutive passes on the SAME plane (same angle AND same footprint)
    // share one warp — a shared plane is one 3D surface, and warping the
    // pair together is pixel-identical to warping them apart while costing
    // one full-frame pass, not two. (Equal angle + equal original rect →
    // equal containment → equal scaled plane, so the comparison stays on
    // the originals.)
    let j = i + 1
    if (map && pass.tilt) {
      while (
        j < passes.length &&
        passes[j].tilt !== null &&
        passes[j].tilt!.tilt === pass.tilt.tilt &&
        passes[j].tilt!.direction === pass.tilt.direction &&
        passes[j].rect.x === pass.rect.x &&
        passes[j].rect.y === pass.rect.y &&
        passes[j].rect.w === pass.rect.w &&
        passes[j].rect.h === pass.rect.h
      ) {
        j++
      }
    }
    const drawGroup = (c: CanvasRenderingContext2D): void => {
      if (kFit < 1) {
        // The element at its contained size: one uniform scale about the
        // pivot — every draw inside (geometry, spin, shadows, sheen)
        // shrinks with the card, and the map built from the scaled plane
        // keeps the keystone's exact shape (the projection is
        // scale-invariant about the pivot).
        c.save()
        c.translate(pivotX, pivotY)
        c.scale(kFit, kFit)
        c.translate(-pivotX, -pivotY)
        for (let k = i; k < j; k++) passes[k].draw(c)
        c.restore()
      } else {
        for (let k = i; k < j; k++) passes[k].draw(c)
      }
    }
    if (!map) {
      // The classic flat draw — no work canvases, pixel-identical to the
      // pre-perspective renderer.
      drawGroup(ctx)
    } else {
      // Stage-then-frame, in place: the element draws into a full-bleed
      // copy of the canvas, the copy keystones through its (contained)
      // footprint's slice warp (pivoting about the element center, no
      // fill), and the warped card lands back on the layer exactly where
      // it was drawn.
      const src = getWork('disc:perspSrc', W, H)
      const srcCtx = resetWork(src.getContext('2d')!)
      srcCtx.clearRect(0, 0, W, H)
      drawGroup(srcCtx)
      const out = getWork('disc:perspDst', W, H)
      const outCtx = resetWork(out.getContext('2d')!)
      outCtx.clearRect(0, 0, W, H)
      applyPerspectiveWarp(src, outCtx, W, H, map)
      ctx.drawImage(out, 0, 0)
    }
    i = j
  }
}

/* ------------------------------ Vinyl (label) ------------------------------ */

/**
 * Grooved black vinyl with the art on the center label. Grooves and the
 * body are rotation-symmetric (drawn unrotated); only the label art rotates.
 */
function drawVinylFace(
  ctx: CanvasRenderingContext2D,
  disc: DiscConfig,
  img: HTMLImageElement | null,
  cx: number,
  cy: number,
  R: number,
  angle: number,
  S: number,
): void {
  const labelR = R * 0.37

  // Vinyl body — dark with a gentle radial lift so it isn't a flat circle.
  ctx.save()
  const body = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.35, R * 0.1, cx, cy, R)
  body.addColorStop(0, '#2c2c2e')
  body.addColorStop(0.55, '#161617')
  body.addColorStop(1, '#0a0a0b')
  ctx.beginPath()
  ctx.arc(cx, cy, R, 0, TWO_PI)
  ctx.fillStyle = body
  ctx.fill()
  ctx.restore()

  // Groove rings (rotation-symmetric — no transform needed).
  if (disc.grooves) {
    ctx.save()
    ctx.lineWidth = Math.max(0.75, 1 * S)
    const inner = labelR * 1.12
    const rings = 22
    for (let i = 0; i < rings; i++) {
      const r = inner + ((R * 0.965 - inner) * i) / (rings - 1)
      ctx.beginPath()
      ctx.arc(cx, cy, r, 0, TWO_PI)
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.055)' : 'rgba(255, 255, 255, 0.025)'
      ctx.stroke()
    }
    // A couple of track separators — slightly darker gaps.
    for (const fr of [0.45, 0.68]) {
      ctx.beginPath()
      ctx.arc(cx, cy, labelR + (R * 0.965 - labelR) * fr, 0, TWO_PI)
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.5)'
      ctx.stroke()
    }
    ctx.restore()
  }

  // Center label — the art, rotating with the record.
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, labelR, 0, TWO_PI)
  ctx.clip()
  if (img) {
    ctx.translate(cx, cy)
    ctx.rotate(angle)
    drawImageCover(
      ctx,
      img,
      -labelR,
      -labelR,
      labelR * 2,
      labelR * 2,
      disc.discArtZoom ?? 1,
      (disc.discArtX ?? 50) / 100,
      (disc.discArtY ?? 50) / 100,
    )
  } else {
    // No art yet — a plain paper label so the record still reads.
    ctx.fillStyle = '#202021'
    ctx.fillRect(cx - labelR, cy - labelR, labelR * 2, labelR * 2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
    ctx.lineWidth = 1 * S
    ctx.beginPath()
    ctx.arc(cx, cy, labelR * 0.82, 0, TWO_PI)
    ctx.stroke()
  }
  ctx.restore()

  // Spindle hole.
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, R * 0.024, 0, TWO_PI)
  ctx.fillStyle = '#050505'
  ctx.fill()
  ctx.restore()
}

/* -------------------------------- CD (full) -------------------------------- */

/**
 * The art across the whole face with a real punched center hole (evenodd
 * clip — the background shows through), plus a faint iridescent edge.
 */
function drawCdFace(
  ctx: CanvasRenderingContext2D,
  disc: DiscConfig,
  img: HTMLImageElement | null,
  cx: number,
  cy: number,
  R: number,
  angle: number,
  S: number,
): void {
  const holeR = R * 0.13

  // Face clip: outer disc minus the hole.
  ctx.save()
  const face = new Path2D()
  face.arc(cx, cy, R * 0.995, 0, TWO_PI)
  face.arc(cx, cy, holeR, 0, TWO_PI)
  ctx.clip(face, 'evenodd')

  ctx.translate(cx, cy)
  ctx.rotate(angle)
  if (img) {
    drawImageCover(
      ctx,
      img,
      -R,
      -R,
      R * 2,
      R * 2,
      disc.discArtZoom ?? 1,
      (disc.discArtX ?? 50) / 100,
      (disc.discArtY ?? 50) / 100,
    )
  } else {
    // No art yet — silver disc so it still reads as a CD.
    const silver = ctx.createRadialGradient(-R * 0.3, -R * 0.3, R * 0.1, 0, 0, R)
    silver.addColorStop(0, '#e2e2ea')
    silver.addColorStop(0.6, '#b9b9c4')
    silver.addColorStop(1, '#8f8f9c')
    ctx.fillStyle = silver
    ctx.fillRect(-R, -R, R * 2, R * 2)
  }
  ctx.restore()

  // Hole ring + inner mirror ring for that CD look.
  ctx.save()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)'
  ctx.lineWidth = Math.max(0.75, 1 * S)
  ctx.beginPath()
  ctx.arc(cx, cy, holeR, 0, TWO_PI)
  ctx.stroke()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
  ctx.beginPath()
  ctx.arc(cx, cy, R * 0.2, 0, TWO_PI)
  ctx.stroke()
  ctx.restore()
}
