import { useEffect, useMemo, useRef, useState } from 'react'
import { saveTextFile } from '../lib/files'
import { onMidiIn } from '../lib/midiBus'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { DragGrip, WidgetClose, useWidgetDragStart } from './Widget'

interface Props {
  collapsed: boolean
  onToggleCollapse: () => void
  onSend: (bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  onNotify: (text: string) => void
}

interface BenchConfig {
  channel: number
  probe: 'note' | 'cc' | 'clock' | 'identity'
  note: number
  cc: number
  ccValue: number
  count: number
  interval: number
  timeout: number
}

interface Stats {
  received: number
  lost: number
  min: number
  max: number
  avg: number
  median: number
  p95: number
  jitter: number
}

const DEFAULT_CONFIG: BenchConfig = {
  channel: 1,
  probe: 'note',
  note: 60,
  cc: 64,
  ccValue: 127,
  count: 200,
  interval: 10,
  timeout: 150
}

const EMPTY_STATS: Stats = {
  received: 0,
  lost: 0,
  min: 0,
  max: 0,
  avg: 0,
  median: 0,
  p95: 0,
  jitter: 0
}

function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)))
  return sorted[index]
}

function computeStats(samples: Array<number | null>): Stats {
  const values = samples.filter((value): value is number => typeof value === 'number')
  const lost = samples.length - values.length
  if (values.length === 0) return { ...EMPTY_STATS, lost }
  const sorted = [...values].sort((a, b) => a - b)
  const sum = values.reduce((acc, value) => acc + value, 0)
  const avg = sum / values.length
  const variance = values.reduce((acc, value) => acc + (value - avg) ** 2, 0) / values.length
  return {
    received: values.length,
    lost,
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
    avg,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    jitter: Math.sqrt(variance)
  }
}

function sameBytes(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function fmt(value: number): string {
  return value.toFixed(2)
}

export function BenchCard({ collapsed, onToggleCollapse, onSend, onNotify }: Props) {
  const dragStart = useWidgetDragStart()
  const [config, setConfig] = useState<BenchConfig>(() =>
    loadJSON<BenchConfig>(STORAGE_KEYS.bench, DEFAULT_CONFIG)
  )
  const [running, setRunning] = useState(false)
  const [samples, setSamples] = useState<Array<number | null>>([])
  const [error, setError] = useState('')

  const runningRef = useRef(false)
  const pendingRef = useRef<{ bytes: number[]; at: number; timer: number } | null>(null)
  const nextTimerRef = useRef<number | null>(null)
  const samplesRef = useRef<Array<number | null>>([])
  const configRef = useRef(config)
  configRef.current = config

  useEffect(() => saveJSON(STORAGE_KEYS.bench, config), [config])

  const probeBytes = (cfg: BenchConfig): number[] => {
    const status = 0xb0 | (Math.max(1, Math.min(16, cfg.channel)) - 1)
    if (cfg.probe === 'cc') return [status, cfg.cc, cfg.ccValue]
    if (cfg.probe === 'clock') return [0xf8]
    if (cfg.probe === 'identity') return [0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7]
    return [0x90 | (Math.max(1, Math.min(16, cfg.channel)) - 1), cfg.note, 100]
  }

  const finish = () => {
    runningRef.current = false
    setRunning(false)
    if (pendingRef.current) {
      window.clearTimeout(pendingRef.current.timer)
      pendingRef.current = null
    }
    if (nextTimerRef.current !== null) {
      window.clearTimeout(nextTimerRef.current)
      nextTimerRef.current = null
    }
  }

  const record = (rtt: number | null) => {
    samplesRef.current = [...samplesRef.current, rtt]
    setSamples(samplesRef.current)
    if (samplesRef.current.length >= configRef.current.count) {
      finish()
    }
  }

  const scheduleNext = () => {
    if (!runningRef.current) return
    if (samplesRef.current.length >= configRef.current.count) {
      finish()
      return
    }
    const cfg = configRef.current
    nextTimerRef.current = window.setTimeout(() => {
      nextTimerRef.current = null
      if (!runningRef.current) return
      const bytes = probeBytes(cfg)
      const ok = onSend(bytes, { silent: true })
      if (!ok) {
        setError('未选择输出设备，无法发送探测消息')
        finish()
        return
      }
      const timer = window.setTimeout(() => {
        if (!pendingRef.current) return
        pendingRef.current = null
        record(null)
        scheduleNext()
      }, cfg.timeout)
      pendingRef.current = { bytes, at: performance.now(), timer }
    }, cfg.interval)
  }

  useEffect(() => {
    const off = onMidiIn((bytes) => {
      const pending = pendingRef.current
      if (!runningRef.current || !pending) return
      if (configRef.current.probe === 'identity') {
        // Identity Request 的回复是 Identity Reply，字节与请求不同；
        // 设备只对 SysEx 请求应答，因此这里收到任意 SysEx 即视为响应。
        if (bytes[0] !== 0xf0) return
      } else if (!sameBytes(pending.bytes, bytes)) {
        return
      }
      window.clearTimeout(pending.timer)
      pendingRef.current = null
      const rtt = performance.now() - pending.at
      record(rtt)
      scheduleNext()
    })
    return () => {
      off()
      finish()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const start = () => {
    if (running) return
    setError('')
    samplesRef.current = []
    setSamples([])
    runningRef.current = true
    setRunning(true)
    scheduleNext()
  }

  const stop = () => {
    finish()
  }

  const stats = useMemo(() => computeStats(samples), [samples])
  const progress = config.count > 0 ? Math.min(100, (samples.length / config.count) * 100) : 0
  const lossRate =
    samples.length > 0 ? (stats.lost / samples.length) * 100 : 0

  const exportReport = async () => {
    const report = {
      type: 'midi-loopback-benchmark',
      at: new Date().toISOString(),
      config,
      result: {
        sent: samples.length,
        received: stats.received,
        lost: stats.lost,
        lossRate,
        rttMs: {
          min: stats.min,
          avg: stats.avg,
          median: stats.median,
          p95: stats.p95,
          max: stats.max
        },
        jitterMs: stats.jitter
      },
      samples
    }
    const ok = await saveTextFile('midi-benchmark.json', JSON.stringify(report, null, 2), 'json')
    if (ok) onNotify('基准报告已导出')
  }

  return (
    <div className="msg-card rd-card" style={{ ['--tone' as string]: 'var(--c-pitch)' }}>
      <header className="msg-card-head">
        <button
          type="button"
          className="collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <span className="tone-dot" />
        <div className="msg-heading is-draggable" onPointerDown={dragStart ?? undefined}>
          <DragGrip />
          <h2>延迟基准</h2>
          <span className="msg-short">BENCH</span>
        </div>
        <div className="msg-card-tools">
          <span className={`rd-count mono${running ? ' is-live' : ''}`}>
            {samples.length}/{config.count}
          </span>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="timed-body rd-body">
          <div className="rd-toolbar">
            <label className="timed-field">
              <span>探测消息</span>
              <select
                className="timed-input"
                value={config.probe}
                disabled={running}
                onChange={(event) =>
                  setConfig((prev) => ({ ...prev, probe: event.target.value as BenchConfig['probe'] }))
                }
              >
                <option value="note">Note On</option>
                <option value="cc">Control Change</option>
                <option value="clock">Timing Clock</option>
                <option value="identity">Identity Request</option>
              </select>
            </label>
            <label className="timed-field">
              <span>通道</span>
              <input
                className="timed-input mono"
                type="number"
                min={1}
                max={16}
                value={config.channel}
                disabled={running || config.probe === 'clock' || config.probe === 'identity'}
                onChange={(event) =>
                  setConfig((prev) => ({
                    ...prev,
                    channel: Math.max(1, Math.min(16, Number(event.target.value) || 1))
                  }))
                }
              />
            </label>
            {config.probe === 'note' && (
              <label className="timed-field">
                <span>Note</span>
                <input
                  className="timed-input mono"
                  type="number"
                  min={0}
                  max={127}
                  value={config.note}
                  disabled={running}
                  onChange={(event) =>
                    setConfig((prev) => ({ ...prev, note: Math.max(0, Math.min(127, Number(event.target.value) || 0)) }))
                  }
                />
              </label>
            )}
            {config.probe === 'cc' && (
              <>
                <label className="timed-field">
                  <span>CC</span>
                  <input
                    className="timed-input mono"
                    type="number"
                    min={0}
                    max={127}
                    value={config.cc}
                    disabled={running}
                    onChange={(event) =>
                      setConfig((prev) => ({ ...prev, cc: Math.max(0, Math.min(127, Number(event.target.value) || 0)) }))
                    }
                  />
                </label>
                <label className="timed-field">
                  <span>Value</span>
                  <input
                    className="timed-input mono"
                    type="number"
                    min={0}
                    max={127}
                    value={config.ccValue}
                    disabled={running}
                    onChange={(event) =>
                      setConfig((prev) => ({
                        ...prev,
                        ccValue: Math.max(0, Math.min(127, Number(event.target.value) || 0))
                      }))
                    }
                  />
                </label>
              </>
            )}
            <label className="timed-field">
              <span>次数</span>
              <input
                className="timed-input mono"
                type="number"
                min={10}
                max={20000}
                value={config.count}
                disabled={running}
                onChange={(event) =>
                  setConfig((prev) => ({ ...prev, count: Math.max(10, Math.min(20000, Number(event.target.value) || 10)) }))
                }
              />
            </label>
            <label className="timed-field">
              <span>间隔 ms</span>
              <input
                className="timed-input mono"
                type="number"
                min={0}
                max={1000}
                value={config.interval}
                disabled={running}
                onChange={(event) =>
                  setConfig((prev) => ({ ...prev, interval: Math.max(0, Math.min(1000, Number(event.target.value) || 0)) }))
                }
              />
            </label>
            <label className="timed-field">
              <span>超时 ms</span>
              <input
                className="timed-input mono"
                type="number"
                min={10}
                max={5000}
                value={config.timeout}
                disabled={running}
                onChange={(event) =>
                  setConfig((prev) => ({ ...prev, timeout: Math.max(10, Math.min(5000, Number(event.target.value) || 10)) }))
                }
              />
            </label>
            <div className="timed-actions">
              {!running ? (
                <button type="button" className="rec-btn" onClick={start}>
                  开始
                </button>
              ) : (
                <button type="button" className="rec-btn is-stop" onClick={stop}>
                  停止
                </button>
              )}
              <button type="button" className="text-btn" onClick={exportReport} disabled={samples.length === 0}>
                导出报告
              </button>
            </div>
          </div>

          <div className="rd-progress">
            <div className="rd-progress-bar" style={{ width: `${progress}%` }} />
          </div>

          <div className="rd-stats">
            <div className="rd-stat">
              <span>收到</span>
              <strong className="mono">{stats.received}</strong>
            </div>
            <div className="rd-stat">
              <span>丢包</span>
              <strong className="mono">{stats.lost}</strong>
            </div>
            <div className="rd-stat">
              <span>丢包率</span>
              <strong className="mono">{fmt(lossRate)}%</strong>
            </div>
            <div className="rd-stat">
              <span>平均 RTT</span>
              <strong className="mono">{fmt(stats.avg)} ms</strong>
            </div>
            <div className="rd-stat">
              <span>中位数</span>
              <strong className="mono">{fmt(stats.median)} ms</strong>
            </div>
            <div className="rd-stat">
              <span>P95</span>
              <strong className="mono">{fmt(stats.p95)} ms</strong>
            </div>
            <div className="rd-stat">
              <span>抖动</span>
              <strong className="mono">{fmt(stats.jitter)} ms</strong>
            </div>
            <div className="rd-stat">
              <span>最小 / 最大</span>
              <strong className="mono">
                {fmt(stats.min)} / {fmt(stats.max)} ms
              </strong>
            </div>
          </div>

          {error && <div className="timed-error">{error}</div>}
          <div className="timed-hint">
            把 OUT 接到 IN 形成物理回环后，每发一条探测消息，等待输入收到完全相同的字节并计算往返时间。设备收到外部 Note/CC/Clock 后不会原样回发，这类消息必须接回环；Identity Request 例外，设备会直接回 Identity Reply，无需回环。超时计为丢包。
          </div>
        </div>
      )}
    </div>
  )
}
