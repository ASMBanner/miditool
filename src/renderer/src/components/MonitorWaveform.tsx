import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { formatTime, keyHue } from '../lib/midi'
import type { LogEntry } from '../lib/midi'

const WINDOW_MS = 6000
const MAX_POINTS = 320
const GUTTER = 30
const TOP_PAD = 8
const BOTTOM_PAD = 8
const POINT_R = 2.8
const HIT_R = 10

interface PlotPoint {
  entry: LogEntry
  velocity: number
  x: number
  y: number
  color: string
}

interface HoverState {
  entry: LogEntry
  left: number
  top: number
  below: boolean
}

function resolveColor(tone: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(tone.trim())
  if (!match) return tone
  const value = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim()
  return value || '#98a3b6'
}

export type GraphMetric = 'velocity' | 'at' | 'pitch' | 'note' | 'program' | 'cc'

/** 按所选数据类型取 0-127 的数值画点 */
function valueOf(entry: LogEntry, metric: GraphMetric, ccNumber: number): number | null {
  const [status = 0, d1 = 0, d2 = 0] = entry.bytes
  if (status < 0x80 || status >= 0xf0) return null
  const kind = status & 0xf0
  switch (metric) {
    case 'velocity':
      return kind === 0x90 && d2 > 0 ? d2 : null
    case 'at':
      if (kind === 0xa0) return d2
      if (kind === 0xd0) return d1
      return null
    case 'pitch':
      // 14 位弯音（-8192 ~ 8191）归一化到 0-127
      return kind === 0xe0 ? Math.round((((d2 << 7) | d1) / 16383) * 127) : null
    case 'note':
      if (kind === 0x90 && d2 > 0) return d1
      if (kind === 0x80) return d1
      return null
    case 'program':
      return kind === 0xc0 ? d1 : null
    case 'cc':
      return kind === 0xb0 && d1 === ccNumber ? d2 : null
    default:
      return null
  }
}

/** 取消息对应的音符（Note On/Off、复音触后），用于按键盘颜色着色 */
function noteOf(entry: LogEntry): number | null {
  const [status = 0, d1 = 0, d2 = 0] = entry.bytes
  const kind = status & 0xf0
  if (kind === 0x90 && d2 > 0) return d1
  if (kind === 0x80) return d1
  if (kind === 0xa0) return d1
  return null
}

interface MonitorWaveformProps {
  entries: LogEntry[]
  metric: GraphMetric
  ccNumber: number
  paused: boolean
  keyBaseNote: number
}

export function MonitorWaveform({
  entries,
  metric,
  ccNumber,
  paused,
  keyBaseNote
}: MonitorWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const metricRef = useRef(metric)
  metricRef.current = metric
  const ccRef = useRef(ccNumber)
  ccRef.current = ccNumber
  const keyBaseRef = useRef(keyBaseNote)
  keyBaseRef.current = keyBaseNote
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  // 暂停时冻结时间基准；恢复后直接回到真实时间，保证新到消息立即出现在右端
  const frozenAtRef = useRef<number | null>(null)
  const colorCache = useRef(new Map<string, string>())
  const pointsRef = useRef<PlotPoint[]>([])
  const hoverRef = useRef<HoverState | null>(null)
  const [hover, setHover] = useState<HoverState | null>(null)
  hoverRef.current = hover

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const resize = (): void => {
      const rect = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(rect.width * dpr))
      canvas.height = Math.max(1, Math.round(rect.height * dpr))
    }
    resize()
    const observer = new ResizeObserver(resize)
    if (canvas.parentElement) observer.observe(canvas.parentElement)

    let frame = 0
    const draw = (): void => {
      frame = requestAnimationFrame(draw)
      // 尺寸取自实际像素缓冲，避免 clientWidth 取整后最右/最下一列清不掉
      const w = canvas.width / dpr
      const h = canvas.height / dpr
      if (w <= 0 || h <= 0) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      const plotW = Math.max(1, w - GUTTER)
      const plotH = Math.max(1, h - TOP_PAD - BOTTOM_PAD)
      const yOf = (value: number): number => TOP_PAD + (1 - value / 127) * plotH
      const xOf = (age: number): number => GUTTER + (1 - age / WINDOW_MS) * plotW

      // 左侧 0-127 刻度与水平参考线（高度不足时减少刻度，避免拥挤）
      const ticks = plotH >= 90 ? [127, 96, 64, 32, 0] : [127, 64, 0]
      ctx.font = '9px -apple-system, system-ui, sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      for (const tick of ticks) {
        const y = yOf(tick)
        ctx.fillStyle = 'rgba(255, 255, 255, 0.34)'
        ctx.fillText(String(tick), GUTTER - 7, y)
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(GUTTER, y)
        ctx.lineTo(w, y)
        ctx.stroke()
      }

      // 每秒一条竖向时间线
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.035)'
      const columns = WINDOW_MS / 1000
      for (let i = 1; i < columns; i++) {
        const x = GUTTER + (i / columns) * plotW
        ctx.beginPath()
        ctx.moveTo(x, TOP_PAD)
        ctx.lineTo(x, h - BOTTOM_PAD)
        ctx.stroke()
      }

      const realNow = Date.now()
      if (pausedRef.current) {
        if (frozenAtRef.current === null) frozenAtRef.current = realNow
      } else {
        frozenAtRef.current = null
      }
      const now = frozenAtRef.current ?? realNow
      const list = entriesRef.current
      const activeMetric = metricRef.current
      const activeCc = ccRef.current
      const points: PlotPoint[] = []
      for (let i = list.length - 1; i >= 0 && points.length < MAX_POINTS; i--) {
        const entry = list[i]
        const age = now - entry.time
        if (age > WINDOW_MS) break
        if (age < 0) continue
        const value = valueOf(entry, activeMetric, activeCc)
        if (value === null) continue
        // 音高类图形沿用钢琴琴键的彩虹色，颜色即可对应到具体音高
        const note =
          activeMetric === 'velocity' || activeMetric === 'at' || activeMetric === 'note'
            ? noteOf(entry)
            : null
        let color: string
        if (note !== null) {
          color = `hsl(${Math.round(keyHue(note, keyBaseRef.current))} 78% 72%)`
        } else {
          const tone = entry.parsed.tone
          let cached = colorCache.current.get(tone)
          if (!cached) {
            cached = resolveColor(tone)
            colorCache.current.set(tone, cached)
          }
          color = cached
        }
        points.push({ entry, velocity: value, x: xOf(age), y: yOf(value), color })
      }
      pointsRef.current = points

      const hovered = hoverRef.current
      for (const point of points) {
        const isHovered = hovered?.entry.id === point.entry.id
        if (isHovered) {
          ctx.beginPath()
          ctx.arc(point.x, point.y, POINT_R + 2.4, 0, Math.PI * 2)
          ctx.fillStyle = 'rgba(255, 255, 255, 0.16)'
          ctx.fill()
        }
        ctx.beginPath()
        ctx.arc(point.x, point.y, isHovered ? POINT_R + 0.6 : POINT_R, 0, Math.PI * 2)
        ctx.fillStyle = point.color
        ctx.globalAlpha = isHovered ? 1 : 0.85
        ctx.fill()
        ctx.globalAlpha = 1
      }

      // 悬停的点已被时间滚出窗口时收起提示
      if (hovered && !points.some((point) => point.entry.id === hovered.entry.id)) {
        setHover(null)
      }
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    const mx = event.clientX - rect.left
    const my = event.clientY - rect.top
    let best: PlotPoint | null = null
    let bestDistance = HIT_R * HIT_R
    for (const point of pointsRef.current) {
      const dx = point.x - mx
      const dy = point.y - my
      const distance = dx * dx + dy * dy
      if (distance <= bestDistance) {
        bestDistance = distance
        best = point
      }
    }
    if (!best) {
      if (hoverRef.current) setHover(null)
      return
    }
    if (hoverRef.current?.entry.id === best.entry.id) return
    // 左右留出半个提示框的宽度，靠近边缘时不裁切
    const edge = Math.min(92, rect.width / 2)
    const left = Math.min(rect.width - edge, Math.max(edge, best.x))
    // 靠近顶部时提示改到点的下方，避免被监视器裁掉
    const below = best.y < 64
    setHover({
      entry: best.entry,
      left,
      top: below ? best.y + 12 : best.y - 8,
      below
    })
  }

  const handlePointerLeave = (): void => {
    if (hoverRef.current) setHover(null)
  }

  return (
    <div className="monitor-wave">
      <canvas
        ref={canvasRef}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        style={hover ? { cursor: 'pointer' } : undefined}
      />
      {hover && (
        <div
          className={`wave-tip${hover.below ? ' is-below' : ''}`}
          style={{ left: hover.left, top: hover.top }}
        >
          <div className="wave-tip-label">{hover.entry.parsed.label}</div>
          <div className="wave-tip-summary">{hover.entry.parsed.summary}</div>
          <div className="wave-tip-meta">{formatTime(hover.entry.time)}</div>
        </div>
      )}
    </div>
  )
}
