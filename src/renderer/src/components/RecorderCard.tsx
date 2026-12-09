import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { clamp, noteName, parseBytes } from '../lib/midi'
import type { MidiFileInfo, RecordedEvent, RecordedNoteEdit } from '../lib/smf'
import { ChevronDown, ChevronUp, PauseIcon, PlayIcon, TrashIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface RecorderCardProps {
  collapsed: boolean
  recording: boolean
  playing: boolean
  count: number
  /** 录制时长（毫秒） */
  duration: number
  /** 最近录制的消息（新的在前） */
  events: RecordedEvent[]
  /** 第一条消息的时间戳，用于计算相对时间 */
  startTime: number | null
  /** 最近导入的 .mid 文件信息 */
  importMeta: { name: string; info: MidiFileInfo } | null
  /** 回放指针位置（毫秒，相对录制起点） */
  playhead: number
  /** A/B 循环 */
  loopEnabled: boolean
  loopStart: number
  loopEnd: number
  onSeek: (offset: number) => void
  onToggleRecord: () => void
  onPlay: () => void
  onStop: () => void
  onExport: () => void
  onClear: () => void
  onToggleLoop: () => void
  onSetLoopStart: () => void
  onSetLoopEnd: () => void
  onImport: (file: File) => void
  /** 按 1/grid 音符网格量化 */
  onQuantize: (grid: number) => void
  /** 力度编辑：设置选中（未选中则全部）音符的力度 */
  onVelocityChange: (velocity: number, notes: Array<{ onId: number; offId: number }>) => void
  /** Swing：按当前网格延后反拍音符 */
  onSwing: (grid: number, percent: number) => void
  /** 按力度量化：把力度吸附到离散档位 */
  onVelocityQuantize: (levels: number, notes: Array<{ onId: number; offId: number }>) => void
  /** 卷帘编辑：移动 / 改音高 / 改时值 */
  onNoteChange: (edit: RecordedNoteEdit) => void
  /** 卷帘编辑：删除音符（支持多选批量删除） */
  onNoteDelete: (notes: Array<{ onId: number; offId: number }>) => void
  /** 复制选中的音符到内部剪贴板 */
  onCopyNotes: (notes: Array<{ onId: number; offId: number }>) => void
  /** 在回放指针处粘贴剪贴板音符 */
  onPasteNotes: () => void
  /** 可撤销 / 可重做的步数 */
  undoCount: number
  redoCount: number
  onUndo: () => void
  onRedo: () => void
  onToggleCollapse: () => void
}

interface RollNote {
  key: string
  channel: number
  note: number
  start: number
  end: number
  velocity: number
  /** 对应录制事件 id，用于卷帘编辑 */
  onId?: number
  offId?: number
}

interface RollEvent {
  key: string
  rel: number
  /** 数据值占比，用于事件细条高度 */
  ratio: number
  tone: string
  label: string
  summary: string
}

/** 卷帘框选矩形（相对 lanes 的像素坐标） */
interface MarqueeState {
  x1: number
  y1: number
  x2: number
  y2: number
}

interface NoteDragState {
  onId: number
  offId: number
  kind: 'move' | 'resize'
  originX: number
  originY: number
  start: number
  end: number
  note: number
  deltaMs: number
  deltaPitch: number
}

/** 量化网格（1/4、1/8、1/16、1/32 音符） */
const QUANT_GRIDS = [4, 8, 16, 32]

/** 非音符消息（AT / CC / 弯音等）事件条 */
function buildEvents(events: RecordedEvent[], base: number): RollEvent[] {
  return [...events]
    .sort((a, b) => a.time - b.time)
    .flatMap((event, index): RollEvent[] => {
      const [status = 0, d1 = 0, d2 = 0] = event.bytes
      const kind = status & 0xf0
      // 音符消息（含 Note On 力度 0 表示的 Note Off）不进事件条
      if (kind === 0x80 || kind === 0x90) return []
      let ratio = 0.6
      if (kind === 0xa0 || kind === 0xb0) ratio = d2 / 127
      else if (kind === 0xc0 || kind === 0xd0) ratio = d1 / 127
      else if (kind === 0xe0) ratio = (d1 + d2 * 128) / 16383
      else if (status >= 0xf0) ratio = 1
      const parsed = parseBytes(event.bytes)
      return [
        {
          key: `${index}-${event.time}`,
          rel: Math.max(0, event.time - base),
          ratio: Math.min(1, Math.max(0.12, ratio)),
          tone: parsed.tone,
          label: parsed.label,
          summary: parsed.summary
        }
      ]
    })
}

const BLACK_KEYS = new Set([1, 3, 6, 8, 10])

/** 与界面主题一致的通道配色 */
const CHANNEL_COLORS = [
  '#5ee0c0',
  '#7c9cff',
  '#fbbf24',
  '#f472b6',
  '#c084fc',
  '#38bdf8',
  '#a3e635',
  '#fb923c'
]

const TICK_STEPS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]

/** 卷帘左侧键盘宽度 */
const KEY_WIDTH = 44

/** 录音卷帘固定覆盖的音域：C1（24）到 G9（127） */
const NOTE_RANGE_LOW = 24
const NOTE_RANGE_HIGH = 127

/** 音名显示成“F# 4”这样的钢琴卷帘风格 */
function noteLabel(note: number): string {
  const name = noteName(note)
  const match = name.match(/^([A-G]#?)(-?\d+)$/)
  return match ? `${match[1]} ${match[2]}` : name
}

/** 把 Note On / Note Off 配对成卷帘里的音符块 */
function buildNotes(events: RecordedEvent[], base: number, duration: number): RollNote[] {
  const sorted = [...events].sort((a, b) => a.time - b.time)
  const open = new Map<string, RollNote>()
  const notes: RollNote[] = []
  for (const event of sorted) {
    const [status = 0, d1 = 0, d2 = 0] = event.bytes
    const kind = status & 0xf0
    if (kind !== 0x90 && kind !== 0x80) continue
    const channel = (status & 0x0f) + 1
    const id = `${channel}:${d1}`
    const rel = Math.max(0, event.time - base)
    if (kind === 0x90 && d2 > 0) {
      const previous = open.get(id)
      if (previous) {
        notes.push({ ...previous, end: Math.max(rel, previous.start + 8), offId: event.id })
      }
      open.set(id, {
        key: `${id}:${rel}:${notes.length}`,
        channel,
        note: d1,
        start: rel,
        end: rel,
        velocity: d2,
        onId: event.id
      })
    } else {
      const previous = open.get(id)
      if (previous) {
        open.delete(id)
        notes.push({ ...previous, end: Math.max(rel, previous.start + 8), offId: event.id })
      }
    }
  }
  // 仍在按住的音符延伸到当前时长（录制中会持续生长）
  for (const remaining of open.values()) {
    notes.push({ ...remaining, end: Math.max(duration, remaining.start + 8) })
  }
  return notes
}

function formatDuration(ms: number): string {
  const total = Math.max(0, ms) / 1000
  const minutes = Math.floor(total / 60)
  const seconds = total - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`
}

function formatTick(seconds: number): string {
  if (seconds >= 60) {
    const minutes = Math.floor(seconds / 60)
    return `${minutes}:${String(Math.round(seconds % 60)).padStart(2, '0')}`
  }
  return `${Math.round(seconds * 10) / 10}s`
}

export function RecorderCard({
  collapsed,
  recording,
  playing,
  count,
  duration,
  events,
  startTime,
  importMeta,
  playhead,
  loopEnabled,
  loopStart,
  loopEnd,
  onSeek,
  onToggleRecord,
  onPlay,
  onStop,
  onExport,
  onClear,
  onToggleLoop,
  onSetLoopStart,
  onSetLoopEnd,
  onImport,
  onQuantize,
  onVelocityChange,
  onSwing,
  onVelocityQuantize,
  onNoteChange,
  onNoteDelete,
  onCopyNotes,
  onPasteNotes,
  undoCount,
  redoCount,
  onUndo,
  onRedo,
  onToggleCollapse
}: RecorderCardProps) {
  const base = startTime ?? events[0]?.time ?? 0
  const max = Math.max(duration, 1)
  const canSeek = count > 0 && !recording
  const canEdit = count > 0 && !recording && !playing
  const pct = Math.min(100, Math.max(0, (playhead / max) * 100))

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [grid, setGrid] = useState(16)
  const [velocity, setVelocity] = useState(100)
  const [swing, setSwing] = useState(54)
  const [selected, setSelected] = useState<Array<{ onId: number; offId: number }>>([])
  const noteDragRef = useRef<NoteDragState | null>(null)
  const [noteDrag, setNoteDrag] = useState<NoteDragState | null>(null)
  /** 横向缩放倍率（Ctrl/Cmd + 滚轮或按钮调节） */
  const [zoom, setZoom] = useState(1)
  const [marquee, setMarquee] = useState<MarqueeState | null>(null)
  const marqueeRef = useRef<MarqueeState | null>(null)
  const zoomAnchorRef = useRef<number | null>(null)
  /** 卷帘可视区尺寸：窗口或卡片变大时，键盘行高与时间轴宽度跟随拉伸 */
  const [rollViewport, setRollViewport] = useState({ width: 0, height: 0 })
  /** 已自动定位过的音符范围，以及是否已完成首次滚动定位 */
  const noteRangeRef = useRef('')
  const scrollInitRef = useRef(false)

  const notes = useMemo(() => buildNotes(events, base, duration), [events, base, duration])
  const extraEvents = useMemo(() => buildEvents(events, base), [events, base])

  // 音高范围：固定覆盖 C1–G9（MIDI 24–127）完整键盘，超出可视区时纵向滚动
  const { topNote, rowH, rows, rollHeight } = useMemo(() => {
    const count = NOTE_RANGE_HIGH - NOTE_RANGE_LOW + 1
    // 扣除刻度尺（18px）、事件条（20px）和边框后，用剩余高度均分每一行；
    // 行高保持在 8–18px，窗口更大时琴键会继续放大
    const chrome = 18 + 2 + (extraEvents.length > 0 ? 20 : 0)
    const available = rollViewport.height - chrome
    const height = Math.max(8, Math.min(18, Math.floor(available / count)))
    return {
      topNote: NOTE_RANGE_HIGH,
      rowH: height,
      rows: count,
      rollHeight: count * height
    }
  }, [extraEvents.length, rollViewport.height])

  // 左侧钢琴键盘：按卷帘行逐音绘制，黑键单独标色
  const keys = useMemo(() => {
    const list: Array<{ note: number; black: boolean }> = []
    for (let index = 0; index < rows; index += 1) {
      const note = topNote - index
      if (note < 0) break
      list.push({ note, black: BLACK_KEYS.has(note % 12) })
    }
    return list
  }, [topNote, rows])

  // 卷帘里黑键行加一层暗底，和左侧键盘对应
  const blackRows = useMemo(() => keys.filter((key) => key.black), [keys])

  // 时间刻度：按容器宽度自动选择间隔
  const totalSec = Math.max(duration, 1) / 1000
  // 时间轴随缩放变化；窗口够宽时至少铺满可视区
  const timelineWidth = Math.max(totalSec * 90 * zoom, 320)
  const contentWidth = Math.max(timelineWidth, rollViewport.width - KEY_WIDTH)
  const pxPerSec = contentWidth / totalSec
  const tickStep = TICK_STEPS.find((step) => step * pxPerSec >= 56) ?? 180
  const tickPx = tickStep * pxPerSec
  const ticks = useMemo(() => {
    const length = Math.floor(totalSec / tickStep) + 1
    return Array.from({ length }, (_, index) => index * tickStep)
  }, [totalSec, tickStep])

  /** 调整缩放并保持视口中心 */
  const changeZoom = (next: number): void => {
    const container = scrollRef.current
    if (container && contentWidth > 0) {
      zoomAnchorRef.current = (container.scrollLeft + container.clientWidth / 2) / contentWidth
    }
    setZoom(Math.min(4, Math.max(0.25, next)))
  }

  // Ctrl/Cmd + 滚轮横向缩放（原生监听，阻止页面滚动）
  useEffect(() => {
    const lanes = innerRef.current
    if (!lanes) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      changeZoom(zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15))
    }
    lanes.addEventListener('wheel', onWheel, { passive: false })
    return () => lanes.removeEventListener('wheel', onWheel)
  })

  // 监听卷帘可视区尺寸：窗口或卡片拉伸时，键盘行高和时间轴宽度同步变化
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = (): void => {
      const next = { width: el.clientWidth, height: el.clientHeight }
      setRollViewport((prev) =>
        prev.width === next.width && prev.height === next.height ? prev : next
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [collapsed])

  // 音域固定为 C1–G9：首次打开居中到 C4，录制/导入的音符超出视口时自动滚动过去
  useEffect(() => {
    const el = scrollRef.current
    if (!el || rollViewport.height === 0) return
    if (notes.length > 0) {
      const pitches = notes.map((note) => note.note)
      const low = Math.min(...pitches)
      const high = Math.max(...pitches)
      const signature = `${notes.length}:${low}:${high}`
      if (signature === noteRangeRef.current) return
      noteRangeRef.current = signature
      const top = (topNote - high) * rowH
      const bottom = (topNote - low + 1) * rowH
      if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight) {
        el.scrollTop = Math.max(
          0,
          top - Math.max(0, (el.clientHeight - (bottom - top)) / 2)
        )
      }
      scrollInitRef.current = true
      return
    }
    if (scrollInitRef.current) return
    scrollInitRef.current = true
    el.scrollTop = Math.max(0, (topNote - 60) * rowH - el.clientHeight / 2)
  }, [notes, topNote, rowH, rollViewport.height])

  // 缩放后把视口中心保持在原来的时间位置
  useEffect(() => {
    const anchor = zoomAnchorRef.current
    zoomAnchorRef.current = null
    const container = scrollRef.current
    if (anchor === null || !container) return
    container.scrollLeft = Math.max(0, anchor * contentWidth - container.clientWidth / 2)
  }, [contentWidth])

  // 回放时让指针保持在可视区域内
  useEffect(() => {
    if (!playing) return
    const container = scrollRef.current
    const inner = innerRef.current
    if (!container || !inner) return
    const x = inner.offsetLeft + inner.clientWidth * Math.min(1, playhead / max)
    const left = container.scrollLeft
    const right = left + container.clientWidth
    if (x < left + 24 || x > right - 24) {
      container.scrollLeft = Math.max(0, x - container.clientWidth * 0.35)
    }
  }, [playhead, playing, max])

  // 录制时自动滚到最右，跟上新音符
  useEffect(() => {
    if (!recording) return
    const container = scrollRef.current
    if (container) container.scrollLeft = container.scrollWidth
  }, [recording, duration])

  const seekAt = (clientX: number): void => {
    const inner = innerRef.current
    if (!inner) return
    const rect = inner.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    onSeek(ratio * max)
  }

  /** Shift + 拖动框选音符，普通拖动定位回放指针 */
  const beginMarquee = (event: ReactPointerEvent<HTMLDivElement>, inner: HTMLDivElement): void => {
    const rect = inner.getBoundingClientRect()
    const initial: MarqueeState = {
      x1: event.clientX - rect.left,
      y1: event.clientY - rect.top,
      x2: event.clientX - rect.left,
      y2: event.clientY - rect.top
    }
    marqueeRef.current = initial
    setMarquee(initial)
    const onMove = (moveEvent: PointerEvent): void => {
      const current = marqueeRef.current
      if (!current) return
      const next = {
        ...current,
        x2: moveEvent.clientX - rect.left,
        y2: moveEvent.clientY - rect.top
      }
      marqueeRef.current = next
      setMarquee(next)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      const current = marqueeRef.current
      marqueeRef.current = null
      setMarquee(null)
      if (!current) return
      const left = Math.min(current.x1, current.x2)
      const right = Math.max(current.x1, current.x2)
      const top = Math.min(current.y1, current.y2)
      const bottom = Math.max(current.y1, current.y2)
      if (right - left < 4 && bottom - top < 4) {
        setSelected([])
        return
      }
      const hits = notes.flatMap((note) => {
        if (note.onId === undefined || note.offId === undefined) return []
        const x1 = (note.start / max) * contentWidth
        const x2 = (note.end / max) * contentWidth
        const y1 = (topNote - note.note) * rowH
        const y2 = y1 + rowH
        if (x2 < left || x1 > right || y2 < top || y1 > bottom) return []
        return [{ onId: note.onId, offId: note.offId }]
      })
      setSelected(hits)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.shiftKey) {
      if (!canEdit) return
      const inner = innerRef.current
      if (!inner) return
      event.preventDefault()
      beginMarquee(event, inner)
      return
    }
    setSelected([])
    if (!canSeek) return
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = true
    setDragging(true)
    seekAt(event.clientX)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    seekAt(event.clientX)
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = false
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  /** 拖动音符：主体移动时间与音高，右边缘调整时值 */
  const beginNoteDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    note: RollNote,
    kind: 'move' | 'resize'
  ): void => {
    if (!canEdit || note.onId === undefined || note.offId === undefined) return
    event.stopPropagation()
    event.preventDefault()
    const initial: NoteDragState = {
      onId: note.onId,
      offId: note.offId,
      kind,
      originX: event.clientX,
      originY: event.clientY,
      start: note.start,
      end: note.end,
      note: note.note,
      deltaMs: 0,
      deltaPitch: 0
    }
    noteDragRef.current = initial
    setNoteDrag(initial)
    setSelected([{ onId: note.onId, offId: note.offId }])

    const onMove = (moveEvent: PointerEvent): void => {
      const current = noteDragRef.current
      if (!current) return
      const deltaMs =
        Math.round(((moveEvent.clientX - current.originX) * (max / contentWidth)) / 10) * 10
      const deltaPitch =
        current.kind === 'move'
          ? Math.round(-(moveEvent.clientY - current.originY) / rowH)
          : 0
      const next = { ...current, deltaMs, deltaPitch }
      noteDragRef.current = next
      setNoteDrag(next)
    }

    const onUp = (): void => finish(true)
    const onCancel = (): void => finish(false)

    const finish = (commit: boolean): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      const current = noteDragRef.current
      noteDragRef.current = null
      setNoteDrag(null)
      if (!commit || !current) return
      if (current.kind === 'move') {
        if (current.deltaMs === 0 && current.deltaPitch === 0) return
        onNoteChange({
          onId: current.onId,
          offId: current.offId,
          start: Math.max(0, current.start + current.deltaMs),
          note: current.note + current.deltaPitch
        })
      } else if (current.deltaMs !== 0) {
        onNoteChange({
          onId: current.onId,
          offId: current.offId,
          duration: Math.max(10, current.end - current.start + current.deltaMs)
        })
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  // 卷帘快捷键：Delete 删除、Ctrl/Cmd+C/V 复制粘贴、Ctrl/Cmd+A 全选、Esc 取消选择
  useEffect(() => {
    if (!canEdit) return
    const isTyping = (target: EventTarget | null): boolean => {
      const element = target as HTMLElement | null
      if (!element) return false
      return (
        element.tagName === 'INPUT' ||
        element.tagName === 'TEXTAREA' ||
        element.tagName === 'SELECT' ||
        element.isContentEditable
      )
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTyping(event.target)) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const key = event.key.toLowerCase()
        if (key === 'c') {
          if (selected.length === 0) return
          event.preventDefault()
          onCopyNotes(selected)
        } else if (key === 'v') {
          event.preventDefault()
          onPasteNotes()
        } else if (key === 'a') {
          event.preventDefault()
          setSelected(
            notes.flatMap((note) =>
              note.onId !== undefined && note.offId !== undefined
                ? [{ onId: note.onId, offId: note.offId }]
                : []
            )
          )
        }
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selected.length === 0) return
        event.preventDefault()
        onNoteDelete(selected)
        setSelected([])
      } else if (event.key === 'Escape') {
        setSelected([])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected, canEdit, notes, onNoteDelete, onCopyNotes, onPasteNotes])

  return (
    <article
      className={`msg-card recorder-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--danger)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>RECORDER</h3>
          <span className="msg-short">录制 / 回放</span>
        </div>
        <div className="msg-card-tools">
          <button
            type="button"
            className={`collapse-btn msg-collapse${collapsed ? ' is-collapsed' : ''}`}
            onClick={onToggleCollapse}
            title={collapsed ? '展开卡片' : '收起卡片'}
            aria-label={collapsed ? '展开卡片' : '收起卡片'}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="recorder-body">
          <div className="recorder-stats">
            <span className={`rec-dot${recording ? ' is-on' : ''}${playing ? ' is-playing' : ''}`} />
            <span className="rec-state">
              {recording ? '录制中…' : playing ? '回放中…' : '待录制'}
            </span>
            <span className="rec-count">
              {count} 条 · {formatDuration(duration)}
            </span>
          </div>

          {importMeta && (
            <div className="rec-import-info">
              <div className="rec-import-head">
                <span className="rec-import-name" title={importMeta.name}>
                  {importMeta.name}
                </span>
                <span className="rec-import-tag">Format {importMeta.info.format}</span>
                <span className="rec-import-tag">{importMeta.info.trackCount} 轨</span>
                <span className="rec-import-tag">{importMeta.info.tempos.length} 个速度节点</span>
              </div>
              <div className="rec-import-detail">
                <span className="rec-import-label">轨道</span>
                {importMeta.info.tracks.map((track) => (
                  <span
                    className="rec-import-chip"
                    key={track.index}
                    title={`${track.eventCount} 条可回放消息`}
                  >
                    {track.name || `轨道 ${track.index + 1}`}
                  </span>
                ))}
              </div>
              {importMeta.info.tempos.length > 0 && (
                <div className="rec-import-detail">
                  <span className="rec-import-label">速度</span>
                  {importMeta.info.tempos.slice(0, 8).map((tempo, index) => (
                    <span
                      className="rec-import-chip"
                      key={`${tempo.tick}-${index}`}
                      title={`tick ${tempo.tick}`}
                    >
                      {tempo.bpm} BPM @ {formatDuration(tempo.time)}
                    </span>
                  ))}
                  {importMeta.info.tempos.length > 8 && (
                    <span className="rec-import-chip">
                      +{importMeta.info.tempos.length - 8}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="rec-timeline">
            <div className={`rec-roll${dragging ? ' is-dragging' : ''}`} ref={scrollRef}>
              <div
                className="rec-roll-inner"
                style={{ width: `${KEY_WIDTH + contentWidth}px` }}
              >
                <div className="rec-ruler-row">
                  <div className="rec-ruler-gutter" />
                  <div className="rec-ruler" style={{ width: `${contentWidth}px` }}>
                    {ticks.map((tick) => (
                      <span
                        className="rec-tick"
                        key={tick}
                        style={{ left: `${(tick / totalSec) * 100}%` }}
                      >
                        {formatTick(tick)}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="rec-roll-body">
                  <div className="rec-keys" style={{ height: `${rollHeight}px` }}>
                    {keys.map((key) => (
                      <span
                        className={`rec-key${key.black ? ' is-black' : ''}`}
                        key={key.note}
                        style={{ height: `${rowH}px` }}
                      >
                        {key.note % 12 === 0 && rowH >= 8 && <em>{noteName(key.note)}</em>}
                      </span>
                    ))}
                  </div>
                  <div
                    className={`rec-lanes${canSeek ? '' : ' is-disabled'}`}
                    ref={innerRef}
                    style={{
                      width: `${contentWidth}px`,
                      height: `${rollHeight + (extraEvents.length > 0 ? 20 : 0)}px`
                    }}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                    onPointerCancel={endDrag}
                    title={
                      canEdit
                        ? '拖动定位回放指针；Shift + 拖动框选多个音符；Ctrl/Cmd+滚轮缩放时间轴'
                        : canSeek
                          ? '拖动指针可定位回放位置'
                          : undefined
                    }
                  >
                    <div
                      className="rec-roll-canvas"
                      style={
                        {
                          height: `${rollHeight}px`,
                          '--row-h': `${rowH}px`,
                          '--grid-x': `${tickPx}px`,
                          '--beat-x': `${tickPx / 4}px`
                        } as CSSProperties
                      }
                    >
                      {blackRows.map((key) => (
                        <span
                          className="rec-row-black"
                          key={`row-${key.note}`}
                          style={{
                            top: `${(topNote - key.note) * rowH}px`,
                            height: `${rowH}px`
                          }}
                        />
                      ))}
                      {notes.map((note) => {
                        const editable =
                          canEdit && note.onId !== undefined && note.offId !== undefined
                        const drag = noteDrag && noteDrag.onId === note.onId ? noteDrag : null
                        const noteDuration = note.end - note.start
                        const start = drag
                          ? drag.kind === 'move'
                            ? Math.max(0, drag.start + drag.deltaMs)
                            : drag.start
                          : note.start
                        const end = drag
                          ? drag.kind === 'resize'
                            ? Math.max(start + 10, drag.end + drag.deltaMs)
                            : start + noteDuration
                          : note.end
                        const pitch = drag
                          ? Math.min(
                              127,
                              Math.max(0, drag.note + (drag.kind === 'move' ? drag.deltaPitch : 0))
                            )
                          : note.note
                        const isSelected = selected.some((entry) => entry.onId === note.onId)
                        const widthPx = ((end - start) / max) * contentWidth
                        const showLabel = rowH >= 8 && widthPx >= 26
                        return (
                          <span
                            className={`rec-note${editable ? ' is-editable' : ''}${
                              isSelected ? ' is-selected' : ''
                            }${drag ? ' is-dragging' : ''}`}
                            key={note.key}
                            style={{
                              left: `${(start / max) * 100}%`,
                              width: `${Math.max(((end - start) / max) * 100, 0.6)}%`,
                              top: `${(topNote - pitch) * rowH + 1}px`,
                              height: `${Math.max(rowH - 2, 3)}px`,
                              background: CHANNEL_COLORS[(note.channel - 1) % CHANNEL_COLORS.length],
                              opacity: 0.55 + (note.velocity / 127) * 0.45
                            }}
                            title={
                              editable
                                ? `${noteLabel(pitch)} · Ch${note.channel} · ${formatDuration(start)}\n拖动移动时间/音高，拖右边缘改时值，Delete 删除`
                                : `${noteName(note.note)} · Ch${note.channel} · ${formatDuration(note.start)}`
                            }
                            onPointerDown={
                              editable
                                ? (event) => beginNoteDrag(event, note, 'move')
                                : undefined
                            }
                          >
                            {showLabel && (
                              <span className="rec-note-label">{noteLabel(pitch)}</span>
                            )}
                            {editable && (
                              <span
                                className="rec-note-resize"
                                onPointerDown={(event) => beginNoteDrag(event, note, 'resize')}
                                title="拖动调整时值"
                              />
                            )}
                          </span>
                        )
                      })}
                    </div>
                    {extraEvents.length > 0 && (
                      <div className="rec-roll-events" title="非音符消息（AT / CC / 弯音等）">
                        {extraEvents.map((event) => (
                          <span
                            className="rec-event"
                            key={event.key}
                            style={{
                              left: `${(event.rel / max) * 100}%`,
                              height: `${6 + event.ratio * 12}px`,
                              background: event.tone
                            }}
                            title={`${event.label}${event.summary ? ` · ${event.summary}` : ''} · ${formatDuration(event.rel)}`}
                          />
                        ))}
                      </div>
                    )}
                    {loopEnd > loopStart && (
                      <div
                        className={`rec-loop-region${loopEnabled ? ' is-on' : ''}`}
                        style={{
                          left: `${(loopStart / max) * 100}%`,
                          width: `${((loopEnd - loopStart) / max) * 100}%`
                        }}
                        title={`循环区间 ${formatDuration(loopStart)} – ${formatDuration(loopEnd)}`}
                      />
                    )}
                    <div
                      className="rec-playhead"
                      style={{ left: `${pct}%` }}
                      aria-hidden="true"
                    >
                      <span className="rec-playhead-cap" />
                    </div>
                    {marquee && (
                      <div
                        className="rec-marquee"
                        style={{
                          left: `${Math.min(marquee.x1, marquee.x2)}px`,
                          top: `${Math.min(marquee.y1, marquee.y2)}px`,
                          width: `${Math.abs(marquee.x2 - marquee.x1)}px`,
                          height: `${Math.abs(marquee.y2 - marquee.y1)}px`
                        }}
                      />
                    )}
                    {count === 0 && (
                      <div className="rec-roll-empty">
                        {recording ? '等待输入…' : '还没有录制内容'}
                      </div>
                    )}
                    {count > 0 && notes.length === 0 && !recording && (
                      <div className="rec-roll-empty">非音符消息显示在下方事件条</div>
                    )}
                  </div>
                </div>
              </div>
            </div>
            <div className="rec-time">
              <span>{formatDuration(playhead)}</span>
              <span>{formatDuration(duration)}</span>
            </div>
            <div className="rec-loop-row">
              <button
                type="button"
                className={`rec-btn rec-loop-toggle${loopEnabled ? ' is-on' : ''}`}
                onClick={onToggleLoop}
                disabled={count === 0}
                title="在 A/B 区间内循环回放；录制时开启循环会叠加录制"
              >
                循环
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={onSetLoopStart}
                disabled={count === 0}
                title={`把 A 点设在当前指针位置（${formatDuration(playhead)}）`}
              >
                设 A
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={onSetLoopEnd}
                disabled={count === 0}
                title={`把 B 点设在当前指针位置（${formatDuration(playhead)}）`}
              >
                设 B
              </button>
              <span className={`rec-loop-info${loopEnd > loopStart ? '' : ' is-empty'}`}>
                {loopEnd > loopStart
                  ? `${formatDuration(loopStart)} → ${formatDuration(loopEnd)}`
                  : '先设 A / B'}
              </span>
              <label
                className={`rec-btn rec-import${recording ? ' is-disabled' : ''}`}
                title="导入 .mid 文件并铺到卷帘，可直接回放"
              >
                导入 .mid
                <input
                  type="file"
                  accept=".mid,.midi,audio/midi,audio/x-midi"
                  hidden
                  disabled={recording}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    if (file) onImport(file)
                    event.target.value = ''
                  }}
                />
              </label>
            </div>
            <div className="rec-quant-row">
              <span className="rec-quant-label">量化</span>
              {QUANT_GRIDS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`rec-btn rec-mini${grid === value ? ' is-on' : ''}`}
                  onClick={() => setGrid(value)}
                  title={`量化网格：1/${value} 音符`}
                >
                  1/{value}
                </button>
              ))}
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => onQuantize(grid)}
                disabled={!canEdit}
                title="把音符起点吸附到最近的网格线，时值保持不变"
              >
                量化
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => onCopyNotes(selected)}
                disabled={!canEdit || selected.length === 0}
                title="复制选中的音符（Ctrl/Cmd+C）"
              >
                复制
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={onPasteNotes}
                disabled={!canEdit}
                title="在回放指针处粘贴（Ctrl/Cmd+V）"
              >
                粘贴
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => {
                  if (selected.length === 0) return
                  onNoteDelete(selected)
                  setSelected([])
                }}
                disabled={!canEdit || selected.length === 0}
                title="删除选中的音符（Delete）"
              >
                删除音符{selected.length > 1 ? ` (${selected.length})` : ''}
              </button>
              <span className="rec-zoom" title="横向缩放时间轴（Ctrl/Cmd+滚轮）">
                <button
                  type="button"
                  className="rec-btn rec-mini"
                  onClick={() => changeZoom(zoom / 1.25)}
                  disabled={zoom <= 0.25}
                >
                  −
                </button>
                <button
                  type="button"
                  className="rec-btn rec-mini"
                  onClick={() => changeZoom(1)}
                  title="恢复 100% 缩放"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="rec-btn rec-mini"
                  onClick={() => changeZoom(zoom * 1.25)}
                  disabled={zoom >= 4}
                >
                  ＋
                </button>
              </span>
            </div>
            <div className="rec-quant-row">
              <span className="rec-quant-label">力度</span>
              <input
                type="number"
                className="rec-num"
                min={1}
                max={127}
                value={velocity}
                disabled={!canEdit}
                title="力度值 1–127"
                onChange={(event) =>
                  setVelocity(clamp(Math.round(Number(event.target.value) || 1), 1, 127))
                }
              />
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => onVelocityChange(velocity, selected)}
                disabled={!canEdit}
                title="把选中音符的力度设为该值；未选中时应用到全部音符"
              >
                应用力度{selected.length > 0 ? ` (${selected.length})` : '全部'}
              </button>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => onVelocityQuantize(8, selected)}
                disabled={!canEdit}
                title="把力度吸附到 8 个离散档位"
              >
                按力度量化
              </button>
            </div>
            <div className="rec-quant-row">
              <span className="rec-quant-label">Swing</span>
              <input
                type="range"
                className="rec-swing"
                min={50}
                max={75}
                step={1}
                value={swing}
                disabled={!canEdit}
                onChange={(event) => setSwing(clamp(Number(event.target.value), 50, 75))}
              />
              <span className="rec-swing-value">{swing}%</span>
              <button
                type="button"
                className="rec-btn rec-mini"
                onClick={() => onSwing(grid, swing)}
                disabled={!canEdit || swing <= 50}
                title="按当前量化网格把反拍音符延后，50% 为直拍"
              >
                应用 Swing
              </button>
            </div>
          </div>

          <div className="recorder-row">
            <button
              type="button"
              className={`rec-btn${recording ? ' is-recording' : ''}`}
              onClick={onToggleRecord}
              title="快捷键 R"
            >
              <span className="rec-dot is-on" />
              {recording ? '停止录制' : '录制'}
            </button>
            <button
              type="button"
              className="rec-btn"
              onClick={onPlay}
              disabled={count === 0}
              title="快捷键 P"
            >
              <PlayIcon size={13} />
              回放
            </button>
            <button
              type="button"
              className="rec-btn"
              onClick={onStop}
              disabled={!recording && !playing}
              title="快捷键 Esc"
            >
              <PauseIcon size={13} />
              停止
            </button>
            <button
              type="button"
              className="rec-btn"
              onClick={onExport}
              disabled={count === 0}
              title="导出为 MIDI 文件"
            >
              导出 .mid
            </button>
            <button type="button" className="rec-btn" onClick={onClear} disabled={count === 0}>
              <TrashIcon size={13} />
              清空
            </button>
            <button
              type="button"
              className="rec-btn rec-mini"
              onClick={onUndo}
              disabled={undoCount === 0}
              title={`撤销录制编辑（Ctrl/Cmd+Z）${undoCount > 0 ? ` · 可撤销 ${undoCount} 步` : ''}`}
            >
              撤销
            </button>
            <button
              type="button"
              className="rec-btn rec-mini"
              onClick={onRedo}
              disabled={redoCount === 0}
              title={`重做录制编辑（Ctrl/Cmd+Shift+Z）${redoCount > 0 ? ` · 可重做 ${redoCount} 步` : ''}`}
            >
              重做
            </button>
          </div>

          <p className="recorder-hint">
            录制所有已选输入设备的消息（不含时钟），可导出或导入标准 .mid 文件；回放会按原时间发送到当前输出，
            在卷帘上横向拖动指针即可实时定位。卷帘只画音符，AT / CC / 弯音等非音符消息显示在卷帘下方的事件条中。
            设好 A / B 后开启「循环」即在该区间内循环回放；开启循环后再录制会在区间内叠加录制。
            停止后可点选卷帘里的音符拖动改时间和音高、拖右边缘改时值、按 Delete 删除，或用「量化」按 BPM 网格吸附。
            Shift + 拖动框选多个音符，Ctrl/Cmd+C / V 复制粘贴，Ctrl/Cmd+滚轮横向缩放。
            录制、导入、编辑、量化、清空都可撤销 / 重做。
            快捷键：R 录制 / P 回放 / Esc 停止 / Shift 延音踏板 / Ctrl/Cmd+Z 撤销 / Ctrl/Cmd+Shift+Z 重做。
          </p>
        </div>
      )}
    </article>
  )
}
