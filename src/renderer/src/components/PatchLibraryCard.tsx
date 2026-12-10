import { useEffect, useMemo, useRef, useState } from 'react'
import { openTextFile, saveBinaryFile, saveTextFile } from '../lib/files'
import { onMidiIn } from '../lib/midiBus'
import { parseHexInput, toHex, toHexByte } from '../lib/midi'
import { bytesToBase64 } from '../lib/smf'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { DragGrip, WidgetClose, useWidgetDragStart } from './Widget'

interface Props {
  collapsed: boolean
  onToggleCollapse: () => void
  onSend: (bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  onNotify: (text: string) => void
}

interface Patch {
  id: string
  name: string
  category: string
  bytes: number[]
  createdAt: number
}

interface DiffRow {
  offset: number
  a: number | null
  b: number | null
}

const MAX_DIFF_ROWS = 200

function isPatch(raw: unknown): raw is Patch {
  if (!raw || typeof raw !== 'object') return false
  const item = raw as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    Array.isArray(item.bytes) &&
    item.bytes.every((byte) => typeof byte === 'number' && byte >= 0 && byte <= 255)
  )
}

function loadPatches(): Patch[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.patches, [])
  if (!Array.isArray(stored)) return []
  return stored.filter(isPatch).map((patch) => ({
    ...patch,
    category: typeof patch.category === 'string' ? patch.category : 'OTHER',
    createdAt: typeof patch.createdAt === 'number' ? patch.createdAt : Date.now()
  }))
}

function isSysex(bytes: number[]): boolean {
  return bytes.length >= 2 && bytes[0] === 0xf0 && bytes[bytes.length - 1] === 0xf7
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function newId(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function PatchLibraryCard({ collapsed, onToggleCollapse, onSend, onNotify }: Props) {
  const dragStart = useWidgetDragStart()
  const [patches, setPatches] = useState<Patch[]>(loadPatches)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [draft, setDraft] = useState<number[]>([])
  const [draftName, setDraftName] = useState('')
  const [draftCategory, setDraftCategory] = useState('OTHER')
  const [manualHex, setManualHex] = useState('')
  const [diffA, setDiffA] = useState('')
  const [diffB, setDiffB] = useState('')

  const capturingRef = useRef(capturing)
  capturingRef.current = capturing

  useEffect(() => saveJSON(STORAGE_KEYS.patches, patches), [patches])

  useEffect(() => {
    const off = onMidiIn((bytes) => {
      if (!capturingRef.current || !isSysex(bytes)) return
      setDraft(bytes)
      setDraftName(`捕获 ${new Date().toLocaleTimeString()}`)
      setCapturing(false)
      onNotify(`已捕获 SysEx ${bytes.length} 字节，命名后保存`)
    })
    return off
  }, [onNotify])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return patches
    return patches.filter(
      (patch) =>
        patch.name.toLowerCase().includes(q) || patch.category.toLowerCase().includes(q)
    )
  }, [patches, query])

  const selected = patches.find((patch) => patch.id === selectedId) ?? null
  const categories = useMemo(() => {
    const set = new Set<string>(['OTHER'])
    for (const patch of patches) set.add(patch.category)
    return Array.from(set).sort()
  }, [patches])

  const diff = useMemo(() => {
    const a = patches.find((patch) => patch.id === diffA)
    const b = patches.find((patch) => patch.id === diffB)
    if (!a || !b) return null
    const length = Math.max(a.bytes.length, b.bytes.length)
    const rows: DiffRow[] = []
    for (let index = 0; index < length; index += 1) {
      const left = index < a.bytes.length ? a.bytes[index] : null
      const right = index < b.bytes.length ? b.bytes[index] : null
      if (left !== right) rows.push({ offset: index, a: left, b: right })
    }
    return { a, b, rows, length }
  }, [patches, diffA, diffB])

  const saveDraft = () => {
    if (draft.length === 0) {
      onNotify('没有可保存的数据，请先捕获或粘贴 HEX')
      return
    }
    const patch: Patch = {
      id: newId(),
      name: draftName.trim() || `补丁 ${patches.length + 1}`,
      category: draftCategory.trim().toUpperCase() || 'OTHER',
      bytes: [...draft],
      createdAt: Date.now()
    }
    setPatches((prev) => [patch, ...prev])
    setSelectedId(patch.id)
    setDraft([])
    setDraftName('')
    onNotify(`已保存「${patch.name}」`)
  }

  const applyManual = () => {
    const parsed = parseHexInput(manualHex, true)
    if (parsed.error) {
      onNotify(parsed.error)
      return
    }
    if (parsed.bytes.length === 0) {
      onNotify('请输入 HEX 字节')
      return
    }
    setDraft(parsed.bytes)
    if (!draftName) setDraftName(`粘贴 ${new Date().toLocaleTimeString()}`)
  }

  const remove = (patch: Patch) => {
    setPatches((prev) => prev.filter((item) => item.id !== patch.id))
    if (selectedId === patch.id) setSelectedId('')
    if (diffA === patch.id) setDiffA('')
    if (diffB === patch.id) setDiffB('')
  }

  const rename = (patch: Patch, name: string, category: string) => {
    setPatches((prev) =>
      prev.map((item) => (item.id === patch.id ? { ...item, name, category } : item))
    )
  }

  const exportSyx = async (patch: Patch) => {
    const safe = patch.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
    const ok = await saveBinaryFile(`${safe}.syx`, bytesToBase64(Uint8Array.from(patch.bytes)))
    if (ok) onNotify('已导出 .syx')
  }

  const exportLibrary = async () => {
    const payload = {
      type: 'midi-patch-library',
      version: 1,
      exportedAt: new Date().toISOString(),
      patches
    }
    const ok = await saveTextFile('midi-patcher.json', JSON.stringify(payload, null, 2), 'json')
    if (ok) onNotify('补丁库已导出')
  }

  const importLibrary = async () => {
    const text = await openTextFile()
    if (!text) return
    try {
      const raw = JSON.parse(text) as unknown
      const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === 'object' && Array.isArray((raw as { patches?: unknown }).patches)
          ? (raw as { patches: unknown[] }).patches
          : null
      if (!list) {
        onNotify('补丁库格式不正确：需要 { patches: [...] }')
        return
      }
      const loaded = list.filter(isPatch).map((patch) => ({
        ...patch,
        id: newId(),
        category: typeof patch.category === 'string' ? patch.category : 'OTHER',
        createdAt: typeof patch.createdAt === 'number' ? patch.createdAt : Date.now()
      }))
      if (loaded.length === 0) {
        onNotify('没有有效的补丁数据')
        return
      }
      setPatches((prev) => [...loaded, ...prev])
      onNotify(`已导入 ${loaded.length} 个补丁`)
    } catch {
      onNotify('导入失败：JSON 解析错误')
    }
  }

  const sendPatch = (patch: Patch) => {
    if (onSend(patch.bytes)) onNotify(`已发送「${patch.name}」`)
  }

  return (
    <div className="msg-card rd-card" style={{ ['--tone' as string]: 'var(--c-sysex)' }}>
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
          <h2>补丁库</h2>
          <span className="msg-short">PATCH</span>
        </div>
        <div className="msg-card-tools">
          <span className={`rd-count mono${capturing ? ' is-live' : ''}`}>
            {capturing ? '捕获中…' : `${patches.length} 条`}
          </span>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="timed-body rd-body">
          <div className="rd-toolbar">
            <label className="timed-field">
              <span>名称</span>
              <input
                className="timed-input"
                value={draftName}
                placeholder="补丁名称"
                onChange={(event) => setDraftName(event.target.value)}
              />
            </label>
            <label className="timed-field">
              <span>分类</span>
              <input
                className="timed-input"
                list="patch-categories"
                value={draftCategory}
                onChange={(event) => setDraftCategory(event.target.value)}
              />
              <datalist id="patch-categories">
                {categories.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </label>
            <div className="timed-actions">
              <button
                type="button"
                className={`rec-btn${capturing ? ' is-stop' : ''}`}
                onClick={() => setCapturing((prev) => !prev)}
              >
                {capturing ? '停止捕获' : '捕获 SysEx'}
              </button>
              <button type="button" className="text-btn" onClick={saveDraft}>
                保存
              </button>
            </div>
          </div>

          <div className="rd-filters">
            <input
              className="timed-input rd-search"
              placeholder="粘贴 SysEx HEX，如 F0 7E 06 01 F7"
              value={manualHex}
              onChange={(event) => setManualHex(event.target.value)}
            />
            <button type="button" className="text-btn" onClick={applyManual}>
              载入
            </button>
            <span className="rd-count mono">{draft.length} 字节</span>
          </div>

          {draft.length > 0 && (
            <div className="rd-hex mono">{toHex(draft.slice(0, 64))}{draft.length > 64 ? ' …' : ''}</div>
          )}

          <div className="rd-filters">
            <input
              className="timed-input rd-search"
              placeholder="搜索补丁名或分类"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="timed-actions">
              <button type="button" className="text-btn" onClick={importLibrary}>
                导入库
              </button>
              <button type="button" className="text-btn" onClick={exportLibrary}>
                导出库
              </button>
            </div>
          </div>

          <div className="rd-list" role="listbox" aria-label="补丁列表">
            {filtered.map((patch) => {
              const active = patch.id === selectedId
              return (
                <button
                  key={patch.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`rd-row pd-row${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedId(active ? '' : patch.id)}
                >
                  <span className="rd-row-name">{patch.name}</span>
                  <span className="rd-tag mono">{patch.category}</span>
                  <span className="rd-row-addr mono">{patch.bytes.length}B</span>
                  <span className="rd-row-value mono">{formatTime(patch.createdAt)}</span>
                </button>
              )
            })}
            {filtered.length === 0 && (
              <div className="timed-hint">还没有补丁：点击「捕获 SysEx」接收设备转储，或粘贴 HEX 载入</div>
            )}
          </div>

          {selected && (
            <div className="rd-editor">
              <div className="rd-editor-head">
                <strong>{selected.name}</strong>
                <span className="mono">{selected.bytes.length} 字节</span>
                {!isSysex(selected.bytes) && <span className="rd-tag">非 SysEx</span>}
              </div>
              <div className="rd-editor-row">
                <input
                  className="timed-input"
                  value={selected.name}
                  onChange={(event) => rename(selected, event.target.value, selected.category)}
                />
                <input
                  className="timed-input"
                  list="patch-categories"
                  value={selected.category}
                  onChange={(event) => rename(selected, selected.name, event.target.value)}
                />
              </div>
              <div className="rd-editor-row">
                <button type="button" className="rec-btn" onClick={() => sendPatch(selected)}>
                  发送
                </button>
                <button type="button" className="text-btn" onClick={() => exportSyx(selected)}>
                  导出 .syx
                </button>
                <button type="button" className="text-btn" onClick={() => remove(selected)}>
                  删除
                </button>
              </div>
            </div>
          )}

          <div className="rd-diff">
            <div className="rd-editor-head">
              <strong>字节级 Diff</strong>
              {diff && (
                <span className="mono">
                  {diff.rows.length} 处差异 · A {diff.a.bytes.length}B / B {diff.b.bytes.length}B
                </span>
              )}
            </div>
            <div className="rd-editor-row">
              <select className="timed-input" value={diffA} onChange={(event) => setDiffA(event.target.value)}>
                <option value="">选择 A</option>
                {patches.map((patch) => (
                  <option key={patch.id} value={patch.id}>
                    {patch.name}
                  </option>
                ))}
              </select>
              <select className="timed-input" value={diffB} onChange={(event) => setDiffB(event.target.value)}>
                <option value="">选择 B</option>
                {patches.map((patch) => (
                  <option key={patch.id} value={patch.id}>
                    {patch.name}
                  </option>
                ))}
              </select>
            </div>
            {diff && diff.rows.length > 0 && (
              <div className="rd-diff-list mono">
                {diff.rows.slice(0, MAX_DIFF_ROWS).map((row) => (
                  <div key={row.offset} className="rd-diff-row">
                    <span className="rd-diff-offset">+{row.offset.toString(16).toUpperCase().padStart(4, '0')}</span>
                    <span className="rd-diff-a">{row.a === null ? '--' : toHexByte(row.a)}</span>
                    <span className="rd-diff-arrow">→</span>
                    <span className="rd-diff-b">{row.b === null ? '--' : toHexByte(row.b)}</span>
                  </div>
                ))}
                {diff.rows.length > MAX_DIFF_ROWS && (
                  <div className="timed-hint">仅显示前 {MAX_DIFF_ROWS} 处差异</div>
                )}
              </div>
            )}
            {diff && diff.rows.length === 0 && <div className="timed-hint">两个补丁字节完全一致</div>}
          </div>

          <div className="timed-hint">
            勾选捕获后，设备发出的 SysEx 转储会被截获；补丁既可回发到设备，也可导出为 .syx 存档。
          </div>
        </div>
      )}
    </div>
  )
}
