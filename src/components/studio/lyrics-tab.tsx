'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlignLeft, AudioLines, Captions, Copy, Heading1, Loader2, Palette, Plus, Square, Timer, Trash2, Type, Upload, X } from 'lucide-react'
import { toast } from 'sonner'
import type { CustomFontConfig, LyricLine } from '@/lib/visualizer/types'
import { useStudioStore } from '@/store/studio'
import { getEngine, getPreviewControls } from '@/components/studio/engine-registry'
import { DetectCancelled, detectLyricsFromBuffer, estimateWindowCount } from '@/lib/transcribe/detect'
import type { DetectHandle } from '@/lib/transcribe/detect'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ColorPickerButton } from '@/components/studio/color-picker'
import { GradientEditor, defaultLyricsGradient } from '@/components/studio/gradient-editor'
import { parseColor, toHex6 } from '@/components/studio/color-utils'
import { MicroLabel, SectionTitle, sectionShell, SliderRow } from '@/components/studio/controls'
import { cn } from '@/lib/utils'

function formatTimeInput(seconds: number): string {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  const rest = s - m * 60
  return `${m}:${rest.toFixed(2).padStart(5, '0')}`
}

function parseTimeInput(text: string): number | null {
  const t = text.trim()
  if (t.length === 0) return null
  const mmss = t.match(/^(\d{1,2}):(\d{1,2}(?:\.\d{1,3})?)$/)
  if (mmss) return parseInt(mmss[1], 10) * 60 + parseFloat(mmss[2])
  const secs = Number(t)
  return Number.isFinite(secs) && secs >= 0 ? secs : null
}

/** Parses `[mm:ss.xx] text` LRC lines (multiple tags per line supported). */
export function parseLrc(text: string): LyricLine[] {
  const out: LyricLine[] = []
  const tagRe = /\[(\d{1,3}):(\d{2})(?:[.,:](\d{1,3}))?\]/g
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim().length === 0) continue
    tagRe.lastIndex = 0
    let lastEnd = 0
    let match: RegExpExecArray | null
    const times: number[] = []
    while ((match = tagRe.exec(raw)) !== null) {
      const frac = match[3] ?? '0'
      const fracValue = parseInt(frac, 10) / Math.pow(10, frac.length)
      times.push(parseInt(match[1], 10) * 60 + parseInt(match[2], 10) + fracValue)
      lastEnd = tagRe.lastIndex
    }
    if (times.length === 0) continue
    const lineText = raw.slice(lastEnd).trim()
    for (const time of times) out.push({ time, text: lineText })
  }
  return out.sort((a, b) => a.time - b.time)
}

/* ------------------------- imported font files ------------------------- */

const FONT_EXTS = ['ttf', 'otf', 'woff', 'woff2']
const MAX_FONT_BYTES = 8 * 1024 * 1024

/** Reads a font file into a config entry: data URL + display name + id. */
async function fileToCustomFont(file: File): Promise<CustomFontConfig> {
  const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase()
  if (!FONT_EXTS.includes(ext)) {
    throw new Error('Use a .ttf, .otf, .woff or .woff2 file')
  }
  if (file.size > MAX_FONT_BYTES) {
    throw new Error('Font file is larger than 8 MB')
  }
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('Could not read the file'))
    reader.readAsDataURL(file)
  })
  const name =
    file.name
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim()
      .slice(0, 28) || 'Imported font'
  const id = `cf_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  return { id, name, data }
}

/** Outline icon button that opens a font file picker; importing adds the
 * font to the shared library and selects it for the calling layer. */
function ImportFontButton({ onSelect }: { onSelect: (id: string) => void }) {
  const addCustomFont = useStudioStore((s) => s.addCustomFont)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2"
        className="hidden"
        aria-label="Import font file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          setBusy(true)
          fileToCustomFont(file)
            .then((font) => {
              addCustomFont(font)
              onSelect(font.id)
              toast.success(`Font "${font.name}" imported`, {
                description: 'Pick it from any Font menu — lyrics and title.',
              })
            })
            .catch((err: unknown) => {
              toast.error('Could not import that font', {
                description: err instanceof Error ? err.message : 'Unsupported font file.',
              })
            })
            .finally(() => setBusy(false))
        }}
      />
      <Button
        variant="outline"
        size="sm"
        className="h-8 w-9 shrink-0 border-zinc-800 px-0 hover:border-emerald-500/60 hover:text-emerald-400"
        aria-label="Import font file"
        title="Import a .ttf / .otf / .woff font file"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? (
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
        ) : (
          <Upload className="size-3.5" aria-hidden />
        )}
      </Button>
    </>
  )
}

/** The built-in + imported font items shared by both Font menus. */
function FontItems({ fonts }: { fonts: CustomFontConfig[] }) {
  return (
    <>
      <SelectItem value="sans">Sans</SelectItem>
      <SelectItem value="serif">Serif</SelectItem>
      <SelectItem value="mono">Mono</SelectItem>
      {fonts.length > 0 ? (
        <>
          <SelectSeparator />
          <SelectGroup>
            <SelectLabel>Imported fonts</SelectLabel>
            {fonts.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.name}
              </SelectItem>
            ))}
          </SelectGroup>
        </>
      ) : null}
    </>
  )
}

function LyricRow({
  line,
  index,
  selected,
  active,
  autoFocusText,
  onSelect,
  onTime,
  onText,
  onSync,
  onDelete,
}: {
  line: LyricLine
  index: number
  selected: boolean
  active: boolean
  autoFocusText?: boolean
  onSelect: () => void
  onTime: (seconds: number) => void
  onText: (text: string) => void
  onSync: () => void
  onDelete: () => void
}) {
  const [prevTime, setPrevTime] = useState(line.time)
  const [timeText, setTimeText] = useState(() => formatTimeInput(line.time))

  // Re-seed the editable time text when the line time changes externally
  // (e.g. re-parse or sync) — render-time derived-state reset.
  if (prevTime !== line.time) {
    setPrevTime(line.time)
    setTimeText(formatTimeInput(line.time))
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect()
      }}
      className={cn(
        'flex cursor-pointer items-center gap-1.5 rounded-lg border px-1 py-1 transition-colors',
        selected
          ? 'border-emerald-500/60 bg-emerald-500/5'
          : active
            ? 'border-zinc-700 bg-zinc-800/40'
            : 'border-transparent hover:bg-zinc-800/30',
      )}
    >
      <Input
        value={timeText}
        onChange={(e) => {
          setTimeText(e.target.value)
          const parsed = parseTimeInput(e.target.value)
          if (parsed !== null) onTime(parsed)
        }}
        onBlur={() => setTimeText(formatTimeInput(line.time))}
        className="h-8 w-20 shrink-0 px-2 font-mono text-xs tabular-nums"
        aria-label={`Line ${index + 1} start time`}
        placeholder="0:00.00"
        onClick={(e) => e.stopPropagation()}
      />
      <Input
        value={line.text}
        onChange={(e) => onText(e.target.value)}
        className="h-8 flex-1 text-xs"
        aria-label={`Line ${index + 1} text`}
        placeholder="Lyric line"
        autoFocus={autoFocusText}
        onClick={(e) => e.stopPropagation()}
      />
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 text-zinc-500 hover:text-emerald-400"
        aria-label={`Sync line ${index + 1} to playhead (S)`}
        title="Sync at playhead (S)"
        onClick={(e) => {
          e.stopPropagation()
          onSync()
        }}
      >
        <Timer className="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 text-zinc-500 hover:text-red-400"
        aria-label={`Delete line ${index + 1}`}
        onClick={(e) => {
          e.stopPropagation()
          onDelete()
        }}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  )
}

export function LyricsTab() {
  const lyrics = useStudioStore((s) => s.config.lyrics)
  const title = useStudioStore((s) => s.config.title)
  const fonts = useStudioStore((s) => s.config.fonts)
  const visualizerGradient = useStudioStore((s) => s.config.visualizer.gradient)
  const audioMeta = useStudioStore((s) => s.audioMeta)
  const patchLyrics = useStudioStore((s) => s.patchLyrics)
  const patchTitle = useStudioStore((s) => s.patchTitle)
  const removeCustomFont = useStudioStore((s) => s.removeCustomFont)
  const [raw, setRaw] = useState('')
  const [selected, setSelected] = useState<number | null>(null)
  const [activeLine, setActiveLine] = useState(-1)
  const [justAdded, setJustAdded] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  // Auto-detect: 'idle' → 'model' (downloading) → 'listening' (transcribing) → 'idle'.
  const [detectPhase, setDetectPhase] = useState<'idle' | 'model' | 'listening'>('idle')
  const [detectModel, setDetectModel] = useState({ file: '', progress: 0 })
  const [detectListen, setDetectListen] = useState({ window: 0, totalWindows: 1, lines: 0 })
  const detectHandleRef = useRef<DetectHandle | null>(null)

  // Title start-time text: editable mirror of config.title.startTime with the
  // same render-phase re-seed pattern as LyricRow's time field.
  const [titleStartText, setTitleStartText] = useState(() => formatTimeInput(title.startTime))
  const [prevTitleStart, setPrevTitleStart] = useState(title.startTime)
  if (prevTitleStart !== title.startTime) {
    setPrevTitleStart(title.startTime)
    setTitleStartText(formatTimeInput(title.startTime))
  }
  // The source text the current lines were imported from — lets "Distribute
  // evenly" tell "re-import" apart from "the user has been editing the rows".
  const lastImportedRef = useRef('')

  const duration = audioMeta?.duration ?? 60

  const handleParseLrc = () => {
    const lines = parseLrc(raw)
    if (lines.length === 0) return
    patchLyrics({ lines, enabled: true })
    lastImportedRef.current = raw
    setSelected(null)
  }

  /** Re-spaces existing lines' start times evenly — text is left untouched. */
  const redistributeTimes = useCallback(
    (lines: LyricLine[]) => {
      if (lines.length === 0) return
      const n = lines.length
      patchLyrics({
        lines: lines.map((l, i) => ({
          ...l,
          time: duration > 0 ? (i / n) * duration : 0,
        })),
      })
    },
    [duration, patchLyrics],
  )

  const handleDistribute = () => {
    const parts = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    if (parts.length === 0) {
      // Box is empty: just re-space the times of the lines already below.
      redistributeTimes(lyrics.lines)
      return
    }
    if (raw === lastImportedRef.current && lyrics.lines.length > 0) {
      // Same text as the last import — the user has been editing the rows,
      // so only re-space their times instead of wiping those edits.
      redistributeTimes(lyrics.lines)
      return
    }
    const lines = parts.map((text, i) => ({
      time: duration > 0 ? (i / parts.length) * duration : 0,
      text,
    }))
    patchLyrics({ lines, enabled: true })
    lastImportedRef.current = raw
    setSelected(null)
  }

  const setLine = (index: number, partial: Partial<LyricLine>) => {
    patchLyrics({ lines: lyrics.lines.map((l, i) => (i === index ? { ...l, ...partial } : l)) })
  }

  /** Runs the on-device Whisper transcription and writes the result into Lines. */
  const handleDetectLyrics = () => {
    if (detectPhase !== 'idle') return
    const engineBuffer = getEngine()?.audioBuffer
    if (!engineBuffer) {
      toast.error('No song loaded', {
        description: 'Drop an audio file on the canvas (or use the player bar) first.',
      })
      return
    }
    const hadLines = lyrics.lines.length > 0
    setDetectPhase('model')
    setDetectModel({ file: '', progress: 0 })
    setDetectListen({
      window: 0,
      totalWindows: estimateWindowCount(engineBuffer.duration),
      lines: 0,
    })
    const handle = detectLyricsFromBuffer(engineBuffer, (progress) => {
      if (progress.phase === 'model') {
        setDetectModel({ file: progress.file ?? '', progress: progress.modelProgress ?? 0 })
      } else {
        setDetectPhase('listening')
        setDetectListen({
          window: progress.window ?? 0,
          totalWindows: progress.totalWindows ?? 1,
          lines: progress.partialLines?.length ?? 0,
        })
      }
    })
    detectHandleRef.current = handle
    handle.promise
      .then((lines) => {
        if (lines.length === 0) {
          toast.warning('No words detected', {
            description: 'The song may be instrumental — nothing was added.',
          })
          return
        }
        patchLyrics({ lines, enabled: true })
        lastImportedRef.current = ''
        setSelected(null)
        toast.success('Lyrics detected', {
          description: `${lines.length} ${lines.length === 1 ? 'line' : 'lines'} written${
            hadLines ? ' (replaced the previous set)' : ''
          } — play the song to check the sync.`,
        })
      })
      .catch((err: unknown) => {
        if (err instanceof DetectCancelled) {
          toast.info('Lyrics detection stopped')
          return
        }
        toast.error('Lyrics detection failed', {
          description: err instanceof Error ? err.message : 'Something went wrong while listening.',
        })
      })
      .finally(() => {
        detectHandleRef.current = null
        setDetectPhase('idle')
      })
  }

  const stopDetectLyrics = () => {
    detectHandleRef.current?.cancel()
    detectHandleRef.current = null
  }

  /** Appends an empty row after the last line (or at the playhead for the first). */
  const addLine = () => {
    const lines = lyrics.lines
    const last = lines.length > 0 ? lines[lines.length - 1] : null
    const playhead = getPreviewControls()?.getTime() ?? 0
    const time = last ? Math.max(last.time + 3, playhead) : Math.max(playhead, 0)
    patchLyrics({
      lines: [...lines, { time, text: '' }],
      enabled: lines.length === 0 ? true : lyrics.enabled,
    })
    const index = lines.length
    setSelected(index)
    setJustAdded(index)
  }

  const deleteLine = (index: number) => {
    patchLyrics({ lines: lyrics.lines.filter((_, i) => i !== index) })
    setSelected(null)
  }

  // Release the one-shot autofocus flag for the freshly added row.
  useEffect(() => {
    if (justAdded === null) return
    const t = window.setTimeout(() => setJustAdded(null), 600)
    return () => window.clearTimeout(t)
  }, [justAdded])

  /** Sets the target line's time to the current playhead, keeping the list time-ordered. */
  const syncLine = useCallback(
    (index: number) => {
      const lines = useStudioStore.getState().config.lyrics.lines
      if (index < 0 || index >= lines.length) return
      const target = lines[index]
      const t = getPreviewControls()?.getTime() ?? 0
      const next = lines
        .map((l) => (l === target ? { ...l, time: t } : l))
        .sort((a, b) => a.time - b.time)
      patchLyrics({ lines: next })
      setSelected(next.findIndex((l) => l.time === t && l.text === target.text))
    },
    [patchLyrics],
  )

  // "S" syncs the selected row at the playhead (ignored while typing).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 's' && e.key !== 'S') return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target
      if (target instanceof HTMLElement) {
        if (
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable
        )
          return
      }
      setSelected((current) => {
        if (current === null) return current
        syncLine(current)
        return current
      })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [syncLine])

  // Follow-the-playhead: highlight the active line and scroll it into view.
  useEffect(() => {
    if (!lyrics.enabled || lyrics.lines.length === 0) return
    const timer = window.setInterval(() => {
      const t = getPreviewControls()?.getTime() ?? 0
      const lines = useStudioStore.getState().config.lyrics.lines
      let idx = -1
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].time <= t) idx = i
        else break
      }
      setActiveLine((prev) => {
        if (prev !== idx) {
          if (idx >= 0) {
            listRef.current
              ?.querySelector(`[data-line-index="${idx}"]`)
              ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
          }
          return idx
        }
        return prev
      })
    }, 400)
    return () => window.clearInterval(timer)
  }, [lyrics.enabled, lyrics.lines.length])

  const textColor = parseColor(lyrics.color) ?? { r: 255, g: 255, b: 255, a: 1 }

  return (
    <div className="space-y-4">
      {/* Enable */}
      <div className="flex h-7 items-center justify-between">
        <SectionTitle icon={Captions}>Enable lyrics</SectionTitle>
        <Switch
          aria-label="Enable lyrics overlay"
          checked={lyrics.enabled}
          onCheckedChange={(enabled) => patchLyrics({ enabled })}
        />
      </div>

      {/* Source text */}
      <section className={sectionShell('orange', 'space-y-2', lyrics.enabled)}>
        <SectionTitle icon={AlignLeft} accent="orange">
          Source text
        </SectionTitle>
        <Textarea
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder={
            'Type or paste lyrics — one line per row:\nFirst line of the verse\nSecond line\n\nOptional [00:12.50] timestamps are understood too.'
          }
          className="min-h-28 bg-zinc-950/60 font-mono text-xs"
          aria-label="Lyrics source text"
        />
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-9 border-zinc-800 hover:border-emerald-500/60 hover:text-emerald-400"
            onClick={handleParseLrc}
          >
            Parse LRC
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-9 border-zinc-800 hover:border-emerald-500/60 hover:text-emerald-400"
            onClick={handleDistribute}
          >
            Distribute evenly
          </Button>
        </div>
      </section>

      {/* Auto-detect from song */}
      <section className={sectionShell('cyan', 'space-y-2', lyrics.enabled)}>
        <SectionTitle icon={AudioLines} accent="cyan">
          Auto-detect from song
        </SectionTitle>
        <p className="text-[11px] leading-snug text-zinc-600">
          Lets an on-device voice model listen to the loaded song and write the words it hears
          into Lines — each with its own timestamp. Runs entirely in your browser, so the audio
          never leaves your device. First use downloads the model (~80 MB); after that it is
          cached. Heavy backing tracks can blur the words, so give the result a listen.
        </p>
        {!audioMeta ? (
          <p className="rounded-lg border border-dashed border-zinc-800 p-3 text-center text-[11px] text-zinc-600">
            Load a song first — drop any audio file on the canvas or use the player bar.
          </p>
        ) : detectPhase === 'idle' ? (
          <Button
            variant="outline"
            size="sm"
            className="h-9 w-full border-zinc-800 hover:border-cyan-500/60 hover:text-cyan-300"
            onClick={handleDetectLyrics}
          >
            <AudioLines className="size-4" />
            {lyrics.lines.length > 0
              ? `Re-detect lyrics (replaces ${lyrics.lines.length} ${lyrics.lines.length === 1 ? 'line' : 'lines'})`
              : 'Detect lyrics from song'}
          </Button>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span className="min-w-0 flex-1 truncate">
                {detectPhase === 'model'
                  ? `Getting the voice model ready${detectModel.file ? ` — ${detectModel.file}` : ''}…`
                  : `Listening… window ${detectListen.window} of ${detectListen.totalWindows} — ${detectListen.lines} ${detectListen.lines === 1 ? 'line' : 'lines'} so far`}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-6 shrink-0 gap-1 rounded-md border-zinc-800 px-2 text-[11px] hover:border-rose-500/60 hover:text-rose-400"
                onClick={stopDetectLyrics}
              >
                <Square className="size-3" /> Stop
              </Button>
            </div>
            {(() => {
              const pct =
                detectPhase === 'model'
                  ? Math.max(2, Math.min(100, Math.round(detectModel.progress)))
                  : Math.max(
                      4,
                      Math.min(
                        100,
                        Math.round((detectListen.window / Math.max(1, detectListen.totalWindows)) * 100),
                      ),
                    )
              return (
                <div
                  className="h-1.5 overflow-hidden rounded-full bg-zinc-800"
                  role="progressbar"
                  aria-label="Lyrics detection progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                >
                  <div
                    className="h-full rounded-full bg-cyan-500 transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              )
            })()}
          </div>
        )}
      </section>

      {/* Parsed lines */}
      <section className={sectionShell('yellow', 'space-y-2', lyrics.enabled)}>
        <SectionTitle
          icon={Type}
          accent="yellow"
          right={
            <>
              <span className="text-[11px] tabular-nums text-zinc-500">
                {lyrics.lines.length} {lyrics.lines.length === 1 ? 'line' : 'lines'}
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-6 gap-1 rounded-md border-zinc-800 px-2 text-[11px] hover:border-emerald-500/60 hover:text-emerald-400"
                onClick={addLine}
              >
                <Plus className="size-3" /> Add
              </Button>
            </>
          }
        >
          Lines
        </SectionTitle>
        <p className="text-[11px] leading-snug text-zinc-600">
          Each row is one lyric line. Add more with{' '}
          <span className="text-zinc-400">+ Add</span>, or paste several lines above and hit{' '}
          <span className="text-zinc-400">Distribute evenly</span>. Select a row and press{' '}
          <kbd className="rounded border border-zinc-700 bg-zinc-950 px-1 font-mono text-[10px] text-zinc-300">
            S
          </kbd>{' '}
          (or the timer button) to sync it to the playhead.
        </p>
        {lyrics.lines.length === 0 ? (
          <p className="rounded-lg border border-dashed border-zinc-800 p-3 text-center text-[11px] text-zinc-600">
            No lines yet — paste lyrics above and hit Distribute evenly, or add one with + Add.
          </p>
        ) : (
          <div ref={listRef} className="slim-scrollbar max-h-96 space-y-1 overflow-y-auto pr-1">
            {lyrics.lines.map((line, index) => (
              // Stable positional key — a key derived from time/text would
              // remount the row on every keystroke (same trap as the
              // gradient stop rows and their popover).
              <div key={index} data-line-index={index}>
                <LyricRow
                  line={line}
                  index={index}
                  selected={selected === index}
                  active={activeLine === index}
                  autoFocusText={justAdded === index}
                  onSelect={() => setSelected(index)}
                  onTime={(time) => setLine(index, { time })}
                  onText={(text) => setLine(index, { text })}
                  onSync={() => syncLine(index)}
                  onDelete={() => deleteLine(index)}
                />
              </div>
            ))}
          </div>
        )}
        {lyrics.lines.length > 0 ? (
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-zinc-500 hover:text-emerald-400"
              onClick={addLine}
            >
              <Plus className="size-3.5" /> Add line
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-zinc-500 hover:text-zinc-200"
              onClick={() => {
                patchLyrics({ lines: [] })
                setSelected(null)
              }}
            >
              <Trash2 className="size-3.5" /> Clear all
            </Button>
          </div>
        ) : null}
      </section>

      {/* Style */}
      <section className={sectionShell('green', undefined, lyrics.enabled)}>
        <SectionTitle icon={Palette} accent="green">Style</SectionTitle>

        <div className="space-y-1.5">
          <MicroLabel>Font</MicroLabel>
          <div className="flex gap-1.5">
            <Select
              value={lyrics.font}
              onValueChange={(font) => patchLyrics({ font })}
            >
              <SelectTrigger size="sm" className="w-full" aria-label="Lyrics font">
                <SelectValue placeholder="Font" />
              </SelectTrigger>
              <SelectContent>
                <FontItems fonts={fonts} />
              </SelectContent>
            </Select>
            <ImportFontButton onSelect={(id) => patchLyrics({ font: id })} />
          </div>
          {fonts.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {fonts.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex h-6 items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900/60 py-0 pl-2 pr-1 text-[11px] text-zinc-300"
                >
                  <span className="max-w-32 truncate" title={f.name}>
                    {f.name}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove font ${f.name}`}
                    title="Remove font"
                    onClick={() => removeCustomFont(f.id)}
                    className="rounded p-0.5 text-zinc-500 transition-colors hover:text-red-400"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>

        <SliderRow
          label="Size"
          value={lyrics.size}
          min={20}
          max={96}
          step={1}
          onChange={(size) => patchLyrics({ size })}
          format={(v) => `${Math.round(v)}px`}
        />
        <SliderRow
          label="Weight"
          value={lyrics.weight}
          min={300}
          max={800}
          step={100}
          onChange={(weight) => patchLyrics({ weight })}
        />
        <SliderRow
          label="Position Y"
          value={lyrics.positionY}
          min={0}
          max={100}
          step={1}
          onChange={(positionY) => patchLyrics({ positionY })}
          format={(v) => `${Math.round(v)}%`}
        />
        <SliderRow
          label="Fade"
          value={lyrics.fade}
          min={0}
          max={1.5}
          step={0.05}
          onChange={(fade) => patchLyrics({ fade })}
          format={(v) => `${v.toFixed(2)}s`}
        />
        <SliderRow
          label="Auto-hide"
          value={lyrics.holdTime}
          min={1}
          max={12}
          step={0.5}
          onChange={(holdTime) => patchLyrics({ holdTime })}
          format={(v) => `${v.toFixed(1)}s`}
        />
        <p className="-mt-1 text-[11px] leading-snug text-zinc-600">
          Each new line appears underneath and the older line glides up; when the third line
          arrives the oldest is pushed off. A line that is never replaced fades out after this
          many seconds.
        </p>
        <SliderRow
          label="Opacity"
          value={lyrics.opacity ?? 1}
          min={0}
          max={1}
          step={0.05}
          onChange={(opacity) => patchLyrics({ opacity })}
          format={(v) => `${Math.round(v * 100)}%`}
        />
        <p className="-mt-1 text-[11px] leading-snug text-zinc-600">
          Layer transparency: 100% is the full-strength text, sliding down fades the whole
          lyric layer (glow and outline included) into the picture behind it.
        </p>

        {/* Echo: does the replaced line linger above, dimmed? */}
        <div className="flex h-7 items-center justify-between">
          <MicroLabel>Echo</MicroLabel>
          <Switch
            aria-label="Lyrics echo line"
            checked={lyrics.echo}
            onCheckedChange={(echo) => patchLyrics({ echo })}
          />
        </div>
        <p className="-mt-1 text-[11px] leading-snug text-zinc-600">
          {lyrics.echo
            ? 'The previous line lingers above at reduced strength until the line after it arrives — turn off if it reads as faded text.'
            : 'Each line vanishes the moment the next line appears — no dimmed copy above.'}
        </p>

        <div className="flex h-7 items-center justify-between">
          <MicroLabel>Uppercase</MicroLabel>
          <Switch
            aria-label="Uppercase lyrics"
            checked={lyrics.uppercase}
            onCheckedChange={(uppercase) => patchLyrics({ uppercase })}
          />
        </div>

        {/* Fill: flat color or palette sweep */}
        <div className="space-y-1.5">
          <MicroLabel>Fill</MicroLabel>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
            {(['solid', 'gradient', 'empty'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={lyrics.fill === mode}
                onClick={() => patchLyrics({ fill: mode })}
                className={cn(
                  'h-7 rounded-md text-xs capitalize transition-colors',
                  lyrics.fill === mode
                    ? 'bg-emerald-500 font-medium text-zinc-950'
                    : 'text-zinc-300 hover:text-zinc-100',
                )}
              >
                {mode}
              </button>
            ))}
          </div>
          {lyrics.fill === 'gradient' ? (
            <div className="space-y-2">
              {/* Gradient source: ride along with the visualizer palette or use lyrics' own */}
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                {(['visualizer', 'custom'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={lyrics.gradientMode === mode}
                    onClick={() => patchLyrics({ gradientMode: mode })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      lyrics.gradientMode === mode
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {mode === 'visualizer' ? 'Match visualizer' : 'Custom'}
                  </button>
                ))}
              </div>
              {lyrics.gradientMode === 'custom' ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <MicroLabel>Lyrics palette</MicroLabel>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 gap-1 rounded-md px-2 text-[11px] text-zinc-500 hover:text-emerald-400"
                      aria-label="Copy visualizer palette to lyrics"
                      title="Copy the visualizer palette as a starting point"
                      onClick={() => patchLyrics({ gradient: structuredClone(visualizerGradient) })}
                    >
                      <Copy className="size-3" aria-hidden />
                      Copy visualizer palette
                    </Button>
                  </div>
                  <GradientEditor
                    value={lyrics.gradient}
                    onChange={(gradient) => patchLyrics({ gradient })}
                    default={defaultLyricsGradient()}
                  />
                </div>
              ) : (
                <p className="text-[11px] leading-snug text-zinc-600">
                  Sweeps the visualizer palette across the text — edit it in the Style tab, or
                  switch to Custom to give the lyrics their own colors.
                </p>
              )}
            </div>
          ) : lyrics.fill === 'empty' ? (
            <p className="text-[11px] leading-snug text-zinc-600">
              See-through text — the letters show only their Outline and Glow below.
            </p>
          ) : (
            <div className="flex h-8 items-center gap-2">
              <MicroLabel className="flex-1">Color</MicroLabel>
              <ColorPickerButton
                value={lyrics.color}
                onChange={(color) => patchLyrics({ color })}
                ariaLabel="Lyrics color"
              />
              <input
                type="color"
                value={toHex6(textColor)}
                onChange={(e) => patchLyrics({ color: e.target.value })}
                className="h-7 w-10 cursor-pointer rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
                aria-label="Native lyrics color picker"
              />
            </div>
          )}
        </div>

        {/* Outline */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Outline</MicroLabel>
          <Switch
            aria-label="Lyrics outline"
            checked={lyrics.outline}
            onCheckedChange={(outline) => patchLyrics({ outline })}
          />
          <ColorPickerButton
            value={lyrics.outlineColor}
            onChange={(outlineColor) => patchLyrics({ outlineColor })}
            ariaLabel="Outline color"
          />
        </div>
        {lyrics.outline ? (
          <SliderRow
            label="Outline width"
            value={lyrics.outlineWidth}
            min={1}
            max={12}
            step={0.5}
            onChange={(outlineWidth) => patchLyrics({ outlineWidth })}
            format={(v) => `${v.toFixed(1)}px`}
          />
        ) : null}

        {/* Glow */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Glow</MicroLabel>
          <Switch
            aria-label="Lyrics glow"
            checked={lyrics.glow}
            onCheckedChange={(glow) => patchLyrics({ glow })}
          />
          <ColorPickerButton
            value={lyrics.glowColor}
            onChange={(glowColor) => patchLyrics({ glowColor })}
            ariaLabel="Glow color"
          />
        </div>
        {lyrics.glow ? (
          <SliderRow
            label="Glow strength"
            value={lyrics.glowStrength}
            min={0}
            max={1}
            step={0.05}
            onChange={(glowStrength) => patchLyrics({ glowStrength })}
          />
        ) : null}
      </section>

      {/* Title card — timed intro text with its own styling */}
      <section className={sectionShell('purple', undefined, title.enabled)}>
        <div className="flex h-7 items-center justify-between">
          <SectionTitle icon={Heading1} accent="purple">Title card</SectionTitle>
          <Switch
            aria-label="Enable title card"
            checked={title.enabled}
            onCheckedChange={(enabled) => patchTitle({ enabled })}
          />
        </div>
        <p className="text-[11px] leading-snug text-zinc-600">
          A big intro title — fades in at its start time, holds for the set duration (or the
          whole video with Full video duration), then fades out. The optional Subtitle sits
          under it in its own smaller size — Spacing sets the distance between them, and
          Align lines everything up on one edge. Uppercase caps the title and Subtitle
          uppercase caps the subtitle, independently. Pulse swells the size with the music;
          Blur smears it with the music; Stretch X smears it wide on the same drive; 3D
          perspective throws it side-to-side in fake 3D on kicks; Swivel swings it around
          its center axis.
        </p>

        <Textarea
          value={title.text}
          onChange={(e) => patchTitle({ text: e.target.value })}
          placeholder={'Song title'}
          className="min-h-16 bg-zinc-950/60 font-mono text-xs"
          aria-label="Title text"
        />

        {/* Subtitle — the smaller second line under the title (artist, “official
            video”…). \n stacks more subtitle lines; empty hides the block. */}
        <div className="space-y-1.5">
          <MicroLabel>Subtitle</MicroLabel>
          <Textarea
            value={title.subtitle}
            onChange={(e) => patchTitle({ subtitle: e.target.value })}
            placeholder={'Artist name · Album · Year'}
            className="min-h-12 bg-zinc-950/60 font-mono text-xs"
            aria-label="Title subtitle text"
          />
        </div>

        {/* Timing */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Starts at</MicroLabel>
          <Input
            value={titleStartText}
            onChange={(e) => {
              setTitleStartText(e.target.value)
              const parsed = parseTimeInput(e.target.value)
              if (parsed !== null) patchTitle({ startTime: parsed })
            }}
            onBlur={() => setTitleStartText(formatTimeInput(title.startTime))}
            className="h-8 w-20 px-2 font-mono text-xs tabular-nums"
            aria-label="Title start time"
            placeholder="0:00.00"
          />
        </div>
        <SliderRow
          label="Hold for"
          value={title.duration}
          min={1}
          max={30}
          step={0.5}
          onChange={(duration) => patchTitle({ duration })}
          format={(v) => `${v.toFixed(1)}s`}
        />
        {/* Full video duration — the card outlives its hold time and stays up
            until the video ends (the fade-out never comes). */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Full video duration</MicroLabel>
          <Switch
            aria-label="Keep the title card up for the full video"
            checked={title.fullDuration}
            onCheckedChange={(fullDuration) => patchTitle({ fullDuration })}
          />
        </div>
        {title.fullDuration ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            The card stays up for the whole video — it still fades in at its start time, but
            the fade-out never comes. Turn off to use the Hold-for duration again.
          </p>
        ) : null}
        <SliderRow
          label="Fade"
          value={title.fade}
          min={0}
          max={3}
          step={0.05}
          onChange={(fade) => patchTitle({ fade })}
          format={(v) => `${v.toFixed(2)}s`}
        />

        {/* Type */}
        <div className="space-y-1.5">
          <MicroLabel>Font</MicroLabel>
          <div className="flex gap-1.5">
            <Select
              value={title.font}
              onValueChange={(font) => patchTitle({ font })}
            >
              <SelectTrigger size="sm" className="w-full" aria-label="Title font">
                <SelectValue placeholder="Font" />
              </SelectTrigger>
              <SelectContent>
                <FontItems fonts={fonts} />
              </SelectContent>
            </Select>
            <ImportFontButton onSelect={(id) => patchTitle({ font: id })} />
          </div>
        </div>
        <SliderRow
          label="Size"
          value={title.size}
          min={24}
          max={140}
          step={1}
          onChange={(size) => patchTitle({ size })}
          format={(v) => `${Math.round(v)}px`}
        />
        {title.subtitle.trim().length > 0 ? (
          <>
            <SliderRow
              label="Subtitle size"
              value={title.subtitleSize}
              min={10}
              max={80}
              step={1}
              onChange={(subtitleSize) => patchTitle({ subtitleSize })}
              format={(v) => `${Math.round(v)}px`}
            />
            <SliderRow
              label="Spacing"
              value={title.spacing}
              min={0}
              max={200}
              step={1}
              onChange={(spacing) => patchTitle({ spacing })}
              format={(v) => `${Math.round(v)}px`}
            />
          </>
        ) : null}
        <SliderRow
          label="Pulse with music"
          value={title.pulse}
          min={0}
          max={1}
          step={0.05}
          onChange={(pulse) => patchTitle({ pulse })}
          format={(v) => (v <= 0 ? 'Off' : `+${Math.round(v * 100)}%`)}
        />
        {title.pulse > 0 ? (
          <>
            <div className="flex h-5 items-center justify-between">
              <MicroLabel>React to beat</MicroLabel>
              <Switch
                aria-label="React to beat"
                checked={title.beatReactive}
                onCheckedChange={(beatReactive) => patchTitle({ beatReactive })}
              />
            </div>
            <p className="text-[11px] leading-snug text-zinc-600">
              {title.beatReactive
                ? 'Punches on every kick — the same bass+energy drive as the pulse image — and keeps swelling with the loudness between hits.'
                : 'Size breathes with the loudness — quiet passages stay near the set size, loud hits swell it up to the shown percentage.'}
            </p>
          </>
        ) : null}
        <SliderRow
          label="Blur with music"
          value={title.blur}
          min={0}
          max={1}
          step={0.05}
          onChange={(blur) => patchTitle({ blur })}
          format={(v) => (v <= 0 ? 'Off' : `${Math.round(v * 100)}%`)}
        />
        {title.blur > 0 ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            The card smears with the music — with React to beat it punches into a distorted
            blur on every kick and relaxes between hits; without it, it breathes with the
            overall loudness. Pair it with Stretch X to drag the smear sideways.
          </p>
        ) : null}
        <SliderRow
          label="Stretch X"
          value={title.stretchX}
          min={0}
          max={1}
          step={0.05}
          onChange={(stretchX) => patchTitle({ stretchX })}
          format={(v) => (v <= 0 ? 'Off' : `${Math.round(v * 100)}%`)}
        />
        {title.stretchX > 0 ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            The card smears WIDE on every hit — every line stretches around its own center,
            so the spread is identical whichever align is selected, and near the text&apos;s
            left/right edges the smear also pulls vertically. Horizontal only, same drive as
            the pulse and blur (with blur dialed up it reads as the blur being dragged
            sideways); React to beat punches it on kicks and relaxes between, the loudness
            drive breathes instead.
          </p>
        ) : null}
        <SliderRow
          label="3D perspective"
          value={title.perspective}
          min={0}
          max={1}
          step={0.05}
          onChange={(perspective) => patchTitle({ perspective })}
          format={(v) => (v <= 0 ? 'Off' : `${Math.round(v * 100)}%`)}
        />
        {title.perspective > 0 ? (
          <p className="text-[11px] leading-snug text-zinc-600">
            A fake-3D swing — on every detected kick the card stamps tilted with one side
            toward the viewer (bigger) and the other pushed back (smaller), ALTERNATING sides
            kick to kick: left big, then right big, back and forth, resting flat between
            hits. Depth rides the same drive as the pulse and blur, and the glow wraps the
            tilted card seamlessly.
          </p>
        ) : null}
        <SliderRow
          label="Weight"
          value={title.weight}
          min={300}
          max={800}
          step={100}
          onChange={(weight) => patchTitle({ weight })}
        />
        <div className="flex h-7 items-center justify-between">
          <MicroLabel>Uppercase</MicroLabel>
          <Switch
            aria-label="Uppercase title"
            checked={title.uppercase}
            onCheckedChange={(uppercase) => patchTitle({ uppercase })}
          />
        </div>
        {/* The subtitle's caps ride their own switch — mounted only when the
            subtitle exists, like Subtitle size / Spacing. */}
        {title.subtitle.trim().length > 0 ? (
          <div className="flex h-7 items-center justify-between">
            <MicroLabel>Subtitle uppercase</MicroLabel>
            <Switch
              aria-label="Uppercase subtitle"
              checked={title.subtitleUppercase}
              onCheckedChange={(subtitleUppercase) => patchTitle({ subtitleUppercase })}
            />
          </div>
        ) : null}

        {/* Align — which shared edge every line hangs from (Position X pins it) */}
        <div className="space-y-1.5">
          <MicroLabel>Align</MicroLabel>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
            {(['left', 'center', 'right'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={title.align === mode}
                onClick={() => patchTitle({ align: mode })}
                className={cn(
                  'h-7 rounded-md text-xs capitalize transition-colors',
                  title.align === mode
                    ? 'bg-emerald-500 font-medium text-zinc-950'
                    : 'text-zinc-300 hover:text-zinc-100',
                )}
              >
                {mode}
              </button>
            ))}
          </div>
          {title.align !== 'center' ? (
            <p className="text-[11px] leading-snug text-zinc-600">
              Every line&apos;s painted edge hangs exactly on the same {title.align} edge — bearings
              are compensated per line, so sizes and fonts stay flush — and Position X moves
              that edge across the canvas.
            </p>
          ) : null}
        </div>

        {/* Move */}
        <SliderRow
          label="Position X"
          value={title.positionX}
          min={0}
          max={100}
          step={1}
          onChange={(positionX) => patchTitle({ positionX })}
          format={(v) => `${Math.round(v)}%`}
        />
        <SliderRow
          label="Position Y"
          value={title.positionY}
          min={0}
          max={100}
          step={1}
          onChange={(positionY) => patchTitle({ positionY })}
          format={(v) => `${Math.round(v)}%`}
        />

        {/* Swivel — rotational swing around the block's own center axis */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Swivel</MicroLabel>
          <Switch
            aria-label="Swivel title around its center axis"
            checked={title.swivel}
            onCheckedChange={(swivel) => patchTitle({ swivel })}
          />
        </div>
        {title.swivel ? (
          <>
            <SliderRow
              label="Swing"
              value={title.swivelRange}
              min={2}
              max={180}
              step={1}
              onChange={(swivelRange) => patchTitle({ swivelRange })}
              format={(v) => `${Math.round(v)}°`}
            />
            <SliderRow
              label="Swivel speed"
              value={title.swivelSpeed}
              min={0.1}
              max={2}
              step={0.05}
              onChange={(swivelSpeed) => patchTitle({ swivelSpeed })}
              format={(v) => `${v.toFixed(2)}/s`}
            />
          </>
        ) : null}

        {/* Fill: flat color or palette sweep */}
        <div className="space-y-1.5">
          <MicroLabel>Fill</MicroLabel>
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
            {(['solid', 'gradient', 'empty'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={title.fill === mode}
                onClick={() => patchTitle({ fill: mode })}
                className={cn(
                  'h-7 rounded-md text-xs capitalize transition-colors',
                  title.fill === mode
                    ? 'bg-emerald-500 font-medium text-zinc-950'
                    : 'text-zinc-300 hover:text-zinc-100',
                )}
              >
                {mode}
              </button>
            ))}
          </div>
          {title.fill === 'gradient' ? (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
                {(['visualizer', 'custom'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={title.gradientMode === mode}
                    onClick={() => patchTitle({ gradientMode: mode })}
                    className={cn(
                      'h-7 rounded-md text-xs transition-colors',
                      title.gradientMode === mode
                        ? 'bg-emerald-500 font-medium text-zinc-950'
                        : 'text-zinc-300 hover:text-zinc-100',
                    )}
                  >
                    {mode === 'visualizer' ? 'Match visualizer' : 'Custom'}
                  </button>
                ))}
              </div>
              {title.gradientMode === 'custom' ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <MicroLabel>Title palette</MicroLabel>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 gap-1 rounded-md px-2 text-[11px] text-zinc-500 hover:text-emerald-400"
                      aria-label="Copy visualizer palette to title"
                      title="Copy the visualizer palette as a starting point"
                      onClick={() => patchTitle({ gradient: structuredClone(visualizerGradient) })}
                    >
                      <Copy className="size-3" aria-hidden />
                      Copy visualizer palette
                    </Button>
                  </div>
                  <GradientEditor
                    value={title.gradient}
                    onChange={(gradient) => patchTitle({ gradient })}
                    default={defaultLyricsGradient()}
                  />
                </div>
              ) : (
                <p className="text-[11px] leading-snug text-zinc-600">
                  Sweeps the visualizer palette across the title — switch to Custom to give it
                  its own colors.
                </p>
              )}
            </div>
          ) : title.fill === 'empty' ? (
            <p className="text-[11px] leading-snug text-zinc-600">
              See-through text — the letters show only their Outline and Glow below.
            </p>
          ) : (
            <div className="space-y-1.5">
              <div className="flex h-8 items-center gap-2">
                <MicroLabel className="flex-1">Color</MicroLabel>
                <ColorPickerButton
                  value={title.color}
                  onChange={(color) => patchTitle({ color })}
                  ariaLabel="Title color"
                />
                <input
                  type="color"
                  value={toHex6(parseColor(title.color) ?? { r: 255, g: 255, b: 255, a: 1 })}
                  onChange={(e) => patchTitle({ color: e.target.value })}
                  className="h-7 w-10 cursor-pointer rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
                  aria-label="Native title color picker"
                />
              </div>
              {title.subtitle.trim().length > 0 ? (
                <div className="flex h-8 items-center gap-2">
                  <MicroLabel className="flex-1">Subtitle color</MicroLabel>
                  <ColorPickerButton
                    value={title.subtitleColor}
                    onChange={(subtitleColor) => patchTitle({ subtitleColor })}
                    ariaLabel="Title subtitle color"
                  />
                  <input
                    type="color"
                    value={toHex6(
                      parseColor(title.subtitleColor) ?? { r: 255, g: 255, b: 255, a: 1 },
                    )}
                    onChange={(e) => patchTitle({ subtitleColor: e.target.value })}
                    className="h-7 w-10 cursor-pointer rounded-md border border-zinc-800 bg-zinc-950 p-0.5"
                    aria-label="Native subtitle color picker"
                  />
                </div>
              ) : null}
            </div>
          )}
        </div>

        {/* Outline */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Outline</MicroLabel>
          <Switch
            aria-label="Title outline"
            checked={title.outline}
            onCheckedChange={(outline) => patchTitle({ outline })}
          />
          <ColorPickerButton
            value={title.outlineColor}
            onChange={(outlineColor) => patchTitle({ outlineColor })}
            ariaLabel="Title outline color"
          />
        </div>
        {title.outline ? (
          <SliderRow
            label="Outline width"
            value={title.outlineWidth}
            min={1}
            max={12}
            step={0.5}
            onChange={(outlineWidth) => patchTitle({ outlineWidth })}
            format={(v) => `${v.toFixed(1)}px`}
          />
        ) : null}

        {/* Glow */}
        <div className="flex h-8 items-center gap-2">
          <MicroLabel className="flex-1">Glow</MicroLabel>
          <Switch
            aria-label="Title glow"
            checked={title.glow}
            onCheckedChange={(glow) => patchTitle({ glow })}
          />
          <ColorPickerButton
            value={title.glowColor}
            onChange={(glowColor) => patchTitle({ glowColor })}
            ariaLabel="Title glow color"
          />
        </div>
        {title.glow ? (
          <SliderRow
            label="Glow strength"
            value={title.glowStrength}
            min={0}
            max={1}
            step={0.05}
            onChange={(glowStrength) => patchTitle({ glowStrength })}
          />
        ) : null}
      </section>
    </div>
  )
}
