import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { formatTime, noteName, toHex } from '../lib/midi'
import type { Category, LogEntry } from '../lib/midi'
import type { MpeInputSnapshot } from '../lib/mpeInput'
import { clamp } from '../lib/midi'
import { loadJSON, saveJSON } from '../lib/storage'
import { CheckIcon, ChevronDown, ChevronUp, DockIcon, PauseIcon, PlayIcon, PopoutIcon, TrashIcon } from './icons'
import { MonitorWaveform, SERIES_PALETTE } from './MonitorWaveform'
import type { GraphMetric, GraphSeries } from './MonitorWaveform'
import { DragGrip, WidgetClose } from './Widget'

const OUTSIDE_MARGIN = 8

export function defaultMonitorHeight(): number {
  return Math.min(280, Math.max(140, Math.round(window.innerHeight * 0.22)))
}

const CATEGORY_OPTIONS: Array<{ value: Category; label: string }> = [
  { value: 'note', label: 'Note' },
  { value: 'cc', label: 'CC' },
  { value: 'program', label: 'Program' },
  { value: 'aftertouch', label: 'Aftertouch' },
  { value: 'pitch', label: 'Pitch' },
  { value: 'sysex', label: 'SysEx' },
  { value: 'system', label: 'System' }
]

const ALL_CATEGORIES: Category[] = CATEGORY_OPTIONS.map((option) => option.value)

const CATEGORY_LABEL: Record<Category, string> = CATEGORY_OPTIONS.reduce(
  (labels, option) => ({ ...labels, [option.value]: option.label }),
  {} as Record<Category, string>
)

const CATEGORY_SHORT: Record<Category, string> = {
  note: 'Note',
  cc: 'CC',
  program: 'PC',
  aftertouch: 'AT',
  pitch: 'Pitch',
  sysex: 'SysEx',
  system: 'Sys'
}

/** 统计条速率与通道活跃度的采样窗口（毫秒） */
const STATS_WINDOW = 2000

const CHANNEL_VALUES = Array.from({ length: 16 }, (_, index) => String(index + 1))

/** 日志检索文本：类型、解析内容、来源设备、通道、十六进制（含去空格形式） */
function entrySearchText(entry: LogEntry): string {
  const hex = toHex(entry.bytes).toLowerCase()
  const channel = entry.parsed.channel ? `ch${entry.parsed.channel}` : 'system'
  return `${entry.parsed.label} ${entry.parsed.summary} ${entry.device ?? ''} ${channel} ${hex} ${hex.replace(/\s+/g, '')}`.toLowerCase()
}

const GRAPH_PRESETS: Array<{ key: string; metric: GraphMetric; label: string }> = [
  { key: 'velocity', metric: 'velocity', label: 'Velocity' },
  { key: 'at', metric: 'at', label: 'AT' },
  { key: 'pitch', metric: 'pitch', label: 'Pitch Bend' },
  { key: 'note', metric: 'note', label: 'Note 音高' },
  { key: 'program', metric: 'program', label: 'Program' },
  { key: 'cc:1', metric: 'cc', label: 'Mod 调制 (CC1)' },
  { key: 'cc:2', metric: 'cc', label: 'Breath 呼吸 (CC2)' },
  { key: 'cc:7', metric: 'cc', label: 'Volume 音量 (CC7)' },
  { key: 'cc:10', metric: 'cc', label: 'Pan 声像 (CC10)' },
  { key: 'cc:11', metric: 'cc', label: 'Expression 表情 (CC11)' },
  { key: 'cc:64', metric: 'cc', label: 'Sustain 延音 (CC64)' },
  { key: 'cc:74', metric: 'cc', label: 'Cutoff 截止 (CC74)' }
]

const GRAPH_PRESET_KEYS = new Set(GRAPH_PRESETS.map((option) => option.key))

function isValidMetricKey(key: string): boolean {
  if (GRAPH_PRESET_KEYS.has(key)) return true
  const match = /^cc:(\d{1,3})$/.exec(key)
  return match !== null && Number(match[1]) <= 127
}

function metricLabel(key: string): string {
  const preset = GRAPH_PRESETS.find((option) => option.key === key)
  if (preset) return preset.label
  if (key.startsWith('cc:')) return `CC ${key.slice(3)}`
  return key
}

/** 各类通道消息的字节含义（索引 1 起） */
const DATA_LABELS: Record<number, string[]> = {
  0x80: ['音高 Note', '释放力度 Velocity'],
  0x90: ['音高 Note', '力度 Velocity'],
  0xa0: ['音高 Note', '压力 Pressure'],
  0xb0: ['控制器 CC', '数值 Value'],
  0xc0: ['音色 Program'],
  0xd0: ['压力 Pressure'],
  0xe0: ['LSB', 'MSB']
}

function byteLabel(entry: LogEntry, index: number): string {
  const bytes = entry.bytes
  const status = bytes[0] ?? 0
  if (index === 0) {
    return status >= 0xf0 ? entry.parsed.label : `状态字节 · ${entry.parsed.label}`
  }
  if (status >= 0xf0) {
    return status === 0xf0 && index === bytes.length - 1 ? '结束字节 F7' : '数据字节'
  }
  return DATA_LABELS[status & 0xf0]?.[index - 1] ?? '数据字节'
}

/** MPE 识别状态文字：区与成员数优先，其次提示未收到 MCM */
function mpeStatusText(input: MpeInputSnapshot): string {
  const parts: string[] = []
  if (input.lowerMembers > 0) parts.push(`Lower CH1 · ${input.lowerMembers} 成员`)
  if (input.upperMembers > 0) parts.push(`Upper CH16 · ${input.upperMembers} 成员`)
  if (parts.length > 0) {
    const bend =
      input.upperMembers > 0 && input.upperBendRange !== input.lowerBendRange
        ? `±${input.lowerBendRange} / ±${input.upperBendRange}`
        : `±${input.lowerBendRange}`
    return `${parts.join(' / ')} · 弯音 ${bend}`
  }
  if (input.source === 'heuristic') return '疑似 MPE · 未收到 MCM 配置'
  return '未检测到 MPE'
}

/** 把 Pitch Bend 偏移换算成半音显示 */
function bendText(bend: number, bendRange: number): string {
  const semitones = (bend / 8192) * bendRange
  if (Math.abs(semitones) < 0.05) return '0.0 st'
  return `${semitones > 0 ? '+' : ''}${semitones.toFixed(1)} st`
}

interface MonitorCardProps {
  dir: 'in' | 'out'
  entries: LogEntry[]
  paused: boolean
  monitoring: boolean
  collapsed: boolean
  height: number
  /** 钢琴键盘起始音（C 键 MIDI 编号），用于图形按琴键颜色着色 */
  keyBaseNote: number
  /** 输入侧识别到的 MPE 状态（仅输入监视器传入） */
  mpeInput?: MpeInputSnapshot
  /** MPE 输入识别开关（仅输入监视器传入） */
  mpeInputEnabled?: boolean
  onToggleMpeInput?: () => void
  /** 清空已识别的 MPE 声部 */
  onClearMpeVoices?: () => void
  /** 把设备上报的 MPE 配置同步为输出配置 */
  onSyncMpeConfig?: () => void
  fillWindow?: boolean
  onTogglePause: () => void
  onClear: () => void
  onToggleCollapse: () => void
  onResize: (height: number) => void
  onExport: (kind: 'csv' | 'json') => void
  /** 原样重发一条消息到当前输出 */
  onResend?: (bytes: number[]) => void
  /** 锁定后禁止拖动标题弹出独立窗口、禁止调整高度 */
  locked?: boolean
  onDetach?: (position: { x: number; y: number }) => void
  onDock?: () => void
}

export function MonitorCard({
  dir,
  entries,
  paused,
  monitoring,
  collapsed,
  height,
  keyBaseNote,
  mpeInput,
  mpeInputEnabled = false,
  onToggleMpeInput,
  onClearMpeVoices,
  onSyncMpeConfig,
  fillWindow = false,
  onTogglePause,
  onClear,
  onToggleCollapse,
  onResize,
  onExport,
  onResend,
  locked = false,
  onDetach,
  onDock
}: MonitorCardProps) {
  const [categories, setCategories] = useState<Category[]>(ALL_CATEGORIES)
  const [filterOpen, setFilterOpen] = useState(false)
  const [filterPos, setFilterPos] = useState<{ top: number; left: number } | null>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const filterPopRef = useRef<HTMLDivElement>(null)

  const openFilter = (): void => {
    const rect = filterRef.current?.getBoundingClientRect()
    if (rect) {
      const width = 212
      const height = 150
      const below = rect.bottom + 4
      const top = below + height > window.innerHeight ? Math.max(8, rect.top - height - 4) : below
      setFilterPos({
        top,
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
      })
    }
    setFilterOpen(true)
  }
  const [graphPaused, setGraphPaused] = useState(false)
  const metricKey = `midi-studio.monitor.metric.${dir}`
  const ccKey = `midi-studio.monitor.cc.${dir}`
  const [metrics, setMetrics] = useState<string[]>(() => {
    const saved = loadJSON<unknown>(metricKey, ['velocity'])
    if (Array.isArray(saved)) {
      const list = saved.filter(
        (item): item is string => typeof item === 'string' && isValidMetricKey(item)
      )
      return list
    }
    // 旧版本保存的是单个数据类型字符串
    if (typeof saved === 'string') {
      if (saved === 'cc') {
        const savedCc = loadJSON<number>(ccKey, 1)
        const number = Number.isFinite(savedCc) ? clamp(Math.round(savedCc), 0, 127) : 1
        return [`cc:${number}`]
      }
      if (isValidMetricKey(saved)) return [saved]
    }
    return ['velocity']
  })
  const [metricOpen, setMetricOpen] = useState(false)
  const [metricPos, setMetricPos] = useState<{ top: number; left: number } | null>(null)
  const metricRef = useRef<HTMLDivElement>(null)
  const metricPopRef = useRef<HTMLDivElement>(null)
  const [customCc, setCustomCc] = useState('')
  const splitKey = `midi-studio.monitor.split.${dir}`
  const [ratio, setRatio] = useState<number>(() => {
    const saved = loadJSON<number>(splitKey, 0.55)
    return typeof saved === 'number' && saved >= 0.15 && saved <= 0.85 ? saved : 0.55
  })

  const queryKey = `midi-studio.monitor.query.${dir}`
  const [query, setQuery] = useState<string>(() => {
    const saved = loadJSON<string>(queryKey, '')
    return typeof saved === 'string' ? saved : ''
  })
  const channelKey = `midi-studio.monitor.channel.${dir}`
  const [channelFilter, setChannelFilter] = useState<string>(() => {
    const saved = loadJSON<string>(channelKey, 'all')
    return saved === 'system' || /^([1-9]|1[0-6])$/.test(saved) ? saved : 'all'
  })
  const deviceKey = `midi-studio.monitor.device.${dir}`
  const [deviceFilter, setDeviceFilter] = useState<string>(() => {
    const saved = loadJSON<string>(deviceKey, 'all')
    return typeof saved === 'string' ? saved : 'all'
  })

  useEffect(() => {
    saveJSON(queryKey, query)
  }, [query, queryKey])

  useEffect(() => {
    saveJSON(channelKey, channelFilter)
  }, [channelFilter, channelKey])

  useEffect(() => {
    saveJSON(deviceKey, deviceFilter)
  }, [deviceFilter, deviceKey])

  useEffect(() => {
    saveJSON(metricKey, metrics)
  }, [metrics, metricKey])

  const series = useMemo<GraphSeries[]>(
    () =>
      metrics.map((key) => ({
        key,
        metric: key.startsWith('cc:') ? 'cc' : (key as GraphMetric),
        ccNumber: key.startsWith('cc:') ? Number(key.slice(3)) : undefined
      })),
    [metrics]
  )

  const toggleMetric = (key: string): void => {
    setMetrics((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    )
  }

  const addCustomCc = (): void => {
    if (customCc === '') return
    const number = clamp(Math.round(Number(customCc) || 0), 0, 127)
    const key = `cc:${number}`
    setMetrics((prev) => (prev.includes(key) ? prev : [...prev, key]))
    setCustomCc('')
  }

  const openMetricPop = (): void => {
    const rect = metricRef.current?.getBoundingClientRect()
    if (rect) {
      const width = 216
      const height = 336
      const below = rect.bottom + 4
      const top = below + height > window.innerHeight ? Math.max(8, rect.top - height - 4) : below
      setMetricPos({
        top,
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
      })
    }
    setMetricOpen(true)
  }

  const extraCcKeys = metrics.filter(
    (key) => key.startsWith('cc:') && !GRAPH_PRESET_KEYS.has(key)
  )
  const metricSummary = metrics.length === 0 ? '未选图形' : metrics.map(metricLabel).join(' + ')

  useEffect(() => {
    if (!metricOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (metricRef.current?.contains(target) || metricPopRef.current?.contains(target)) return
      setMetricOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMetricOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [metricOpen])

  useEffect(() => {
    saveJSON(splitKey, ratio)
  }, [ratio, splitKey])

  const listRef = useRef<HTMLDivElement>(null)
  const splitRef = useRef<HTMLDivElement>(null)
  const splitDragRef = useRef<{ rect: DOMRect } | null>(null)
  const [stick, setStick] = useState(true)
  const lastScrollHeightRef = useRef(0)
  const dragRef = useRef<{ startY: number; startHeight: number } | null>(null)
  const detachRef = useRef<{ fired: boolean } | null>(null)

  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [flash, setFlash] = useState<{ id: number; text: string } | null>(null)
  const flashTimerRef = useRef<number | null>(null)

  const showFlash = (id: number, text: string): void => {
    setFlash({ id, text })
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    flashTimerRef.current = window.setTimeout(() => {
      setFlash(null)
      flashTimerRef.current = null
    }, 1400)
  }

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current)
    },
    []
  )

  const copyHex = (entry: LogEntry): void => {
    void navigator.clipboard?.writeText(toHex(entry.bytes))
    showFlash(entry.id, '已复制')
  }

  const resend = (entry: LogEntry): void => {
    onResend?.(entry.bytes)
    showFlash(entry.id, '已重发')
  }

  const allCategories = categories.length === ALL_CATEGORIES.length
  const filterLabel = allCategories
    ? '全部'
    : categories.length === 0
      ? '未选类型'
      : categories.map((value) => CATEGORY_LABEL[value]).join(' + ')
  const dirEntries = useMemo(() => entries.filter((entry) => entry.dir === dir), [entries, dir])
  /** 当前日志里出现过的来源设备（仅输入监视器有） */
  const devices = useMemo(() => {
    const names = new Set<string>()
    for (const entry of dirEntries) {
      if (entry.device) names.add(entry.device)
    }
    return [...names].sort((left, right) => left.localeCompare(right))
  }, [dirEntries])
  const activeDevice =
    deviceFilter !== 'all' && devices.includes(deviceFilter) ? deviceFilter : 'all'
  const tokens = useMemo(
    () => query.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [query]
  )
  const filtered = useMemo(
    () =>
      dirEntries.filter((entry) => {
        if (!allCategories && !categories.includes(entry.parsed.category)) return false
        if (channelFilter === 'system') {
          if (entry.parsed.channel !== undefined) return false
        } else if (channelFilter !== 'all' && entry.parsed.channel !== Number(channelFilter)) {
          return false
        }
        if (activeDevice !== 'all' && entry.device !== activeDevice) return false
        if (tokens.length === 0) return true
        const text = entrySearchText(entry)
        return tokens.every((token) => text.includes(token))
      }),
    [dirEntries, allCategories, categories, channelFilter, activeDevice, tokens]
  )
  const hasFilter = tokens.length > 0 || channelFilter !== 'all' || activeDevice !== 'all'

  // 定时刷新统计，让速率与通道热力在停止输入后自然衰减
  const [statsNow, setStatsNow] = useState(() => Date.now())
  useEffect(() => {
    if (collapsed) return
    const timer = window.setInterval(() => setStatsNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [collapsed])

  const stats = useMemo(() => {
    const counts = new Map<Category, number>()
    const channels = new Array<number>(16).fill(0)
    const start = statsNow - STATS_WINDOW
    let recent = 0
    for (const entry of dirEntries) {
      const category = entry.parsed.category
      counts.set(category, (counts.get(category) ?? 0) + 1)
      if (entry.time < start) continue
      recent += 1
      const channel = entry.parsed.channel
      if (channel !== undefined && channel >= 1 && channel <= 16) {
        channels[channel - 1] += 1
      }
    }
    const peak = Math.max(1, ...channels)
    return { rate: recent / (STATS_WINDOW / 1000), counts, channels, peak }
  }, [dirEntries, statsNow])

  useEffect(() => {
    if (!filterOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (filterRef.current?.contains(target) || filterPopRef.current?.contains(target)) return
      setFilterOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [filterOpen])

  const toggleCategory = (value: Category): void => {
    setCategories((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]
    )
  }

  // 新消息渲染完成后同步吸底：布局阶段完成，避免滚动事件先看到“内容变高、位置未更新”的中间态
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    lastScrollHeightRef.current = list.scrollHeight
    if (!stick) return
    list.scrollTop = list.scrollHeight
  }, [filtered, stick, height, collapsed, ratio])

  const handleScroll = (): void => {
    const list = listRef.current
    if (!list) return
    const contentHeight = list.scrollHeight
    // 与上次相比内容变高了多少（高频消息下滚动事件可能先于布局阶段到达）
    const grew = contentHeight - lastScrollHeightRef.current
    lastScrollHeightRef.current = contentHeight
    const distance = contentHeight - list.scrollTop - list.clientHeight
    if (distance < 24) {
      if (!stick) setStick(true)
      return
    }
    // 只是内容增长导致的位置落后，不算用户向上滚动，继续保持吸底
    if (stick && grew > 0 && distance <= grew + 2) {
      list.scrollTop = contentHeight
      return
    }
    setStick(false)
  }

  const jumpToLatest = (): void => {
    setStick(true)
    const list = listRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
    lastScrollHeightRef.current = list.scrollHeight
  }

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (collapsed || locked) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { startY: event.clientY, startHeight: height }
  }

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const max = Math.round(window.innerHeight * 0.65)
    const next = Math.min(max, Math.max(120, drag.startHeight + (event.clientY - drag.startY)))
    onResize(next)
  }

  const endResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const startSplit = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const container = splitRef.current
    if (!container) return
    event.preventDefault()
    splitDragRef.current = { rect: container.getBoundingClientRect() }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 合成事件或指针已释放时忽略
    }
  }

  const moveSplit = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = splitDragRef.current
    if (!drag) return
    const next = (event.clientY - drag.rect.top) / drag.rect.height
    setRatio(Math.min(0.85, Math.max(0.15, next)))
  }

  const endSplit = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!splitDragRef.current) return
    splitDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const isOutsideWindow = (event: ReactPointerEvent<HTMLDivElement>): boolean => {
    // clientX/Y 用于判断是否拖出内容区域，screenX/Y 兼容指针捕获后坐标不再更新的情况
    const outsideX =
      event.clientX < -OUTSIDE_MARGIN ||
      event.clientX > window.innerWidth + OUTSIDE_MARGIN ||
      event.screenX < window.screenX ||
      event.screenX > window.screenX + window.outerWidth
    const outsideY =
      event.clientY < -OUTSIDE_MARGIN ||
      event.clientY > window.innerHeight + OUTSIDE_MARGIN ||
      event.screenY < window.screenY ||
      event.screenY > window.screenY + window.outerHeight
    return outsideX || outsideY
  }

  const startDetach = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (locked || !onDetach || collapsed || event.button !== 0) return
    if (
      (event.target as HTMLElement).closest(
        'button,select,input,textarea,a,.drag-grip,.widget-lock'
      )
    )
      return
    event.currentTarget.setPointerCapture(event.pointerId)
    detachRef.current = { fired: false }
  }

  const moveDetach = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = detachRef.current
    if (!drag || drag.fired || !onDetach) return
    if (!isOutsideWindow(event)) return
    drag.fired = true
    onDetach({ x: event.screenX, y: event.screenY })
  }

  const endDetach = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = detachRef.current
    if (!drag) return
    // 指针移出窗口后可能收不到 move 事件，抬起时再判定一次
    if (!drag.fired && onDetach && isOutsideWindow(event)) {
      drag.fired = true
      onDetach({ x: event.screenX, y: event.screenY })
    }
    detachRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const popOut = (): void => {
    if (locked || !onDetach) return
    onDetach({
      x: window.screenX + Math.round(window.outerWidth / 2),
      y: window.screenY + 80
    })
  }

  const emptyText =
    dirEntries.length > 0 && hasFilter
      ? '没有匹配的消息，可调整搜索或筛选条件。'
      : dir === 'in'
        ? paused
          ? '已暂停，点击 ▶ 继续记录。'
          : monitoring
            ? '监听中，等待输入消息…'
            : '请选择输入设备，即可查看收到的 MIDI 消息。'
        : paused
          ? '已暂停，点击 ▶ 继续记录。'
          : '暂无输出消息。'

  return (
    <section
      className={`monitor monitor-card${collapsed ? ' is-collapsed' : ''}${
        fillWindow ? ' is-fill' : ''
      }`}
      style={collapsed || fillWindow ? undefined : { height }}
    >
      <div
        className="monitor-head"
        onPointerDown={onDetach ? startDetach : undefined}
        onPointerMove={onDetach ? moveDetach : undefined}
        onPointerUp={onDetach ? endDetach : undefined}
        onPointerCancel={onDetach ? endDetach : undefined}
      >
        <DragGrip title={`拖动调整${dir === 'in' ? '输入' : '输出'}监视器位置`} />
        <div
          className={`monitor-title${onDetach && !collapsed ? ' is-detachable' : ''}`}
          title={
            onDetach && !collapsed ? '拖动标题到窗口外，或点击弹出按钮，可独立成窗' : undefined
          }
        >
          <span className={`dir-badge dir-${dir}`}>{dir.toUpperCase()}</span>
          <h2>{dir === 'in' ? '输入' : '输出'}</h2>
          <span className="monitor-count">
            {filtered.length}
            {filtered.length !== dirEntries.length ? ` / ${dirEntries.length}` : ''}
          </span>
        </div>
        {paused && <span className="paused-badge">暂停</span>}

        {!collapsed && (
          <div className="monitor-filter" ref={filterRef}>
            <button
              type="button"
              className={`pane-filter monitor-filter-btn${filterOpen ? ' is-open' : ''}`}
              onClick={() => (filterOpen ? setFilterOpen(false) : openFilter())}
              title="消息类型过滤，可多选"
              aria-haspopup="true"
              aria-expanded={filterOpen}
            >
              <span className="monitor-filter-label">{filterLabel}</span>
              <ChevronDown size={11} />
            </button>
            {filterOpen && (
              <div
                className="monitor-filter-pop"
                role="group"
                aria-label="消息类型过滤"
                ref={filterPopRef}
                style={filterPos ? { top: filterPos.top, left: filterPos.left } : undefined}
              >
                <button
                  type="button"
                  className="monitor-filter-row"
                  onClick={() => setCategories(allCategories ? [] : [...ALL_CATEGORIES])}
                >
                  <span className={`monitor-filter-check${allCategories ? ' is-on' : ''}`}>
                    {allCategories && <CheckIcon size={10} />}
                  </span>
                  <span>全部</span>
                </button>
                {CATEGORY_OPTIONS.map((option) => {
                  const checked = categories.includes(option.value)
                  return (
                    <button
                      type="button"
                      className="monitor-filter-row"
                      key={option.value}
                      onClick={() => toggleCategory(option.value)}
                    >
                      <span className={`monitor-filter-check${checked ? ' is-on' : ''}`}>
                        {checked && <CheckIcon size={10} />}
                      </span>
                      <span>{option.label}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {!collapsed && (
          <div className="monitor-filter graph-metric" ref={metricRef}>
            <button
              type="button"
              className={`pane-filter monitor-filter-btn${metricOpen ? ' is-open' : ''}`}
              onClick={() => (metricOpen ? setMetricOpen(false) : openMetricPop())}
              title="图形依据的数据类型，可多选叠加"
              aria-haspopup="true"
              aria-expanded={metricOpen}
            >
              <span className="monitor-filter-label">{metricSummary}</span>
              <ChevronDown size={11} />
            </button>
            {metricOpen && (
              <div
                className="monitor-filter-pop graph-metric-pop"
                role="group"
                aria-label="图形数据类型"
                ref={metricPopRef}
                style={metricPos ? { top: metricPos.top, left: metricPos.left } : undefined}
              >
                {GRAPH_PRESETS.map((option) => {
                  const checked = metrics.includes(option.key)
                  return (
                    <button
                      type="button"
                      className="monitor-filter-row"
                      key={option.key}
                      onClick={() => toggleMetric(option.key)}
                    >
                      <span className={`monitor-filter-check${checked ? ' is-on' : ''}`}>
                        {checked && <CheckIcon size={10} />}
                      </span>
                      <span>{option.label}</span>
                    </button>
                  )
                })}
                {extraCcKeys.map((key) => {
                  const checked = metrics.includes(key)
                  return (
                    <button
                      type="button"
                      className="monitor-filter-row"
                      key={key}
                      onClick={() => toggleMetric(key)}
                    >
                      <span className={`monitor-filter-check${checked ? ' is-on' : ''}`}>
                        {checked && <CheckIcon size={10} />}
                      </span>
                      <span>{metricLabel(key)}</span>
                    </button>
                  )
                })}
                <div className="graph-cc-add">
                  <span>CC</span>
                  <input
                    type="number"
                    min={0}
                    max={127}
                    value={customCc}
                    placeholder="0-127"
                    aria-label="CC 控制器编号"
                    title="要添加的 CC 控制器编号（0-127）"
                    onChange={(event) => setCustomCc(event.target.value.replace(/[^\d]/g, ''))}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        addCustomCc()
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={addCustomCc}
                    disabled={customCc === ''}
                    title="把该 CC 编号加入图形"
                  >
                    添加
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="monitor-actions">
          {!collapsed && (
            <>
              {onDetach && !locked && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={popOut}
                  title="弹出为独立窗口"
                >
                  <PopoutIcon size={15} />
                </button>
              )}
              <button
                type="button"
                className={`icon-btn ${paused ? 'is-active' : ''}`}
                onClick={onTogglePause}
                title={paused ? '继续记录' : '暂停记录'}
              >
                {paused ? <PlayIcon size={14} /> : <PauseIcon size={14} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={onClear}
                title="清空记录"
                disabled={entries.length === 0}
              >
                <TrashIcon size={15} />
              </button>
              <div className="export-group">
                <button
                  type="button"
                  className="text-btn"
                  disabled={entries.length === 0}
                  onClick={() => onExport('csv')}
                >
                  CSV
                </button>
                <button
                  type="button"
                  className="text-btn"
                  disabled={entries.length === 0}
                  onClick={() => onExport('json')}
                >
                  JSON
                </button>
              </div>
            </>
          )}
          {onDock && (
            <button
              type="button"
              className="icon-btn"
              onClick={onDock}
              title="收回主窗口"
            >
              <DockIcon size={15} />
            </button>
          )}
          {!fillWindow && (
            <button
              type="button"
              className={`collapse-btn${collapsed ? ' is-collapsed' : ''}`}
              onClick={onToggleCollapse}
              title={collapsed ? '展开监视器' : '收起监视器'}
              aria-expanded={!collapsed}
            >
              {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </button>
          )}
          <WidgetClose />
        </div>
      </div>

      {!collapsed && (
        <div className="monitor-tools">
          <input
            type="search"
            className="monitor-search"
            placeholder="搜索音名 / CC / 十六进制 / 设备"
            aria-label="搜索 MIDI 消息"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <select
            className="pane-filter monitor-channel"
            value={channelFilter}
            aria-label="按通道筛选"
            title="按 MIDI 通道筛选"
            onChange={(event) => setChannelFilter(event.target.value)}
          >
            <option value="all">所有通道</option>
            {CHANNEL_VALUES.map((value) => (
              <option key={value} value={value}>
                Ch {value}
              </option>
            ))}
            <option value="system">系统消息</option>
          </select>
          {devices.length > 1 && (
            <select
              className="pane-filter monitor-device"
              value={activeDevice}
              aria-label="按来源设备筛选"
              title="按来源设备筛选"
              onChange={(event) => setDeviceFilter(event.target.value)}
            >
              <option value="all">所有设备</option>
              {devices.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {dir === 'in' && onToggleMpeInput && (
            <button
              type="button"
              className={`pane-filter monitor-mpe-toggle${mpeInputEnabled ? ' is-on' : ''}`}
              onClick={onToggleMpeInput}
              title={
                mpeInputEnabled
                  ? '关闭 MPE 输入识别'
                  : '开启 MPE 输入识别，实时显示设备发来的 MPE 声部'
              }
              aria-pressed={mpeInputEnabled}
            >
              MPE
            </button>
          )}
        </div>
      )}

      {!collapsed && dirEntries.length > 0 && (
        <div className="monitor-stats">
          <span className="monitor-rate" title={`最近 ${STATS_WINDOW / 1000} 秒平均速率`}>
            {stats.rate.toFixed(stats.rate >= 10 ? 0 : 1)}/s
          </span>
          <span className="monitor-cat-counts">
            {ALL_CATEGORIES.map((category) => {
              const count = stats.counts.get(category) ?? 0
              return (
                <span
                  className={`monitor-stat${count === 0 ? ' is-zero' : ''}`}
                  key={category}
                  title={`${CATEGORY_LABEL[category]} 累计 ${count} 条`}
                >
                  {CATEGORY_SHORT[category]}
                  <b>{count}</b>
                </span>
              )
            })}
          </span>
          <span className="monitor-channels" title="16 通道活跃度（最近 2 秒）">
            {stats.channels.map((count, index) => {
              const level = count === 0 ? 0 : 0.25 + 0.75 * (count / stats.peak)
              return (
                <span
                  className={`monitor-chan${count === 0 ? ' is-idle' : ''}`}
                  key={index}
                  style={count === 0 ? undefined : { opacity: level }}
                  title={`Ch ${index + 1} · ${count} 条 / 2s`}
                />
              )
            })}
          </span>
        </div>
      )}

      {!collapsed &&
        dir === 'in' &&
        mpeInputEnabled &&
        mpeInput &&
        mpeInput.detected && (
          <div className="mpe-in" aria-label="MPE 输入声部">
            <div className="mpe-in-head">
              <span className="mpe-in-tag">MPE IN</span>
              <span className="mpe-in-status">{mpeStatusText(mpeInput)}</span>
              {mpeInput.device && (
                <span className="mpe-in-device" title={mpeInput.device}>
                  {mpeInput.device}
                </span>
              )}
              {mpeInput.lowerPressure > 0 && (
                <span className="mpe-in-master">L 压力 {mpeInput.lowerPressure}</span>
              )}
              {mpeInput.upperPressure > 0 && (
                <span className="mpe-in-master">U 压力 {mpeInput.upperPressure}</span>
              )}
              <span className="mpe-in-count">
                {mpeInput.voices.filter((voice) => !voice.released).length} 声部
              </span>
              <span
                className="mpe-in-actions"
                onPointerDown={(event) => event.stopPropagation()}
              >
                {(mpeInput.lowerMembers > 0 || mpeInput.upperMembers > 0) && (
                  <button
                    type="button"
                    className="mpe-in-btn"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation()
                      onSyncMpeConfig?.()
                    }}
                    title="把设备的成员数与弯音范围同步为 MPE 输出配置"
                  >
                    同步配置
                  </button>
                )}
                <button
                  type="button"
                  className="mpe-in-btn"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation()
                    onClearMpeVoices?.()
                  }}
                  title="清空已识别的声部（设备异常时的残留音）"
                >
                  清空
                </button>
              </span>
            </div>
            {mpeInput.voices.length === 0 ? (
              <div className="mpe-in-empty">等待按下的 MPE 音符…</div>
            ) : (
              <div className="mpe-in-voices">
                {mpeInput.voices.map((voice) => {
                  const bendWidth = Math.min(50, (Math.abs(voice.bend) / 8192) * 50)
                  const bendStyle =
                    voice.bend >= 0
                      ? { left: '50%', width: `${bendWidth}%` }
                      : { right: '50%', width: `${bendWidth}%` }
                  return (
                    <div
                      className={`mpe-voice${voice.released ? ' is-released' : ''}`}
                      key={voice.channel}
                    >
                      <div className="mpe-voice-head">
                        <b>{noteName(voice.note)}</b>
                        <span className="mpe-voice-ch">CH{voice.channel}</span>
                        {voice.zone && (
                          <span className={`mpe-voice-zone is-${voice.zone}`}>
                            {voice.zone === 'lower' ? 'L' : 'U'}
                          </span>
                        )}
                        <span className="mpe-voice-vel">vel {voice.velocity}</span>
                      </div>
                      <div className="mpe-voice-row">
                        <span>Pressure</span>
                        <i className="mpe-voice-bar is-pressure">
                          <b style={{ width: `${(voice.pressure / 127) * 100}%` }} />
                        </i>
                        <em>{voice.pressure}</em>
                      </div>
                      <div className="mpe-voice-row">
                        <span>Slide</span>
                        <i className="mpe-voice-bar is-slide">
                          <b style={{ width: `${(voice.slide / 127) * 100}%` }} />
                        </i>
                        <em>{voice.slide}</em>
                      </div>
                      <div className="mpe-voice-row">
                        <span>Bend</span>
                        <i className="mpe-voice-bar is-bend">
                          <b style={bendStyle} />
                          <s />
                        </i>
                        <em>{bendText(voice.bend, voice.bendRange)}</em>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

      {!collapsed && (
        <>
          <div className="monitor-split" ref={splitRef}>
            <div
              className="monitor-body"
              ref={listRef}
              style={{ flex: `${ratio} 1 0` }}
              onScroll={handleScroll}
            >
              {filtered.length === 0 ? (
                <div className="monitor-empty">{emptyText}</div>
              ) : (
                filtered.map((entry) => {
                  const expanded = expandedId === entry.id
                  return (
                    <Fragment key={entry.id}>
                      <div
                        className={`log-row${expanded ? ' is-expanded' : ''}`}
                        role="button"
                        tabIndex={0}
                        title="点击展开逐字节解析"
                        onClick={() => setExpandedId(expanded ? null : entry.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setExpandedId(expanded ? null : entry.id)
                          }
                        }}
                      >
                        <span className="log-time">{formatTime(entry.time)}</span>
                        <span className="log-tag" style={{ color: entry.parsed.tone }}>
                          {entry.parsed.label}
                        </span>
                        <span className="log-summary">
                          {entry.parsed.summary || `${entry.bytes.length} 字节`}
                        </span>
                        <span className="log-hex" title={toHex(entry.bytes)}>
                          {toHex(entry.bytes)}
                        </span>
                      </div>
                      {expanded && (
                        <div className="log-detail">
                          <div className="log-detail-head">
                            <span className="log-detail-title">
                              逐字节解析
                              {entry.device ? ` · ${entry.device}` : ''}
                            </span>
                            {flash?.id === entry.id && (
                              <span className="log-flash">{flash.text}</span>
                            )}
                            <button
                              type="button"
                              className="log-detail-btn"
                              onClick={(event) => {
                                event.stopPropagation()
                                copyHex(entry)
                              }}
                            >
                              复制 HEX
                            </button>
                            {onResend && (
                              <button
                                type="button"
                                className="log-detail-btn"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  resend(entry)
                                }}
                              >
                                原样重发
                              </button>
                            )}
                          </div>
                          <ol className="log-bytes">
                            {entry.bytes.map((byte, index) => (
                              <li className="log-byte" key={index}>
                                <span className="log-byte-index">{index}</span>
                                <code className="log-byte-hex">
                                  {byte.toString(16).padStart(2, '0').toUpperCase()}
                                </code>
                                <span className="log-byte-dec">{byte}</span>
                                <span className="log-byte-bits">
                                  {byte.toString(2).padStart(8, '0')}
                                </span>
                                <span className="log-byte-label">{byteLabel(entry, index)}</span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </Fragment>
                  )
                })
              )}
              {!stick && filtered.length > 0 && (
                <button type="button" className="jump-latest" onClick={jumpToLatest}>
                  跳到最新 ↓
                </button>
              )}
            </div>

            <div
              className="monitor-splitter"
              role="separator"
              aria-orientation="horizontal"
              aria-label="拖动调整日志与图形高度"
              title="拖动调整日志与图形的高度比例，双击恢复默认"
              onPointerDown={startSplit}
              onPointerMove={moveSplit}
              onPointerUp={endSplit}
              onPointerCancel={endSplit}
              onDoubleClick={() => setRatio(0.55)}
            />

            <div className="monitor-graph" style={{ flex: `${1 - ratio} 1 0` }}>
              {series.length > 1 && (
                <div className="graph-legend">
                  {series.map((item, index) => (
                    <span className="graph-legend-item" key={item.key}>
                      <i
                        style={{ background: SERIES_PALETTE[index % SERIES_PALETTE.length] }}
                      />
                      {metricLabel(item.key)}
                    </span>
                  ))}
                </div>
              )}
              <MonitorWaveform
                entries={filtered}
                series={series}
                paused={paused || graphPaused}
                keyBaseNote={keyBaseNote}
              />
              <button
                type="button"
                className={`graph-pause${graphPaused ? ' is-paused' : ''}`}
                onClick={() => setGraphPaused((value) => !value)}
                disabled={paused}
                title={
                  paused
                    ? '记录已暂停，图形随记录一起冻结'
                    : graphPaused
                      ? '继续滚动图形'
                      : '暂停图形滚动，便于分析当前接收到的点位'
                }
                aria-pressed={graphPaused}
              >
                {graphPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
              </button>
            </div>
          </div>

          {!fillWindow && !locked && (
            <div
              className="monitor-resizer"
              role="separator"
              aria-orientation="horizontal"
              aria-label="拖动调整监视器高度"
              title="拖动调整高度，双击恢复默认"
              onPointerDown={startResize}
              onPointerMove={moveResize}
              onPointerUp={endResize}
              onPointerCancel={endResize}
              onDoubleClick={() => onResize(defaultMonitorHeight())}
            />
          )}
        </>
      )}
    </section>
  )
}
