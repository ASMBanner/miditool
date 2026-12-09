export type MsgType = 'noteon' | 'noteoff' | 'poly' | 'cc' | 'pc' | 'chpress' | 'pitch'

export interface MessageConfig {
  channel: number
  v1: number
  v2: number
  /** Program Change：是否先发送 Bank Select（CC0 MSB + CC32 LSB） */
  bankEnabled?: boolean
  /** Bank Select MSB（CC0），0–127 */
  bankMsb?: number
  /** Bank Select LSB（CC32），0–127 */
  bankLsb?: number
}

export type CardState = Record<MsgType, MessageConfig>

export interface FieldDef {
  key: 'v1' | 'v2'
  label: string
  min: number
  max: number
}

export interface MessageMeta {
  type: MsgType
  label: string
  short: string
  status: number
  tone: string
  fields: FieldDef[]
  defaults: MessageConfig
}

export const MSG_ORDER: MsgType[] = ['noteon', 'noteoff', 'poly', 'cc', 'pc', 'chpress', 'pitch']

export const MSG_META: Record<MsgType, MessageMeta> = {
  noteon: {
    type: 'noteon',
    label: 'Note On',
    short: 'NOTE ON',
    status: 0x90,
    tone: 'var(--c-noteon)',
    fields: [
      { key: 'v1', label: 'Note', min: 0, max: 127 },
      { key: 'v2', label: 'Velocity', min: 0, max: 127 }
    ],
    defaults: { channel: 1, v1: 60, v2: 127 }
  },
  noteoff: {
    type: 'noteoff',
    label: 'Note Off',
    short: 'NOTE OFF',
    status: 0x80,
    tone: 'var(--c-noteoff)',
    fields: [
      { key: 'v1', label: 'Note', min: 0, max: 127 },
      { key: 'v2', label: 'Velocity', min: 0, max: 127 }
    ],
    defaults: { channel: 1, v1: 60, v2: 0 }
  },
  poly: {
    type: 'poly',
    label: 'Poly Key Pressure',
    short: 'POLY AT',
    status: 0xa0,
    tone: 'var(--c-poly)',
    fields: [
      { key: 'v1', label: 'Note', min: 0, max: 127 },
      { key: 'v2', label: 'Pressure', min: 0, max: 127 }
    ],
    defaults: { channel: 1, v1: 60, v2: 0 }
  },
  cc: {
    type: 'cc',
    label: 'Control Change',
    short: 'CC',
    status: 0xb0,
    tone: 'var(--c-cc)',
    fields: [
      { key: 'v1', label: 'Controller', min: 0, max: 127 },
      { key: 'v2', label: 'Value', min: 0, max: 127 }
    ],
    defaults: { channel: 1, v1: 7, v2: 100 }
  },
  pc: {
    type: 'pc',
    label: 'Program Change',
    short: 'PC',
    status: 0xc0,
    tone: 'var(--c-pc)',
    fields: [{ key: 'v1', label: 'Program', min: 0, max: 127 }],
    defaults: { channel: 1, v1: 0, v2: 0, bankEnabled: false, bankMsb: 0, bankLsb: 0 }
  },
  chpress: {
    type: 'chpress',
    label: 'Channel Pressure',
    short: 'CH AT',
    status: 0xd0,
    tone: 'var(--c-chpress)',
    fields: [{ key: 'v1', label: 'Pressure', min: 0, max: 127 }],
    defaults: { channel: 1, v1: 0, v2: 0 }
  },
  pitch: {
    type: 'pitch',
    label: 'Pitch Bend',
    short: 'PITCH',
    status: 0xe0,
    tone: 'var(--c-pitch)',
    fields: [
      { key: 'v1', label: 'LSB', min: 0, max: 127 },
      { key: 'v2', label: 'MSB', min: 0, max: 127 }
    ],
    defaults: { channel: 1, v1: 0, v2: 64 }
  }
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

const CC_NAMES: Record<number, string> = {
  0: 'Bank Select',
  1: 'Mod Wheel',
  2: 'Breath',
  4: 'Foot Controller',
  5: 'Portamento Time',
  7: 'Volume',
  8: 'Balance',
  10: 'Pan',
  11: 'Expression',
  64: 'Sustain',
  65: 'Portamento',
  66: 'Sostenuto',
  67: 'Soft Pedal',
  71: 'Resonance',
  74: 'Cutoff',
  91: 'Reverb',
  93: 'Chorus',
  120: 'All Sound Off',
  121: 'Reset All Controllers',
  123: 'All Notes Off',
  124: 'Omni Off',
  125: 'Omni On',
  126: 'Mono Mode',
  127: 'Poly Mode'
}

const SYSTEM_LABELS: Record<number, string> = {
  0xf1: 'MTC Quarter Frame',
  0xf2: 'Song Position',
  0xf3: 'Song Select',
  0xf6: 'Tune Request',
  0xf8: 'Timing Clock',
  0xfa: 'Start',
  0xfb: 'Continue',
  0xfc: 'Stop',
  0xfe: 'Active Sensing',
  0xff: 'System Reset'
}

export function noteName(note: number): string {
  const value = ((note % 128) + 128) % 128
  return `${NOTE_NAMES[value % 12]}${Math.floor(value / 12) - 1}`
}

/** 全键盘 128 键：0 (C-1) 到 127 (G9) */
export const PIANO_LOWEST_NOTE = 0
export const PIANO_KEY_COUNT = 128

/** 与钢琴键盘一致的彩虹色相：按音高在整个键盘上的位置取 0-360 度 */
export function keyHue(note: number, baseNote: number): number {
  const hue = ((note - baseNote) * 330) / (PIANO_KEY_COUNT - 1)
  return ((hue % 360) + 360) % 360
}

export function clamp(value: number, min = 0, max = 127): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function buildMessage(type: MsgType, config: MessageConfig): number[] {
  const meta = MSG_META[type]
  const channel = clamp(config.channel, 1, 16)
  const status = meta.status | (channel - 1)
  // Bank Select 必须紧挨在 Program Change 之前发送，否则设备会切到上一个 Bank 的音色
  if (type === 'pc' && config.bankEnabled) {
    const ccStatus = 0xb0 | (channel - 1)
    return [
      ccStatus,
      0,
      clamp(config.bankMsb ?? 0),
      ccStatus,
      32,
      clamp(config.bankLsb ?? 0),
      status,
      clamp(config.v1)
    ]
  }
  const bytes = [status]
  for (const field of meta.fields) {
    bytes.push(clamp(config[field.key], field.min, field.max))
  }
  return bytes
}

/** SysEx Identity Reply（F0 7E <device> 06 02 ... F7）的解析结果 */
export interface IdentityReply {
  at: number
  /** 设备 ID（0x7F 表示广播） */
  device: number
  manufacturer: string
  family: string
  model: string
  version: string
  raw: string
}

export interface NrpnConfig {
  channel: number
  /** 参数号 0-16383（拆成 CC99 MSB / CC98 LSB） */
  param: number
  /** 参数值 0-16383（拆成 CC6 MSB / CC38 LSB） */
  value: number
}

export const NRPN_DEFAULTS: NrpnConfig = { channel: 1, param: 0, value: 0 }

/** NRPN：先选参数号（CC99/CC98），再写入值（CC6/CC38），共 4 条 CC 消息 */
export function buildNrpn(config: NrpnConfig): number[] {
  const status = 0xb0 | (clamp(config.channel, 1, 16) - 1)
  const param = clamp(config.param, 0, 16383)
  const value = clamp(config.value, 0, 16383)
  return [
    status, 99, (param >> 7) & 0x7f,
    status, 98, param & 0x7f,
    status, 6, (value >> 7) & 0x7f,
    status, 38, value & 0x7f
  ]
}

export function defaultCards(): CardState {
  const state = {} as CardState
  for (const type of MSG_ORDER) {
    state[type] = { ...MSG_META[type].defaults }
  }
  return state
}

export type Category = 'note' | 'cc' | 'program' | 'pitch' | 'aftertouch' | 'sysex' | 'system'

export interface ParsedMessage {
  category: Category
  label: string
  summary: string
  channel?: number
  tone: string
}

export interface LogEntry {
  id: number
  time: number
  dir: 'in' | 'out'
  bytes: number[]
  parsed: ParsedMessage
  /** 输入消息来源设备名（输出消息没有） */
  device?: string
}

/** 输出空间：把输入/面板消息按通道筛选后发往一个或多个输出设备，可统一改道到另一个通道 */
export interface OutputSpace {
  id: string
  name: string
  /** 输出目标列表：Web MIDI 输出设备 id，可包含 'virtual'（虚拟端口）与 'all'（全部输出） */
  targets: string[]
  enabled: boolean
  /** 参与转发的输入通道（1–16），空数组表示不转发任何通道 */
  channels: number[]
  /** 统一改道到的输出通道（1–16），null 表示保持原通道 */
  remap: number | null
}

/** 取消息的 MIDI 通道（1–16）；系统消息返回 null */
export function messageChannel(bytes: number[]): number | null {
  const status = bytes[0] ?? 0
  if (status < 0x80 || status >= 0xf0) return null
  return (status & 0x0f) + 1
}

/** 按通道过滤并改写通道；返回 null 表示该消息不经过这个输出空间 */
export function routeMessage(
  bytes: number[],
  channels: number[],
  remap: number | null
): number[] | null {
  const channel = messageChannel(bytes)
  // 系统消息（时钟、SysEx 等）没有通道概念，直接放行
  if (channel === null) return bytes
  if (!channels.includes(channel)) return null
  if (remap === null) return bytes
  const next = [...bytes]
  next[0] = (next[0] & 0xf0) | ((remap - 1) & 0x0f)
  return next
}

export function parseBytes(bytes: number[]): ParsedMessage {
  if (bytes.length === 0) {
    return { category: 'system', label: 'Empty', summary: '空消息', tone: 'var(--c-system)' }
  }
  const status = bytes[0]

  if (status === 0xf0 || status === 0xf7) {
    const closed = bytes[bytes.length - 1] === 0xf7
    return {
      category: 'sysex',
      label: 'SysEx',
      summary: `${bytes.length} 字节 · ${closed ? '已结束' : '未结束'}`,
      tone: 'var(--c-sysex)'
    }
  }

  if (status >= 0xf0) {
    const label = SYSTEM_LABELS[status] ?? `System 0x${toHexByte(status)}`
    return { category: 'system', label, summary: '', tone: 'var(--c-system)' }
  }

  const channel = (status & 0x0f) + 1
  const d1 = bytes[1] ?? 0
  const d2 = bytes[2] ?? 0

  switch (status & 0xf0) {
    case 0x80:
      return {
        category: 'note',
        label: 'Note Off',
        channel,
        tone: 'var(--c-noteoff)',
        summary: `Ch ${channel} · ${noteName(d1)} (${d1}) · Velocity ${d2}`
      }
    case 0x90:
      return {
        category: 'note',
        label: d2 === 0 ? 'Note On (Vel 0)' : 'Note On',
        channel,
        tone: 'var(--c-noteon)',
        summary: `Ch ${channel} · ${noteName(d1)} (${d1}) · Velocity ${d2}`
      }
    case 0xa0:
      return {
        category: 'aftertouch',
        label: 'Poly Key Pressure',
        channel,
        tone: 'var(--c-poly)',
        summary: `Ch ${channel} · ${noteName(d1)} (${d1}) · Pressure ${d2}`
      }
    case 0xb0:
      return {
        category: 'cc',
        label: 'Control Change',
        channel,
        tone: 'var(--c-cc)',
        summary: `Ch ${channel} · CC ${d1}${CC_NAMES[d1] ? ` (${CC_NAMES[d1]})` : ''} · Value ${d2}`
      }
    case 0xc0:
      return {
        category: 'program',
        label: 'Program Change',
        channel,
        tone: 'var(--c-pc)',
        summary: `Ch ${channel} · Program ${d1}`
      }
    case 0xd0:
      return {
        category: 'aftertouch',
        label: 'Channel Pressure',
        channel,
        tone: 'var(--c-chpress)',
        summary: `Ch ${channel} · Pressure ${d1}`
      }
    case 0xe0: {
      const value = (d2 << 7) | d1
      const offset = value - 8192
      return {
        category: 'pitch',
        label: 'Pitch Bend',
        channel,
        tone: 'var(--c-pitch)',
        summary: `Ch ${channel} · ${offset >= 0 ? '+' : ''}${offset} (LSB ${d1} / MSB ${d2})`
      }
    }
    default:
      return { category: 'system', label: `0x${toHexByte(status)}`, summary: '', tone: 'var(--c-system)' }
  }
}

export function toHexByte(value: number): string {
  return (value & 0xff).toString(16).padStart(2, '0').toUpperCase()
}

export function toHex(bytes: number[]): string {
  return bytes.map(toHexByte).join(' ')
}

export interface HexParseResult {
  bytes: number[]
  error: string | null
}

export function parseHexInput(input: string, defaultHex: boolean): HexParseResult {
  const tokens = input.trim().split(/[\s,;]+/).filter(Boolean)
  const bytes: number[] = []

  for (const raw of tokens) {
    let hex = defaultHex
    let token = raw
    if (/^0x/i.test(raw)) {
      hex = true
      token = raw.slice(2)
    }
    if (!token) continue

    if (hex) {
      if (!/^[0-9a-fA-F]+$/.test(token)) {
        return { bytes: [], error: `无法识别「${raw}」，应为十六进制字节` }
      }
      if (token.length > 2) {
        if (token.length % 2 !== 0) {
          return { bytes: [], error: `「${raw}」长度为奇数，无法按字节拆分` }
        }
        for (let i = 0; i < token.length; i += 2) {
          bytes.push(parseInt(token.slice(i, i + 2), 16))
        }
        continue
      }
      bytes.push(parseInt(token, 16))
    } else {
      if (!/^\d+$/.test(token)) {
        return { bytes: [], error: `无法识别「${raw}」，十进制模式下请使用 0x 前缀表示十六进制` }
      }
      const value = parseInt(token, 10)
      if (value > 255) return { bytes: [], error: `数值 ${value} 超出字节范围 (0-255)` }
      bytes.push(value)
    }
  }

  if (bytes.length === 0) return { bytes: [], error: null }
  if (bytes.length > 512) return { bytes: [], error: '单次消息过长（最多 512 字节）' }
  return { bytes, error: null }
}

export function applySysexMask(bytes: number[]): number[] {
  return bytes.map((byte, index) => {
    const isBoundary = index === 0 || index === bytes.length - 1
    if (isBoundary || byte === 0xf0 || byte === 0xf7) return byte
    return byte & 0x7f
  })
}

export function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

export interface Preset {
  id: string
  name: string
  type: MsgType
  config: MessageConfig
  createdAt: number
}

export function describeConfig(type: MsgType, config: MessageConfig): string {
  const meta = MSG_META[type]
  const parts = meta.fields.map((field) => {
    const value = config[field.key]
    return field.key === 'v1' && (type === 'noteon' || type === 'noteoff' || type === 'poly')
      ? `${field.label} ${noteName(value)}`
      : `${field.label} ${value}`
  })
  if (type === 'pc' && config.bankEnabled) {
    parts.push(`Bank ${config.bankMsb ?? 0}:${config.bankLsb ?? 0}`)
  }
  return `Ch ${config.channel} · ${parts.join(' · ')}`
}

export function createPreset(type: MsgType, config: MessageConfig, name?: string): Preset {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: name?.trim() || `${MSG_META[type].label} ${describeConfig(type, config)}`,
    type,
    config: { ...config },
    createdAt: Date.now()
  }
}

export const ZONE_LAYER_COUNT = 4

/** 交叉淡化区最大总宽度（半音数），每个分割点两侧各占一半 */
export const MAX_ZONE_FADE = 24

export interface ZoneConfig {
  enabled: boolean
  /** 三个升序分割点，把 0–127 分成四个 Layer */
  splits: [number, number, number]
  /** 四个 Layer 各自的输出通道 */
  channels: [number, number, number, number]
  /** 交叉淡化区总宽度（半音数），0 表示按分割点硬切换 */
  fade: number
}

export const ZONE_DEFAULTS: ZoneConfig = {
  enabled: false,
  splits: [48, 60, 72],
  channels: [1, 2, 3, 4],
  fade: 0
}

/** 归一化三个分割点：取整、排序并保证严格递增（间隔至少 1 个半音） */
export function normalizeZoneSplits(input: unknown): [number, number, number] {
  const values = Array.isArray(input)
    ? input.filter((value): value is number => Number.isFinite(value)).map((value) => clamp(value))
    : []
  const sorted = values.length >= 3
    ? values.slice(0, 3).sort((a, b) => a - b)
    : [...ZONE_DEFAULTS.splits]
  const first = clamp(sorted[0], 0, 125)
  const second = clamp(sorted[1], first + 1, 126)
  const third = clamp(sorted[2], second + 1, 127)
  return [first, second, third]
}

/** 四个 Layer 的基础音域（交叉淡化前的闭区间） */
export function zoneRanges(splits: [number, number, number]): Array<[number, number]> {
  return [
    [0, splits[0] - 1],
    [splits[0], splits[1] - 1],
    [splits[1], splits[2] - 1],
    [splits[2], 127]
  ]
}

/** 单个 Layer 在某个音高上的增益：分割点两侧 half 半音内线性交叉淡化 */
function layerGain(note: number, start: number | null, end: number | null, half: number): number {
  let gain = 1
  if (start !== null) {
    if (half > 0) gain = Math.min(gain, (note - (start - half)) / (2 * half))
    else if (note < start) gain = 0
  }
  if (end !== null) {
    if (half > 0) gain = Math.min(gain, (end + half - note) / (2 * half))
    else if (note >= end) gain = 0
  }
  return Math.max(0, Math.min(1, gain))
}

/** 把输入的音符消息按四层分区展开：交叉区内相邻两层同时发声，力度按位置渐变 */
export function applyZones(bytes: number[], zones: ZoneConfig): number[][] {
  const status = bytes[0] ?? 0
  if (!zones.enabled || bytes.length < 2 || status < 0x80 || status >= 0xf0) return [bytes]
  const kind = status & 0xf0
  if (kind !== 0x80 && kind !== 0x90 && kind !== 0xa0) return [bytes]
  const note = bytes[1] ?? 0
  const velocity = bytes[2] ?? 0
  const half = clamp(zones.fade, 0, MAX_ZONE_FADE) / 2
  const starts: Array<number | null> = [null, zones.splits[0], zones.splits[1], zones.splits[2]]
  const ends: Array<number | null> = [zones.splits[0], zones.splits[1], zones.splits[2], null]
  const result: number[][] = []
  for (let index = 0; index < ZONE_LAYER_COUNT; index += 1) {
    const gain = layerGain(note, starts[index], ends[index], half)
    if (gain <= 0) continue
    let data = bytes.slice(1)
    // 交叉区内只有 Note On 按增益缩放力度；Note Off / Poly AT 保持原值，避免挂音
    if (kind === 0x90 && velocity > 0) {
      const scaled = Math.round(velocity * gain)
      if (scaled <= 0) continue
      data = [note, scaled]
    }
    const channel = clamp(zones.channels[index], 1, 16)
    result.push([kind | (channel - 1), ...data])
  }
  return result
}

export type CcCurve = 'linear' | 'log' | 'exp'

/** 输入 CC 值的映射曲线：把 0–127 重新塑形并映射到 min–max */
export interface CcMap {
  enabled: boolean
  curve: CcCurve
  min: number
  max: number
}

export const CC_MAP_DEFAULTS: CcMap = { enabled: false, curve: 'linear', min: 0, max: 127 }

export function mapCcValue(value: number, map: CcMap): number {
  const normalized = clamp(value, 0, 127) / 127
  const shaped =
    map.curve === 'log'
      ? Math.log10(1 + normalized * 9)
      : map.curve === 'exp'
        ? normalized * normalized
        : normalized
  const low = Math.min(map.min, map.max)
  const high = Math.max(map.min, map.max)
  return clamp(low + shaped * (high - low))
}

export function isValidPreset(value: unknown): value is Preset {
  if (!value || typeof value !== 'object') return false
  const preset = value as Partial<Preset>
  if (typeof preset.name !== 'string' || typeof preset.type !== 'string') return false
  if (!MSG_ORDER.includes(preset.type as MsgType)) return false
  const config = preset.config as Partial<MessageConfig> | undefined
  if (!config || typeof config.channel !== 'number') return false
  return typeof config.v1 === 'number' && typeof config.v2 === 'number'
}
