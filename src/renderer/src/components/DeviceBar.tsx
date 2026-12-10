import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceInfo, MidiStatus } from '../hooks/useMidi'
import {
  DEFAULT_VIRTUAL_PORTS,
  isVirtualTarget,
  virtualPortIndex,
  virtualTargetId,
  virtualTargetLabel
} from '../lib/virtualPorts'
import type { VirtualPorts } from '../lib/virtualPorts'
import { BookmarkIcon, CheckIcon, ChevronDown, InfoIcon, PlugIcon, BrandLogo } from './icons'
import { APP_NAME, IS_BRAND_B } from '../lib/brand'
import { LANG_EVENT, getLang, setLang } from '../lib/i18n'
import type { Lang } from '../lib/i18n'

interface DeviceBarProps {
  status: MidiStatus
  inputs: DeviceInfo[]
  outputs: DeviceInfo[]
  selectedInputIds: string[]
  /** 输出目标列表，可包含 'virtual' 与 'all'；空数组表示不发送 */
  outputTargets: string[]
  onInputsChange: (ids: string[]) => void
  onOutputChange: (targets: string[]) => void
  onSelectAllInputs: () => void
  compact?: boolean
  /** both: 输入+输出；in: 仅输入；out: 仅输出 */
  mode?: 'both' | 'in' | 'out'
  /** 主进程虚拟端口是否可用 */
  virtualReady?: boolean
  /** 已配置的虚拟端口数量 */
  virtualPorts?: VirtualPorts
  /** 双向直通是否开启 */
  thru?: boolean
  onToggleThru?: () => void
  /** 视图菜单：可勾选显示在主窗口的模块（仅主窗口使用） */
  viewItems?: Array<{ id: string; label: string }>
  hiddenViews?: string[]
  onToggleView?: (id: string) => void
  onShowAllViews?: () => void
  /** 打开关于/版本信息界面（仅主窗口使用） */
  onShowAbout?: () => void
  /** 打开预设库抽屉（仅主窗口使用） */
  onShowPresets?: () => void
  /** 预设数量，用于按钮角标 */
  presetCount?: number
  /** 打开系统设置（保存/切换工作环境）界面（仅主窗口使用） */
  onShowSystemProfiles?: () => void
  /** PANIC：向所有输出发送全通道关音并停止回放/录制（仅主窗口使用） */
  onPanic?: () => void
}

const STATUS_TEXT: Record<MidiStatus, string> = {
  ready: 'MIDI 已就绪',
  requesting: '正在请求 MIDI…',
  denied: 'MIDI 未授权',
  unsupported: '不支持 Web MIDI'
}

function useOutsideClose(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])
  return ref
}

function DeviceIcon() {
  return <PlugIcon size={15} className="device-icon" />
}

function LanguageSwitch() {
  const [lang, setCurrent] = useState<Lang>(() => getLang())
  useEffect(() => {
    const sync = (): void => setCurrent(getLang())
    const onLang = (event: Event): void =>
      setCurrent((event as CustomEvent<Lang>).detail ?? getLang())
    window.addEventListener(LANG_EVENT, onLang)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(LANG_EVENT, onLang)
      window.removeEventListener('storage', sync)
    }
  }, [])
  const pick = (next: Lang): void => {
    setCurrent(next)
    setLang(next)
  }
  return (
    <div className="lang-switch" role="group" aria-label="Language">
      <button
        type="button"
        className={lang === 'zh' ? 'is-on' : ''}
        onClick={() => pick('zh')}
        aria-pressed={lang === 'zh'}
      >
        中文
      </button>
      <button
        type="button"
        className={lang === 'en' ? 'is-on' : ''}
        onClick={() => pick('en')}
        aria-pressed={lang === 'en'}
      >
        EN
      </button>
    </div>
  )
}

function InputPicker({
  devices,
  selectedIds,
  onChange,
  onSelectAll
}: {
  devices: DeviceInfo[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  onSelectAll: () => void
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useOutsideClose(close)

  const summary =
    selectedIds.length === 0
      ? '选择输入设备'
      : selectedIds.length === 1
        ? (devices.find((device) => device.id === selectedIds[0])?.name ?? '1 个输入设备')
        : `${selectedIds.length} 个输入设备`

  const toggle = (id: string): void => {
    if (selectedIds.includes(id)) onChange(selectedIds.filter((item) => item !== id))
    else onChange([...selectedIds, id])
  }

  return (
    <div className="picker" ref={ref}>
      <button
        type="button"
        className={`device-btn ${open ? 'is-open' : ''} ${selectedIds.length ? 'has-value' : ''}`}
        onClick={() => setOpen((value) => !value)}
        title={summary}
      >
        <span className="device-kind">IN</span>
        <DeviceIcon />
        <span className="device-name">{summary}</span>
        <ChevronDown size={14} className="device-chevron" />
      </button>
      {open && (
        <div className="picker-popover">
          <div className="popover-head">
            <span>MIDI 输入</span>
            <div className="popover-links">
              <button type="button" onClick={onSelectAll} disabled={devices.length === 0}>
                全选
              </button>
              <button type="button" onClick={() => onChange([])} disabled={selectedIds.length === 0}>
                清空
              </button>
            </div>
          </div>
          <div className="popover-list">
            {devices.length === 0 ? (
              <p className="popover-empty">未检测到 MIDI 输入设备，连接后会自动刷新。</p>
            ) : (
              devices.map((device) => {
                const checked = selectedIds.includes(device.id)
                return (
                  <label key={device.id} className={`pick-row ${checked ? 'is-checked' : ''}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggle(device.id)} />
                    <span className="pick-check">
                      <CheckIcon size={11} />
                    </span>
                    <span className="pick-name" title={device.name}>
                      {device.name}
                    </span>
                  </label>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function OutputPicker({
  devices,
  targets,
  virtualReady,
  virtualPorts,
  onChange
}: {
  devices: DeviceInfo[]
  targets: string[]
  virtualReady: boolean
  virtualPorts: VirtualPorts
  onChange: (targets: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useOutsideClose(close)

  const summary =
    targets.length === 0
      ? '不发送'
      : targets.includes('all')
        ? `全部输出 (${devices.length})`
        : targets.length === 1
          ? (() => {
              const index = virtualPortIndex(targets[0])
              return index !== null
                ? virtualTargetLabel(index)
                : (devices.find((device) => device.id === targets[0])?.name ?? '1 个输出设备')
            })()
          : `${targets.length} 个输出设备`

  const toggle = (value: string): void => {
    if (value === 'all') {
      onChange(targets.includes('all') ? [] : ['all'])
      return
    }
    // 已勾选「全部输出」时，取消某个设备会展开成显式设备列表
    const base = targets.includes('all')
      ? [...devices.map((device) => device.id), ...targets.filter(isVirtualTarget)]
      : targets
    if (base.includes(value)) onChange(base.filter((target) => target !== value))
    else onChange([...base, value])
  }

  const allChecked = targets.includes('all')
  const picked = (value: string): boolean =>
    isVirtualTarget(value) ? targets.includes(value) : allChecked || targets.includes(value)

  return (
    <div className="picker" ref={ref}>
      <button
        type="button"
        className={`device-btn ${open ? 'is-open' : ''} ${targets.length ? 'has-value' : ''}`}
        onClick={() => setOpen((value) => !value)}
        title={summary}
      >
        <span className="device-kind out">OUT</span>
        <DeviceIcon />
        <span className="device-name">{summary}</span>
        <ChevronDown size={14} className="device-chevron" />
      </button>
      {open && (
        <div className="picker-popover">
          <div className="popover-head">
            <span>MIDI 输出（可多选）</span>
            <div className="popover-links">
              <button type="button" onClick={() => onChange(['all'])} disabled={devices.length === 0}>
                全选
              </button>
              <button type="button" onClick={() => onChange([])} disabled={targets.length === 0}>
                清空
              </button>
            </div>
          </div>
          <div className="popover-list">
            {devices.length > 0 && (
              <label className={`pick-row ${allChecked ? 'is-checked' : ''}`}>
                <input type="checkbox" checked={allChecked} onChange={() => toggle('all')} />
                <span className="pick-check">
                  <CheckIcon size={11} />
                </span>
                <span className="pick-name">全部输出</span>
                <span className="pick-hint">{devices.length} 个设备</span>
              </label>
            )}
            {virtualReady &&
              Array.from({ length: virtualPorts.outputs }, (_, index) => {
                const id = virtualTargetId(index)
                return (
                  <label key={id} className={`pick-row ${picked(id) ? 'is-checked' : ''}`}>
                    <input
                      type="checkbox"
                      checked={targets.includes(id)}
                      onChange={() => toggle(id)}
                    />
                    <span className="pick-check">
                      <CheckIcon size={11} />
                    </span>
                    <span className="pick-name">{virtualTargetLabel(index)}</span>
                    <span className="pick-hint">
                      {index === 0 ? 'DAW 可选为输入' : `虚拟端口 ${index + 1}`}
                    </span>
                  </label>
                )
              })}
            {devices.map((device) => (
              <label
                key={device.id}
                className={`pick-row ${picked(device.id) ? 'is-checked' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={picked(device.id)}
                  onChange={() => toggle(device.id)}
                />
                <span className="pick-check">
                  <CheckIcon size={11} />
                </span>
                <span className="pick-name" title={device.name}>
                  {device.name}
                </span>
              </label>
            ))}
            {devices.length === 0 && !virtualReady && (
              <p className="popover-empty">未检测到 MIDI 输出设备。</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function ViewMenu({
  items,
  hidden,
  onToggle,
  onShowAll
}: {
  items: Array<{ id: string; label: string }>
  hidden: string[]
  onToggle: (id: string) => void
  onShowAll?: () => void
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useOutsideClose(close)

  return (
    <div className="picker picker--end" ref={ref}>
      <button
        type="button"
        className={`device-btn ${open ? 'is-open' : ''} ${hidden.length ? 'has-value' : ''}`}
        onClick={() => setOpen((value) => !value)}
        title="选择显示在主窗口的模块"
      >
        <span className="device-kind">VIEW</span>
        <span className="device-name">
          视图{hidden.length > 0 ? ` · 隐藏 ${hidden.length}` : ''}
        </span>
        <ChevronDown size={14} className="device-chevron" />
      </button>
      {open && (
        <div className="picker-popover">
          <div className="popover-head">
            <span>显示模块</span>
            <div className="popover-links">
              <button type="button" onClick={onShowAll} disabled={hidden.length === 0}>
                全部显示
              </button>
            </div>
          </div>
          <div className="popover-list">
            {items.map((item) => {
              const checked = !hidden.includes(item.id)
              return (
                <label key={item.id} className={`pick-row ${checked ? 'is-checked' : ''}`}>
                  <input type="checkbox" checked={checked} onChange={() => onToggle(item.id)} />
                  <span className="pick-check">
                    <CheckIcon size={11} />
                  </span>
                  <span className="pick-name" title={item.label}>
                    {item.label}
                  </span>
                </label>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

export function DeviceBar({
  status,
  inputs,
  outputs,
  selectedInputIds,
  outputTargets,
  onInputsChange,
  onOutputChange,
  onSelectAllInputs,
  compact = false,
  mode = 'both',
  virtualReady = false,
  virtualPorts = DEFAULT_VIRTUAL_PORTS,
  thru = false,
  onToggleThru,
  viewItems,
  hiddenViews = [],
  onToggleView,
  onShowAllViews,
  onShowAbout,
  onShowPresets,
  presetCount = 0,
  onShowSystemProfiles,
  onPanic
}: DeviceBarProps) {
  return (
    <header className={`topbar${compact ? ' topbar--compact' : ''}`}>
      {!compact && (
        <div className="brand">
          <div className={`brand-mark${IS_BRAND_B ? ' brand-mark--b' : ''}`}>
            <BrandLogo size={26} />
          </div>
          <div className="brand-copy">
            <h1>{APP_NAME}</h1>
            <span>MIDI CONTROL SUITE</span>
          </div>
        </div>
      )}

      <div className={`device-bar${mode === 'both' ? '' : ' device-bar--solo'}`}>
        {mode !== 'out' && (
          <InputPicker
            devices={inputs}
            selectedIds={selectedInputIds}
            onChange={onInputsChange}
            onSelectAll={onSelectAllInputs}
          />
        )}
        {mode !== 'in' && (
          <OutputPicker
            devices={outputs}
            targets={outputTargets}
            virtualReady={virtualReady}
            virtualPorts={virtualPorts}
            onChange={onOutputChange}
          />
        )}
        {mode !== 'in' && onToggleThru && (
          <button
            type="button"
            className={`route-btn ${thru ? 'is-on' : ''}`}
            onClick={onToggleThru}
            aria-pressed={thru}
            title="双向直通：所有选中的输入转发到当前输出；虚拟端口收到 DAW 的消息转发到当前输出"
          >
            <span className="route-dot" />
            直通
          </button>
        )}
      </div>

      {!compact && viewItems && onToggleView && (
        <ViewMenu
          items={viewItems}
          hidden={hiddenViews}
          onToggle={onToggleView}
          onShowAll={onShowAllViews}
        />
      )}

      {!compact && mode !== 'in' && onPanic && (
        <button
          type="button"
          className="panic-btn"
          onClick={onPanic}
          title="PANIC：向所有输出发送全通道 All Sound Off / All Notes Off / Reset All Controllers，并停止回放与录制"
          aria-label="PANIC"
        >
          PANIC
        </button>
      )}

      {!compact && onShowSystemProfiles && (
        <button
          type="button"
          className="about-btn system-btn"
          onClick={onShowSystemProfiles}
          title="系统设置：保存或切换工作环境"
          aria-label="系统设置"
        >
          SYS
        </button>
      )}

      {!compact && onShowPresets && (
        <button
          type="button"
          className="about-btn preset-btn"
          onClick={onShowPresets}
          title={presetCount > 0 ? `打开预设库（${presetCount}）` : '打开预设库'}
          aria-label="预设库"
        >
          <BookmarkIcon size={15} />
          {presetCount > 0 && <span className="preset-badge">{presetCount}</span>}
        </button>
      )}

      {!compact && onShowAbout && (
        <button
          type="button"
          className="about-btn"
          onClick={onShowAbout}
          title={`关于 ${APP_NAME}`}
          aria-label={`关于 ${APP_NAME}`}
        >
          <InfoIcon size={16} />
        </button>
      )}

      {!compact && <LanguageSwitch />}

      <div className={`status-pill status-${status}`} title={STATUS_TEXT[status]}>
        <span className="status-dot" />
        <span className="status-text">{STATUS_TEXT[status]}</span>
        {status === 'ready' && !compact && (
          <span className="status-count">
            {inputs.length} IN · {outputs.length} OUT
          </span>
        )}
      </div>
    </header>
  )
}
