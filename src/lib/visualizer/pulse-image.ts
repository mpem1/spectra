/**
 * Pulse image — a PNG/SVG logo that breathes with the music. The rest size
 * comes from the config; the live swell mixes bass (punch) and overall
 * energy (sustain) so it dances like the blob/radial styles do. Optional
 * spin (with a speed multiplier), an aura in the palette's or its own
 * color, a beat color overlay that washes the image from a quiet color at
 * silence to a loud color at full level, and an outline ring stamped from
 * the artwork's alpha silhouette and painted BEHIND the image — only the
 * band outside its edge, so the artwork keeps every pixel of detail at any
 * stroke width. With glow on, the aura is a halo blurred from the full
 * outlined shape and tinted per frame, so it radiates outward from the
 * outline and follows its contour. The mask is baked from stacked shadow
 * casts (a hot rim plus a dense wide falloff) and composited additively,
 * scaled by the strength dial — a real shine, not a faint tint. Optional
 * beveled edges: a light ramp carved into the artwork's top-left inner
 * edge and a shadow ramp on the bottom-right (clipped to its own alpha,
 * depth-controlled) so a flat logo reads embossed — nested edge crescents
 * stamped with a solved alpha make one continuous lighting surface, in
 * two cuts: a chiseled gem facet (lit plateau hugging the rim that stops
 * hard at its inner edge) or a soft rounded cushion that glides into the
 * face. All the silhouette work (outline
 * dilation, glow mask, bevel ramps) runs at a capped working resolution
 * and the outline/glow dilations are chamfer distance transforms, so wide
 * strokes on huge images rebuild in milliseconds instead of stalling
 * the page. Watermark mode turns the finished sprite into a frosted-glass
 * pane shaped like the artwork — the silhouette stays pixel-crisp while the
 * scene behind it melts into one padded gaussian pass, seen through the
 * pane's transparency — for etched-watermark looks.
 * Deterministic: everything derives from the AudioFrame + config.
 */
import type { AudioFrame, GradientConfig, PulseImageConfig, RenderContext } from './types'
import { getBackgroundImage } from './image-cache'
import { sampleGradient } from './gradients'
import { applyPerspectiveWarp, makeElementWarp } from './perspective-warp'
import { getWork, resetWork } from './filter-utils'

/* ----------------------------- beat tint utils ----------------------------- */

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

/** Parses #rgb / #rgba / #rrggbb / #rrggbbaa into RGB bytes (null if invalid). */
function parseHexRGB(css: string): [number, number, number] | null {
  let h = css.trim().replace(/^#/, '')
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('')
  if (h.length !== 6 && h.length !== 8) return null
  if (!/^[0-9a-fA-F]+$/.test(h)) return null
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ]
}

/** Parses #rgb / #rgba / #rrggbb / #rrggbbaa into RGB bytes + alpha 0..1
 *  (null if invalid). */
function parseHexRGBA(css: string): [number, number, number, number] | null {
  let h = css.trim().replace(/^#/, '')
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('')
  if (h.length !== 6 && h.length !== 8) return null
  if (!/^[0-9a-fA-F]+$/.test(h)) return null
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
    h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
  ]
}

/** Blends two CSS hex colors (t = 0 → a, t = 1 → b) into an rgba() string. */
function mixHex(a: string, b: string, t: number, alpha: number): string {
  const ca = parseHexRGB(a) ?? [255, 255, 255]
  const cb = parseHexRGB(b) ?? ca
  const k = clamp01(t)
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * k)
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * k)
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * k)
  return `rgba(${r}, ${g}, ${bl}, ${clamp01(alpha)})`
}

/* ------------------------------ sprite stages ------------------------------ */
/* Scratch canvases are cached by image identity: the tint wash recolors per
 * frame via 'source-atop' (transparent stays transparent), the punch stencil
 * is built once, and the outline ring rebuilds only when width/color move —
 * all a handful of drawImage/fillRect ops at natural size, cheap for logos. */

/** One scratch canvas per source image for the beat color wash. */
const tintCanvases = new WeakMap<HTMLImageElement, HTMLCanvasElement>()

function tintSprite(img: HTMLImageElement, color: string): HTMLImageElement | HTMLCanvasElement {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return img // SVG without intrinsic size — leave untouched
  let oc = tintCanvases.get(img)
  if (!oc) {
    oc = document.createElement('canvas')
    oc.width = nw
    oc.height = nh
    tintCanvases.set(img, oc)
  }
  const og = oc.getContext('2d')
  if (!og) return img
  og.clearRect(0, 0, nw, nh)
  og.drawImage(img, 0, 0)
  og.globalCompositeOperation = 'source-atop'
  og.fillStyle = color
  og.fillRect(0, 0, nw, nh)
  og.globalCompositeOperation = 'source-over'
  return oc
}

/** One silhouette canvas per source image (alpha shape, recolored per frame). */
const silhouetteCanvases = new WeakMap<HTMLImageElement, HTMLCanvasElement>()

function silhouetteOf(img: HTMLImageElement, color: string): HTMLCanvasElement | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null
  let sc = silhouetteCanvases.get(img)
  if (!sc) {
    sc = document.createElement('canvas')
    sc.width = nw
    sc.height = nh
    silhouetteCanvases.set(img, sc)
  }
  const sg = sc.getContext('2d')
  if (!sg) return null
  sg.clearRect(0, 0, nw, nh)
  sg.drawImage(img, 0, 0)
  sg.globalCompositeOperation = 'source-in'
  sg.fillStyle = color
  sg.fillRect(0, 0, nw, nh)
  sg.globalCompositeOperation = 'source-over'
  return sc
}

/** A capped-size copy of the full-res silhouette — the dilation builders
 *  work on this small canvas instead of the source image, so a huge
 *  upload costs the same few milliseconds as a small one. */
function smallSilhouette(
  sil: HTMLCanvasElement,
  nw: number,
  nh: number,
  m: number,
): HTMLCanvasElement | null {
  const w = Math.max(2, Math.round(nw * m))
  const h = Math.max(2, Math.round(nh * m))
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (!g) return null
  g.drawImage(sil, 0, 0, w, h)
  return c
}

const DILATION_WORK_MAX = 640 // dilation work size, max dimension in px

/** An exactly dilated copy of the silhouette, computed with a two-pass
 *  chamfer distance transform over the small canvas's alpha grid: every
 *  pixel's distance to the shape, thresholded into a solid blob padded by
 *  `pad` px on every side (shape's own footprint included — the callers
 *  punch it out or blur over it). A few milliseconds at any stroke width;
 *  the old builders stamped the silhouette on ring after ring (up to
 *  thousands of full-res blits), which froze the page on big images.
 *  The outer boundary lands anti-aliased over its last ~1 work px. */
function dilatedBlobOf(
  small: HTMLCanvasElement,
  pad: number,
  color: string,
): HTMLCanvasElement | null {
  const w = small.width
  const h = small.height
  const totalW = w + 2 * pad
  const totalH = h + 2 * pad
  const g = small.getContext('2d')
  if (!g) return null
  const src = g.getImageData(0, 0, w, h)
  const sa = src.data

  const INF = 1e9
  const dist = new Float32Array(totalW * totalH).fill(INF)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (sa[(y * w + x) * 4 + 3] >= 128) dist[(y + pad) * totalW + (x + pad)] = 0
    }
  }
  // Chamfer 3-4 weights (divided by 3 at the end → ~true pixel distance).
  for (let y = 0; y < totalH; y++) {
    const row = y * totalW
    for (let x = 0; x < totalW; x++) {
      const i = row + x
      let v = dist[i]
      if (v === 0) continue
      if (x > 0 && dist[i - 1] + 3 < v) v = dist[i - 1] + 3
      if (y > 0) {
        if (dist[i - totalW] + 3 < v) v = dist[i - totalW] + 3
        if (x > 0 && dist[i - totalW - 1] + 4 < v) v = dist[i - totalW - 1] + 4
        if (x < totalW - 1 && dist[i - totalW + 1] + 4 < v) v = dist[i - totalW + 1] + 4
      }
      dist[i] = v
    }
  }
  for (let y = totalH - 1; y >= 0; y--) {
    const row = y * totalW
    for (let x = totalW - 1; x >= 0; x--) {
      const i = row + x
      let v = dist[i]
      if (v === 0) continue
      if (x < totalW - 1 && dist[i + 1] + 3 < v) v = dist[i + 1] + 3
      if (y < totalH - 1) {
        if (dist[i + totalW] + 3 < v) v = dist[i + totalW] + 3
        if (x < totalW - 1 && dist[i + totalW + 1] + 4 < v) v = dist[i + totalW + 1] + 4
        if (x > 0 && dist[i + totalW - 1] + 4 < v) v = dist[i + totalW - 1] + 4
      }
      dist[i] = v
    }
  }

  const rgba = parseHexRGBA(color) ?? [255, 255, 255, 1]
  const out = new ImageData(totalW, totalH)
  const od = out.data
  for (let i = 0; i < dist.length; i++) {
    const cov = Math.min(1, Math.max(0, pad + 0.5 - dist[i] / 3)) * rgba[3]
    const o = i * 4
    od[o] = rgba[0]
    od[o + 1] = rgba[1]
    od[o + 2] = rgba[2]
    od[o + 3] = Math.round(cov * 255)
  }
  const blob = document.createElement('canvas')
  blob.width = totalW
  blob.height = totalH
  const bg = blob.getContext('2d')
  if (!bg) return null
  bg.putImageData(out, 0, 0)
  return blob
}

/**
 * Punch stencil: the artwork's alpha stacked 8× toward opaque (0.45 →
 * ~0.996, 0.3 → ~0.94). Used to cut the ring, so translucent fills (glass,
 * baked shadows, soft overlays) don't pick up the paint behind them, while
 * the anti-aliased edge keeps a whisper of paint so the ring hugs the
 * artwork without a seam. Built once per image.
 */
const punchStencils = new WeakMap<HTMLImageElement, HTMLCanvasElement>()

function punchStencilOf(img: HTMLImageElement): HTMLCanvasElement | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null
  let pc = punchStencils.get(img)
  if (!pc) {
    pc = document.createElement('canvas')
    pc.width = nw
    pc.height = nh
    const pg = pc.getContext('2d')
    if (!pg) return null
    for (let k = 0; k < 8; k++) pg.drawImage(img, 0, 0)
    punchStencils.set(img, pc)
  }
  return pc
}

/**
 * Outline ring: the silhouette is dilated out to the stroke width (an
 * exact chamfer distance-transform dilation — see dilatedBlobOf), then the
 * artwork's own footprint is punched back out ('destination-out'), leaving
 * ONLY the band just outside the edge. The ring is drawn as its own layer
 * BEHIND the artwork, so nothing is ever painted beneath its pixels —
 * transparent holes and translucent fills stay clean no matter how wide
 * the stroke gets. The dilation runs at a capped working resolution and
 * the small blob is upscaled into the full-res ring canvas, where the
 * punch-out keeps the inner edge pixel-exact against the artwork; only
 * the outer boundary lands a work pixel or two soft, invisible against
 * the stroke's width. Rebuilds in milliseconds at ANY stroke width — the
 * original ring-stamp dilation blitted the silhouette hundreds of times
 * per rebuild and froze the page unresponsive on big images. Lives on a
 * padded canvas (pad = stroke width) so the ring never clips. Cached by
 * image + width + color; rebuilt only when a slider or the color moves.
 */
interface RingEntry {
  canvas: HTMLCanvasElement
  pad: number
  color: string
}
const ringCanvases = new WeakMap<HTMLImageElement, RingEntry>()

function outlineRing(img: HTMLImageElement, cfg: PulseImageConfig): HTMLCanvasElement | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null // SVG without intrinsic size — skip
  const strokePx = clamp01(cfg.outlineWidth ?? 0.4) * 0.1 * Math.max(nw, nh)
  const pad = Math.max(1, Math.ceil(strokePx))
  const color = cfg.outlineColor || '#ffffff'
  const cached = ringCanvases.get(img)
  if (cached && cached.pad === pad && cached.color === color) return cached.canvas

  const m = Math.min(1, DILATION_WORK_MAX / Math.max(nw, nh))
  const sil = silhouetteOf(img, '#000000')
  if (!sil) return null
  const small = smallSilhouette(sil, nw, nh, m)
  if (!small) return null
  const blob = dilatedBlobOf(small, Math.max(1, Math.ceil(pad * m)), color)
  if (!blob) return null

  // Upscale the blob into the full-res ring canvas, then punch the
  // artwork's own footprint back out (alpha boosted toward opaque) at full
  // resolution — the ring keeps only what lies OUTSIDE the artwork's
  // pixels, the inner edge stays pixel-exact, and as a layer behind the
  // image it never bleeds through translucent fills.
  const oc = document.createElement('canvas')
  oc.width = nw + 2 * pad
  oc.height = nh + 2 * pad
  const og = oc.getContext('2d')
  if (!og) return null
  og.drawImage(blob, 0, 0, oc.width, oc.height)
  const stencil = punchStencilOf(img)
  if (!stencil) return null
  og.globalCompositeOperation = 'destination-out'
  og.drawImage(stencil, pad, pad)
  og.globalCompositeOperation = 'source-over'

  const entry: RingEntry = { canvas: oc, pad, color }
  ringCanvases.set(img, entry)
  return entry.canvas
}

/* ------------------------------ outline halo ------------------------------ */
/* When glow and outline are both on, the aura is this halo. Casting the
 * shadow from the thin punched ring left nothing to see: a band a few
 * percent wide, blurred over ~45% of the artwork's size, spreads its
 * little ink so thin the glow simply vanishes. Instead the blur is baked
 * once from the FULL outlined shape — the silhouette dilated out to the
 * stroke, before the punch-out, i.e. the same mass the bare artwork used
 * to cast — and the shape itself is then cut away ('destination-out'),
 * leaving a pure outward halo that starts at the outline's outer edge and
 * follows its silhouette. Stored as a colorless alpha mask, downscaled to
 * a working size (the gradient is smooth — low res is plenty); each frame
 * only tints it ('source-in') with the palette or custom glow color.
 * Built at rest scale — the whole box (halo included) still breathes with
 * the pulse because it is drawn at the swollen sprite size. */

const GLOW_WORK_MAX = 512 // halo mask max dimension, px
const GLOW_HALO_SPAN = 0.7 // outward mask padding, ×larger dimension ≈ 3σ of the blur
const GLOW_WIDE_CASTS = 3 // stacked wide-shadow passes → dense mid glow
const GLOW_RIM_CASTS = 2 // stacked tight-shadow passes → hot rim at the edge
const GLOW_RIM_SPAN = 0.06 // tight rim blur, ×larger dimension

interface GlowEntry {
  mask: HTMLCanvasElement
  /** Reused per-frame tint buffer, same size as the mask. */
  scratch: HTMLCanvasElement | null
  pad: number
  totalW: number
  totalH: number
}
const glowEntries = new WeakMap<HTMLImageElement, GlowEntry>()

function glowEntryOf(img: HTMLImageElement, cfg: PulseImageConfig): GlowEntry | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null // SVG without intrinsic size — skip
  // The pad (dilation to the stroke) only applies when the outline is
  // actually on — with the outline off the halo must hug the bare
  // silhouette edge, not float a gap away from it.
  const strokePx = cfg.outline ? clamp01(cfg.outlineWidth ?? 0.4) * 0.1 * Math.max(nw, nh) : 0
  const pad = Math.max(1, Math.ceil(strokePx))
  const cached = glowEntries.get(img)
  if (cached && cached.pad === pad) return cached

  const blurNat = 0.45 * Math.max(nw, nh) // the classic shadowBlur, in natural px
  const rimNat = GLOW_RIM_SPAN * Math.max(nw, nh) // the hot-rim shadowBlur
  const haloNat = Math.ceil(blurNat * GLOW_HALO_SPAN)
  const totalW = nw + 2 * (pad + haloNat)
  const totalH = nh + 2 * (pad + haloNat)
  const m = Math.min(1, GLOW_WORK_MAX / Math.max(totalW, totalH))

  // The outlined shape at mask scale: the silhouette dilated out to the
  // stroke width — dilated, NOT punched (the distance-transform dilation
  // runs in a few ms at any stroke width). (silhouetteOf recolors one
  // shared canvas per image; every builder re-stamps synchronously right
  // after its recolor, so sharing stays safe.) The mask only cares about
  // alpha — the fill color is irrelevant.
  const sil = silhouetteOf(img, '#000000')
  if (!sil) return null
  const silM = smallSilhouette(sil, nw, nh, m)
  if (!silM) return null
  const blob = dilatedBlobOf(silM, Math.max(1, Math.ceil(pad * m)), '#000000')
  if (!blob) return null

  // Blur the blob (the halo), then cut the blob back out — what remains is
  // the outward-only glow hugging the outline's contour. The shadow is cast
  // several times per blur size: source-over stacking accumulates ink, so
  // the near-edge region climbs toward opaque where a single cast spreads
  // the same ink so thin it reads as a faint tint. The tight passes bake a
  // hot rim right at the contour before the wide ones fade out — a real
  // neon glow is dense at the edge and soft in the falloff.
  const mask = document.createElement('canvas')
  mask.width = Math.max(2, Math.ceil(totalW * m))
  mask.height = Math.max(2, Math.ceil(totalH * m))
  const mg = mask.getContext('2d')
  if (!mg) return null
  const offM = (pad + haloNat) * m
  mg.shadowColor = 'rgba(0,0,0,1)'
  mg.shadowBlur = rimNat * m
  for (let i = 0; i < GLOW_RIM_CASTS; i++) mg.drawImage(blob, offM, offM)
  mg.shadowBlur = blurNat * m
  for (let i = 0; i < GLOW_WIDE_CASTS; i++) mg.drawImage(blob, offM, offM)
  mg.globalCompositeOperation = 'destination-out'
  mg.drawImage(blob, offM, offM)
  mg.globalCompositeOperation = 'source-over'

  const built: GlowEntry = { mask, scratch: null, pad, totalW, totalH }
  glowEntries.set(img, built)
  return built
}

/** Colors the cached halo mask with this frame's aura color (reuses one scratch). */
function tintedGlow(entry: GlowEntry, color: string): HTMLCanvasElement | null {
  if (!entry.scratch) {
    const sc = document.createElement('canvas')
    sc.width = entry.mask.width
    sc.height = entry.mask.height
    entry.scratch = sc
  }
  const sg = entry.scratch.getContext('2d')
  if (!sg) return null
  sg.clearRect(0, 0, entry.scratch.width, entry.scratch.height)
  sg.drawImage(entry.mask, 0, 0)
  sg.globalCompositeOperation = 'source-in'
  sg.fillStyle = color
  sg.fillRect(0, 0, entry.scratch.width, entry.scratch.height)
  sg.globalCompositeOperation = 'source-over'
  return entry.scratch
}

/* ------------------------------- bevel edges ------------------------------- */
/* The classic emboss carved INTO the artwork's own pixels, clipped to its
 * alpha: a light ramp hugging the top-left inner edge (light from up-left)
 * and a shadow ramp on the bottom-right. Each ramp is built once per image
 * + depth + cut from the silhouette as a stack of nested crescents (the
 * shape minus a copy of itself shifted away from the light) painted DEEPEST
 * first with a solved falling alpha — the accumulated coverage of every
 * annulus lands exactly on the cut's lighting profile, so the facet reads
 * as lighting, not offset color bands. Two cuts: CHISELED keeps the facet
 * lit — a plateau that stops hard at its inner edge, the gem-cut look —
 * while SOFT is a cosine cushion, flat at both ends, that glides into the
 * face with no visible boundary. Steps stay ~1.5 work px apart so even the
 * plateau's steep inner stop never staircases. The ramps run at a capped
 * working size and are upscaled per frame into the sprite; transparent
 * holes stay untouched ('source-atop') and translucent fills catch the
 * lighting too. Cached by depth + cut; rebuilt only when a dial moves. */

interface BevelEntry {
  highlight: HTMLCanvasElement
  shadow: HTMLCanvasElement
  depth: number
  style: 'chiseled' | 'soft'
}
const bevelEntries = new WeakMap<HTMLImageElement, BevelEntry>()

const BEVEL_WORK_MAX = 640 // ramp work size, max dimension in px
const BEVEL_STEP_PX = 1.5 // work px between ramp steps (keeps the gradient smooth)
const BEVEL_MAX_STEPS = 20 // step cap — cost vs. smoothness on the widest depths

/** The lighting profile across the facet: 1 at the edge (full light) easing
 *  toward 0 at the ramp's inner end. CHISELED keeps the facet lit — a
 *  plateau that still carries ~55% of the light at its inner boundary and
 *  then stops hard into the flat face, the gem-cut look — while SOFT is a
 *  rounded cosine cushion, flat at both ends, so the lighting glides into
 *  the face with no visible boundary. */
function bevelProfile(t: number, style: 'chiseled' | 'soft'): number {
  return style === 'chiseled' ? 1 - 0.45 * t : 0.5 + 0.5 * Math.cos(Math.PI * t)
}

function bevelBandsOf(img: HTMLImageElement, cfg: PulseImageConfig): BevelEntry | null {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return null // SVG without intrinsic size — skip
  const style: 'chiseled' | 'soft' = cfg.bevelStyle === 'soft' ? 'soft' : 'chiseled'
  const depthPx = clamp01(cfg.bevelDepth ?? 0.35) * 0.1 * Math.max(nw, nh)
  if (depthPx < 0.75) return null // sub-pixel depth — nothing to see
  const cached = bevelEntries.get(img)
  if (cached && cached.depth === depthPx && cached.style === style) return cached

  const sil = silhouetteOf(img, '#000000')
  if (!sil) return null

  // Ramps run at a capped working size; the sprite pass upscales them.
  const m = Math.min(1, BEVEL_WORK_MAX / Math.max(nw, nh))
  const small = smallSilhouette(sil, nw, nh, m)
  if (!small) return null
  const w = small.width
  const h = small.height
  const depthM = depthPx * m

  // Per-stamp alphas solved from the target profile: crescents are painted
  // deepest first and each shallower one repaints the band closer to the
  // edge, so stamp k's alpha is chosen so the accumulated coverage of
  // annulus k lands exactly on profile((k−0.5)/steps) — the ramp is smooth
  // by construction, whatever the step count.
  const steps = Math.min(BEVEL_MAX_STEPS, Math.max(4, Math.round(depthM / BEVEL_STEP_PX)))
  const stampAlphas: number[] = new Array(steps + 1)
  let below = 0 // 1 − accumulated alpha of everything painted deeper
  for (let k = steps; k >= 1; k--) {
    const target = bevelProfile((k - 0.5) / steps, style)
    stampAlphas[k] = below === 0 ? target : 1 - (1 - target) / (1 - below)
    below = target
  }

  // One crescent alpha-mask: the silhouette minus a copy shifted (dx, dy)
  // — the inner band along the edge that faces AWAY from the shift.
  const crescent = (dx: number, dy: number): HTMLCanvasElement | null => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    if (!g) return null
    g.drawImage(small, 0, 0)
    g.globalCompositeOperation = 'destination-out'
    g.drawImage(small, dx, dy)
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = '#000000' // the fill color is irrelevant — alpha only
    g.fillRect(0, 0, w, h)
    return c
  }

  // A ramp = nested crescents stepping inward (the shift grows 1×..steps×
  // the base step), painted deepest → outermost with the solved alphas,
  // then colorized in one 'source-in' pass.
  const ramp = (dirX: number, dirY: number, color: string): HTMLCanvasElement | null => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    if (!g) return null
    const stepM = depthM / steps
    for (let k = steps; k >= 1; k--) {
      const band = crescent(dirX * k * stepM, dirY * k * stepM)
      if (!band) return null
      g.globalAlpha = stampAlphas[k]
      g.drawImage(band, 0, 0)
    }
    g.globalAlpha = 1
    g.globalCompositeOperation = 'source-in'
    g.fillStyle = color
    g.fillRect(0, 0, w, h)
    return c
  }

  // Light from up-left: the highlight crescents shift down-right (the band
  // facing the light survives the subtraction), the shadows shift up-left.
  const highlight = ramp(1, 1, '#ffffff')
  const shadow = ramp(-1, -1, '#000000')
  if (!highlight || !shadow) return null

  const entry: BevelEntry = { highlight, shadow, depth: depthPx, style }
  bevelEntries.set(img, entry)
  return entry
}

/** One canvas per image: this frame's sprite (tinted or raw) with the
 *  cached light/shadow ramps composited over it, clipped to the artwork's
 *  alpha so transparent holes stay holes. */
const bevelSprites = new WeakMap<HTMLImageElement, HTMLCanvasElement>()

function beveledSprite(
  img: HTMLImageElement,
  sprite: HTMLImageElement | HTMLCanvasElement,
  bands: BevelEntry,
): HTMLImageElement | HTMLCanvasElement {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  if (nw <= 0 || nh <= 0) return sprite
  let bc = bevelSprites.get(img)
  if (!bc) {
    bc = document.createElement('canvas')
    bc.width = nw
    bc.height = nh
    bevelSprites.set(img, bc)
  }
  const bg = bc.getContext('2d')
  if (!bg) return sprite
  bg.clearRect(0, 0, nw, nh)
  bg.drawImage(sprite, 0, 0)
  bg.globalCompositeOperation = 'source-atop'
  // The ramps were built at the capped working size — upscale them over
  // the sprite here (a no-op scale for small images, which build 1:1).
  bg.drawImage(bands.shadow, 0, 0, nw, nh)
  bg.drawImage(bands.highlight, 0, 0, nw, nh)
  bg.globalCompositeOperation = 'source-over'
  return bc
}

/* ----------------------------- watermark frost ----------------------------- */
/* Watermark mode turns the artwork into a FROSTED-GLASS pane shaped like the
 * artwork itself: the silhouette stays pixel-crisp — the edges NEVER blur,
 * the mask is the sprite's own alpha — while the scene BEHIND the logo melts
 * into a gaussian blur seen through the pane. The blur dial sets the frost
 * radius (up to 14% of the pane's drawn size); the opacity dial is the
 * pane's transparency, and the frost shows at (1 − opacity) — an opaque logo
 * covers its own frost, a ghosted one reveals the blurred colors behind it.
 * Per frame: the region behind the sprite box is copied off the live canvas
 * (padded by 3σ so the gaussian never samples past its edge), blurred with
 * ONE filter pass at a capped working size (a blurred backdrop hides every
 * detail, so low res is plenty and big panes cost the same few ms), masked
 * 'destination-in' with the sprite under the artwork's exact draw transform
 * (spin included — holes stay clear glass, translucent fills frost partially
 * following the artwork's alpha profile), and blitted back at the frost
 * alpha. The snapshot rides whatever canvas the layer draws onto, so
 * layer='front' frosts the bars & vinyl it covers, and layer='back' frosts
 * just the backdrop the disc & bars later cover. Blur 0 skips the pass —
 * pure transparency, the backdrop untouched. */

const FROST_WORK_MAX = 1024 // frost work size, max snapshot dimension in px
const FROST_BLUR_SPAN = 0.14 // max frost radius, ×the pane's drawn size

interface FrostLayer {
  canvas: HTMLCanvasElement
  /** Canvas-space origin of the snapshot rect this layer was built from */
  x: number
  y: number
  /** Canvas-space size to blit the (internally downscaled) layer back at */
  w: number
  h: number
}

/** One shared scratch — the frost rebuilds every frame from the live scene,
 *  so only the buffer is cached (resized when the rect or blur moves). */
let frostScratch: HTMLCanvasElement | null = null

function frostOf(
  target: RenderContext,
  sprite: HTMLImageElement | HTMLCanvasElement,
  blurPx: number,
  cx: number,
  cy: number,
  w: number,
  h: number,
  angle: number,
): FrostLayer | null {
  if (blurPx < 0.5) return null // sub-pixel frost — plain transparency only
  const { ctx, width: W, height: H } = target
  const pad = Math.ceil(blurPx * 3) // ~3σ of the gaussian spread
  const x = Math.max(0, Math.floor(cx - w / 2 - pad))
  const y = Math.max(0, Math.floor(cy - h / 2 - pad))
  const rw = Math.min(W - x, Math.ceil(w + 2 * pad))
  const rh = Math.min(H - y, Math.ceil(h + 2 * pad))
  if (rw < 2 || rh < 2) return null // the pane sits entirely off-frame
  const m = Math.min(1, FROST_WORK_MAX / Math.max(rw, rh))
  const cw = Math.max(2, Math.round(rw * m))
  const ch = Math.max(2, Math.round(rh * m))
  if (!frostScratch) frostScratch = document.createElement('canvas')
  const sc = frostScratch
  if (sc.width !== cw || sc.height !== ch) {
    sc.width = cw
    sc.height = ch
  }
  const g = sc.getContext('2d')
  if (!g) return null
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.clearRect(0, 0, cw, ch)
  g.filter = `blur(${Math.max(0.2, blurPx * m).toFixed(2)}px)`
  g.drawImage(ctx.canvas, x, y, rw, rh, 0, 0, cw, ch)
  g.filter = 'none'
  // Mask with the sprite's own alpha under the artwork's exact draw
  // transform — the pane keeps the logo's crisp silhouette (edges never
  // blur), its holes stay clear glass, and translucent fills frost
  // partially, following the artwork's alpha profile.
  g.globalCompositeOperation = 'destination-in'
  g.translate((cx - x) * m, (cy - y) * m)
  if (angle !== 0) g.rotate(angle)
  g.drawImage(sprite, (-w / 2) * m, (-h / 2) * m, w * m, h * m)
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.globalCompositeOperation = 'source-over'
  return { canvas: sc, x, y, w: rw, h: rh }
}

/* -------------------------------- the layer -------------------------------- */

export function drawPulseImage(
  rc: RenderContext,
  frame: AudioFrame,
  cfg: PulseImageConfig,
  gradient: GradientConfig,
  S: number,
): void {
  const { ctx, width: W, height: H } = rc
  if (!cfg.imageSrc) return
  const img = getBackgroundImage(cfg.imageSrc)
  if (!img) return // still decoding — the next preview frame picks it up

  const base = (Math.max(4, Math.min(100, cfg.size)) / 100) * H
  // Swell + beat color share one drive: bass gives the punch, energy the
  // sustain — up to +35% size at pulse 1, and the same level steers the
  // tint from the quiet color toward the loud one.
  const drive = Math.min(1, 0.6 * frame.bass + 0.4 * frame.energy)
  const swell = 1 + Math.min(1, Math.max(0, cfg.pulse)) * drive * 0.35
  const aspect = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1
  const h = base * swell
  const w = base * swell * (Number.isFinite(aspect) && aspect > 0 ? Math.min(4, aspect) : 1)

  const cx = (Math.min(100, Math.max(0, cfg.x)) / 100) * W
  const cy = (Math.min(100, Math.max(0, cfg.y)) / 100) * H

  // Stage 1 — beat color overlay: silence → tintLow, loudest hit → tintHigh,
  // with the strength slider capping how much of the color washes in.
  const tint = clamp01(cfg.tint ?? 0)
  let sprite: HTMLImageElement | HTMLCanvasElement = img
  if (tint > 0.001) {
    sprite = tintSprite(img, mixHex(cfg.tintLow ?? '#ff3b5c', cfg.tintHigh ?? '#2bffa8', drive, tint))
  }

  // Stage 1.5 — bevel: carve the light/shadow ramps into the sprite's own
  // pixels (clipped to its alpha), so a flat logo reads embossed. Runs
  // after the tint so the beat wash sits UNDER the lighting.
  if (cfg.bevel) {
    const bands = bevelBandsOf(img, cfg)
    if (bands) sprite = beveledSprite(img, sprite, bands)
  }

  // Stage 1.6 — watermark frost: melt the scene BEHIND the sprite (seen
  // through the pane) while the silhouette itself stays pixel-crisp. The
  // blur dial sets the frost radius; the frost shows at (1 − opacity) — the
  // pane's transparency reveals it — and it is drawn before the save/rotate
  // block so it lands in plain canvas space, under everything this layer
  // paints. Blur 0 skips the pass entirely (pure transparency). The
  // outline/glow stay independent toggles — a crisp ring around a frosted
  // pane is a look, not a bug.
  const wmAlpha = cfg.watermark ? clamp01(cfg.watermarkOpacity ?? 0.3) : 1
  const spinAngle = cfg.spin ? frame.styleTime * 0.45 * Math.max(0, cfg.spinSpeed ?? 1) : 0
  // The frost pane — built from the LIVE canvas (it melts the backdrop
  // behind the logo), then painted into whatever surface the layer lands
  // on. With the tilt on that surface is the warp source, so the melt
  // tilts with the pane and its silhouette follows the keystone.
  let frost: FrostLayer | null = null
  if (cfg.watermark && wmAlpha < 1) {
    frost = frostOf(
      rc,
      sprite,
      clamp01(cfg.watermarkBlur ?? 0.5) * FROST_BLUR_SPAN * Math.max(w, h),
      cx,
      cy,
      w,
      h,
      spinAngle,
    )
  }

  // Perspective — the in-place element card, the same model the vinyl &
  // cover use: the finished composition (frost, aura, ring, artwork) tips
  // into depth about its own center, the artwork's box (padded by the
  // outline ring's reach so the crisp stroke stays inside too — the aura
  // and frost are soft-edged and may kiss the borders) being the 3D plane.
  // No fill normalization, no rescaling of any kind — the emblem keeps its
  // TRUE size everywhere: pushed to the workspace edge it runs off it
  // honestly (the border crops the final blit only) instead of being
  // shrunk back inside it. The warp runs on a padded STAGE (makeElement
  // Warp) covering the full drawn extent — the frost pane, the body box
  // (artwork + ring pad, or the glow halo's reach when that reaches
  // further, spun with the spin angle) and everything the tilt can land
  // on the canvas — so no box ever chops it mid-air, however large it is
  // or wherever it is parked. The spin bakes into the source BEFORE
  // the tilt (spin about the card's normal, then the card tips — the
  // physical order), and the aura/ring/frost ride the same plane so the
  // whole composition reads as one tilted card.
  const nw = img.naturalWidth || 1
  const nh = img.naturalHeight || 1
  const entry = cfg.glow ? glowEntryOf(img, cfg) : null
  const ring = cfg.outline ? outlineRing(img, cfg) : null
  const ringPadX = ring ? (w * (ring.width / nw - 1)) / 2 : 0
  const ringPadY = ring ? (h * (ring.height / nh - 1)) / 2 : 0
  const plane: { x: number; y: number; w: number; h: number } = {
    x: cx - w / 2 - ringPadX,
    y: cy - h / 2 - ringPadY,
    w: w + 2 * ringPadX,
    h: h + 2 * ringPadY,
  }
  // The body's drawn extent — the ring box, or the glow halo's reach when
  // that reaches further (the halo mask pads the silhouette by pad +
  // ~3σ of the 0.45-dim blur); with the palette-glow fallback (no halo
  // mask — SVG art) the artwork casts a soft shadowBlur instead, reaching
  // ~0.7 of the larger dimension past its box.
  const haloW = entry ? (w * entry.totalW) / nw : 0
  const haloH = entry ? (h * entry.totalH) / nh : 0
  let bodyW = w + 2 * ringPadX
  let bodyH = h + 2 * ringPadY
  if (entry) {
    bodyW = Math.max(bodyW, haloW)
    bodyH = Math.max(bodyH, haloH)
  } else if (cfg.glow) {
    const cast = 0.7 * Math.max(w, h)
    bodyW = Math.max(bodyW, w + 2 * cast)
    bodyH = Math.max(bodyH, h + 2 * cast)
  }
  // Spin rotates the whole body about the card center — the extent is the
  // rotated box's axis-aligned bounds.
  const spinCos = Math.abs(Math.cos(cfg.spin ? spinAngle : 0))
  const spinSin = Math.abs(Math.sin(cfg.spin ? spinAngle : 0))
  const bodyHalfW = (bodyW / 2) * spinCos + (bodyH / 2) * spinSin
  const bodyHalfH = (bodyW / 2) * spinSin + (bodyH / 2) * spinCos
  // Content = the frost pane (a canvas-space snapshot rect) ∪ the spun
  // body box — everything the composition can put on the stage.
  const content: { x: number; y: number; w: number; h: number } = {
    x: cx - bodyHalfW,
    y: cy - bodyHalfH,
    w: bodyHalfW * 2,
    h: bodyHalfH * 2,
  }
  if (frost) {
    const fx1 = Math.max(content.x + content.w, frost.x + frost.w)
    const fy1 = Math.max(content.y + content.h, frost.y + frost.h)
    content.x = Math.min(content.x, frost.x)
    content.y = Math.min(content.y, frost.y)
    content.w = fx1 - content.x
    content.h = fy1 - content.y
  }
  const warpRes = makeElementWarp(
    W,
    H,
    cfg.perspectiveEnabled === true ? clamp01(cfg.perspectiveTilt ?? 0.6) : 0,
    cfg.perspectiveDirection ?? 0,
    plane,
    content,
    8,
  )

  // Stage 2 — outline layers, both derived from the artwork's silhouette
  // and painted BEHIND the image, so nothing ever sits beneath its pixels:
  // a halo (the aura, when glowing) blurred from the full outlined shape
  // and radiating outward from the stroke, then the crisp ring. The
  // artwork is drawn last, untouched, at full detail. (nw/nh/entry/ring
  // are computed up by the perspective plane — the ring's reach pads it.)

  const paintFrost = (c: CanvasRenderingContext2D): void => {
    if (frost) {
      c.globalAlpha = 1 - wmAlpha
      c.drawImage(frost.canvas, frost.x, frost.y, frost.w, frost.h)
      c.globalAlpha = 1
    }
  }

  const paintBody = (c: CanvasRenderingContext2D): void => {
    c.save()
    c.translate(cx, cy)
    if (cfg.spin) c.rotate(spinAngle)
    // Aura color: either the visualizer palette at the image's height (so the
    // emblem stays glued to the scene's color story) or the glow's own color
    // when the user picked one. Missing mode = old save → palette tint.
    let aura: string | null = null
    let halo: HTMLCanvasElement | null = null
    let haloW = 0
    let haloH = 0
    if (cfg.glow) {
      aura =
        (cfg.glowColorMode ?? 'palette') === 'custom'
          ? cfg.glowColor || '#ffffff'
          : sampleGradient(
              gradient.stops,
              H > 0 ? cy / H : 0.5,
              frame.styleTime,
              gradient.cycleColors,
              gradient.cycleSpeed,
            )
      if (entry) {
        const tinted = tintedGlow(entry, aura)
        if (tinted) {
          halo = tinted
          haloW = (w * entry.totalW) / nw
          haloH = (h * entry.totalH) / nh
        }
      }
    }
    if (halo) {
      // The halo carries the aura — painted first, spread freely around the
      // outlined shape. Two passes: a normal-blend haze that keeps the color
      // readable even over bright artwork or a light background, then an
      // additive pass that makes the glow actually radiate on dark scenes
      // (plain source-over caps the wash at its own alpha — additive light
      // is what turns a tint into a shine). Strength follows the slider and
      // breathes a little with the drive, so the aura pulses with the music.
      c.shadowColor = 'rgba(0,0,0,0)'
      c.shadowBlur = 0
      const s = Math.min(1, Math.max(0, (cfg.glowStrength ?? 0.7) * (0.8 + 0.25 * drive)))
      if (s > 0.004) {
        c.globalAlpha = s * 0.45
        c.drawImage(halo, -haloW / 2, -haloH / 2, haloW, haloH)
        c.globalAlpha = s
        c.globalCompositeOperation = 'lighter'
        c.drawImage(halo, -haloW / 2, -haloH / 2, haloW, haloH)
        c.globalCompositeOperation = 'source-over'
        c.globalAlpha = 1
      }
    }
    if (aura && !halo) {
      // Fallback for images the halo can't be built for (SVGs without an
      // intrinsic size): the artwork casts its own classic soft shadow.
      c.shadowColor = aura
      c.shadowBlur = Math.max(w, h) * 0.45
    }
    if (ring) {
      // Ring box = artwork box plus the stroke on every side; drawn over the
      // halo, under the sprite. Then the shadow is dropped: with the outline
      // on, the halo IS the aura — the artwork casts no second, competing one.
      const rw = w * (ring.width / nw)
      const rh = h * (ring.height / nh)
      c.drawImage(ring, -rw / 2, -rh / 2, rw, rh)
      if (cfg.glow) {
        c.shadowColor = 'rgba(0,0,0,0)'
        c.shadowBlur = 0
      }
    } else if (halo && cfg.glow) {
      c.shadowColor = 'rgba(0,0,0,0)'
      c.shadowBlur = 0
    }
    // The sprite as-is: globalAlpha carries the pane's transparency when the
    // watermark toggle is on (and stays 1 — a no-op — when it's off). The
    // frost behind it was already blitted in canvas space; the artwork keeps
    // its crisp silhouette over the melted backdrop.
    c.globalAlpha = wmAlpha
    c.drawImage(sprite, -w / 2, -h / 2, w, h)
    c.globalAlpha = 1
    c.restore()
  }

  if (warpRes.kind !== 'warp') {
    if (warpRes.kind === 'off') {
      // The tilt is the identity: the classic flat draw — no work
      // canvases, pixel-identical to the pre-perspective renderer.
      paintFrost(ctx)
      paintBody(ctx)
    }
    // 'hidden' — neither the emblem nor anything its warp produces
    // reaches the canvas: nothing to draw.
    return
  }
  const { ox, oy, w: EW, h: EH, map: perspMap } = warpRes.stage

  // The tilt is on: the composition paints into a padded copy of the
  // canvas space (frost in canvas space, body in its translated/rotated
  // space — source-over compositing is associative, so frost-under-
  // artwork stays pixel-identical), the copy keystones through the
  // emblem's own footprint warp, and the tilted card blits back at the
  // stage origin — the canvas clips whatever honestly runs past the
  // workspace border, and nothing ever changes size.
  const src = getWork('pulse:perspSrc', EW, EH)
  const srcCtx = resetWork(src.getContext('2d')!)
  srcCtx.clearRect(0, 0, EW, EH)
  srcCtx.translate(-ox, -oy)
  paintFrost(srcCtx)
  paintBody(srcCtx)
  srcCtx.setTransform(1, 0, 0, 1, 0, 0)
  const out = getWork('pulse:perspDst', EW, EH)
  const outCtx = resetWork(out.getContext('2d')!)
  outCtx.clearRect(0, 0, EW, EH)
  applyPerspectiveWarp(src, outCtx, EW, EH, perspMap)
  ctx.drawImage(out, ox, oy)
}
