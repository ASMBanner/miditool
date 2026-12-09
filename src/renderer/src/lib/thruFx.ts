import { clamp } from './midi'

export type VelocityCurve = 'linear' | 'soft' | 'hard' | 'fixed'

export interface ThruFxConfig {
  enabled: boolean
  /** 移调半音数 -24…24 */
  transpose: number
  velocityCurve: VelocityCurve
  fixedVelocity: number
  /** 重映射源通道：0 表示所有通道 */
  remapFrom: number
  /** 重映射目标通道：0 表示保持原通道 */
  remapTo: number
  /** 音域过滤，仅作用于音符消息 */
  keyLow: number
  keyHigh: number
  /** Hold：忽略 Note Off，保持到关闭为止 */
  hold: boolean
}

export const THRU_FX_DEFAULTS: ThruFxConfig = {
  enabled: false,
  transpose: 0,
  velocityCurve: 'linear',
  fixedVelocity: 100,
  remapFrom: 0,
  remapTo: 0,
  keyLow: 0,
  keyHigh: 127,
  hold: false
}

export function normalizeThruFx(stored: Partial<ThruFxConfig> | null | undefined): ThruFxConfig {
  const value = stored ?? {}
  const curve: VelocityCurve =
    value.velocityCurve === 'soft' ||
    value.velocityCurve === 'hard' ||
    value.velocityCurve === 'fixed'
      ? value.velocityCurve
      : 'linear'
  const low = clamp(Number.isFinite(value.keyLow) ? (value.keyLow as number) : 0, 0, 127)
  const high = clamp(Number.isFinite(value.keyHigh) ? (value.keyHigh as number) : 127, 0, 127)
  return {
    enabled: value.enabled === true,
    transpose: clamp(Number.isFinite(value.transpose) ? (value.transpose as number) : 0, -24, 24),
    velocityCurve: curve,
    fixedVelocity: clamp(
      Number.isFinite(value.fixedVelocity) ? (value.fixedVelocity as number) : 100,
      1,
      127
    ),
    remapFrom: clamp(Number.isFinite(value.remapFrom) ? (value.remapFrom as number) : 0, 0, 16),
    remapTo: clamp(Number.isFinite(value.remapTo) ? (value.remapTo as number) : 0, 0, 16),
    keyLow: Math.min(low, high),
    keyHigh: Math.max(low, high),
    hold: value.hold === true
  }
}

function mapVelocity(value: number, config: ThruFxConfig): number {
  if (value <= 0) return 0
  if (config.velocityCurve === 'fixed') return config.fixedVelocity
  if (config.velocityCurve === 'soft') {
    return Math.max(1, Math.round(127 * Math.pow(value / 127, 0.6)))
  }
  if (config.velocityCurve === 'hard') {
    return Math.max(1, Math.round(127 * Math.pow(value / 127, 1.6)))
  }
  return value
}

/**
 * 直通处理：移调、力度曲线、通道重映射、音域过滤。
 * 返回 null 表示该消息应被丢弃。系统消息（>=F0）原样保留。
 */
export function mapThruMessage(bytes: number[], config: ThruFxConfig): number[] | null {
  if (bytes.length === 0) return bytes
  const status = bytes[0]
  if (status >= 0xf0) return bytes
  const type = status & 0xf0
  const source = (status & 0x0f) + 1
  let channel = source
  if (config.remapTo > 0 && (config.remapFrom === 0 || config.remapFrom === source)) {
    channel = config.remapTo
  }
  const out = [...bytes]
  out[0] = type | (channel - 1)

  if (type === 0x90 || type === 0x80) {
    const note = clamp((bytes[1] ?? 0) + config.transpose)
    // 移调后超出过滤音域：丢弃
    if (note < config.keyLow || note > config.keyHigh) return null
    out[1] = note
    const velocity = bytes[2] ?? 0
    if (type === 0x90 && velocity > 0) out[2] = mapVelocity(velocity, config)
  }
  return out
}
