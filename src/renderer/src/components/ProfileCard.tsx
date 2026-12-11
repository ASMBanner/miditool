import { useEffect, useMemo, useState } from 'react'
import { openTextFile, saveTextFile } from '../lib/files'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import {
  BUILTIN_PROFILE_IDS,
  BUILTIN_PROFILES,
  normalizeProfile,
  paramAddress,
  paramKey,
  paramToBytes
} from '../lib/profiles'
import type { DeviceProfile, ProfileParam } from '../lib/profiles'
import { DragGrip, WidgetClose, useWidgetDragStart } from './Widget'

interface Props {
  collapsed: boolean
  onToggleCollapse: () => void
  onSend: (bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  onNotify: (text: string) => void
}

const MAX_ROWS = 300

/** 按显示步进取整并限制在参数范围内 */
function snapValue(p: ProfileParam, value: number): number {
  const step = p.st ?? 1
  const snapped = step < 1 ? Math.round(value / step) * step : Math.round(value)
  const rounded = step < 1 ? Math.round(snapped * 10) / 10 : snapped
  return Math.max(p.min, Math.min(p.max, rounded))
}

/** 显示值文本（Cutoff 等带小数的参数保留一位） */
function formatValue(p: ProfileParam, value: number): string {
  return p.st !== undefined && p.st < 1 ? value.toFixed(1) : String(Math.round(value))
}

function loadImported(): DeviceProfile[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.importedProfiles, [])
  if (!Array.isArray(stored)) return []
  return stored
    .map((item) => normalizeProfile(item))
    .filter((item): item is DeviceProfile => Boolean(item))
}

function loadValues(): Record<string, number> {
  const stored = loadJSON<unknown>(STORAGE_KEYS.profileValues, {})
  if (!stored || typeof stored !== 'object') return {}
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value)) out[key] = value
  }
  return out
}

export function ProfileCard({ collapsed, onToggleCollapse, onSend, onNotify }: Props) {
  const dragStart = useWidgetDragStart()
  const [imported, setImported] = useState<DeviceProfile[]>(loadImported)
  const [profileId, setProfileId] = useState<string>(() => {
    const saved = loadJSON<unknown>(STORAGE_KEYS.profileSelected, null)
    return typeof saved === 'string' ? saved : BUILTIN_PROFILES[0].id
  })
  const [channel, setChannel] = useState<number>(() =>
    loadJSON<number>(STORAGE_KEYS.profileChannel, 1)
  )
  const [mode, setMode] = useState<'auto' | 'nrpn' | 'cc'>(() =>
    loadJSON<'auto' | 'nrpn' | 'cc'>(STORAGE_KEYS.profileMode, 'auto')
  )
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState('VOICE')
  const [values, setValues] = useState<Record<string, number>>(loadValues)
  const [selectedKey, setSelectedKey] = useState<string>('')
  const [live, setLive] = useState(true)

  const profiles = useMemo(() => [...BUILTIN_PROFILES, ...imported], [imported])
  const profile = profiles.find((item) => item.id === profileId) ?? BUILTIN_PROFILES[0]

  const groups = useMemo(() => {
    const set = new Set<string>()
    for (const p of profile.params) set.add(p.g)
    return ['ALL', ...Array.from(set).sort()]
  }, [profile])

  useEffect(() => {
    if (!groups.includes(group)) setGroup(groups.includes('VOICE') ? 'VOICE' : groups[0] ?? 'ALL')
  }, [groups, group])

  useEffect(() => saveJSON(STORAGE_KEYS.importedProfiles, imported), [imported])
  useEffect(() => saveJSON(STORAGE_KEYS.profileSelected, profileId), [profileId])
  useEffect(() => saveJSON(STORAGE_KEYS.profileChannel, channel), [channel])
  useEffect(() => saveJSON(STORAGE_KEYS.profileMode, mode), [mode])
  useEffect(() => saveJSON(STORAGE_KEYS.profileValues, values), [values])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = profile.params.filter((p) => {
      if (q) {
        return (
          p.n.toLowerCase().includes(q) ||
          p.g.toLowerCase().includes(q) ||
          paramAddress(p).toLowerCase().includes(q)
        )
      }
      return group === 'ALL' || p.g === group
    })
    return { total: list.length, rows: list.slice(0, MAX_ROWS) }
  }, [profile, query, group])

  const selected = useMemo<ProfileParam | null>(() => {
    if (!selectedKey) return null
    return profile.params.find((p) => paramKey(p) === selectedKey) ?? null
  }, [profile, selectedKey])

  const sendMode = (p: ProfileParam): 'nrpn' | 'cc' => {
    if (mode === 'nrpn') return 'nrpn'
    if (mode === 'cc') return 'cc'
    return p.m !== undefined ? 'nrpn' : 'cc'
  }

  const sendParam = (p: ProfileParam, value: number): boolean => {
    const target = sendMode(p)
    const bytes = paramToBytes(p, channel, value, target)
    if (!bytes) {
      onNotify(target === 'cc' ? '该参数没有 CC 编号' : '该参数没有 NRPN 地址')
      return false
    }
    return onSend(bytes, { silent: true })
  }

  const setValue = (p: ProfileParam, value: number, immediate: boolean) => {
    const key = paramKey(p)
    const clamped = snapValue(p, value)
    setValues((prev) => ({ ...prev, [key]: clamped }))
    if (immediate || live) sendParam(p, clamped)
  }

  const importProfile = async () => {
    const text = await openTextFile()
    if (!text) return
    try {
      const parsed = normalizeProfile(JSON.parse(text))
      if (!parsed) {
        onNotify('参数表格式不正确：需要 { name, params: [...] }')
        return
      }
      const id = `${parsed.id || 'imported'}-${imported.length + 1}`
      const next = { ...parsed, id }
      setImported((prev) => [...prev, next])
      setProfileId(id)
      setQuery('')
      setGroup(next.params[0]?.g ?? 'ALL')
      onNotify(`已导入 ${parsed.params.length} 个参数`)
    } catch {
      onNotify('导入失败：JSON 解析错误')
    }
  }

  const exportProfile = async () => {
    const ok = await saveTextFile(
      `${profile.id}-profile.json`,
      JSON.stringify({ ...profile, values }, null, 2),
      'json'
    )
    if (ok) onNotify('参数表已导出')
  }

  const removeImported = () => {
    if (BUILTIN_PROFILE_IDS.has(profile.id)) return
    setImported((prev) => prev.filter((item) => item.id !== profile.id))
    setProfileId(BUILTIN_PROFILES[0].id)
  }

  const currentValue = selected ? (values[paramKey(selected)] ?? selected.d ?? selected.min) : 0

  return (
    <div className="msg-card rd-card" style={{ ['--tone' as string]: 'var(--c-pc)' }}>
      <header className="msg-card-head">
        <button
          type="button"
          className="collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <span className="tone-dot" />
        <div className="msg-heading is-draggable" onPointerDown={dragStart ?? undefined}>
          <DragGrip />
          <h2>设备参数</h2>
          <span className="msg-short">PROFILE</span>
        </div>
        <div className="msg-card-tools">
          <span className="rd-count mono">{profile.params.length} 参数</span>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="timed-body rd-body">
          <div className="rd-toolbar">
            <label className="timed-field">
              <span>参数表</span>
              <select
                className="timed-input"
                value={profile.id}
                onChange={(event) => {
                  setProfileId(event.target.value)
                  setSelectedKey('')
                }}
              >
                {profiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="timed-field">
              <span>通道</span>
              <input
                className="timed-input mono"
                type="number"
                min={1}
                max={16}
                value={channel}
                onChange={(event) => setChannel(Math.max(1, Math.min(16, Number(event.target.value) || 1)))}
              />
            </label>
            <label className="timed-field">
              <span>发送方式</span>
              <select
                className="timed-input"
                value={mode}
                onChange={(event) => setMode(event.target.value as 'auto' | 'nrpn' | 'cc')}
              >
                <option value="auto">自动</option>
                <option value="nrpn">NRPN</option>
                <option value="cc">CC</option>
              </select>
            </label>
            <div className="timed-actions">
              <button type="button" className="text-btn" onClick={importProfile} title="导入 JSON 参数表">
                导入
              </button>
              <button type="button" className="text-btn" onClick={exportProfile} title="导出当前参数表与数值">
                导出
              </button>
              {!BUILTIN_PROFILE_IDS.has(profile.id) && (
                <button type="button" className="text-btn" onClick={removeImported}>
                  移除
                </button>
              )}
            </div>
          </div>

          <div className="rd-filters">
            <input
              className="timed-input rd-search"
              placeholder="搜索参数名或地址，如 cutoff / NRPN 3F:13"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              className="timed-input"
              value={group}
              onChange={(event) => setGroup(event.target.value)}
              disabled={Boolean(query)}
            >
              {groups.map((item) => (
                <option key={item} value={item}>
                  {item === 'ALL' ? '全部分组' : item}
                </option>
              ))}
            </select>
            <span className="rd-count mono">
              {filtered.total}
              {filtered.total > MAX_ROWS ? `（显示前 ${MAX_ROWS}）` : ''}
            </span>
          </div>

          <div className="rd-list" role="listbox" aria-label="参数列表">
            {filtered.rows.map((p) => {
              const key = paramKey(p)
              const active = key === selectedKey
              const value = values[key] ?? p.d ?? p.min
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`rd-row${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedKey(key)}
                >
                  <span className="rd-row-name">{p.n}</span>
                  <span className="rd-row-group">{p.g}</span>
                  <span className="rd-row-addr mono">{paramAddress(p)}</span>
                  <span className="rd-row-value mono">{formatValue(p, value)}</span>
                </button>
              )
            })}
            {filtered.rows.length === 0 && <div className="timed-hint">没有匹配的参数</div>}
          </div>

          {selected && (
            <div className="rd-editor">
              <div className="rd-editor-head">
                <strong>{selected.n}</strong>
                <span className="mono">{paramAddress(selected)}</span>
                {selected.cc !== undefined && <span className="rd-tag mono">CC {selected.cc}</span>}
              </div>
              <div className="rd-editor-row">
                <input
                  type="range"
                  min={selected.min}
                  max={selected.max}
                  step={selected.st ?? 1}
                  value={currentValue}
                  onChange={(event) => setValue(selected, Number(event.target.value), false)}
                  onPointerUp={() => setValue(selected, currentValue, true)}
                />
                <input
                  className="timed-input mono"
                  type="number"
                  min={selected.min}
                  max={selected.max}
                  step={selected.st ?? 1}
                  value={currentValue}
                  onChange={(event) => setValue(selected, Number(event.target.value), false)}
                  onBlur={() => setValue(selected, currentValue, true)}
                />
                <span className="rd-range mono">
                  {formatValue(selected, selected.min)}–{formatValue(selected, selected.max)}
                </span>
                <button
                  type="button"
                  className="rec-btn"
                  onClick={() => {
                    if (sendParam(selected, currentValue)) {
                      onNotify(`已发送 ${selected.n} = ${formatValue(selected, currentValue)}`)
                    }
                  }}
                >
                  发送
                </button>
              </div>
              <label className="rd-live">
                <input type="checkbox" checked={live} onChange={(event) => setLive(event.target.checked)} />
                拖动时实时发送
              </label>
            </div>
          )}

          <div className="timed-hint">
            参数范围与设备屏幕显示一致（如 Cutoff 0–128、Polyphony 0–8），发送时自动换算为设备内部值。
            内置参数表：Leviasynth（ASC51 linux_project），Hydrasynth Keyboard / Desktop / Deluxe / Explorer（各产品 V2.0 工程）。
          </div>
        </div>
      )}
    </div>
  )
}
