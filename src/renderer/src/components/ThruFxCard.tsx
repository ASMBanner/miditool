import type { CSSProperties } from 'react'
import { clamp, noteName } from '../lib/midi'
import type { ThruFxConfig, VelocityCurve } from '../lib/thruFx'
import { CheckIcon, ChevronDown, ChevronUp } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface ThruFxCardProps {
  config: ThruFxConfig
  collapsed: boolean
  onChange: (config: ThruFxConfig) => void
  onToggleCollapse: () => void
}

const CHANNELS = Array.from({ length: 16 }, (_, index) => index + 1)

const VELOCITY_OPTIONS: Array<{ value: VelocityCurve; label: string }> = [
  { value: 'linear', label: '线性' },
  { value: 'soft', label: '柔和' },
  { value: 'hard', label: '硬朗' },
  { value: 'fixed', label: '固定力度' }
]

export function ThruFxCard({ config, collapsed, onChange, onToggleCollapse }: ThruFxCardProps) {
  const update = (patch: Partial<ThruFxConfig>): void => onChange({ ...config, ...patch })

  const setKey = (patch: Partial<Pick<ThruFxConfig, 'keyLow' | 'keyHigh'>>): void => {
    const low = clamp(patch.keyLow ?? config.keyLow, 0, 127)
    const high = clamp(patch.keyHigh ?? config.keyHigh, 0, 127)
    update({ keyLow: Math.min(low, high), keyHigh: Math.max(low, high) })
  }

  const transposeLabel = config.transpose > 0 ? `+${config.transpose}` : `${config.transpose}`

  return (
    <article
      className={`msg-card thru-fx-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-cc)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>THRU FX</h3>
          <span className="msg-short">直通处理</span>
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
        <div className="thru-fx-body">
          <label className="check-line">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(event) => update({ enabled: event.target.checked })}
            />
            <span className="check-box">
              <CheckIcon size={11} />
            </span>
            启用直通处理（先于分区与 CC 曲线）
          </label>

          <div className="thru-row">
            <span className="thru-label">移调</span>
            <div className="thru-stepper">
              <button
                type="button"
                className="thru-step"
                onClick={() => update({ transpose: clamp(config.transpose - 1, -24, 24) })}
                title="降低一个半音"
              >
                −
              </button>
              <span className="thru-value">{transposeLabel} st</span>
              <button
                type="button"
                className="thru-step"
                onClick={() => update({ transpose: clamp(config.transpose + 1, -24, 24) })}
                title="升高一个半音"
              >
                +
              </button>
            </div>
          </div>

          <div className="thru-row">
            <span className="thru-label">力度曲线</span>
            <select
              className="pane-filter thru-select"
              value={config.velocityCurve}
              aria-label="力度曲线"
              onChange={(event) =>
                update({ velocityCurve: event.target.value as VelocityCurve })
              }
            >
              {VELOCITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {config.velocityCurve === 'fixed' && (
              <label className="thru-inline" title="固定力度值 1-127">
                力度
                <input
                  type="number"
                  min={1}
                  max={127}
                  value={config.fixedVelocity}
                  aria-label="固定力度"
                  onChange={(event) =>
                    update({ fixedVelocity: clamp(Number(event.target.value) || 1, 1, 127) })
                  }
                />
              </label>
            )}
          </div>

          <div className="thru-row">
            <span className="thru-label">通道重映射</span>
            <select
              className="pane-filter thru-select"
              value={config.remapFrom}
              aria-label="重映射源通道"
              onChange={(event) => update({ remapFrom: Number(event.target.value) })}
            >
              <option value={0}>所有通道</option>
              {CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  Ch {channel}
                </option>
              ))}
            </select>
            <span className="thru-arrow">→</span>
            <select
              className="pane-filter thru-select"
              value={config.remapTo}
              aria-label="重映射目标通道"
              onChange={(event) => update({ remapTo: Number(event.target.value) })}
            >
              <option value={0}>保持</option>
              {CHANNELS.map((channel) => (
                <option key={channel} value={channel}>
                  Ch {channel}
                </option>
              ))}
            </select>
          </div>

          <div className="thru-row">
            <span className="thru-label">音域过滤</span>
            <input
              type="number"
              className="thru-note"
              min={0}
              max={127}
              value={config.keyLow}
              aria-label="最低音"
              title={`最低音 ${noteName(config.keyLow)}`}
              onChange={(event) => setKey({ keyLow: Number(event.target.value) })}
            />
            <span className="thru-arrow">–</span>
            <input
              type="number"
              className="thru-note"
              min={0}
              max={127}
              value={config.keyHigh}
              aria-label="最高音"
              title={`最高音 ${noteName(config.keyHigh)}`}
              onChange={(event) => setKey({ keyHigh: Number(event.target.value) })}
            />
            <span className="thru-hint">
              {noteName(config.keyLow)} – {noteName(config.keyHigh)}
            </span>
          </div>

          <label className="check-line">
            <input
              type="checkbox"
              checked={config.hold}
              onChange={(event) => update({ hold: event.target.checked })}
            />
            <span className="check-box">
              <CheckIcon size={11} />
            </span>
            Hold 保持（忽略 Note Off，关闭时统一释放）
          </label>
        </div>
      )}
    </article>
  )
}
