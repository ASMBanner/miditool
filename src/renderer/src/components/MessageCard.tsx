import { useEffect, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { MSG_META, buildMessage, clamp, noteName, toHex } from '../lib/midi'
import type { CcMap, CcCurve, MessageConfig, MsgType } from '../lib/midi'
import { loadJSON, saveJSON } from '../lib/storage'
import { BookmarkIcon, CheckIcon, ChevronDown, ChevronUp, SendIcon, XIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface MessageCardProps {
  type: MsgType
  config: MessageConfig
  collapsed: boolean
  /** CC 卡片处于 MIDI Learn 等待状态 */
  learning?: boolean
  /** CC 输入映射曲线（仅 CC 卡片） */
  ccMap?: CcMap
  onChange: (config: MessageConfig) => void
  onSend: (config?: MessageConfig, options?: { live?: boolean }) => void
  onReleaseNote?: (note: number) => void
  onSavePreset: (name: string) => void
  onToggleCollapse: () => void
  onToggleLearn?: () => void
  onCcMapChange?: (map: CcMap) => void
}

export function ChannelSelector({
  value,
  onChange
}: {
  value: number
  onChange: (channel: number) => void
}) {
  return (
    <div className="channel-block">
      <div className="channel-label">
        <span>Channel</span>
        <b>{String(value).padStart(2, '0')}</b>
      </div>
      <div className="channel-grid" role="group" aria-label="MIDI 通道">
        {Array.from({ length: 16 }, (_, index) => index + 1).map((channel) => (
          <button
            key={channel}
            type="button"
            className={`channel-btn ${channel === value ? 'is-active' : ''}`}
            aria-pressed={channel === value}
            onClick={() => onChange(channel)}
          >
            {channel}
          </button>
        ))}
      </div>
    </div>
  )
}

export function ValueField({
  label,
  value,
  min,
  max,
  hint,
  onChange
}: {
  label: string
  value: number
  min: number
  max: number
  hint?: string
  onChange: (value: number) => void
}) {
  const percent = max === min ? 0 : ((value - min) / (max - min)) * 100
  const apply = (next: number): void => onChange(clamp(next, min, max))

  return (
    <div className="value-field">
      <div className="value-head">
        <span className="value-label">
          {label}
          {hint && <em className="value-hint">{hint}</em>}
        </span>
        <input
          className="value-number"
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value)
            if (Number.isFinite(next)) apply(next)
          }}
        />
      </div>
      <input
        className="value-range"
        type="range"
        min={min}
        max={max}
        value={value}
        style={{ '--pct': `${percent}%` } as CSSProperties}
        onChange={(event) => apply(Number(event.target.value))}
      />
    </div>
  )
}

export function MessageCard({
  type,
  config,
  collapsed,
  learning = false,
  ccMap,
  onChange,
  onSend,
  onReleaseNote,
  onSavePreset,
  onToggleCollapse,
  onToggleLearn,
  onCcMapChange
}: MessageCardProps) {
  const meta = MSG_META[type]
  const liveKey = `midi-studio.live.${type}`
  const [live, setLive] = useState(() => loadJSON<boolean>(liveKey, false))
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    saveJSON(liveKey, live)
  }, [live, liveKey])

  const update = (patch: Partial<MessageConfig>): void => {
    const next = { ...config, ...patch }
    onChange(next)
    if (!live) return
    // Note On 拖动音高时先关掉上一个音，避免持续叠加
    if (type === 'noteon' && next.v1 !== config.v1) onReleaseNote?.(config.v1)
    onSend(next, { live: true })
  }
  const isNoteField = type === 'noteon' || type === 'noteoff' || type === 'poly'

  const startSave = (): void => {
    setDraft(`${meta.label} Ch ${config.channel}`)
    setSaving(true)
  }

  const submitSave = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    onSavePreset(draft)
    setSaving(false)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Enter' || saving) return
    const target = event.target as HTMLElement
    if (target.tagName === 'BUTTON' || target.tagName === 'TEXTAREA') return
    event.preventDefault()
    onSend()
  }

  return (
    <article
      className={`msg-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': meta.tone } as CSSProperties}
      onKeyDown={handleKeyDown}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>{meta.label}</h3>
          <span className="msg-short">{meta.short}</span>
        </div>
        <div className="msg-card-tools">
          {!collapsed && (
            <button
              type="button"
              className={`live-btn${live ? ' is-on' : ''}`}
              onClick={() => setLive((value) => !value)}
              aria-pressed={live}
              title={
                live
                  ? '实时发送已开启：拖动参数会立即发送'
                  : '开启实时发送：拖动参数时立即发送'
              }
            >
              <span className="live-dot" />
              实时
            </button>
          )}
          {!collapsed &&
            (saving ? (
              <form className="preset-inline" onSubmit={submitSave}>
                <input
                  autoFocus
                  value={draft}
                  maxLength={40}
                  placeholder="预设名称"
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.stopPropagation()
                      setSaving(false)
                    }
                  }}
                />
                <button type="submit" className="mini-icon" title="保存">
                  <CheckIcon size={13} />
                </button>
                <button
                  type="button"
                  className="mini-icon"
                  title="取消"
                  onClick={() => setSaving(false)}
                >
                  <XIcon size={13} />
                </button>
              </form>
            ) : (
              <button type="button" className="icon-btn" title="保存为预设" onClick={startSave}>
                <BookmarkIcon size={15} />
              </button>
            ))}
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
        <>
          <ChannelSelector value={config.channel} onChange={(channel) => update({ channel })} />

          {type === 'pc' && (
            <div className="pc-bank">
              <label className="pc-bank-toggle">
                <input
                  type="checkbox"
                  checked={config.bankEnabled === true}
                  onChange={(event) => update({ bankEnabled: event.target.checked })}
                />
                <span>Bank Select</span>
                <em>CC0 · CC32</em>
              </label>
              {config.bankEnabled && (
                <div className="pc-bank-fields">
                  <label className="cc-range">
                    <span>MSB · CC0</span>
                    <input
                      type="number"
                      min={0}
                      max={127}
                      value={config.bankMsb ?? 0}
                      onChange={(event) => {
                        const next = Number(event.target.value)
                        if (Number.isFinite(next)) update({ bankMsb: clamp(Math.round(next)) })
                      }}
                    />
                  </label>
                  <label className="cc-range">
                    <span>LSB · CC32</span>
                    <input
                      type="number"
                      min={0}
                      max={127}
                      value={config.bankLsb ?? 0}
                      onChange={(event) => {
                        const next = Number(event.target.value)
                        if (Number.isFinite(next)) update({ bankLsb: clamp(Math.round(next)) })
                      }}
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {type === 'cc' && onToggleLearn && (
            <button
              type="button"
              className={`learn-btn${learning ? ' is-on' : ''}`}
              onClick={onToggleLearn}
              title="点击后转动输入设备上的旋钮，自动填入通道与 CC 号"
            >
              {learning ? '学习中：请转动旋钮…（再次点击取消）' : 'MIDI Learn：转动旋钮自动填入 CC 号'}
            </button>
          )}

          {type === 'cc' && ccMap && onCcMapChange && (
            <div className="cc-map">
              <label className="zone-select">
                <span>输入曲线</span>
                <select
                  value={ccMap.enabled ? ccMap.curve : 'off'}
                  onChange={(event) => {
                    const curve = event.target.value as CcCurve | 'off'
                    onCcMapChange({ ...ccMap, enabled: curve !== 'off', curve: curve === 'off' ? 'linear' : curve })
                  }}
                  title="收到匹配通道与 CC 号的输入时，按曲线重塑数值后转发"
                >
                  <option value="off">直通</option>
                  <option value="linear">线性</option>
                  <option value="log">对数</option>
                  <option value="exp">指数</option>
                </select>
              </label>
              <label className="cc-range">
                <span>Min</span>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={ccMap.min}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    if (Number.isFinite(next)) onCcMapChange({ ...ccMap, min: clamp(Math.round(next)) })
                  }}
                />
              </label>
              <label className="cc-range">
                <span>Max</span>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={ccMap.max}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    if (Number.isFinite(next)) onCcMapChange({ ...ccMap, max: clamp(Math.round(next)) })
                  }}
                />
              </label>
            </div>
          )}

          <div className="field-stack">
            {meta.fields.map((field) => (
              <ValueField
                key={field.key}
                label={field.label}
                value={config[field.key]}
                min={field.min}
                max={field.max}
                hint={isNoteField && field.key === 'v1' ? noteName(config[field.key]) : undefined}
                onChange={(next) => update({ [field.key]: next })}
              />
            ))}
          </div>

          <footer className="msg-card-foot">
            <code className="hex-preview" title="即将发送的字节">
              {toHex(buildMessage(type, config))}
            </code>
            <button
              type="button"
              className="send-btn"
              onClick={() => onSend()}
              disabled={live}
              title={live ? '实时发送已开启，参数变化会自动发送' : '发送当前参数'}
            >
              <SendIcon size={15} />
              发送
            </button>
          </footer>
        </>
      )}
    </article>
  )
}
