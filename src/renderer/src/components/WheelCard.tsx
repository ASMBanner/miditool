import type { CSSProperties } from 'react'
import { ChevronDown, ChevronUp } from './icons'
import { Wheel } from './Wheel'
import { DragGrip, WidgetClose } from './Widget'

interface WheelCardProps {
  channel: number
  pitchChannel?: number
  modChannel?: number
  collapsed: boolean
  onSend: (bytes: number[]) => void
  onChannelChange?: (channel: number) => void
  onToggleCollapse: () => void
}

export function WheelCard({
  channel,
  pitchChannel,
  modChannel,
  collapsed,
  onSend,
  onChannelChange,
  onToggleCollapse
}: WheelCardProps) {
  return (
    <article
      className={`msg-card wheel-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': '#f7941e' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>WHEEL</h3>
          <span className="msg-short">PITCH / MOD</span>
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
        <div className="wheel-card-body">
          <Wheel
            channel={channel}
            pitchChannel={pitchChannel}
            modChannel={modChannel}
            onSend={onSend}
            onChannelChange={onChannelChange}
          />
        </div>
      )}
    </article>
  )
}
