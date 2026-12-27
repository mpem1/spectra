/** TEMP probe track — 16 s: held 45 Hz drone + FOUR-ON-THE-FLOOR kicks every
 * 0.5 s from 1 s on. The 0.5 s beat interval is what exposes the portal
 * closure envelope's hold+release saturation on real music. */
const SR = 48000
const DUR = 16
const n = SR * DUR
const pcm = new Float32Array(n)

{
  let phase = 0
  for (let i = 0; i < n; i++) {
    phase += (2 * Math.PI * 45) / SR
    pcm[i] = 0.5 * Math.sin(phase)
  }
}
// kicks every 0.5 s from 1 s on, with VARIED strengths (so a threshold
// change actually changes which kicks fire — the sensitivity A/B signal)
const AMPS = [1.0, 0.5, 0.3, 0.75, 0.45, 0.9, 0.6, 0.35]
for (let k = 2; k < DUR * 2; k++) {
  const start = k * 0.5 * SR
  const amp = AMPS[(k - 2) % AMPS.length]
  let phase = 0
  for (let i = 0; i < 0.4 * SR && start + i < n; i++) {
    const x = i / SR
    const f = x < 0.05 ? 45 + 105 * Math.exp(-x / 0.02) : 45
    phase += (2 * Math.PI * f) / SR
    pcm[start + i] += amp * 0.9 * Math.exp(-x / 0.09) * Math.sin(phase)
    if (x < 0.004) pcm[start + i] += 0.4 * (Math.random() * 2 - 1) * (1 - x / 0.004)
  }
}
let peak = 0
for (const v of pcm) peak = Math.max(peak, Math.abs(v))
const g = 0.89 / peak
const buf = Buffer.alloc(44 + n * 2)
buf.write('RIFF', 0)
buf.writeUInt32LE(36 + n * 2, 4)
buf.write('WAVE', 8)
buf.write('fmt ', 12)
buf.writeUInt32LE(16, 16)
buf.writeUInt16LE(1, 20)
buf.writeUInt16LE(1, 22)
buf.writeUInt32LE(SR, 24)
buf.writeUInt32LE(SR * 2, 28)
buf.writeUInt16LE(2, 32)
buf.writeUInt16LE(16, 34)
buf.write('data', 36)
buf.writeUInt32LE(n * 2, 40)
for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, pcm[i] * g)) * 32767), 44 + i * 2)
await Bun.write('/tmp/4onfloor.wav', buf)
console.log('wrote /tmp/4onfloor.wav', buf.length, 'bytes')
