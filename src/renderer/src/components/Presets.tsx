import type { CSSProperties } from 'react'
import { describeConfig, MSG_META } from '../lib/midi'
import type { Preset } from '../lib/midi'
import {
  BookmarkIcon,
  ChevronRight,
  DownloadIcon,
  SendIcon,
  TrashIcon,
  UploadIcon
} from './icons'

interface PresetsProps {
  presets: Preset[]
  onClose: () => void
  onSend: (preset: Preset) => void
  onApply: (preset: Preset) => void
  onDelete: (id: string) => void
  onExport: () => void
  onImport: () => void
}

export function Presets({
  presets,
  onClose,
  onSend,
  onApply,
  onDelete,
  onExport,
  onImport
}: PresetsProps) {
  return (
    <aside className="presets-panel">
      <div className="presets-head">
        <h2>
          预设
          <span className="presets-count">{presets.length}</span>
        </h2>
        <div className="presets-actions">
          <button type="button" className="icon-btn" title="导入预设 JSON" onClick={onImport}>
            <UploadIcon size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="导出预设 JSON"
            onClick={onExport}
            disabled={presets.length === 0}
          >
            <DownloadIcon size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="关闭预设面板"
            onClick={onClose}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      <p className="presets-hint">点击消息卡片右上角书签，可把当前配置保存为预设。</p>

      <div className="preset-list">
        {presets.length === 0 ? (
          <div className="preset-empty">
            <BookmarkIcon size={22} />
            <p>还没有预设</p>
            <span>保存常用消息后，可一键重发或载入。</span>
          </div>
        ) : (
          presets.map((preset) => {
            const meta = MSG_META[preset.type]
            return (
              <div
                key={preset.id}
                className="preset-row"
                style={{ '--tone': meta.tone } as CSSProperties}
              >
                <div className="preset-info">
                  <span className="preset-name" title={preset.name}>
                    {preset.name}
                  </span>
                  <span className="preset-meta">
                    {meta.label} · {describeConfig(preset.type, preset.config)}
                  </span>
                </div>
                <div className="preset-actions">
                  <button
                    type="button"
                    className="preset-action"
                    title="立即发送"
                    onClick={() => onSend(preset)}
                  >
                    <SendIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="preset-action"
                    title="载入到消息卡片"
                    onClick={() => onApply(preset)}
                  >
                    <DownloadIcon size={13} />
                  </button>
                  <button
                    type="button"
                    className="preset-action danger"
                    title="删除预设"
                    onClick={() => onDelete(preset.id)}
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              </div>
            )
          })
        )}
      </div>
    </aside>
  )
}
