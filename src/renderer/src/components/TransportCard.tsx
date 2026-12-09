import { useMemo } from 'react'
import type { CSSProperties } from 'react'
import { clamp } from '../lib/midi'
import { ChevronDown, ChevronUp, PauseIcon, PlayIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface TransportCardProps {
  collapsed: boolean
  bpm: number
  /** 正在发送时钟 */
  sending: boolean
  /** 收到外部时钟后测得的 BPM（无外部时钟时为 null） */
  externalBpm: number | null
  /** 外部传输状态 */
  externalRunning: boolean
  /** 节拍器开关 */
  metronome: boolean
  /** 预备拍开关 */
  countInEnabled: boolean
  /** 预备拍剩余拍数（未进行时为 null） */
  countIn: number | null
  /** 节拍器当前拍位 0-3（未运行为 -1） */
  beat: number
  onBpmChange: (bpm: number) => void
  onToggleSending: () => void
  onToggleMetronome: () => void
  onToggleCountIn: () => void
  onSend: (bytes: number[]) => void
  onToggleCollapse: () => void
}

export function TransportCard({
  collapsed,
  bpm,
  sending,
  externalBpm,
  externalRunning,
  metronome,
  countInEnabled,
  countIn,
  beat,
  onBpmChange,
  onToggleSending,
  onToggleMetronome,
  onToggleCountIn,
  onSend,
  onToggleCollapse
}: TransportCardProps) {
  const percent = useMemo(() => ((clamp(bpm, 20, 300) - 20) / 280) * 100, [bpm])

  return (
    <article
      className={`msg-card transport-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-pitch)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>CLOCK</h3>
          <span className="msg-short">时钟 / 传输</span>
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
        <div className="transport-body">
          <div className="value-field">
            <div className="value-head">
              <span className="value-label">BPM</span>
              <input
                className="value-number"
                type="number"
                min={20}
                max={300}
                value={bpm}
                onChange={(event) => {
                  const next = Number(event.target.value)
                  if (Number.isFinite(next)) onBpmChange(clamp(Math.round(next), 20, 300))
                }}
              />
            </div>
            <input
              className="value-range"
              type="range"
              min={20}
              max={300}
              value={bpm}
              style={{ '--pct': `${percent}%` } as CSSProperties}
              onChange={(event) => onBpmChange(clamp(Number(event.target.value), 20, 300))}
            />
          </div>

          <div className="transport-row">
            <button type="button" className="transport-btn" onClick={() => onSend([0xfa])}>
              <PlayIcon size={13} />
              Start
            </button>
            <button type="button" className="transport-btn" onClick={() => onSend([0xfb])}>
              <PlayIcon size={13} />
              Continue
            </button>
            <button type="button" className="transport-btn" onClick={() => onSend([0xfc])}>
              <PauseIcon size={13} />
              Stop
            </button>
          </div>

          <div className="transport-toggles">
            <button
              type="button"
              className={`metro-toggle${metronome ? ' is-on' : ''}`}
              aria-pressed={metronome}
              onClick={onToggleMetronome}
              title="发送时钟 / 录制 / 回放时按 BPM 打拍，每小节第一拍重音"
            >
              <span className="metro-dot" />
              节拍器
            </button>
            <button
              type="button"
              className={`metro-toggle${countInEnabled ? ' is-on' : ''}`}
              aria-pressed={countInEnabled}
              onClick={onToggleCountIn}
              title="开始录制或回放前先打 1 小节（4 拍）预备拍"
            >
              <span className="metro-dot" />
              预备拍 1 小节
            </button>
          </div>

          <div className="metro-beats" aria-hidden={!metronome && countIn === null}>
            {[0, 1, 2, 3].map((index) => (
              <span
                key={index}
                className={`metro-beat${index === 0 ? ' is-accent' : ''}${
                  beat === index ? ' is-active' : ''
                }${countIn !== null && countIn === 4 - index ? ' is-count' : ''}`}
              />
            ))}
          </div>

          {countIn !== null && (
            <div className="transport-countin" role="status">
              预备拍 · 还剩 {countIn} 拍
            </div>
          )}

          <button
            type="button"
            className={`clock-toggle${sending ? ' is-on' : ''}`}
            aria-pressed={sending}
            onClick={onToggleSending}
            title="按 BPM 向当前输出持续发送 F8 时钟"
          >
            <span className="clock-dot" />
            {sending ? `正在发送时钟 · ${bpm} BPM（点击停止）` : '发送 MIDI 时钟（F8）'}
          </button>

          <div className="transport-status">
            <span className={`clock-state${externalRunning ? ' is-running' : ''}`}>
              外部时钟：{externalBpm ? `${externalBpm.toFixed(1)} BPM` : '未收到'}
            </span>
            <span className="transport-hint">空格键可快速开始/停止时钟</span>
          </div>
        </div>
      )}
    </article>
  )
}
