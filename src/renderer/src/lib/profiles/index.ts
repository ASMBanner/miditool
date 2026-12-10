import leviasynthJson from './leviasynth.json'

/** NRPN 值编码方式（依据设备解码逻辑） */
export type ProfileEncoding =
  | 'b14' // 14 位直传：raw = value
  | 'x8' // 设备端 raw / 8：发送 raw = value * 8
  | 'sub7' // 子索引参数：dataMSB = i，dataLSB = value
  | 'semi' // 半音偏移：raw = value + 36
  | 'fine' // 微调偏移：raw = value + 5000
  | 'cent' // 音分偏移：负值 +0x1000
  | 'keytrack' // 键跟踪偏移：raw = value + 200
  | 'arpstep' // 琶音器步进偏移：dataMSB = 0x0E，dataLSB = value + 64

export interface ProfileParam {
  /** 显示名 */
  n: string
  /** 分组（VOICE / OP1 / LFO1 ...） */
  g: string
  /** CC 控制器号 */
  cc?: number
  /** NRPN MSB（CC99） */
  m?: number
  /** NRPN LSB（CC98） */
  l?: number
  /** 值编码 */
  e?: ProfileEncoding
  /** 子索引 / vv（写入 Data Entry MSB） */
  i?: number
  min: number
  max: number
  /** 默认值 */
  d?: number
}

export interface DeviceProfile {
  id: string
  name: string
  source?: string
  params: ProfileParam[]
}

const BUILTIN = leviasynthJson as unknown as DeviceProfile

/** 内置 Leviasynth 参数表（来自 ASC51 linux_project） */
export const LEVIASYNTH_PROFILE: DeviceProfile = BUILTIN

const ENCODINGS: ProfileEncoding[] = [
  'b14',
  'x8',
  'sub7',
  'semi',
  'fine',
  'cent',
  'keytrack',
  'arpstep'
]

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 校验并规整外部导入的 Profile JSON */
export function normalizeProfile(raw: unknown): DeviceProfile | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.params)) return null
  const params: ProfileParam[] = []
  for (const item of data.params) {
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    const name = typeof p.n === 'string' ? p.n : typeof p.name === 'string' ? p.name : ''
    if (!name) continue
    const param: ProfileParam = {
      n: name,
      g: typeof p.g === 'string' ? p.g : typeof p.group === 'string' ? p.group : 'GLOBAL',
      min: num(p.min, 0),
      max: num(p.max, 127)
    }
    const cc = p.cc
    if (typeof cc === 'number' && Number.isFinite(cc)) param.cc = cc
    const m = p.m ?? p.msb
    const l = p.l ?? p.lsb
    if (typeof m === 'number' && typeof l === 'number') {
      param.m = m
      param.l = l
      const e = p.e ?? p.enc
      param.e = ENCODINGS.includes(e as ProfileEncoding) ? (e as ProfileEncoding) : 'b14'
      const i = p.i ?? p.index
      if (typeof i === 'number') param.i = i
    }
    const d = p.d ?? p.default
    if (typeof d === 'number' && Number.isFinite(d)) param.d = d
    params.push(param)
  }
  if (params.length === 0) return null
  return {
    id: typeof data.id === 'string' ? data.id : 'imported',
    name: typeof data.name === 'string' ? data.name : '导入的参数表',
    source: typeof data.source === 'string' ? data.source : undefined,
    params
  }
}

/** 参数的稳定标识（用于保存本地上次发送值） */
export function paramKey(p: ProfileParam): string {
  if (p.m !== undefined && p.l !== undefined) {
    return `n:${p.m}:${p.l}:${p.i ?? 0xff}`
  }
  return `c:${p.cc ?? -1}`
}

/** 地址文本：NRPN 0x3F:0x13:0x00 / CC 74 */
export function paramAddress(p: ProfileParam): string {
  if (p.m !== undefined && p.l !== undefined) {
    const hex = (value: number): string => value.toString(16).toUpperCase().padStart(2, '0')
    return `NRPN ${hex(p.m)}:${hex(p.l)}${p.i !== undefined ? `:${hex(p.i)}` : ''}`
  }
  if (p.cc !== undefined) return `CC ${p.cc}`
  return '—'
}

/** 把参数值编码成 NRPN 的 Data Entry MSB / LSB */
export function encodeNrpnValue(
  p: ProfileParam,
  value: number
): { msb: number; lsb: number } {
  const rounded = Math.round(value)
  if (p.e === 'sub7') {
    return { msb: p.i ?? 0, lsb: Math.max(0, Math.min(127, rounded)) }
  }
  if (p.e === 'arpstep') {
    return { msb: 0x0e, lsb: Math.max(0, Math.min(127, rounded + 64)) }
  }
  let raw = rounded
  if (p.e === 'x8') raw = Math.round(rounded * 8)
  else if (p.e === 'semi') raw = rounded + 36
  else if (p.e === 'fine') raw = rounded + 5000
  else if (p.e === 'cent') raw = rounded < 0 ? rounded + 0x1000 : rounded
  else if (p.e === 'keytrack') raw = rounded + 200
  raw = Math.max(0, Math.min(16383, raw))
  return { msb: (raw >> 7) & 0x7f, lsb: raw & 0x7f }
}

/** 生成发送字节：优先 NRPN，其次 CC */
export function paramToBytes(
  p: ProfileParam,
  channel: number,
  value: number,
  mode: 'nrpn' | 'cc'
): number[] | null {
  const status = 0xb0 | (Math.max(1, Math.min(16, channel)) - 1)
  if (mode === 'cc') {
    if (p.cc === undefined) return null
    return [status, p.cc, Math.max(0, Math.min(127, Math.round(value)))]
  }
  if (p.m === undefined || p.l === undefined) return null
  const { msb, lsb } = encodeNrpnValue(p, value)
  return [status, 99, p.m, status, 98, p.l, status, 6, msb, status, 38, lsb]
}
