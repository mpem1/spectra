'use client'

import { useRef } from 'react'
import { Disc3, ImagePlus, RotateCcw, RotateCw, Trash2 } from 'lucide-react'
import { useStudioStore } from '@/store/studio'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { MicroLabel, SectionTitle, SliderRow, ImageDropzone, sectionShell } from '@/components/studio/controls'
import { formatTiltDirection } from '@/lib/visualizer/look-automation'
import { cn } from '@/lib/utils'

/** Read a File into a data URL (for the canvas + project persistence). */
function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read the image file'))
    reader.readAsDataURL(file)
  })
}

const RPM_PRESETS: { label: string; value: number }[] = [
  { label: '33⅓', value: 33.33 },
  { label: '45', value: 45 },
  { label: 'Stop', value: 0 },
]

/**
 * Album art layer — a square cover with a spinning disc sliding out from
 * behind it (the classic "record out of the sleeve" visualizer look), or the
 * same art across the whole disc face like a CD. Lives at the end of the
 * Style tab and composes with every visualizer style.
 */
export function VinylSection() {
  const disc = useStudioStore((s) => s.config.disc)
  const patchDisc = useStudioStore((s) => s.patchDisc)
  const viz = useStudioStore((s) => s.config.visualizer)
  const patchVisualizer = useStudioStore((s) => s.patchVisualizer)
  const vizLayer = viz.layer ?? 'front'
  const perspMode = disc.perspectiveMode ?? 'own'
  const inputRef = useRef<HTMLInputElement | null>(null)
  const discInputRef = useRef<HTMLInputElement | null>(null)

  // The perspective link switch. Entering 'sync' picks the shared angle —
  // the cover's if it was tilted, else the record's — and writes it to BOTH
  // pairs, so leaving sync later keeps the angle on screen and the pairs
  // stay identical from that moment on.
  const switchPerspMode = (mode: 'own' | 'sync' | 'visualizer'): void => {
    if (mode === 'sync' && perspMode !== 'sync') {
      const coverWasTilted = disc.coverPerspectiveEnabled === true
      const sharedEnabled = coverWasTilted || disc.discPerspectiveEnabled === true
      const sharedDirection = coverWasTilted
        ? (disc.coverPerspectiveDirection ?? 0)
        : (disc.discPerspectiveDirection ?? 0)
      const sharedTilt = coverWasTilted
        ? (disc.coverPerspectiveTilt ?? 0.6)
        : (disc.discPerspectiveTilt ?? 0.6)
      patchDisc({
        perspectiveMode: mode,
        coverPerspectiveEnabled: sharedEnabled,
        coverPerspectiveDirection: sharedDirection,
        coverPerspectiveTilt: sharedTilt,
        discPerspectiveEnabled: sharedEnabled,
        discPerspectiveDirection: sharedDirection,
        discPerspectiveTilt: sharedTilt,
      })
      return
    }
    patchDisc({ perspectiveMode: mode })
  }

  const handleFile = async (
    file: File | undefined,
    target: 'cover' | 'disc',
  ): Promise<void> => {
    if (!file || !file.type.startsWith('image/')) return
    try {
      const imageSrc = await fileToDataUrl(file)
      // Adding art turns the layer on — uploading into a disabled layer
      // used to change nothing on screen, which read as "broken". With
      // enabled: true the addition is live immediately and the section
      // lights up like every other turned-on card.
      patchDisc(
        target === 'cover'
          ? { imageSrc, enabled: true }
          : { discImageSrc: imageSrc, enabled: true },
      )
    } catch {
      // Reading failed — keep the previous art.
    }
  }

  return (
    <section className={sectionShell('lime', undefined, disc.enabled)}>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        className="hidden"
        aria-label="Album art file"
        onChange={(e) => {
          void handleFile(e.target.files?.[0], 'cover')
          e.target.value = ''
        }}
      />
      <input
        ref={discInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        className="hidden"
        aria-label="Disc face art file"
        onChange={(e) => {
          void handleFile(e.target.files?.[0], 'disc')
          e.target.value = ''
        }}
      />

      <div className="flex h-7 items-center justify-between">
        <SectionTitle icon={Disc3} accent="lime">Vinyl &amp; cover</SectionTitle>
        <Switch
          aria-label="Enable album art layer"
          checked={disc.enabled}
          onCheckedChange={(enabled) => patchDisc({ enabled })}
        />
      </div>
      <p className="text-[11px] leading-snug text-zinc-600">
        A square cover with a record sliding out of it, spinning at your set
        speed. The face is a vinyl with the art on its center label, a CD
        with the art across it, or a cassette tape with turning hubs — in a
        clean vector or a shaded realistic style. The cover and the disc
        share your art by default, or give the record its own picture below.
      </p>

      {disc.enabled ? (
        <>
          {/* Visualizer layer order — in front of or behind the vinyl & cover */}
          <div className="space-y-1.5">
            <MicroLabel>Visualizer layer</MicroLabel>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'back', label: 'Behind vinyl' },
                  { id: 'front', label: 'In front' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={vizLayer === m.id}
                  onClick={() => patchVisualizer({ layer: m.id })}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    vizLayer === m.id
                      ? 'bg-emerald-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] leading-snug text-zinc-600">
              Put the bars behind the record so the vinyl &amp; cover overlap
              them, or keep them in front (classic look).
            </p>
          </div>

          {/* Album art upload — the square cover; the disc reuses it unless a
              separate disc face image is set below */}
          {disc.imageSrc ? (
            <div className="space-y-2">
              <MicroLabel>Cover art</MicroLabel>
              <img
                src={disc.imageSrc}
                alt="Album art preview"
                className="h-24 w-full rounded-lg border border-zinc-800 object-cover"
              />
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 flex-1 border-zinc-800 text-xs text-zinc-300 hover:border-zinc-600"
                  onClick={() => inputRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" aria-hidden />
                  Replace art
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 text-zinc-500 hover:text-red-400"
                  aria-label="Remove album art"
                  onClick={() => patchDisc({ imageSrc: '' })}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
          ) : (
            <ImageDropzone
              accent="lime"
              label="Upload album art"
              hint="PNG / JPG — used by the cover and the disc"
              onClick={() => inputRef.current?.click()}
            />
          )}

          {/* Separate disc face art — vinyl label / CD face / cassette label */}
          <div className="space-y-2">
            <MicroLabel>Disc face art</MicroLabel>
            {disc.discImageSrc ? (
              <>
                <img
                  src={disc.discImageSrc}
                  alt="Disc face art preview"
                  className="h-24 w-full rounded-lg border border-zinc-800 object-cover"
                />
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 flex-1 border-zinc-800 text-xs text-zinc-300 hover:border-zinc-600"
                    onClick={() => discInputRef.current?.click()}
                  >
                    <ImagePlus className="size-3.5" aria-hidden />
                    Replace disc art
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-8 text-zinc-500 hover:text-red-400"
                    aria-label="Remove separate disc art"
                    onClick={() => patchDisc({ discImageSrc: '' })}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
                <p className="text-[11px] leading-snug text-zinc-600">
                  The record carries this picture while the cover keeps its own.
                  Remove it to share the cover art again.
                </p>
              </>
            ) : (
              <ImageDropzone
                accent="lime"
                label="Use a different image on the disc"
                hint="Optional — the disc reuses the cover art"
                className="h-16"
                onClick={() => discInputRef.current?.click()}
              />
            )}
          </div>

          {/* Square cover (the sleeve) */}
          <div className="flex h-8 items-center gap-2">
            <MicroLabel className="flex-1">Square cover</MicroLabel>
            <Switch
              aria-label="Show square cover"
              checked={disc.showCover}
              onCheckedChange={(showCover) => patchDisc({ showCover })}
            />
          </div>
          {disc.showCover ? (
            <>
              <SliderRow
                label="Cover size"
                value={disc.coverSize}
                min={10}
                max={200}
                step={1}
                onChange={(coverSize) => patchDisc({ coverSize })}
                format={(v) => `${Math.round(v)}%`}
              />
              <SliderRow
                label="Cover X"
                value={disc.coverX}
                min={-50}
                max={150}
                step={1}
                onChange={(coverX) => patchDisc({ coverX })}
                format={(v) => `${Math.round(v)}%`}
              />
              <SliderRow
                label="Cover Y"
                value={disc.coverY}
                min={-50}
                max={150}
                step={1}
                onChange={(coverY) => patchDisc({ coverY })}
                format={(v) => `${Math.round(v)}%`}
              />
              {disc.imageSrc ? (
                <div className="space-y-1">
                  <SliderRow
                    label="Art zoom"
                    value={disc.coverArtZoom ?? 1}
                    min={1}
                    max={3}
                    step={0.05}
                    onChange={(coverArtZoom) => patchDisc({ coverArtZoom })}
                    format={(v) => `${v.toFixed(2)}×`}
                  />
                  <SliderRow
                    label="Art X"
                    value={disc.coverArtX ?? 50}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(coverArtX) => patchDisc({ coverArtX })}
                    format={(v) => `${Math.round(v)}%`}
                  />
                  <SliderRow
                    label="Art Y"
                    value={disc.coverArtY ?? 50}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(coverArtY) => patchDisc({ coverArtY })}
                    format={(v) => `${Math.round(v)}%`}
                  />
                  <p className="text-[11px] leading-snug text-zinc-600">
                    Art zoom / X / Y adjust the picture inside the square — the
                    frame itself stays put.
                  </p>
                </div>
              ) : null}
            </>
          ) : null}

          {/* Spinning disc */}
          <div className="flex h-8 items-center gap-2">
            <MicroLabel className="flex-1">Spinning disc</MicroLabel>
            <Switch
              aria-label="Show spinning disc"
              checked={disc.showDisc}
              onCheckedChange={(showDisc) => patchDisc({ showDisc })}
            />
          </div>
          {disc.showDisc ? (
            <>
              <div className="space-y-1.5">
                <MicroLabel>Disc face</MicroLabel>
                <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  {(
                    [
                      { id: 'label', label: 'Vinyl label' },
                      { id: 'full', label: 'Full CD' },
                      { id: 'cassette', label: 'Cassette' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      aria-pressed={disc.mode === m.id}
                      onClick={() => patchDisc({ mode: m.id })}
                      className={cn(
                        'h-7 rounded-md text-xs transition-colors',
                        disc.mode === m.id
                          ? 'bg-emerald-500 font-medium text-zinc-950'
                          : 'text-zinc-300 hover:text-zinc-100',
                      )}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] leading-snug text-zinc-600">
                  {disc.mode === 'label'
                    ? 'Vinyl: art on the center label, grooved black record around it.'
                    : disc.mode === 'full'
                      ? 'CD: art across the whole face with a punched center hole.'
                      : 'Cassette: a tape with turning hubs — its width follows Disc size.'}
                  {' '}Sizes over 100% bleed past the frame edges.
                </p>
              </div>
              {/* Disc layer order — peeking out behind the sleeve or riding on top of it */}
              {disc.showCover ? (
                <div className="space-y-1.5">
                  <MicroLabel>Disc layer</MicroLabel>
                  <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                    {(
                      [
                        { id: false, label: 'Behind cover' },
                        { id: true, label: 'In front' },
                      ] as const
                    ).map((o) => (
                      <button
                        key={String(o.id)}
                        type="button"
                        aria-pressed={disc.discInFront === o.id}
                        onClick={() => patchDisc({ discInFront: o.id })}
                        className={cn(
                          'h-7 rounded-md text-xs transition-colors',
                          disc.discInFront === o.id
                            ? 'bg-emerald-500 font-medium text-zinc-950'
                            : 'text-zinc-300 hover:text-zinc-100',
                        )}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] leading-snug text-zinc-600">
                    Keep the record peeking out from behind the cover, or slide it
                    in front so it overlaps the sleeve.
                  </p>
                </div>
              ) : null}
              {disc.mode === 'cassette' ? (
                <CassetteControls />
              ) : null}
              <SliderRow
                label="Disc size"
                value={disc.discSize}
                min={10}
                max={200}
                step={1}
                onChange={(discSize) => patchDisc({ discSize })}
                format={(v) => `${Math.round(v)}%`}
              />
              <SliderRow
                label="Disc X"
                value={disc.discX}
                min={-50}
                max={150}
                step={1}
                onChange={(discX) => patchDisc({ discX })}
                format={(v) => `${Math.round(v)}%`}
              />
              <SliderRow
                label="Disc Y"
                value={disc.discY}
                min={-50}
                max={150}
                step={1}
                onChange={(discY) => patchDisc({ discY })}
                format={(v) => `${Math.round(v)}%`}
              />
              {(disc.imageSrc || disc.discImageSrc) &&
              (disc.mode !== 'cassette' || disc.cassetteLabel === 'art') ? (
                <div className="space-y-1">
                  <SliderRow
                    label="Art zoom"
                    value={disc.discArtZoom ?? 1}
                    min={1}
                    max={3}
                    step={0.05}
                    onChange={(discArtZoom) => patchDisc({ discArtZoom })}
                    format={(v) => `${v.toFixed(2)}×`}
                  />
                  <SliderRow
                    label="Art X"
                    value={disc.discArtX ?? 50}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(discArtX) => patchDisc({ discArtX })}
                    format={(v) => `${Math.round(v)}%`}
                  />
                  <SliderRow
                    label="Art Y"
                    value={disc.discArtY ?? 50}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(discArtY) => patchDisc({ discArtY })}
                    format={(v) => `${Math.round(v)}%`}
                  />
                  <p className="text-[11px] leading-snug text-zinc-600">
                    Zooms and slides the art on the{' '}
                    {disc.mode === 'cassette'
                      ? 'cassette label'
                      : disc.mode === 'label'
                        ? 'center label'
                        : 'CD face'}
                    {' '}— it keeps spinning with the {disc.mode === 'cassette' ? 'tape' : 'record'}.
                  </p>
                </div>
              ) : null}
              <SliderRow
                label="Spin speed"
                value={disc.rpm}
                min={0}
                max={120}
                step={0.5}
                onChange={(rpm) => patchDisc({ rpm })}
                format={(v) => `${v.toFixed(1)} RPM`}
              />
              <div className="grid grid-cols-3 gap-1">
                {RPM_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    aria-label={`Set spin speed to ${p.value === 0 ? 'stop' : `${p.label} RPM`}`}
                    aria-pressed={Math.abs(disc.rpm - p.value) < 0.01}
                    onClick={() => patchDisc({ rpm: p.value })}
                    className={cn(
                      'h-7 rounded-md border text-xs transition-colors',
                      Math.abs(disc.rpm - p.value) < 0.01
                        ? 'border-emerald-400 bg-emerald-500 font-medium text-zinc-950'
                        : 'border-zinc-800 bg-zinc-950/60 text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5">
                <MicroLabel>Direction</MicroLabel>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                  <button
                    type="button"
                    aria-pressed={disc.direction === 1}
                    onClick={() => patchDisc({ direction: 1 })}
                    className={cn(
                      'flex h-7 items-center justify-center gap-1.5 rounded-md text-xs transition-colors',
                      disc.direction === 1
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    <RotateCw className="size-3.5" aria-hidden />
                    Clockwise
                  </button>
                  <button
                    type="button"
                    aria-pressed={disc.direction === -1}
                    onClick={() => patchDisc({ direction: -1 })}
                    className={cn(
                      'flex h-7 items-center justify-center gap-1.5 rounded-md text-xs transition-colors',
                      disc.direction === -1
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    <RotateCcw className="size-3.5" aria-hidden />
                    Counter
                  </button>
                </div>
              </div>
              <SliderRow
                label="Pulse with music"
                value={disc.pulse}
                min={0}
                max={1}
                step={0.05}
                onChange={(pulse) => patchDisc({ pulse })}
                format={(v) => (v <= 0 ? 'Off' : `+${Math.round(v * 100)}%`)}
              />
              {disc.mode === 'label' ? (
                <div className="flex h-7 items-center justify-between">
                  <MicroLabel>Grooves</MicroLabel>
                  <Switch
                    aria-label="Vinyl groove rings"
                    checked={disc.grooves}
                    onCheckedChange={(grooves) => patchDisc({ grooves })}
                  />
                </div>
              ) : null}
              <SliderRow
                label="Sheen"
                value={disc.sheen}
                min={0}
                max={1}
                step={0.05}
                onChange={(sheen) => patchDisc({ sheen })}
                format={(v) => `${Math.round(v * 100)}%`}
              />
            </>
          ) : null}

          {/* Perspective — the layer's own depth tilt: the cover and the
              record each on their own angle, sharing one, or riding the
              main visualizer's stage tilt */}
          <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-2">
            <MicroLabel>Perspective</MicroLabel>
            <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
              {(
                [
                  { id: 'own', label: 'Separate' },
                  { id: 'sync', label: 'Synced' },
                  { id: 'visualizer', label: 'W/ visualizer' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={perspMode === m.id}
                  aria-label={`Perspective link: ${m.label}`}
                  onClick={() => switchPerspMode(m.id)}
                  className={cn(
                    'h-7 rounded-md text-xs transition-colors',
                    perspMode === m.id
                      ? 'bg-violet-500 font-medium text-zinc-950'
                      : 'text-zinc-300 hover:text-zinc-100',
                  )}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] leading-snug text-zinc-600">
              {perspMode === 'own'
                ? 'The cover and the record each tilt on their own angle.'
                : perspMode === 'sync'
                  ? 'One angle for both — the cover and the record tilt together.'
                  : 'They ride the main visualizer tilt — drag here or in Style ▸ Perspective, both stay linked.'}
            </p>
            {perspMode === 'own' ? (
              <>
                <div className="flex h-6 items-center justify-between">
                  <MicroLabel>Tilt cover into depth</MicroLabel>
                  <Switch
                    aria-label="Tilt cover into depth"
                    checked={disc.coverPerspectiveEnabled === true}
                    onCheckedChange={(coverPerspectiveEnabled) => patchDisc({ coverPerspectiveEnabled })}
                  />
                </div>
                {disc.coverPerspectiveEnabled ? (
                  <>
                    <SliderRow
                      label="Cover direction"
                      value={disc.coverPerspectiveDirection ?? 0}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(coverPerspectiveDirection) => patchDisc({ coverPerspectiveDirection })}
                      format={formatTiltDirection}
                    />
                    <SliderRow
                      label="Cover depth"
                      value={disc.coverPerspectiveTilt ?? 0.6}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(coverPerspectiveTilt) => patchDisc({ coverPerspectiveTilt })}
                      format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
                    />
                  </>
                ) : null}
                <div className="flex h-6 items-center justify-between">
                  <MicroLabel>Tilt record into depth</MicroLabel>
                  <Switch
                    aria-label="Tilt disc into depth"
                    checked={disc.discPerspectiveEnabled === true}
                    onCheckedChange={(discPerspectiveEnabled) => patchDisc({ discPerspectiveEnabled })}
                  />
                </div>
                {disc.discPerspectiveEnabled ? (
                  <>
                    <SliderRow
                      label="Disc direction"
                      value={disc.discPerspectiveDirection ?? 0}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(discPerspectiveDirection) => patchDisc({ discPerspectiveDirection })}
                      format={formatTiltDirection}
                    />
                    <SliderRow
                      label="Disc depth"
                      value={disc.discPerspectiveTilt ?? 0.6}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(discPerspectiveTilt) => patchDisc({ discPerspectiveTilt })}
                      format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {perspMode === 'sync' ? (
              <>
                <div className="flex h-6 items-center justify-between">
                  <MicroLabel>Tilt into depth</MicroLabel>
                  <Switch
                    aria-label="Tilt vinyl and cover into depth"
                    checked={disc.coverPerspectiveEnabled === true}
                    onCheckedChange={(tilt) => patchDisc({ coverPerspectiveEnabled: tilt, discPerspectiveEnabled: tilt })}
                  />
                </div>
                {disc.coverPerspectiveEnabled ? (
                  <>
                    <SliderRow
                      label="Direction"
                      value={disc.coverPerspectiveDirection ?? 0}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) => patchDisc({ coverPerspectiveDirection: v, discPerspectiveDirection: v })}
                      format={formatTiltDirection}
                    />
                    <SliderRow
                      label="Depth"
                      value={disc.coverPerspectiveTilt ?? 0.6}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(v) => patchDisc({ coverPerspectiveTilt: v, discPerspectiveTilt: v })}
                      format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {perspMode === 'visualizer' ? (
              <>
                <div className="flex h-6 items-center justify-between">
                  <MicroLabel>Match visualizer tilt</MicroLabel>
                  <Switch
                    aria-label="Match visualizer tilt"
                    checked={viz.perspectiveEnabled === true}
                    onCheckedChange={(perspectiveEnabled) => patchVisualizer({ perspectiveEnabled })}
                  />
                </div>
                {viz.perspectiveEnabled ? (
                  <>
                    <SliderRow
                      label="Direction"
                      value={viz.perspectiveDirection ?? 0}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(perspectiveDirection) => patchVisualizer({ perspectiveDirection })}
                      format={formatTiltDirection}
                    />
                    <SliderRow
                      label="Depth"
                      value={viz.perspectiveTilt ?? 0.6}
                      min={0}
                      max={1}
                      step={0.01}
                      onChange={(perspectiveTilt) => patchVisualizer({ perspectiveTilt })}
                      format={(v) => (v <= 0.005 ? 'Flat' : `${Math.round(v * 100)}%`)}
                    />
                  </>
                ) : (
                  <p className="text-[11px] leading-snug text-zinc-600">
                    The visualizer tilt is off — flip it on here (or in Style ▸
                    Perspective) and the whole scene tips as one.
                  </p>
                )}
              </>
            ) : null}
          </div>

          {/* Drop shadows behind every face — cover, record/CD, cassette */}
          <div className="space-y-1.5 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-2">
            <MicroLabel>Shadows</MicroLabel>
            <SliderRow
              label="Shadow depth"
              value={disc.shadowDepth ?? 55}
              min={0}
              max={100}
              step={1}
              onChange={(shadowDepth) => patchDisc({ shadowDepth })}
              format={(v) => (v <= 0 ? 'Off' : `${Math.round(v)}%`)}
            />
            <SliderRow
              label="Shadow angle"
              value={disc.shadowAngle ?? 90}
              min={0}
              max={360}
              step={5}
              onChange={(shadowAngle) => patchDisc({ shadowAngle })}
              format={(v) => `${Math.round(v)}°`}
            />
            <div className="flex h-6 items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-2">
              <MicroLabel>Color</MicroLabel>
              <ColorPickerButton
                ariaLabel="Shadow color"
                value={disc.shadowColor ?? '#000000'}
                onChange={(shadowColor) => patchDisc({ shadowColor })}
              />
            </div>
            <p className="text-[11px] leading-snug text-zinc-600">
              Depth fades the drop shadow behind the cover, record/CD and
              cassette; angle swings its direction (90° = straight down). On
              very dark backgrounds a black shadow disappears — pick a lighter
              or colored one there.
            </p>
          </div>
        </>
      ) : null}
    </section>
  )
}

/** Mixtape label stripes as shipped — the pink / blue / yellow of the classic look. */
const CASSETTE_STRIPES = ['#e5325c', '#2bb3e6', '#f2c722']

/**
 * Cassette face controls: drawing style (flat vector or shaded realistic
 * render), shell plastic color, the label style (bare plastic, album art,
 * or the built-in mixtape label) and — for the mixtape — the text on the
 * rules plus the card, text and stripe colors.
 */
function CassetteControls() {
  const disc = useStudioStore((s) => s.config.disc)
  const patchDisc = useStudioStore((s) => s.patchDisc)
  const stripes = disc.stripes?.length >= 3 ? disc.stripes.slice(0, 3) : [...CASSETTE_STRIPES]
  const label = disc.cassetteLabel ?? 'default'
  const style = disc.cassetteStyle ?? 'vector'

  return (
    <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-2">
      <div className="space-y-1.5">
        <MicroLabel>Style</MicroLabel>
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
          {(
            [
              { id: 'vector', label: 'Vector' },
              { id: 'realistic', label: 'Realistic' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={style === m.id}
              onClick={() => patchDisc({ cassetteStyle: m.id })}
              className={cn(
                'h-7 rounded-md text-xs transition-colors',
                style === m.id
                  ? 'bg-emerald-500 font-medium text-zinc-950'
                  : 'text-zinc-300 hover:text-zinc-100',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] leading-snug text-zinc-600">
          {style === 'realistic'
            ? 'Shaded render — molded plastic with bevels, metal screws and hubs, glass reflection.'
            : 'Clean flat illustration — crisp shapes and simple gradients.'}
        </p>
      </div>

      <div className="flex h-6 items-center justify-between">
        <MicroLabel>Shell plastic</MicroLabel>
        <ColorPickerButton
          ariaLabel="Cassette shell color"
          value={disc.shellColor}
          onChange={(shellColor) => patchDisc({ shellColor })}
        />
      </div>

      <div className="space-y-1.5">
        <MicroLabel>Label</MicroLabel>
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
          {(
            [
              { id: 'none', label: 'Blank' },
              { id: 'art', label: 'Album art' },
              { id: 'default', label: 'Mixtape' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={label === m.id}
              onClick={() => patchDisc({ cassetteLabel: m.id })}
              className={cn(
                'h-7 rounded-md text-xs transition-colors',
                label === m.id
                  ? 'bg-emerald-500 font-medium text-zinc-950'
                  : 'text-zinc-300 hover:text-zinc-100',
              )}
            >
              {m.label}
            </button>
          ))}
        </div>
        {label === 'none' ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            Bare plastic — just the shell and the tape window.
          </p>
        ) : null}
        {label === 'art' ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            {disc.discImageSrc || disc.imageSrc
              ? 'Uses the disc face art — its own upload or the cover art. Art zoom / X / Y below frame it.'
              : 'Upload art above (or a separate disc face image) and it becomes the cassette label.'}
          </p>
        ) : null}
      </div>

      {label === 'default' ? (
        <>
          <Textarea
            aria-label="Mixtape label text"
            rows={2}
            placeholder="NEON DRIFT — Side A"
            className="min-h-0 resize-none border-zinc-800 bg-zinc-950/60 text-xs"
            value={disc.labelText ?? ''}
            onChange={(e) => patchDisc({ labelText: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-2">
            <div className="flex h-6 items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-2">
              <MicroLabel>Card</MicroLabel>
              <ColorPickerButton
                ariaLabel="Label card color"
                value={disc.labelColor}
                onChange={(labelColor) => patchDisc({ labelColor })}
              />
            </div>
            <div className="flex h-6 items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-2">
              <MicroLabel>Text</MicroLabel>
              <ColorPickerButton
                ariaLabel="Label text color"
                value={disc.labelTextColor}
                onChange={(labelTextColor) => patchDisc({ labelTextColor })}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {stripes.map((color, i) => (
              <div
                key={i}
                className="flex h-6 items-center justify-between rounded-md border border-zinc-800 bg-zinc-950/60 px-2"
              >
                <MicroLabel>Stripe {i + 1}</MicroLabel>
                <ColorPickerButton
                  ariaLabel={`Stripe ${i + 1} color`}
                  value={color}
                  onChange={(c) => {
                    const next = [...stripes]
                    next[i] = c
                    patchDisc({ stripes: next })
                  }}
                />
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}
