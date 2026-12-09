import { useEffect, useMemo, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  applySysexMask,
  parseBytes,
  parseHexInput,
  toHex
} from '../lib/midi'
import { openTextFile, saveTextFile } from '../lib/files'
import { loadJSON, saveJSON } from '../lib/storage'
import { CheckIcon, ChevronDown, ChevronUp, SendIcon, TrashIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

interface SysexPreset {
  id: string
  name: string
  bytes: number[]
}

const LIBRARY_KEY = 'midi-studio.sysex.library'
const MAX_LIBRARY = 50

function loadLibrary(): SysexPreset[] {
  const stored = loadJSON<unknown>(LIBRARY_KEY, [])
  if (!Array.isArray(stored)) return []
  const list: SysexPreset[] = []
  for (const value of stored) {
    if (!value || typeof value !== 'object') continue
    const item = value as Record<string, unknown>
    if (typeof item.id !== 'string' || !Array.isArray(item.bytes)) continue
    const bytes = item.bytes.filter(
      (byte): byte is number => Number.isInteger(byte) && (byte as number) >= 0 && (byte as number) <= 255
    )
    if (bytes.length === 0) continue
    list.push({ id: item.id, name: typeof item.name === 'string' ? item.name : 'SYSEX', bytes })
  }
  return list
}

interface RawSendProps {
  collapsed: boolean
  onSend: (bytes: number[]) => boolean
  onToggleCollapse: () => void
  onNotify?: (text: string) => void
}

export function RawSend({ collapsed, onSend, onToggleCollapse, onNotify }: RawSendProps) {
  const [text, setText] = useState('90 3C 64')
  const [defaultHex, setDefaultHex] = useState(true)
  const [mask, setMask] = useState(false)

  const parsed = useMemo(() => parseHexInput(text, defaultHex), [text, defaultHex])
  const bytes = useMemo(() => {
    if (parsed.error) return []
    return mask ? applySysexMask(parsed.bytes) : parsed.bytes
  }, [parsed, mask])

  const preview = bytes.length > 0 ? parseBytes(bytes) : null
  const disabled = Boolean(parsed.error) || bytes.length === 0

  const [library, setLibrary] = useState<SysexPreset[]>(loadLibrary)
  const [name, setName] = useState('')

  useEffect(() => {
    saveJSON(LIBRARY_KEY, library)
  }, [library])

  const saveToLibrary = (): void => {
    if (disabled) return
    const preset: SysexPreset = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim() || `SYSEX ${library.length + 1}`,
      bytes: [...bytes]
    }
    setLibrary((prev) => [preset, ...prev].slice(0, MAX_LIBRARY))
    setName('')
  }

  const loadPreset = (preset: SysexPreset): void => {
    setText(preset.bytes.map((byte) => byte.toString(16).padStart(2, '0')).join(' '))
    setDefaultHex(true)
    setMask(false)
  }

  const removePreset = (id: string): void => {
    setLibrary((prev) => prev.filter((preset) => preset.id !== id))
  }

  /** 把整个 SYSEX 库导出为 JSON */
  const exportLibrary = async (): Promise<void> => {
    if (library.length === 0) {
      onNotify?.('SYSEX 库为空，没有可导出的内容')
      return
    }
    const payload = {
      version: 1,
      items: library.map((preset) => ({ name: preset.name, bytes: preset.bytes }))
    }
    const stamp = new Date().toISOString().slice(0, 10)
    const ok = await saveTextFile(
      `asm-sysex-library-${stamp}.json`,
      JSON.stringify(payload, null, 2),
      'json'
    )
    onNotify?.(ok ? `已导出 ${library.length} 条 SYSEX` : '已取消导出')
  }

  /** 从 JSON 导入 SYSEX（兼容纯数组和 { items: [] }） */
  const importLibrary = async (): Promise<void> => {
    const content = await openTextFile()
    if (content === null) return
    try {
      const parsed = JSON.parse(content) as unknown
      const list = Array.isArray(parsed)
        ? parsed
        : (parsed as { items?: unknown } | null)?.items
      if (!Array.isArray(list)) throw new Error('missing items')
      const imported: SysexPreset[] = []
      for (const value of list) {
        if (!value || typeof value !== 'object') continue
        const item = value as Record<string, unknown>
        if (!Array.isArray(item.bytes)) continue
        const bytes = item.bytes.filter(
          (byte): byte is number =>
            Number.isInteger(byte) && (byte as number) >= 0 && (byte as number) <= 255
        )
        if (bytes.length === 0) continue
        imported.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name:
            typeof item.name === 'string' && item.name.trim()
              ? item.name.trim().slice(0, 32)
              : 'SYSEX',
          bytes
        })
      }
      if (imported.length === 0) {
        onNotify?.('导入失败：文件里没有有效的 SYSEX 数据')
        return
      }
      setLibrary((prev) => [...imported, ...prev].slice(0, MAX_LIBRARY))
      onNotify?.(`已导入 ${imported.length} 条 SYSEX`)
    } catch {
      onNotify?.('导入失败：不是有效的 SYSEX 库 JSON')
    }
  }

  return (
    <article
      className={`msg-card raw-card${collapsed ? ' is-collapsed' : ''}`}
      style={{ '--tone': 'var(--c-sysex)' } as CSSProperties}
    >
      <header className="msg-card-head">
        <div className="msg-heading">
          <DragGrip />
          <span className="tone-dot" />
          <h3>Any Message</h3>
          <span className="msg-short">RAW / SYSEX</span>
        </div>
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
      </header>

      {!collapsed && (
        <>
          <textarea
            className="raw-input"
            rows={3}
            spellCheck={false}
            value={text}
            placeholder="例如：90 3C 64 或 0xF0 0x7E 0x7F 0x09 0x01 0xF7"
            onChange={(event) => setText(event.target.value)}
          />

          <div className="raw-options">
            <label className="check-line">
              <input
                type="checkbox"
                checked={defaultHex}
                onChange={(event) => setDefaultHex(event.target.checked)}
              />
              <span className="check-box">
                <CheckIcon size={11} />
              </span>
              默认按十六进制解析
            </label>
            <label className="check-line">
              <input
                type="checkbox"
                checked={mask}
                onChange={(event) => setMask(event.target.checked)}
              />
              <span className="check-box">
                <CheckIcon size={11} />
              </span>
              SysEx 7-bit mask (0x7F)
            </label>
          </div>

          <div className={`raw-preview ${parsed.error ? 'has-error' : ''}`}>
            {parsed.error ? (
              <span className="raw-error">{parsed.error}</span>
            ) : preview ? (
              <>
                <span className="raw-type" style={{ color: preview.tone }}>
                  {preview.label}
                </span>
                <span className="raw-summary">{preview.summary}</span>
              </>
            ) : (
              <span className="raw-empty">输入字节后实时显示解析结果</span>
            )}
          </div>

          <div className="sysex-lib">
            <div className="sysex-lib-head">
              <span>SYSEX 库</span>
              <div className="sysex-lib-tools">
                <button type="button" className="text-btn" onClick={importLibrary} title="从 JSON 文件导入">
                  导入
                </button>
                <button
                  type="button"
                  className="text-btn"
                  onClick={exportLibrary}
                  disabled={library.length === 0}
                  title="把整个库导出为 JSON 文件"
                >
                  导出
                </button>
              </div>
              <span className="sysex-lib-count">{library.length}</span>
            </div>
            <div className="sysex-save">
              <input
                value={name}
                maxLength={32}
                placeholder="名称（可选）"
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    saveToLibrary()
                  }
                }}
              />
              <button type="button" className="text-btn" disabled={disabled} onClick={saveToLibrary}>
                保存到库
              </button>
            </div>
            {library.length > 0 && (
              <div className="sysex-list">
                {library.map((preset) => (
                  <div key={preset.id} className="sysex-item">
                    <button
                      type="button"
                      className="sysex-name"
                      title="载入到编辑框"
                      onClick={() => loadPreset(preset)}
                    >
                      {preset.name}
                    </button>
                    <code className="sysex-hex">{toHex(preset.bytes)}</code>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => onSend(preset.bytes)}
                    >
                      发送
                    </button>
                    <button
                      type="button"
                      className="mini-icon"
                      title="从库中删除"
                      onClick={() => removePreset(preset.id)}
                    >
                      <TrashIcon size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <footer className="msg-card-foot">
            <code className="hex-preview" title="即将发送的字节">
              {bytes.length > 0 ? toHex(bytes) : '—'}
            </code>
            <button
              type="button"
              className="send-btn"
              disabled={disabled}
              onClick={() => onSend(bytes)}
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
