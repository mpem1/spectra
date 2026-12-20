/**
 * Pulse Studio — idle preview frame.
 *
 * A deterministic fake "musical" frame so the preview canvas keeps animating
 * beautifully before any audio is loaded (and keeps the same AudioFrame shape
 * the renderer already consumes).
 */
import type { AudioFrame } from './types'

const WAVE_POINTS = 2048
const RAW_BINS = 1024
const TWO_PI = Math.PI * 2

/**
 * Deterministic pseudo-spectrum for `barCount` bars at `time` seconds:
 * layered sines with a bass-heavy tilt. `styleTime` drives decorative motion
 * (defaults to `time`); the preview passes a wall clock so styling keeps
 * animating while paused. Same inputs always yield the same frame — safe for
 * both preview and export code paths.
 */
export function makeIdleFrame(
  barCount: number,
  time: number,
  styleTime: number = time,
): AudioFrame {
  const count = Math.max(1, Math.floor(barCount))
  const freq = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const waveA = Math.sin(time * 1.7 + i * 0.35)
    const waveB = 0.5 + 0.5 * Math.sin(time * 0.43 + i * 0.09)
    let v = 0.3 + 0.25 * waveA * waveB
    // Bass boost: low bars pump harder.
    v *= 1 + 0.7 * Math.pow(1 - i / count, 2)
    freq[i] = clamp01(v)
  }

  const wave = new Float32Array(WAVE_POINTS)
  for (let i = 0; i < WAVE_POINTS; i++) {
    const x = i / (WAVE_POINTS - 1)
    const v =
      0.45 * Math.sin(time * 2.4 + x * Math.PI * 6) +
      0.3 * Math.sin(time * 1.6 + x * Math.PI * 13 + 1.7) +
      0.15 * Math.sin(time * 3.7 + x * Math.PI * 27 + 4.2)
    wave[i] = clamp(v, -1, 1)
  }

  // The RAW linear spectrum the light styles (prism / signal map) sample:
  // a bass-heavy tilt decaying across the 1024 linear bins, each bin
  // wobbling on its own slow clocks — the same musical feel the bars have,
  // so the prism's streak field reads bass-left → treble-right like it
  // does on a real track.
  const rawFreq = new Float32Array(RAW_BINS)
  for (let k = 0; k < RAW_BINS; k++) {
    const tilt = Math.pow(1 - k / RAW_BINS, 1.7)
    const wA = 0.5 + 0.5 * Math.sin(time * 1.3 + k * 0.017)
    const wB = 0.5 + 0.5 * Math.sin(time * 0.71 + k * 0.041 + 2.1)
    rawFreq[k] = clamp01(tilt * (0.22 + 0.5 * wA * wB))
  }

  return {
    time,
    styleTime,
    freq,
    rawFreq,
    wave,
    // Gently swinging (not constant) so audio-reactive features — pulse
    // image, disc pulse, beat bounce — visibly breathe in the idle demo
    // too, before any track is loaded. Driven by styleTime: the decorative
    // clock free-runs on the wall clock in the preview (alive while paused)
    // and equals `time` in exports, so exports stay deterministic.
    energy: 0.4 + 0.12 * Math.sin(styleTime * 1.6 + 1.0),
    bass: 0.5 + 0.18 * Math.sin(styleTime * 2.1),
    treble: 0.3,
    // No audio loaded → the clean kick channel is silent (the flip detector
    // correctly never fires in the idle demo).
    sub: 0,
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v
}

function clamp01(v: number): number {
  return clamp(v, 0, 1)
}
