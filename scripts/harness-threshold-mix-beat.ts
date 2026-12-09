/**
 * TEMP harness — Threshold's beat-the-MIX channel (the user's ask: "under
 * color>threshold can we have the mix react to the beat with a slider").
 * Bun DOM shim drives the REAL drawThresholdFilter over a deterministic
 * radial-structure frame, asserting:
 *   T1  disabled / transparent — byte-identical skip
 *   T2  regression — with beatMix OFF the output is byte-identical to a
 *       1:1 transcription of the PRE-CHANGE implementation (dialed mix,
 *       cutoff punch only) across 12 configs × 2 bass levels
 *   T3  rest contract — bass 0 with both beat channels on == both off,
 *       byte for byte (the rest look IS the dial)
 *   T4  the mix pump — beatMix on (strength 1, bass 1), cutoff punch off:
 *       output equals the exact orig→stencil lerp at the effective mix
 *       clamp(dialed + 50): dialed 65 → 100 (pure stencil), dialed 30 → 80
 *   T5  clamp — dialed 80 + a full kick lands 100, not 130 (byte-equal to
 *       a mix-100 run)
 *   T6  the strobe — dialed mix 0 + beatMix on: bass 0 is byte-identical
 *       to disabled, bass 1 is the exact 50% lerp (the stencil exists only
 *       while the kick lasts)
 *   T7  independence + stacking — both channels on at partial strengths:
 *       the reference lerp uses the mix-channel punch and the reference
 *       cut uses the cutoff-channel punch, exactly as dialed
 *   T8  alpha-0 pixels pass untouched (all four bytes)
 *   T9  determinism — same (frame, config, bass) → same bytes, twice
 */
import { drawThresholdFilter } from '../src/lib/visualizer/threshold-filter'
import type { ThresholdFilterConfig } from '../src/lib/visualizer/types'

/* ------------------------------- DOM shim -------------------------------- */

function makeCanvas(w: number, h: number) {
  const canvas = {
    width: w,
    height: h,
    buffer: new Uint8ClampedArray(w * h * 4),
    getContext() {
      const self = canvas
      return {
        canvas: self,
        drawImage(src: { width: number; height: number; buffer: Uint8ClampedArray }) {
          if (src.width === self.width && src.height === self.height) self.buffer.set(src.buffer)
          else throw new Error('shim drawImage: size mismatch')
        },
        getImageData(x: number, y: number, w2: number, h2: number) {
          if (x !== 0 || y !== 0 || w2 !== self.width || h2 !== self.height)
            throw new Error('shim getImageData: full-frame only')
          return { data: self.buffer.slice(), width: w2, height: h2 }
        },
        putImageData(img: { data: Uint8ClampedArray }) {
          self.buffer.set(img.data)
        },
        setTransform() {},
      }
    },
  }
  let curW = w
  let curH = h
  Object.defineProperty(canvas, 'width', {
    get: () => curW,
    set: (v: number) => {
      curW = v
      canvas.buffer = new Uint8ClampedArray(curW * curH * 4)
    },
  })
  Object.defineProperty(canvas, 'height', {
    get: () => curH,
    set: (v: number) => {
      curH = v
      canvas.buffer = new Uint8ClampedArray(curW * curH * 4)
    },
  })
  return canvas
}

;(globalThis as unknown as { document: unknown }).document = {
  createElement(tag: string) {
    if (tag !== 'canvas') throw new Error('shim: only canvas')
    return makeCanvas(1, 1)
  },
}

/* --------------------------- the test frame ------------------------------- */

const W = 320
const H = 180
function paintFrame(buffer: Uint8ClampedArray, w: number, h: number): void {
  const cx = w / 2
  const cy = h / 2
  const maxD = Math.hypot(cx, cy)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy)
      buffer[p] = Math.max(0, Math.min(255, 255 - (d / maxD) * 200))
      buffer[p + 1] = Math.max(0, Math.min(255, (x / w) * 220 + 20))
      buffer[p + 2] = Math.max(0, Math.min(255, (y / h) * 200 + 40))
      buffer[p + 3] = 255
    }
  }
  // a transparent band for T8 — alpha 0 pixels pass untouched
  for (let y = 40; y < 60; y++) {
    for (let x = 0; x < w; x++) {
      buffer[(y * w + x) * 4 + 3] = 0
      buffer[(y * w + x) * 4] = 90
      buffer[(y * w + x) * 4 + 1] = 60
      buffer[(y * w + x) * 4 + 2] = 30
    }
  }
}

function C(p: Partial<ThresholdFilterConfig>): ThresholdFilterConfig {
  return {
    enabled: true,
    level: 128,
    softness: 0,
    invert: false,
    mix: 100,
    beatReactive: false,
    beatStrength: 0.5,
    beatMix: false,
    beatMixStrength: 0.5,
    ...p,
  }
}

const luma709 = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b

/** 1:1 transcription of the PRE-CHANGE filter — the T2 regression oracle
 *  (dialed mix only; the cutoff punch is the only beat channel). */
function referenceOld(buf: Uint8ClampedArray, cfg: ThresholdFilterConfig, bass: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buf)
  const mix = Math.min(100, Math.max(0, cfg.mix ?? 100)) / 100
  if (mix <= 0.001) return out
  const invert = !!cfg.invert
  const dialed = Math.min(255, Math.max(0, cfg.level ?? 128))
  const punch = (cfg.beatReactive ? (cfg.beatStrength ?? 0.5) * Math.min(1, Math.max(0, bass)) : 0) * 96
  const cut = dialed + (invert ? punch : -punch)
  const soft = Math.min(64, Math.max(0, cfg.softness ?? 0))
  const lo = cut - soft
  const span = 2 * soft
  for (let p = 0; p < out.length; p += 4) {
    if (!out[p + 3]) continue
    const r = out[p]!
    const g = out[p + 1]!
    const b = out[p + 2]!
    const luma = luma709(r, g, b)
    let o: number
    if (soft < 0.5) o = luma >= cut ? 255 : 0
    else {
      const t = (luma - lo) / span
      o = t <= 0 ? 0 : t >= 1 ? 255 : t * 255
    }
    if (invert) o = 255 - o
    out[p] = r + (o - r) * mix
    out[p + 1] = g + (o - g) * mix
    out[p + 2] = b + (o - b) * mix
  }
  return out
}

/** The full NEW-model oracle: cutoff punch AND mix punch, each on its own
 *  channel — the reference the new implementation must match byte-exactly
 *  wherever both channels matter. */
function referenceNew(buf: Uint8ClampedArray, cfg: ThresholdFilterConfig, bass: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buf)
  const cl = (v: number, lo2: number, hi: number) => Math.min(hi, Math.max(lo2, v))
  const mixPunch =
    (cfg.beatMix ? cl(cfg.beatMixStrength ?? 0.5, 0, 1) * cl(bass, 0, 1) : 0) * 50
  const mix = cl(cl(cfg.mix ?? 100, 0, 100) + mixPunch, 0, 100) / 100
  if (mix <= 0.001) return out
  const invert = !!cfg.invert
  const dialed = cl(cfg.level ?? 128, 0, 255)
  const punch = (cfg.beatReactive ? cl(cfg.beatStrength ?? 0.5, 0, 1) * cl(bass, 0, 1) : 0) * 96
  const cut = dialed + (invert ? punch : -punch)
  const soft = Math.min(64, Math.max(0, cfg.softness ?? 0))
  const lo = cut - soft
  const span = 2 * soft
  for (let p = 0; p < out.length; p += 4) {
    if (!out[p + 3]) continue
    const r = out[p]!
    const g = out[p + 1]!
    const b = out[p + 2]!
    const luma = luma709(r, g, b)
    let o: number
    if (soft < 0.5) o = luma >= cut ? 255 : 0
    else {
      const t = (luma - lo) / span
      o = t <= 0 ? 0 : t >= 1 ? 255 : t * 255
    }
    if (invert) o = 255 - o
    out[p] = r + (o - r) * mix
    out[p + 1] = g + (o - g) * mix
    out[p + 2] = b + (o - b) * mix
  }
  return out
}

/* --------------------------------- run ------------------------------------ */

let fail = 0
const assert = (ok: boolean, name: string, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) fail++
}
const diff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  let n = 0
  let max = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0))
    if (d > 0) n++
    if (d > max) max = d
  }
  return { n, max }
}

const frame = new Uint8ClampedArray(W * H * 4)
paintFrame(frame, W, H)
const frameNoAlpha = new Uint8ClampedArray(frame)
for (let i = 3; i < frameNoAlpha.length; i += 4) frameNoAlpha[i] = 255

function run(cfg: ThresholdFilterConfig, bass: number, src: Uint8ClampedArray = frame, w = W, h = H): Uint8ClampedArray {
  const canvas = makeCanvas(w, h)
  canvas.buffer.set(src)
  const rc = { ctx: canvas.getContext('2d') as unknown as CanvasRenderingContext2D, width: w, height: h } as never
  drawThresholdFilter(rc, cfg, { bass } as never, false)
  return canvas.buffer
}

// T1 — disabled / transparent / mix-0 skip
const t1a = diff(run(C({ enabled: false }), 0), frame)
const t1b = diff(run(C({ mix: 0 }), 0, frameNoAlpha), frameNoAlpha)
const t1cCanvas = makeCanvas(W, H)
t1cCanvas.buffer.set(frame)
drawThresholdFilter(
  { ctx: t1cCanvas.getContext('2d') as unknown as CanvasRenderingContext2D, width: W, height: H } as never,
  C({}),
  { bass: 0.9 } as never,
  true,
)
assert(t1a.n === 0 && t1b.n === 0, 'T1 disabled and dialed-mix-0 are byte-identical skips', `${t1a.n}/${t1b.n}`)
assert(diff(t1cCanvas.buffer, frame).n === 0, 'T1b transparent is a byte-identical skip')

// T2 — regression: beatMix OFF == the pre-change implementation, byte for byte
let t2max = 0
let t2bytes = 0
for (const bass of [0, 0.4, 1]) {
  for (const cfg of [
    C({}),
    C({ mix: 65 }),
    C({ mix: 30, softness: 16 }),
    C({ invert: true, beatReactive: true }),
    C({ beatReactive: true, beatStrength: 1 }),
    C({ mix: 50, beatReactive: true, beatStrength: 0.7, softness: 8 }),
    C({ level: 60, invert: true }),
    C({ mix: 0 }),
    C({ mix: 100, level: 200, softness: 32 }),
    C({ beatMix: false, beatMixStrength: 1 }),
    C({ invert: true, mix: 15 }),
    C({ level: 240, softness: 5, mix: 90 }),
  ]) {
    const got = run(cfg, bass, frameNoAlpha)
    const want = referenceOld(frameNoAlpha, cfg, bass)
    const d = diff(got, want)
    t2max = Math.max(t2max, d.max)
    t2bytes += got.length
  }
}
assert(t2max === 0, 'T2 beatMix OFF matches the pre-change implementation byte-for-byte', `max ${t2max} over ${t2bytes} bytes`)

// T3 — rest contract: bass 0 with both channels on == both off
const restOn = run(C({ beatReactive: true, beatStrength: 1, beatMix: true, beatMixStrength: 1, mix: 65 }), 0)
const restOff = run(C({ mix: 65 }), 0)
assert(diff(restOn, restOff).n === 0, 'T3 bass-0 rest == both beat channels off, byte for byte')

// T4 — the mix pump at full kick
const kick65 = run(C({ mix: 65, beatMix: true, beatMixStrength: 1 }), 1, frameNoAlpha)
const want65 = referenceNew(frameNoAlpha, C({ mix: 65, beatMix: true, beatMixStrength: 1 }), 1)
assert(diff(kick65, want65).n === 0, 'T4a dialed 65 + full kick = effective 100 (exact reference)')
const pureStencil = referenceNew(frameNoAlpha, C({ mix: 100 }), 0)
assert(diff(kick65, pureStencil).n === 0, 'T4b dialed 65 + full kick lands the PURE stencil (mix 100)')
const kick30 = run(C({ mix: 30, beatMix: true, beatMixStrength: 1 }), 1, frameNoAlpha)
const want30 = referenceNew(frameNoAlpha, C({ mix: 30, beatMix: true, beatMixStrength: 1 }), 1)
assert(diff(kick30, want30).n === 0, 'T4c dialed 30 + full kick = the exact 80% lerp')

// T5 — clamp: dialed 80 + 50 punch lands 100, not 130
const kick80 = run(C({ mix: 80, beatMix: true, beatMixStrength: 1 }), 1, frameNoAlpha)
assert(diff(kick80, pureStencil).n === 0, 'T5 dialed 80 + full kick clamps at mix 100')

// T6 — the strobe: dialed 0 + beatMix on
const strobeRest = run(C({ mix: 0, beatMix: true, beatMixStrength: 1 }), 0, frameNoAlpha)
assert(diff(strobeRest, frameNoAlpha).n === 0, 'T6a dialed-0 strobe at bass 0 = byte-identical to disabled')
const strobeKick = run(C({ mix: 0, beatMix: true, beatMixStrength: 1 }), 1, frameNoAlpha)
const wantStrobe = referenceNew(frameNoAlpha, C({ mix: 0, beatMix: true, beatMixStrength: 1 }), 1)
assert(diff(strobeKick, wantStrobe).n === 0, 'T6b dialed-0 strobe on a kick = the exact 50% lerp')
const movedStrobe = diff(strobeKick, frameNoAlpha).n
assert(movedStrobe > W * H * 2, 'T6c the strobe kick actually moves most of the frame', `${movedStrobe} bytes`)

// T7 — both channels stacked at partial strengths
const both = C({ mix: 65, beatReactive: true, beatStrength: 0.8, beatMix: true, beatMixStrength: 0.6, softness: 10, invert: true })
const gotBoth = run(both, 0.75, frameNoAlpha)
assert(diff(gotBoth, referenceNew(frameNoAlpha, both, 0.75)).n === 0, 'T7 cutoff punch + mix pump stack on their own channels (exact reference)')

// T8 — alpha-0 pixels pass untouched (all four bytes) — the pump runs on
// the WITH-band frame, the band must survive it exactly
const kickAlpha = run(C({ mix: 30, beatMix: true, beatMixStrength: 1 }), 1, frame)
const bandStart = 40 * W * 4
const bandLen = 20 * W * 4
let t8 = 0
for (let i = bandStart; i < bandStart + bandLen; i++) if ((kickAlpha[i] ?? 0) !== (frame[i] ?? 0)) t8++
assert(t8 === 0, 'T8 alpha-0 band untouched through the mix pump', `${t8} byte diffs`)

// T9 — determinism
const d1 = run(C({ mix: 40, beatMix: true, beatMixStrength: 0.7 }), 0.6, frameNoAlpha)
const d2 = run(C({ mix: 40, beatMix: true, beatMixStrength: 0.7 }), 0.6, frameNoAlpha)
assert(diff(d1, d2).n === 0, 'T9 deterministic — same (frame, config, bass) → same bytes')

// perf probe — the preview-size frame
const PW = 675
const PH = 380
const bigFrame = new Uint8ClampedArray(PW * PH * 4)
paintFrame(bigFrame, PW, PH)
const t0 = performance.now()
run(C({ mix: 65, beatMix: true, beatMixStrength: 1 }), 1, bigFrame, PW, PH)
const t1 = performance.now()
console.log(`perf — ${(t1 - t0).toFixed(1)}ms at ${PW}x${PH} (first, cold)`)
const t2 = performance.now()
run(C({ mix: 65, beatMix: true, beatMixStrength: 1 }), 1, bigFrame, PW, PH)
console.log(`perf — ${(performance.now() - t2).toFixed(1)}ms warm`)

console.log(fail === 0 ? '\nALL PASS' : `\n${fail} FAILURES`)
process.exit(fail === 0 ? 0 : 1)
