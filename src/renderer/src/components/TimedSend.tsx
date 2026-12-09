import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { parseBytes, parseHexInput, toHex } from '../lib/midi'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { ChevronDown, ChevronUp } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface TimedSendConfig {
  text: string
  rate: number
  count: number
}

const DEFAULTS: TimedSendConfig = { text: 'FE', rate: 30, count: 0 }
const MAX_RATE = 1000
const MAX_COUNT = 1000000

function loadConfig(): TimedSendConfig {
  const stored = loadJSON<Partial<TimedSendConfig>>(STORAGE_KEYS.timed, {})
  return {
    text: typeof stored.text === 'string' ? stored.text : DEFAULTS.text,
    rate:
      typeof stored.rate === 'number' && Number.isFinite(stored.rate)
        ? Math.min(MAX_RATE, Math.max(1, Math.round(stored.rate)))
        : DEFAULTS.rate,
    count:
      typeof stored.count === 'number' && Number.isFinite(stored.count)
        ? Math.min(MAX_COUNT, Math.max(0, Math.round(stored.count)))
        : DEFAULTS.count
  }
}

interface TimedSendProps {
  collapsed: boolean
  onSend: (bytes: number[]) => boolean
  onNotify?: (text: string) => void
  onToggleCollapse: () => void
}

export function TimedSend({ collapsed, onSend, onNotify, onToggleCollapse }: TimedSendProps) {
  const initial = useRef(loadConfig()).current
  const [text, setText] = useState(initial.text)
  const [rate, setRate] = useState(initial.rate)
  const [count, setCount] = useState(initial.count)
  const [running, setRunning] = useState(false)
  const [sent, setSent] = useState(0)
  const [measured, setMeasured] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const parsed = parseHexInput(text, true)
  const bytes = parsed.error ? [] : parsed.bytes
  const disabled = Boolean(parsed.error) || bytes.length === 0
  const intervalMs = Math.max(1, Math.round(1000 / rate))
  const preview = bytes.length > 0 ? parseBytes(bytes) : null

  const runningRef = useRef(false)
  const sentRef = useRef(0)
  const startedRef = useRef(0)
  const bytesRef = useRef<number[]>(bytes)
  const countRef = useRef(count)
  const onSendRef = useRef(onSend)
  bytesRef.current = bytes
  countRef.current = count
  onSendRef.current = onSend

  useEffect(() => {
    saveJSON(STORAGE_KEYS.timed, { text, rate, count })
  }, [text, rate, count])

  // 卸载时确保定时器不再继续
  useEffect(() => {
    return () => {
      runningRef.current = false
    }
  }, [])

  const stop = useCallback(() => {
    runningRef.current = false
    setRunning(false)
    const seconds = (performance.now() - startedRef.current) / 1000
    setSent(sentRef.current)
    setMeasured(seconds > 0 ? sentRef.current / seconds : 0)
  }, [])

  const start = (): void => {
    if (disabled) {
      setError(parsed.error ?? '请先输入有效的消息字节')
      return
    }
    setError(null)
    sentRef.current = 0
    startedRef.current = performance.now()
    setSent(0)
    setMeasured(0)
    runningRef.current = true
    setRunning(true)
    onNotify?.(`开始定时发送 ${toHex(bytes)} · ${rate} 条/秒`)
  }

  const handleStop = (): void => {
    const total = sentRef.current
    stop()
    onNotify?.(`已停止，共发送 ${total} 条`)
  }

  // 定时发送：按频率逐条发送，达到次数后自动停止
  useEffect(() => {
    if (!running) return
    const period = Math.max(1, Math.round(1000 / rate))
    const id = window.setInterval(() => {
      if (!runningRef.current) return
      const limit = countRef.current
      if (limit > 0 && sentRef.current >= limit) {
        stop()
        return
      }
      const payload = bytesRef.current
      if (payload.length === 0) {
        setError('没有可发送的字节')
        stop()
        return
      }
      if (!onSendRef.current(payload)) {
        setError('未选择输出设备，已自动停止')
        stop()
        return
      }
      sentRef.current += 1
    }, period)
    return () => window.clearInterval(id)
  }, [running, rate, stop])

  // 计数与实测频率每 250ms 刷新一次，避免每条消息都触发渲染
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => {
      setSent(sentRef.current)
      const seconds = (performance.now() - startedRef.current) / 1000
      setMeasured(seconds > 0 ? sentRef.current / seconds : 0)
    }, 250)
    return () => window.clearInterval(id)
  }, [running])

  const sendOnce = (): void => {
    if (disabled) return
    if (onSend(bytes)) {
      setError(null)
    } else {
      setError('未选择输出设备')
    }
  }

  return (
    <article
      className={`msg-card timed-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-system)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>TIMED SEND</h3>
          <span className="msg-short">定时发送</span>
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
        <div className="timed-body">
          <textarea
            className="timed-input"
            rows={2}
            spellCheck={false}
            value={text}
            placeholder="例如：FE（Active Sensing）或 90 3C 64"
            aria-label="要定时发送的消息字节"
            onChange={(event) => setText(event.target.value)}
          />

          <div className={`timed-preview${parsed.error ? ' is-error' : ''}`}>
            {parsed.error ? (
              parsed.error
            ) : preview ? (
              <>
                <span>{toHex(bytes)}</span>
                <span className="timed-preview-label">{preview.label}</span>
              </>
            ) : (
              '输入字节后显示解析结果'
            )}
          </div>

          <div className="timed-grid">
            <label className="timed-field">
              频率（条/秒）
              <input
                type="number"
                min={1}
                max={MAX_RATE}
                value={rate}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  if (Number.isFinite(next) && next >= 1) setRate(Math.min(MAX_RATE, Math.round(next)))
                }}
              />
            </label>
            <label className="timed-field">
              次数（0 = 不限）
              <input
                type="number"
                min={0}
                max={MAX_COUNT}
                value={count}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  if (Number.isFinite(next) && next >= 0) setCount(Math.min(MAX_COUNT, Math.round(next)))
                }}
              />
            </label>
          </div>

          <div className="timed-actions">
            <button
              type="button"
              className={`rec-btn${running ? ' is-stop' : ''}`}
              onClick={running ? handleStop : start}
              disabled={!running && disabled}
            >
              {running ? '停止' : '开始发送'}
            </button>
            <button type="button" className="text-btn" onClick={sendOnce} disabled={disabled}>
              发送一次
            </button>
          </div>

          <div className="timed-stats">
            <span className={running ? 'is-live' : ''}>{running ? '运行中' : '已停止'}</span>
            <span>已发 {sent} 条</span>
            <span>实测 {measured.toFixed(1)} 条/秒</span>
            <span>间隔 {intervalMs} ms</span>
          </div>

          {error && <p className="timed-error">{error}</p>}

          <p className="timed-hint">
            消息直接发到顶部 OUT 选中的设备。0xFE 是 Active Sensing；次数填 0 表示一直循环到点停止。
            高频发送不写入监视器日志，避免刷屏。
          </p>
        </div>
      )}
    </article>
  )
}
