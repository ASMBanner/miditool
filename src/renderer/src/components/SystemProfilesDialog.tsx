import { useCallback, useEffect, useRef, useState } from 'react'
import { TrashIcon } from './icons'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { BUILTIN_LAYOUTS, applyBuiltinLayout } from '../lib/layoutPresets'
import { MAX_VIRTUAL_PORTS, MIN_VIRTUAL_PORTS, clampPortCount } from '../lib/virtualPorts'
import type { VirtualPorts } from '../lib/virtualPorts'
import { APP_NAME } from '../lib/brand'

interface SystemProfile {
  id: string
  name: string
  savedAt: number
  /** 保存时的 localStorage 快照（键 → 原始字符串） */
  data: Record<string, string>
}

interface SystemProfilesDialogProps {
  open: boolean
  onClose: () => void
  virtualPorts: VirtualPorts
  onApplyVirtualPorts: (
    outputs: number,
    inputs: number
  ) => Promise<{ ok: boolean; outputs: number; inputs: number }>
}

const PROFILE_KEY = STORAGE_KEYS.systemProfiles
const STORAGE_PREFIX = 'midi-studio.'

function isValidProfile(value: unknown): value is SystemProfile {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.savedAt === 'number' &&
    Boolean(item.data) &&
    typeof item.data === 'object'
  )
}

function loadProfiles(): SystemProfile[] {
  const stored = loadJSON<unknown>(PROFILE_KEY, [])
  return Array.isArray(stored) ? stored.filter(isValidProfile) : []
}

/** 快照当前全部工作环境状态（系统设置本身除外） */
function captureSnapshot(): Record<string, string> {
  const data: Record<string, string> = {}
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key || !key.startsWith(STORAGE_PREFIX) || key === PROFILE_KEY) continue
    const raw = localStorage.getItem(key)
    if (raw !== null) data[key] = raw
  }
  return data
}

function applySnapshot(profile: SystemProfile): void {
  const keys: string[] = []
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (key && key.startsWith(STORAGE_PREFIX) && key !== PROFILE_KEY) keys.push(key)
  }
  for (const key of keys) localStorage.removeItem(key)
  for (const [key, raw] of Object.entries(profile.data)) {
    if (key.startsWith(STORAGE_PREFIX) && key !== PROFILE_KEY) localStorage.setItem(key, raw)
  }
  window.location.reload()
}

function formatTime(value: number): string {
  try {
    return new Date(value).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return ''
  }
}

export function SystemProfilesDialog({
  open,
  onClose,
  virtualPorts,
  onApplyVirtualPorts
}: SystemProfilesDialogProps) {
  const [profiles, setProfiles] = useState<SystemProfile[]>(loadProfiles)
  const [name, setName] = useState('')
  const [portOutputs, setPortOutputs] = useState(virtualPorts.outputs)
  const [portInputs, setPortInputs] = useState(virtualPorts.inputs)
  const [portBusy, setPortBusy] = useState(false)
  const [portMessage, setPortMessage] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setProfiles(loadProfiles())
    setName('')
    setPortOutputs(virtualPorts.outputs)
    setPortInputs(virtualPorts.inputs)
    setPortMessage(null)
    const timer = window.setTimeout(() => nameRef.current?.focus(), 30)
    return () => window.clearTimeout(timer)
  }, [open, virtualPorts])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const persist = useCallback((next: SystemProfile[]) => {
    setProfiles(next)
    saveJSON(PROFILE_KEY, next)
  }, [])

  const saveCurrent = useCallback(() => {
    const targetName = name.trim() || `系统设置 ${profiles.length + 1}`
    const data = captureSnapshot()
    const existing = profiles.find((item) => item.name === targetName)
    const savedAt = Date.now()
    const next = existing
      ? profiles.map((item) => (item.id === existing.id ? { ...item, data, savedAt } : item))
      : [
          {
            id: `${savedAt.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
            name: targetName,
            savedAt,
            data
          },
          ...profiles
        ]
    persist(next)
    setName('')
  }, [name, persist, profiles])

  const overwrite = useCallback(
    (id: string) => {
      const data = captureSnapshot()
      persist(
        profiles.map((item) => (item.id === id ? { ...item, data, savedAt: Date.now() } : item))
      )
    },
    [persist, profiles]
  )

  const remove = useCallback(
    (id: string) => {
      persist(profiles.filter((item) => item.id !== id))
    },
    [persist, profiles]
  )

  const applyPorts = useCallback(async () => {
    setPortBusy(true)
    setPortMessage(null)
    const result = await onApplyVirtualPorts(portOutputs, portInputs)
    setPortBusy(false)
    setPortMessage(
      result.ok
        ? `已应用：虚拟输出 ${result.outputs} 个 · 虚拟输入 ${result.inputs} 个`
        : '应用失败：虚拟 MIDI 模块不可用'
    )
  }, [onApplyVirtualPorts, portOutputs, portInputs])

  if (!open) return null

  return (
    <div className="about-overlay" onClick={onClose}>
      <div
        className="about-card system-card"
        role="dialog"
        aria-modal="true"
        aria-label="系统设置"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="system-head">
          <h2>系统设置</h2>
          <p>保存当前工作环境；切换时自动恢复输入/输出设备、布局、控件状态与输出路由。</p>
        </div>

        <div className="system-section">
          <h3>虚拟 MIDI 端口</h3>
          <p>
            DAW 可把「{APP_NAME}」系列选为 MIDI 输入；「{APP_NAME} In」系列用于把 DAW 的
            MIDI 发回本应用。
          </p>
          <div className="system-ports">
            <label className="system-port-field">
              <span>虚拟输出</span>
              <input
                type="number"
                min={MIN_VIRTUAL_PORTS}
                max={MAX_VIRTUAL_PORTS}
                value={portOutputs}
                onChange={(event) => setPortOutputs(clampPortCount(Number(event.target.value)))}
              />
            </label>
            <label className="system-port-field">
              <span>虚拟输入</span>
              <input
                type="number"
                min={MIN_VIRTUAL_PORTS}
                max={MAX_VIRTUAL_PORTS}
                value={portInputs}
                onChange={(event) => setPortInputs(clampPortCount(Number(event.target.value)))}
              />
            </label>
            <button type="button" className="system-save-btn" onClick={applyPorts} disabled={portBusy}>
              {portBusy ? '应用中…' : '应用端口数'}
            </button>
          </div>
          <p className="system-port-status">
            {portMessage ?? `当前：虚拟输出 ${virtualPorts.outputs} 个 · 虚拟输入 ${virtualPorts.inputs} 个`}
          </p>
        </div>

        <div className="system-section">
          <h3>默认布局</h3>
          <p>一键切换常用界面，仅改变模块显示与排列，不会改动设备、预设与控件配置。</p>
          <div className="system-preset-list">
            {BUILTIN_LAYOUTS.map((layout) => (
              <div className="system-preset-row" key={layout.id}>
                <div className="system-preset-info">
                  <span className="system-preset-name">{layout.name}</span>
                  <span className="system-preset-desc">{layout.description}</span>
                </div>
                <button
                  type="button"
                  className="system-action is-primary"
                  onClick={() => applyBuiltinLayout(layout.id)}
                >
                  应用
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="system-save">
          <input
            ref={nameRef}
            className="system-input"
            value={name}
            maxLength={24}
            placeholder="设置名称（留空则自动命名）"
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') saveCurrent()
            }}
          />
          <button type="button" className="system-save-btn" onClick={saveCurrent}>
            保存当前设置
          </button>
        </div>

        <div className="system-list">
          {profiles.length === 0 ? (
            <p className="system-empty">还没有保存的设置，先输入名称并保存当前环境。</p>
          ) : (
            profiles.map((profile) => (
              <div className="system-row" key={profile.id}>
                <div className="system-row-info">
                  <span className="system-row-name" title={profile.name}>
                    {profile.name}
                  </span>
                  <span className="system-row-time">{formatTime(profile.savedAt)}</span>
                </div>
                <div className="system-row-actions">
                  <button
                    type="button"
                    className="system-action is-primary"
                    onClick={() => applySnapshot(profile)}
                  >
                    应用
                  </button>
                  <button type="button" className="system-action" onClick={() => overwrite(profile.id)}>
                    覆盖
                  </button>
                  <button
                    type="button"
                    className="system-action is-danger"
                    onClick={() => remove(profile.id)}
                    title="删除该设置"
                    aria-label={`删除 ${profile.name}`}
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="about-foot">
          <button type="button" className="about-close" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
