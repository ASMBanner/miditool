import { useEffect, useRef, useState } from 'react'
import { formatTime, toHex } from '../lib/midi'
import type { LogEntry, OutputSpace } from '../lib/midi'
import { ChevronDown, ChevronUp, TrashIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface SpaceMonitorCardProps {
  space: OutputSpace
  entries: LogEntry[]
  collapsed?: boolean
  fillWindow?: boolean
  height?: number
  onToggleCollapse?: () => void
  onClear: () => void
}

/** 单个输出控件的独立输出窗口：展示该控件转发出去的 MIDI 消息 */
export function SpaceMonitorCard({
  space,
  entries,
  collapsed = false,
  fillWindow = false,
  height = 240,
  onToggleCollapse,
  onClear
}: SpaceMonitorCardProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const [stick, setStick] = useState(true)

  useEffect(() => {
    const node = listRef.current
    if (node && stick) node.scrollTop = node.scrollHeight
  }, [entries, stick])

  const handleScroll = (): void => {
    const node = listRef.current
    if (!node) return
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 40
    setStick(nearBottom)
  }

  return (
    <section
      className={`monitor monitor-card space-monitor-card${collapsed ? ' is-collapsed' : ''}${
        fillWindow ? ' is-fill' : ''
      }`}
      style={collapsed || fillWindow ? undefined : { height }}
    >
      <div className="monitor-head">
        <DragGrip title="拖动排序，拖到窗口外可弹出为独立输出窗口" />
        <div className="monitor-title">
          <span className="dir-badge dir-out">OUT</span>
          <h2>{space.name}</h2>
          <span className="monitor-count">{entries.length}</span>
        </div>
        <div className="monitor-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={onClear}
            disabled={entries.length === 0}
            title="清空这个输出控件的转发记录"
          >
            <TrashIcon size={15} />
          </button>
          {!fillWindow && onToggleCollapse && (
            <button
              type="button"
              className={`icon-btn${collapsed ? '' : ' is-active'}`}
              onClick={onToggleCollapse}
              title={collapsed ? '展开' : '折叠'}
            >
              {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </button>
          )}
          <WidgetClose />
        </div>
      </div>

      {!collapsed && (
        <div className="monitor-body space-monitor-body" ref={listRef} onScroll={handleScroll}>
          {entries.length === 0 ? (
            <div className="monitor-empty">等待转发输出…</div>
          ) : (
            entries.map((entry) => (
              <div className="log-row" key={entry.id}>
                <span className="log-time">{formatTime(entry.time)}</span>
                <span className="log-tag" style={{ color: entry.parsed.tone }}>
                  {entry.parsed.label}
                </span>
                <span className="log-summary">
                  {entry.parsed.summary || `${entry.bytes.length} 字节`}
                </span>
                <span className="log-hex" title={toHex(entry.bytes)}>
                  {toHex(entry.bytes)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  )
}
