import type { CSSProperties } from 'react'
import { MAX_ZONE_FADE, clamp, noteName, zoneRanges } from '../lib/midi'
import type { ZoneConfig } from '../lib/midi'
import { CheckIcon, ChevronDown, ChevronUp } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface ZonesCardProps {
  config: ZoneConfig
  collapsed: boolean
  onChange: (config: ZoneConfig) => void
  onToggleCollapse: () => void
}

const CHANNELS = Array.from({ length: 16 }, (_, index) => index + 1)

/** 四个 Layer 的标识色，用于分割滑杆与层列表 */
const LAYER_TONES = ['var(--c-noteon)', 'var(--c-cc)', 'var(--c-poly)', 'var(--c-pitch)']

export function ZonesCard({ config, collapsed, onChange, onToggleCollapse }: ZonesCardProps) {
  const update = (patch: Partial<ZoneConfig>): void => onChange({ ...config, ...patch })

  const setSplit = (index: number, value: number): void => {
    const splits = [...config.splits] as [number, number, number]
    const min = index === 0 ? 0 : splits[index - 1] + 1
    const max = index === splits.length - 1 ? 127 : splits[index + 1] - 1
    splits[index] = clamp(value, min, max)
    update({ splits })
  }

  const setChannel = (index: number, channel: number): void => {
    const channels = [...config.channels] as [number, number, number, number]
    channels[index] = channel
    update({ channels })
  }

  const ranges = zoneRanges(config.splits)

  return (
    <article
      className={`msg-card zones-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-poly)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>ZONES</h3>
          <span className="msg-short">四层分区</span>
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
        <div className="zones-body">
          <label className="check-line">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(event) => update({ enabled: event.target.checked })}
            />
            <span className="check-box">
              <CheckIcon size={11} />
            </span>
            启用四层分区 / 交叉淡化（直通输出生效）
          </label>

          <div className="zones-splits">
            {config.splits.map((split, index) => (
              <div
                className="split-row"
                key={index}
                style={{ '--tone': LAYER_TONES[index] } as CSSProperties}
              >
                <span className="split-label">S{index + 1}</span>
                <input
                  className="value-range"
                  type="range"
                  min={0}
                  max={127}
                  value={split}
                  style={{ '--pct': `${(split / 127) * 100}%` } as CSSProperties}
                  onChange={(event) => setSplit(index, Number(event.target.value))}
                />
                <span className="split-value">
                  {noteName(split)}
                  <em>{split}</em>
                </span>
              </div>
            ))}
          </div>

          <div className="layer-list">
            {config.channels.map((channel, index) => {
              const [low, high] = ranges[index]
              return (
                <div
                  className="layer-row"
                  key={index}
                  style={{ '--tone': LAYER_TONES[index] } as CSSProperties}
                >
                  <span className="layer-tag">L{index + 1}</span>
                  <span className="layer-range">
                    {high < low ? '—' : `${noteName(low)} – ${noteName(high)}`}
                  </span>
                  <select
                    className="layer-channel"
                    value={channel}
                    onChange={(event) => setChannel(index, Number(event.target.value))}
                  >
                    {CHANNELS.map((value) => (
                      <option key={value} value={value}>
                        Ch {value}
                      </option>
                    ))}
                  </select>
                </div>
              )
            })}
          </div>

          <div className="fade-row" style={{ '--tone': 'var(--c-cc)' } as CSSProperties}>
            <span className="fade-label">
              交叉淡化
              <em>{config.fade} 半音</em>
            </span>
            <input
              className="value-range"
              type="range"
              min={0}
              max={MAX_ZONE_FADE}
              value={config.fade}
              style={{ '--pct': `${(config.fade / MAX_ZONE_FADE) * 100}%` } as CSSProperties}
              onChange={(event) =>
                update({ fade: clamp(Number(event.target.value), 0, MAX_ZONE_FADE) })
              }
            />
          </div>

          <p className="zones-hint">
            交叉区内相邻两层同时发声，力度按音高线性渐变；设为 0 时按分割点硬切换。
            相邻层请使用不同通道，避免同通道同音符互相覆盖。仅影响已选输入设备的音符消息。
          </p>
        </div>
      )}
    </article>
  )
}
