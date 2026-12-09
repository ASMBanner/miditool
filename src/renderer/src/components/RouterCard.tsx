import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { DeviceInfo } from '../hooks/useMidi'
import { formatTime, toHex } from '../lib/midi'
import type { LogEntry, OutputSpace } from '../lib/midi'
import {
  isVirtualTarget,
  virtualPortIndex,
  virtualTargetId,
  virtualTargetLabel
} from '../lib/virtualPorts'
import type { VirtualPorts } from '../lib/virtualPorts'
import { CheckIcon, ChevronDown, ChevronUp, TrashIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

const CHANNELS = Array.from({ length: 16 }, (_, index) => index + 1)
const MAX_SPACES = 8

interface RouterCardProps {
  spaces: OutputSpace[]
  entries: Record<string, LogEntry[]>
  outputs: DeviceInfo[]
  virtualReady: boolean
  virtualPorts: VirtualPorts
  collapsed: boolean
  onChange: (spaces: OutputSpace[]) => void
  onToggleCollapse: () => void
  onClearEntries: (spaceId: string) => void
}

function SpaceLog({ entries }: { entries: LogEntry[] }) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = ref.current
    if (node) node.scrollTop = node.scrollHeight
  }, [entries])

  return (
    <div className="space-log" ref={ref}>
      {entries.length === 0 ? (
        <p className="space-log-empty">暂无转发消息</p>
      ) : (
        entries.map((entry) => (
          <div className="space-log-row" key={entry.id}>
            <span className="space-log-time">{formatTime(entry.time)}</span>
            <span className="space-log-summary">{entry.parsed.summary}</span>
            <code>{toHex(entry.bytes)}</code>
          </div>
        ))
      )}
    </div>
  )
}

interface SpaceRowProps {
  space: OutputSpace
  entries: LogEntry[]
  outputs: DeviceInfo[]
  virtualReady: boolean
  virtualPorts: VirtualPorts
  onChange: (patch: Partial<OutputSpace>) => void
  onRemove: () => void
  onClear: () => void
}

function SpaceRow({
  space,
  entries,
  outputs,
  virtualReady,
  virtualPorts,
  onChange,
  onRemove,
  onClear
}: SpaceRowProps) {
  const [showMonitor, setShowMonitor] = useState(false)
  const [showTargets, setShowTargets] = useState(false)

  const toggleChannel = (channel: number): void => {
    const has = space.channels.includes(channel)
    const channels = has
      ? space.channels.filter((value) => value !== channel)
      : [...space.channels, channel].sort((a, b) => a - b)
    onChange({ channels })
  }

  const toggleTarget = (value: string): void => {
    if (value === 'all') {
      onChange({ targets: space.targets.includes('all') ? [] : ['all'] })
      return
    }
    // 已勾选「全部输出」时，取消某个设备会展开成显式设备列表
    const base = space.targets.includes('all')
      ? [...outputs.map((device) => device.id), ...space.targets.filter(isVirtualTarget)]
      : space.targets
    onChange({
      targets: base.includes(value)
        ? base.filter((target) => target !== value)
        : [...base, value]
    })
  }

  const targetChecked = (value: string): boolean =>
    isVirtualTarget(value)
      ? space.targets.includes(value)
      : space.targets.includes('all') || space.targets.includes(value)

  const targetSummary =
    space.targets.length === 0
      ? '未选择输出'
      : space.targets.includes('all')
        ? '全部输出'
        : space.targets.length === 1
          ? (() => {
              const index = virtualPortIndex(space.targets[0])
              return index !== null
                ? virtualTargetLabel(index)
                : (outputs.find((device) => device.id === space.targets[0])?.name ??
                    '1 个输出设备')
            })()
          : `${space.targets.length} 个输出设备`

  const channelSummary =
    space.channels.length === 0
      ? '未选择通道'
      : space.channels.length === 16
        ? '全部通道'
        : `CH ${space.channels.join(' / ')}`

  return (
    <div className={`space-row${space.enabled ? '' : ' is-off'}`}>
      <div className="space-row-head">
        <button
          type="button"
          className={`space-power${space.enabled ? ' is-on' : ''}`}
          onClick={() => onChange({ enabled: !space.enabled })}
          aria-pressed={space.enabled}
          title={space.enabled ? '点击停用这个输出控件' : '点击启用这个输出控件'}
        >
          <span className="space-power-dot" />
          {space.enabled ? '启用' : '停用'}
        </button>
        <input
          className="space-name"
          value={space.name}
          maxLength={24}
          placeholder="控件名称"
          onChange={(event) => onChange({ name: event.target.value })}
        />
        <button
          type="button"
          className={`space-select space-target${showTargets ? ' is-open' : ''}`}
          onClick={() => setShowTargets((value) => !value)}
          title="输出设备（可多选）"
        >
          <span className="space-target-name">{targetSummary}</span>
          {showTargets ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
        <button
          type="button"
          className="mini-icon space-remove"
          onClick={onRemove}
          title="删除这个输出控件"
        >
          <TrashIcon size={13} />
        </button>
      </div>

      {showTargets && (
        <div className="space-targets">
          {outputs.length > 0 && (
            <label className={`pick-row ${space.targets.includes('all') ? 'is-checked' : ''}`}>
              <input
                type="checkbox"
                checked={space.targets.includes('all')}
                onChange={() => toggleTarget('all')}
              />
              <span className="pick-check">
                <CheckIcon size={11} />
              </span>
              <span className="pick-name">全部输出</span>
              <span className="pick-hint">{outputs.length} 个设备</span>
            </label>
          )}
          {virtualReady &&
            Array.from({ length: virtualPorts.outputs }, (_, index) => {
              const id = virtualTargetId(index)
              return (
                <label key={id} className={`pick-row ${targetChecked(id) ? 'is-checked' : ''}`}>
                  <input
                    type="checkbox"
                    checked={space.targets.includes(id)}
                    onChange={() => toggleTarget(id)}
                  />
                  <span className="pick-check">
                    <CheckIcon size={11} />
                  </span>
                  <span className="pick-name">{virtualTargetLabel(index)}</span>
                </label>
              )
            })}
          {outputs.map((device) => (
            <label
              key={device.id}
              className={`pick-row ${targetChecked(device.id) ? 'is-checked' : ''}`}
            >
              <input
                type="checkbox"
                checked={targetChecked(device.id)}
                onChange={() => toggleTarget(device.id)}
              />
              <span className="pick-check">
                <CheckIcon size={11} />
              </span>
              <span className="pick-name" title={device.name}>
                {device.name}
              </span>
            </label>
          ))}
          {outputs.length === 0 && !virtualReady && (
            <p className="space-targets-empty">未检测到 MIDI 输出设备。</p>
          )}
        </div>
      )}

      <div className="space-channels">
        <span className="space-label">输入通道</span>
        <div className="ch-chips">
          {CHANNELS.map((channel) => (
            <button
              key={channel}
              type="button"
              className={`ch-chip${space.channels.includes(channel) ? ' is-on' : ''}`}
              onClick={() => toggleChannel(channel)}
              aria-pressed={space.channels.includes(channel)}
            >
              {channel}
            </button>
          ))}
        </div>
        <div className="ch-actions">
          <button
            type="button"
            className="ch-action"
            onClick={() => onChange({ channels: [...CHANNELS] })}
          >
            全选
          </button>
          <button type="button" className="ch-action" onClick={() => onChange({ channels: [] })}>
            清空
          </button>
        </div>
      </div>

      <div className="space-meta">
        <label className="space-remap">
          <span className="space-label">输出通道</span>
          <select
            className="space-select"
            value={space.remap ?? 0}
            onChange={(event) => {
              const value = Number(event.target.value)
              onChange({ remap: value >= 1 && value <= 16 ? value : null })
            }}
          >
            <option value={0}>保持原通道</option>
            {CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                改为 CH {channel}
              </option>
            ))}
          </select>
        </label>
        <span className="space-route-hint">
          {channelSummary} → {space.remap ? `CH ${space.remap}` : '原通道'}
        </span>
        <button
          type="button"
          className="space-monitor-btn"
          onClick={() => setShowMonitor((value) => !value)}
        >
          监视{entries.length > 0 ? ` (${entries.length})` : ''}
          {showMonitor ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
        </button>
      </div>

      {showMonitor && (
        <div className="space-monitor">
          <div className="space-monitor-head">
            <span>转发记录</span>
            <button
              type="button"
              className="ch-action"
              onClick={onClear}
              disabled={entries.length === 0}
            >
              清空
            </button>
          </div>
          <SpaceLog entries={entries} />
        </div>
      )}
    </div>
  )
}

export function RouterCard({
  spaces,
  entries,
  outputs,
  virtualReady,
  virtualPorts,
  collapsed,
  onChange,
  onToggleCollapse,
  onClearEntries
}: RouterCardProps) {
  const addSpace = (): void => {
    const index = spaces.length + 1
    onChange([
      ...spaces,
      {
        id: `space-${Date.now().toString(36)}`,
        name: `输出控件 ${index}`,
        targets: [],
        enabled: true,
        channels: [],
        remap: null
      }
    ])
  }

  const patchSpace = (id: string, patch: Partial<OutputSpace>): void => {
    onChange(spaces.map((space) => (space.id === id ? { ...space, ...patch } : space)))
  }

  return (
    <article
      className={`msg-card router-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': '#f7941e' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>输出控件</h3>
          <span className="msg-short">OUTPUT CONTROLS</span>
        </div>
        <div className="msg-card-tools">
          {!collapsed && (
            <button
              type="button"
              className="space-add"
              onClick={addSpace}
              disabled={spaces.length >= MAX_SPACES}
              title="新增一个输出控件"
            >
              ＋ 新增输出控件
            </button>
          )}
          <button
            type="button"
            className="mini-icon"
            onClick={onToggleCollapse}
            title={collapsed ? '展开' : '折叠'}
          >
            {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="router-body">
          {spaces.length === 0 ? (
            <p className="router-empty">
              还没有输出控件。点击「＋ 新增输出控件」，选择一个或多个输出设备、勾选要转发的输入通道，即可把消息转发出去（可统一改为指定通道）。
            </p>
          ) : (
            spaces.map((space) => (
              <SpaceRow
                key={space.id}
                space={space}
                entries={entries[space.id] ?? []}
                outputs={outputs}
                virtualReady={virtualReady}
                virtualPorts={virtualPorts}
                onChange={(patch) => patchSpace(space.id, patch)}
                onRemove={() => onChange(spaces.filter((item) => item.id !== space.id))}
                onClear={() => onClearEntries(space.id)}
              />
            ))
          )}
        </div>
      )}
    </article>
  )
}
