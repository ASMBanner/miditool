import type { CSSProperties } from 'react'
import type { IdentityReply } from '../lib/midi'
import { ChevronDown, ChevronUp } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface DiagCardProps {
  collapsed: boolean
  /** 最近一次 Identity Reply */
  identity: IdentityReply | null
  /** 外部时钟 BPM */
  externalBpm: number | null
  /** 外部时钟平均间隔（毫秒） */
  clockInterval: number | null
  /** 时钟抖动（间隔标准差，毫秒） */
  clockJitter: number | null
  externalRunning: boolean
  onIdentityRequest: () => void
  onClearIdentity: () => void
  onToggleCollapse: () => void
}

function formatValue(value: number | null, digits: number, unit: string): string {
  if (value === null || !Number.isFinite(value)) return '--'
  return `${value.toFixed(digits)}${unit}`
}

export function DiagCard({
  collapsed,
  identity,
  externalBpm,
  clockInterval,
  clockJitter,
  externalRunning,
  onIdentityRequest,
  onClearIdentity,
  onToggleCollapse
}: DiagCardProps) {
  const jitterTone =
    clockJitter === null ? '' : clockJitter <= 1 ? ' is-good' : clockJitter <= 4 ? ' is-warn' : ' is-bad'

  return (
    <article
      className={`msg-card diag-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-clock, var(--accent))' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>DIAG</h3>
          <span className="msg-short">设备诊断</span>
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
        <div className="diag-body">
          <div className="diag-clock">
            <div className="diag-stat">
              <span className="diag-label">外部 BPM</span>
              <span className="diag-value">{externalBpm === null ? '--' : externalBpm.toFixed(1)}</span>
            </div>
            <div className="diag-stat">
              <span className="diag-label">时钟间隔</span>
              <span className="diag-value">{formatValue(clockInterval, 2, ' ms')}</span>
            </div>
            <div className="diag-stat">
              <span className="diag-label">Jitter</span>
              <span className={`diag-value${jitterTone}`}>{formatValue(clockJitter, 2, ' ms')}</span>
            </div>
            <div className="diag-stat">
              <span className="diag-label">时钟</span>
              <span className={`diag-value${externalRunning ? ' is-good' : ''}`}>
                {externalRunning ? '运行' : '停止'}
              </span>
            </div>
          </div>

          <div className="diag-actions">
            <button
              type="button"
              className="rec-btn"
              onClick={onIdentityRequest}
              title="发送通用 SysEx Identity Request（F0 7E 7F 06 01 F7）"
            >
              发送 Identity Request
            </button>
            {identity && (
              <button type="button" className="rec-btn rec-mini" onClick={onClearIdentity}>
                清除结果
              </button>
            )}
          </div>

          {identity ? (
            <div className="diag-identity">
              <div className="diag-row">
                <span>制造商</span>
                <code>{identity.manufacturer}</code>
              </div>
              <div className="diag-row">
                <span>家族 / 型号</span>
                <code>
                  {identity.family} / {identity.model}
                </code>
              </div>
              <div className="diag-row">
                <span>固件版本</span>
                <code>{identity.version}</code>
              </div>
              <div className="diag-row">
                <span>设备 ID</span>
                <code>0x{identity.device.toString(16).toUpperCase().padStart(2, '0')}</code>
              </div>
              <div className="diag-row diag-raw">
                <span>原始数据</span>
                <code>{identity.raw}</code>
              </div>
            </div>
          ) : (
            <p className="diag-empty">
              还没有收到 Identity Reply。选择输出设备后点上方按钮，兼容设备会返回制造商、型号与固件版本。
            </p>
          )}

          <p className="diag-hint">
            时钟 Jitter 为最近 24 个 MIDI Clock 间隔的标准差，越小越稳定（≤ 1 ms 为良好）。
          </p>
        </div>
      )}
    </article>
  )
}
