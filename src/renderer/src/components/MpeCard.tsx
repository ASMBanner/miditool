import type { CSSProperties } from 'react'
import { noteName } from '../lib/midi'
import { lowerMemberChannels, upperMemberChannels } from '../lib/mpe'
import type { MpeChannelUsage, MpeConfig } from '../lib/mpe'
import type { MpeInputSnapshot } from '../lib/mpeInput'
import { CheckIcon, ChevronDown, ChevronUp } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface MpeCardProps {
  config: MpeConfig
  enabled: boolean
  usage: MpeChannelUsage[]
  /** 输入侧识别到的 MPE 声部，用于叠加显示通道占用 */
  input?: MpeInputSnapshot
  collapsed: boolean
  onChange: (config: MpeConfig) => void
  onToggle: (enabled: boolean) => void
  onApply: () => void
  onReset: () => void
  onToggleCollapse: () => void
}

const TONE = 'var(--c-chpress)'

export function MpeCard({
  config,
  enabled,
  usage,
  input,
  collapsed,
  onChange,
  onToggle,
  onApply,
  onReset,
  onToggleCollapse
}: MpeCardProps) {
  const update = (patch: Partial<MpeConfig>): void => onChange({ ...config, ...patch })
  const lowerCount = lowerMemberChannels(config).length
  const upperCount = upperMemberChannels(config).length
  const inputNotes = new Map<number, number>()
  if (input) {
    for (const voice of input.voices) {
      if (!voice.released) inputNotes.set(voice.channel, voice.note)
    }
  }

  return (
    <article
      className={`msg-card mpe-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': TONE } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>MPE</h3>
          <span className="msg-short">多通道演奏</span>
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
        <div className="zones-body mpe-body">
          <label className="check-line">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => onToggle(event.target.checked)}
            />
            <span className="check-box">
              <CheckIcon size={11} />
            </span>
            启用 MPE 演奏（与钢琴 Hold AT 同步）
          </label>

          <div className="mpe-zone-row">
            <div className="mpe-seg" role="group" aria-label="MPE 分区数量">
              <button
                type="button"
                className={`mpe-seg-btn ${config.zones === 1 ? 'is-active' : ''}`}
                onClick={() => update({ zones: 1 })}
              >
                单区
              </button>
              <button
                type="button"
                className={`mpe-seg-btn ${config.zones === 2 ? 'is-active' : ''}`}
                onClick={() => update({ zones: 2 })}
              >
                双区
              </button>
            </div>
            <span className="mpe-zone-summary">
              Lower CH1 · {lowerCount} 成员
              {config.zones === 2 && ` / Upper CH16 · ${upperCount} 成员`}
            </span>
          </div>

          <div className="mpe-slider-row">
            <span className="mpe-slider-label">
              Lower 成员
              <em>{lowerCount}</em>
            </span>
            <input
              className="value-range"
              type="range"
              min={1}
              max={config.zones === 1 ? 15 : 13}
              value={config.lowerMembers}
              style={
                {
                  '--pct': `${((config.lowerMembers - 1) / (config.zones === 1 ? 14 : 12)) * 100}%`
                } as CSSProperties
              }
              onChange={(event) => update({ lowerMembers: Number(event.target.value) })}
            />
          </div>

          <div className={`mpe-slider-row ${config.zones === 1 ? 'is-disabled' : ''}`}>
            <span className="mpe-slider-label">
              Upper 成员
              <em>{config.zones === 2 ? upperCount : '—'}</em>
            </span>
            <input
              className="value-range"
              type="range"
              min={1}
              max={13}
              value={config.upperMembers}
              disabled={config.zones === 1}
              style={{ '--pct': `${((config.upperMembers - 1) / 12) * 100}%` } as CSSProperties}
              onChange={(event) => update({ upperMembers: Number(event.target.value) })}
            />
          </div>

          <div className="mpe-slider-row">
            <span className="mpe-slider-label">
              弯音范围
              <em>±{config.bendRange}</em>
            </span>
            <input
              className="value-range"
              type="range"
              min={1}
              max={96}
              value={config.bendRange}
              style={{ '--pct': `${((config.bendRange - 1) / 95) * 100}%` } as CSSProperties}
              onChange={(event) => update({ bendRange: Number(event.target.value) })}
            />
          </div>

          <div className={`mpe-slider-row ${config.zones === 1 ? 'is-disabled' : ''}`}>
            <span className="mpe-slider-label">
              分键点
              <em>
                {noteName(config.splitNote)} · {config.splitNote}
              </em>
            </span>
            <input
              className="value-range"
              type="range"
              min={0}
              max={127}
              value={config.splitNote}
              disabled={config.zones === 1}
              style={{ '--pct': `${(config.splitNote / 127) * 100}%` } as CSSProperties}
              onChange={(event) => update({ splitNote: Number(event.target.value) })}
            />
          </div>

          <div className="mpe-zone-row">
            <div className="mpe-seg" role="group" aria-label="偷音策略">
              <button
                type="button"
                className={`mpe-seg-btn ${config.stealPolicy === 'oldest' ? 'is-active' : ''}`}
                onClick={() => update({ stealPolicy: 'oldest' })}
              >
                最早
              </button>
              <button
                type="button"
                className={`mpe-seg-btn ${config.stealPolicy === 'quietest' ? 'is-active' : ''}`}
                onClick={() => update({ stealPolicy: 'quietest' })}
              >
                最弱
              </button>
            </div>
            <span className="mpe-zone-summary">
              偷音 · {config.stealPolicy === 'quietest' ? '力度最小优先' : '按下最早优先'}
            </span>
          </div>

          <label className="check-line">
            <input
              type="checkbox"
              checked={config.convert}
              onChange={(event) => update({ convert: event.target.checked })}
            />
            <span className="check-box">
              <CheckIcon size={11} />
            </span>
            单通道输入转换为 MPE
          </label>

          <div className={`mpe-slider-row ${config.convert ? '' : 'is-disabled'}`}>
            <span className="mpe-slider-label">
              转换源通道
              <em>CH{config.convertChannel}</em>
            </span>
            <input
              className="value-range"
              type="range"
              min={1}
              max={16}
              value={config.convertChannel}
              disabled={!config.convert}
              style={
                { '--pct': `${((config.convertChannel - 1) / 15) * 100}%` } as CSSProperties
              }
              onChange={(event) => update({ convertChannel: Number(event.target.value) })}
            />
          </div>

          <div className="mpe-grid" aria-label="MPE 通道占用">
            {usage.map((item) => {
              const inputNote = inputNotes.get(item.channel)
              const base =
                item.zone === 'master'
                  ? `CH${item.channel} 主通道`
                  : `CH${item.channel} ${item.zone === 'upper' ? 'Upper' : 'Lower'} 成员${
                      item.note !== null ? ` · ${noteName(item.note)}` : ' · 空闲'
                    }`
              return (
                <span
                  key={item.channel}
                  className={`mpe-cell is-${item.zone}${item.note !== null ? ' is-busy' : ''}${
                    inputNote !== undefined ? ' is-in' : ''
                  }`}
                  title={`${base}${
                    inputNote !== undefined ? ` · 输入 ${noteName(inputNote)}` : ''
                  }`}
                >
                  {item.channel}
                </span>
              )
            })}
          </div>

          <div className="mpe-actions">
            <button type="button" className="mpe-btn is-primary" onClick={onApply}>
              应用配置
            </button>
            <button type="button" className="mpe-btn" onClick={onReset}>
              关闭并复位
            </button>
          </div>

          <p className="zones-hint">
            MPE 开启后每个音符独立占用成员通道：纵向拖动发送 Channel Pressure，横向拖动发送
            CC74。Pitch 滚轮跟随最后按下的音符，Mod 固定主通道。首次按键或点击应用配置时发送
            MCM 与 RPN0。通道格实心表示输出占用，虚线框表示输入设备正在使用的声部；开启输入转换后，
            源通道的普通 Note / 压力 / CC74 / 弯音会实时重新编码为 MPE。
          </p>
        </div>
      )}
    </article>
  )
}
