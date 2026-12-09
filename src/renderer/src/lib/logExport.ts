import { saveTextFile } from './files'
import { formatTime, toHex } from './midi'
import type { LogEntry } from './midi'

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

export function buildLogContent(entries: LogEntry[], kind: 'csv' | 'json'): string {
  if (kind === 'json') {
    return JSON.stringify({ exportedAt: new Date().toISOString(), entries }, null, 2)
  }

  const escape = (value: string): string => `"${value.replace(/"/g, '""')}"`
  const rows = entries.map((entry) =>
    [
      formatTime(entry.time),
      entry.dir.toUpperCase(),
      entry.parsed.label,
      entry.parsed.channel === undefined ? '' : String(entry.parsed.channel),
      entry.parsed.summary,
      toHex(entry.bytes)
    ]
      .map(escape)
      .join(',')
  )
  return `\uFEFF${['时间', '方向', '类型', '通道', '摘要', 'HEX'].join(',')}\r\n${rows.join('\r\n')}`
}

export async function exportLogEntries(entries: LogEntry[], kind: 'csv' | 'json'): Promise<boolean> {
  return saveTextFile(`asm-midi-tool-log-${stamp()}.${kind}`, buildLogContent(entries, kind), kind)
}
