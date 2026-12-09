import { useEffect, useState } from 'react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { buildNrpn, clamp, toHex } from '../lib/midi'
import type { NrpnConfig } from '../lib/midi'
import { loadJSON, saveJSON } from '../lib/storage'
import { ChannelSelector } from './MessageCard'
import { ChevronDown, ChevronUp, SendIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface NrpnCardProps {
  config: NrpnConfig
  collapsed: boolean
  onChange: (config: NrpnConfig) => void
  onSend: (config?: NrpnConfig, options?: { live?: boolean }) => void
  onToggleCollapse: () => void
}

const LIVE_KEY = 'midi-studio.live.nrpn'

/** 14 位 NRPN 数据的字节视图：MSB / LSB 各 0-127，可直接编辑 */
function ByteField({
  label,
  hint,
  value,
  onChange
}: {
  label: string
  hint: string
  value: number
  onChange: (value: number) => void
}) {
  const msb = (value >> 7) & 0x7f
  const lsb = value & 0x7f
  const percent = (value / 16383) * 100

  const setByte = (which: 'msb' | 'lsb', raw: string): void => {
    const next = Number(raw)
    if (!Number.isFinite(next)) return
    const byte = clamp(next, 0, 127)
    onChange(which === 'msb' ? (byte << 7) | lsb : (msb << 7) | byte)
  }

  return (
    <div className="value-field">
      <div className="value-head">
        <span className="value-label">
          {label}
          <em className="value-hint">{hint}</em>
        </span>
        <div className="byte-pair">
          <label className="byte-input">
            <span>MSB</span>
            <input
              className="value-number"
              type="number"
              min={0}
              max={127}
              value={msb}
              onChange={(event) => setByte('msb', event.target.value)}
            />
          </label>
          <label className="byte-input">
            <span>LSB</span>
            <input
              className="value-number"
              type="number"
              min={0}
              max={127}
              value={lsb}
              onChange={(event) => setByte('lsb', event.target.value)}
            />
          </label>
        </div>
      </div>
      <input
        className="value-range"
        type="range"
        min={0}
        max={16383}
        value={value}
        style={{ '--pct': `${percent}%` } as CSSProperties}
        onChange={(event) => onChange(clamp(Number(event.target.value), 0, 16383))}
      />
    </div>
  )
}

export function NrpnCard({ config, collapsed, onChange, onSend, onToggleCollapse }: NrpnCardProps) {
  const [live, setLive] = useState(() => loadJSON<boolean>(LIVE_KEY, false))

  useEffect(() => {
    saveJSON(LIVE_KEY, live)
  }, [live])

  const update = (patch: Partial<NrpnConfig>): void => {
    const next = { ...config, ...patch }
    onChange(next)
    if (live) onSend(next, { live: true })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Enter') return
    const target = event.target as HTMLElement
    if (target.tagName === 'BUTTON' || target.tagName === 'TEXTAREA') return
    event.preventDefault()
    onSend()
  }

  return (
    <article
      className={`msg-card nrpn-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-cc)' } as CSSProperties}
      onKeyDown={handleKeyDown}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>NRPN</h3>
          <span className="msg-short">CC 99/98/6/38</span>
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

          <div className="field-stack">
            <ByteField
              label="参数号"
              value={config.param}
              hint="CC99 / CC98"
              onChange={(param) => update({ param })}
            />
            <ByteField
              label="值"
              value={config.value}
              hint="CC6 / CC38"
              onChange={(value) => update({ value })}
            />
          </div>

          <footer className="msg-card-foot">
            <code className="hex-preview" title="即将发送的字节：选参数 + 写值">
              {toHex(buildNrpn(config))}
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
