import hydrasynthDlxJson from './hydrasynth-dlx.json'
import hydrasynthDrJson from './hydrasynth-dr.json'
import hydrasynthExpJson from './hydrasynth-exp.json'
import hydrasynthKbJson from './hydrasynth-kb.json'
import leviasynthJson from './leviasynth.json'

/** NRPN 值编码方式（依据设备解码逻辑） */
export type ProfileEncoding =
  | 'b14' // 14 位直传：raw = value
  | 'x8' // 设备端 raw / 8：发送 raw = value * 8
  | 'sub7' // 子索引参数：dataMSB = i，dataLSB = value（负值 +0x80）
  | 'semi' // 半音偏移：raw = value + 36
  | 'fine' // 微调偏移：raw = value + 5000
  | 'cent' // 音分偏移：负值 +0x1000
  | 'cent14' // 音分 14 位：负值 +0x2000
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
  /** 显示最小值（设备 UI 上看到的范围） */
  min: number
  /** 显示最大值 */
  max: number
  /** 对应的设备内部最小值（与显示范围不同时才有） */
  rmin?: number
  /** 对应的设备内部最大值 */
  rmax?: number
  /** 显示数值步进（如 0.1） */
  st?: number
  /** 默认值（显示单位） */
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

/** 内置 Hydrasynth Keyboard 参数表 */
export const HYDRA_KB_PROFILE: DeviceProfile = hydrasynthKbJson as unknown as DeviceProfile
/** 内置 Hydrasynth Desktop 参数表 */
export const HYDRA_DR_PROFILE: DeviceProfile = hydrasynthDrJson as unknown as DeviceProfile
/** 内置 Hydrasynth Deluxe 参数表 */
export const HYDRA_DLX_PROFILE: DeviceProfile = hydrasynthDlxJson as unknown as DeviceProfile
/** 内置 Hydrasynth Explorer 参数表 */
export const HYDRA_EXP_PROFILE: DeviceProfile = hydrasynthExpJson as unknown as DeviceProfile

/** 全部内置参数表（下拉列表顺序） */
export const BUILTIN_PROFILES: DeviceProfile[] = [
  LEVIASYNTH_PROFILE,
  HYDRA_KB_PROFILE,
  HYDRA_DR_PROFILE,
  HYDRA_DLX_PROFILE,
  HYDRA_EXP_PROFILE
]

/** 内置参数表 id 集合（用于判断能否移除） */
export const BUILTIN_PROFILE_IDS = new Set(BUILTIN_PROFILES.map((item) => item.id))

const ENCODINGS: ProfileEncoding[] = [
  'b14',
  'x8',
  'sub7',
  'semi',
  'fine',
  'cent',
  'cent14',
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
    const rmin = p.rmin ?? p.rawMin
    const rmax = p.rmax ?? p.rawMax
    if (
      typeof rmin === 'number' &&
      typeof rmax === 'number' &&
      Number.isFinite(rmin) &&
      Number.isFinite(rmax) &&
      rmax > rmin
    ) {
      param.rmin = rmin
      param.rmax = rmax
    }
    const st = p.st ?? p.step
    if (typeof st === 'number' && Number.isFinite(st) && st > 0) param.st = st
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

/** 参数在设备内部的取值范围（未做显示换算时即 min / max） */
export function paramInternalRange(p: ProfileParam): { min: number; max: number } {
  return { min: p.rmin ?? p.min, max: p.rmax ?? p.max }
}

/** 显示值 → 设备内部值（两者范围不同时按比例换算） */
export function toInternalValue(p: ProfileParam, value: number): number {
  const raw = paramInternalRange(p)
  if (p.rmin === undefined && p.rmax === undefined) return value
  if (p.max === p.min) return raw.min
  const ratio = (value - p.min) / (p.max - p.min)
  return raw.min + ratio * (raw.max - raw.min)
}

/** 把参数值编码成 NRPN 的 Data Entry MSB / LSB */
export function encodeNrpnValue(
  p: ProfileParam,
  value: number
): { msb: number; lsb: number } {
  const rounded = Math.round(toInternalValue(p, value))
  if (p.e === 'sub7') {
    // 固件：子索引值 < 0x80 视为有符号单字节，负值加 0x80
    const lsb = rounded < 0 ? rounded + 0x80 : rounded
    return { msb: p.i ?? 0, lsb: Math.max(0, Math.min(127, lsb)) }
  }
  if (p.e === 'arpstep') {
    return { msb: 0x0e, lsb: Math.max(0, Math.min(127, rounded + 64)) }
  }
  let raw = rounded
  if (p.e === 'x8') raw = Math.round(rounded * 8)
  else if (p.e === 'semi') raw = rounded + 36
  else if (p.e === 'fine') raw = rounded + 5000
  else if (p.e === 'cent') raw = rounded < 0 ? rounded + 0x1000 : rounded
  else if (p.e === 'cent14') raw = rounded < 0 ? rounded + 0x2000 : rounded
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
    const raw = toInternalValue(p, value)
    const range = paramInternalRange(p)
    const span = range.max - range.min
    // 设备端还原：跨度大于 127 时按比例映射，否则直接加偏移
    const cc =
      span > 127
        ? Math.round(((raw - range.min) * 127) / span)
        : Math.round(raw - range.min)
    return [status, p.cc, Math.max(0, Math.min(127, cc))]
  }
  if (p.m === undefined || p.l === undefined) return null
  const { msb, lsb } = encodeNrpnValue(p, value)
  return [status, 99, p.m, status, 98, p.l, status, 6, msb, status, 38, lsb]
}

/** 固件按单精度（raw / 8）解码的 NRPN MSB */
const SINGLE_PRECISION_MSB = new Set([
  0x36, 0x3a, 0x3b, 0x3c, 0x3d, 0x40, 0x41, 0x43, 0x4a, 0x4b, 0x4c, 0x51, 0x53, 0x5f, 0x70, 0x71
])

/**
 * 按固件 CMidi_GetNrpnParaEnum 的规则，把发出的 Data Entry MSB / LSB 还原成设备内部值。
 * 用于离线自检：不连接设备也能验证编码是否符合固件解码逻辑。
 */
export function decodeNrpnValue(p: ProfileParam, msb: number, lsb: number): number | null {
  if (p.m === undefined || p.l === undefined) return null
  const m = p.m
  const l = p.l
  if (m === 0x3f || m === 0x6c) {
    if (p.i !== undefined) {
      let value = lsb
      const range = paramInternalRange(p)
      // 与固件一致：小于 0x80 的子索引值按有符号单字节处理
      if (value > range.max) value -= 0x80
      return value
    }
    return (msb << 7) | (lsb & 0x7f)
  }
  if (m === 0x39) {
    if (l === 0x05) return (msb << 7) | lsb
    if (l === 0x03 && msb === 0x0e) return lsb - 64
    return lsb
  }
  if (m === 0x41 && l >= 0x01 && l <= 0x04) {
    // OSC 音分：14 位直传，负值 +0x2000
    const value = (msb << 7) | (lsb & 0x7f)
    const range = paramInternalRange(p)
    return value > range.max ? value - 0x2000 : value
  }
  if (SINGLE_PRECISION_MSB.has(m)) return Math.trunc(((msb << 7) | lsb) / 8)
  if (m >= 0x64 && m <= 0x6b) {
    let value = (msb << 7) | (lsb & 0x7f)
    if (l === 0x03) {
      if (value > 50) value -= 0x1000
    } else if (l === 0x07) {
      value -= 5000
    } else if (l === 0x02) {
      value = lsb - 36
    }
    return value
  }
  let value = (msb << 7) | (lsb & 0x7f)
  if (l === 0x04) value -= 200
  return value
}

export interface ProfileSelfCheckIssue {
  param: ProfileParam
  /** 参数显示值 */
  value: number
  msb: number
  lsb: number
  /** 编码前的设备内部值 */
  expected: number
  /** 按固件规则解码回来的值 */
  actual: number
  level: 'fail' | 'warn'
  reason: string
}

export interface ProfileSelfCheckReport {
  id: string
  name: string
  total: number
  samples: number
  failures: ProfileSelfCheckIssue[]
  warnings: ProfileSelfCheckIssue[]
}

function issueLevel(param: ProfileParam, expected: number): { level: 'fail' | 'warn'; reason: string } {
  const encoding = param.e ?? 'b14'
  if (encoding === 'sub7' && (expected < -64 || expected > 127)) {
    return { level: 'warn', reason: '子参数单字节只能表示 -64–127' }
  }
  if (encoding === 'arpstep' && (expected < -64 || expected > 63)) {
    return { level: 'warn', reason: 'Step Offset 加 64 偏移后只有 7 位，上限 63' }
  }
  if (encoding !== 'sub7' && encoding !== 'arpstep') {
    let raw = expected
    if (encoding === 'x8') raw = expected * 8
    else if (encoding === 'cent14') raw = expected < 0 ? expected + 0x2000 : expected
    if (raw < 0 || raw > 16383) return { level: 'warn', reason: '14 位数据上限 16383' }
  }
  return { level: 'fail', reason: '编码后再按固件规则解码，结果与原值不一致' }
}

/**
 * 离线自检：对每个参数取最小值、中点、最大值，编码后用固件解码规则还原，
 * 比对是否与设备内部值一致。不需要连接设备。
 */
export function selfCheckProfile(profile: DeviceProfile): ProfileSelfCheckReport {
  const failures: ProfileSelfCheckIssue[] = []
  const warnings: ProfileSelfCheckIssue[] = []
  let samples = 0

  for (const param of profile.params) {
    if (param.m === undefined || param.l === undefined) continue
    const points = [...new Set([param.min, Math.round((param.min + param.max) / 2), param.max])]
    for (const value of points) {
      samples += 1
      const encoded = encodeNrpnValue(param, value)
      const actual = decodeNrpnValue(param, encoded.msb, encoded.lsb)
      if (actual === null) continue
      const expected = Math.round(toInternalValue(param, value))
      if (actual === expected) continue
      const { level, reason } = issueLevel(param, expected)
      const issue: ProfileSelfCheckIssue = {
        param,
        value,
        msb: encoded.msb,
        lsb: encoded.lsb,
        expected,
        actual,
        level,
        reason
      }
      if (level === 'warn') warnings.push(issue)
      else failures.push(issue)
    }
  }

  return {
    id: profile.id,
    name: profile.name,
    total: profile.params.length,
    samples,
    failures,
    warnings
  }
}
