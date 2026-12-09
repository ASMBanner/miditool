import { clamp } from './midi'

/** MPE 分区：Lower 主通道 CH1，成员通道向上递增；Upper 主通道 CH16，成员通道向下递减 */
export type MpeZone = 'lower' | 'upper'

/** 成员通道耗尽时的偷音策略：最早按下 / 力度最小 */
export type MpeStealPolicy = 'oldest' | 'quietest'

export interface MpeConfig {
  /** 分区数量：1 = 仅 Lower，2 = Lower + Upper 双区 */
  zones: 1 | 2
  /** Lower 成员通道数：单区最多 15，双区最多 13 */
  lowerMembers: number
  /** Upper 成员通道数：1–13 */
  upperMembers: number
  /** 弯音范围（半音），写入 RPN0 */
  bendRange: number
  /** 双区分键点：低于该音高走 Lower，≥ 该音高走 Upper */
  splitNote: number
  /** 成员通道用尽时的偷音策略 */
  stealPolicy: MpeStealPolicy
  /** 是否把单通道输入实时转换为 MPE */
  convert: boolean
  /** 转换的源通道（1–16） */
  convertChannel: number
}

export const MPE_DEFAULTS: MpeConfig = {
  zones: 2,
  lowerMembers: 4,
  upperMembers: 4,
  bendRange: 48,
  splitNote: 60,
  stealPolicy: 'oldest',
  convert: false,
  convertChannel: 1
}

export const MPE_LOWER_MASTER = 1
export const MPE_UPPER_MASTER = 16

/** 双区时两区成员总数上限，保证成员通道不重叠 */
const DUAL_MEMBER_LIMIT = 14

export function normalizeMpeConfig(input: unknown): MpeConfig {
  const raw = (input ?? {}) as Partial<MpeConfig>
  const zones: 1 | 2 = raw.zones === 1 ? 1 : 2
  const bendRange = clamp(
    Number.isFinite(raw.bendRange) ? (raw.bendRange as number) : MPE_DEFAULTS.bendRange,
    1,
    96
  )
  const splitNote = clamp(
    Number.isFinite(raw.splitNote) ? (raw.splitNote as number) : MPE_DEFAULTS.splitNote
  )
  let lowerMembers = clamp(
    Number.isFinite(raw.lowerMembers) ? (raw.lowerMembers as number) : MPE_DEFAULTS.lowerMembers,
    1,
    zones === 1 ? 15 : 13
  )
  let upperMembers = clamp(
    Number.isFinite(raw.upperMembers) ? (raw.upperMembers as number) : MPE_DEFAULTS.upperMembers,
    1,
    13
  )
  if (zones === 2) {
    lowerMembers = Math.min(lowerMembers, 13)
    // 超出总数上限时自动收缩 Upper，优先保留 Lower
    upperMembers = Math.min(upperMembers, DUAL_MEMBER_LIMIT - lowerMembers)
    if (upperMembers < 1) {
      lowerMembers = 13
      upperMembers = 1
    }
  }
  return {
    zones,
    lowerMembers,
    upperMembers,
    bendRange,
    splitNote,
    stealPolicy: raw.stealPolicy === 'quietest' ? 'quietest' : 'oldest',
    convert: raw.convert === true,
    convertChannel: clamp(
      Number.isFinite(raw.convertChannel) ? (raw.convertChannel as number) : 1,
      1,
      16
    )
  }
}

/** Lower 成员通道：单区 2–16，双区 2–(1+lowerMembers) */
export function lowerMemberChannels(config: MpeConfig): number[] {
  const count = config.zones === 1 ? Math.min(15, config.lowerMembers) : config.lowerMembers
  return Array.from({ length: count }, (_, index) => 2 + index)
}

/** Upper 成员通道：15 向下递减，数量由 upperMembers 决定 */
export function upperMemberChannels(config: MpeConfig): number[] {
  if (config.zones !== 2) return []
  return Array.from({ length: config.upperMembers }, (_, index) => 15 - index)
}

const status = (kind: number, channel: number): number => kind | ((channel - 1) & 0x0f)

/** RPN 消息：选择参数号 → 写 Data Entry → 复位为 RPN Null */
function rpnMessages(channel: number, msb: number, lsb: number, value: number): number[][] {
  return [
    [status(0xb0, channel), 101, msb],
    [status(0xb0, channel), 100, lsb],
    [status(0xb0, channel), 6, (value >> 7) & 0x7f],
    [status(0xb0, channel), 38, value & 0x7f],
    [status(0xb0, channel), 101, 127],
    [status(0xb0, channel), 100, 127]
  ]
}

/** MCM：RPN 6（MPE Configuration），Data Entry MSB = 成员通道数，0 表示关闭该区 */
export function mcmMessages(channel: number, members: number): number[][] {
  return rpnMessages(channel, 0, 6, clamp(members, 0, 15) << 7)
}

/** RPN0：弯音范围，Data Entry MSB = 半音数，LSB = 音分（固定 0） */
export function bendRangeMessages(channel: number, semitones: number): number[][] {
  return rpnMessages(channel, 0, 0, clamp(semitones, 1, 96) << 7)
}

/** 单通道复位：弯音回中、CC74 回 64、压力归零、All Notes Off、Reset All Controllers */
function resetChannel(channel: number): number[][] {
  const cc = status(0xb0, channel)
  return [
    [status(0xe0, channel), 0, 64],
    [cc, 74, 64],
    [status(0xd0, channel), 0],
    [cc, 123, 0],
    [cc, 121, 0]
  ]
}

interface ActiveNote {
  note: number
  zone: MpeZone
  channel: number
  order: number
  velocity: number
}

export interface MpeChannelUsage {
  channel: number
  zone: 'master' | MpeZone
  note: number | null
}

/** MPE 演奏引擎：通道池分配、偷音、分键路由与 MPE 消息编码 */
export class MpeEngine {
  private config: MpeConfig
  private active = new Map<number, ActiveNote>()
  private pools: Record<MpeZone, number[]> = { lower: [], upper: [] }
  private dirtyBend = new Set<number>()
  /** 每通道最近发送的控制器值，用于去掉指针拖动产生的重复消息 */
  private lastPressure = new Map<number, number>()
  private lastSlide = new Map<number, number>()
  private lastBend = new Map<number, number>()
  private order = 0
  private configured = false

  constructor(config: MpeConfig) {
    this.config = config
    this.rebuildPools()
  }

  getConfig(): MpeConfig {
    return this.config
  }

  isConfigured(): boolean {
    return this.configured
  }

  setConfig(config: MpeConfig): void {
    this.config = config
    this.rebuildPools()
  }

  private rebuildPools(): void {
    this.pools.lower = lowerMemberChannels(this.config)
    this.pools.upper = upperMemberChannels(this.config)
    const valid = new Set([...this.pools.lower, ...this.pools.upper])
    for (const [note, item] of this.active) {
      if (!valid.has(item.channel)) this.active.delete(note)
    }
    this.dirtyBend = new Set([...this.pools.lower, ...this.pools.upper])
    this.lastPressure.clear()
    this.lastSlide.clear()
    this.lastBend.clear()
  }

  /** 区主通道：单区只有 CH1，双区再加 CH16 */
  masterChannels(): number[] {
    return this.config.zones === 2
      ? [MPE_LOWER_MASTER, MPE_UPPER_MASTER]
      : [MPE_LOWER_MASTER]
  }

  /** 广播 MCM 与主通道弯音范围，并把成员通道标记为需要懒发送 RPN0 */
  applyConfig(): number[][] {
    const messages: number[][] = []
    messages.push(...mcmMessages(MPE_LOWER_MASTER, this.pools.lower.length))
    messages.push(
      ...mcmMessages(
        MPE_UPPER_MASTER,
        this.config.zones === 2 ? this.pools.upper.length : 0
      )
    )
    messages.push(...bendRangeMessages(MPE_LOWER_MASTER, this.config.bendRange))
    if (this.config.zones === 2) {
      messages.push(...bendRangeMessages(MPE_UPPER_MASTER, this.config.bendRange))
    }
    this.dirtyBend = new Set([...this.pools.lower, ...this.pools.upper])
    this.configured = true
    return messages
  }

  private ensureConfigured(): number[][] {
    return this.configured ? [] : this.applyConfig()
  }

  private zoneFor(note: number): MpeZone {
    return this.config.zones === 2 && note >= this.config.splitNote ? 'upper' : 'lower'
  }

  /** 按偷音策略挑选要被顶掉的音：最早按下，或力度最小（同力度取最早） */
  private pickVictim(zone: MpeZone): ActiveNote | null {
    let victim: ActiveNote | null = null
    for (const item of this.active.values()) {
      if (item.zone !== zone) continue
      if (!victim) {
        victim = item
        continue
      }
      if (this.config.stealPolicy === 'quietest') {
        if (
          item.velocity < victim.velocity ||
          (item.velocity === victim.velocity && item.order < victim.order)
        ) {
          victim = item
        }
      } else if (item.order < victim.order) {
        victim = item
      }
    }
    return victim
  }

  /** 新音符：分配成员通道（耗尽时按策略偷音），先发复位与 RPN0，再发 Note On */
  noteOn(note: number, velocity: number): number[][] {
    const messages = this.ensureConfigured()
    if (this.active.has(note)) messages.push(...this.noteOff(note))
    const zone = this.zoneFor(note)
    const clampedVelocity = clamp(velocity, 1, 127)
    let channel = this.pools[zone].shift()
    if (channel === undefined) {
      const stolen = this.pickVictim(zone)
      if (stolen) {
        messages.push([status(0x80, stolen.channel), stolen.note, 0])
        this.active.delete(stolen.note)
        channel = stolen.channel
      }
    }
    if (channel === undefined) return messages
    if (this.dirtyBend.delete(channel)) {
      messages.push(...bendRangeMessages(channel, this.config.bendRange))
    }
    this.lastPressure.delete(channel)
    this.lastSlide.delete(channel)
    this.lastBend.delete(channel)
    const cc = status(0xb0, channel)
    messages.push(
      [status(0xe0, channel), 0, 64],
      [cc, 74, 64],
      [status(0xd0, channel), 0],
      [status(0x90, channel), clamp(note), clampedVelocity]
    )
    this.active.set(note, {
      note,
      zone,
      channel,
      order: (this.order += 1),
      velocity: clampedVelocity
    })
    return messages
  }

  noteOff(note: number): number[][] {
    const item = this.active.get(note)
    if (!item) return []
    this.active.delete(note)
    this.pools[item.zone].push(item.channel)
    return [[status(0x80, item.channel), clamp(note), 0]]
  }

  /** 每音 Channel Pressure，发送到该音自己的成员通道 */
  pressure(note: number, value: number): number[][] {
    const item = this.active.get(note)
    if (!item) return []
    const next = clamp(value)
    if (this.lastPressure.get(item.channel) === next) return []
    this.lastPressure.set(item.channel, next)
    return [[status(0xd0, item.channel), next]]
  }

  /** 横向拖动 CC74（64 居中），发送到该音自己的成员通道 */
  slide(note: number, value: number): number[][] {
    const item = this.active.get(note)
    if (!item) return []
    const next = clamp(value)
    if (this.lastSlide.get(item.channel) === next) return []
    this.lastSlide.set(item.channel, next)
    return [[status(0xb0, item.channel), 74, next]]
  }

  /** 每音 Pitch Bend，value 为 -8192 ~ 8191 */
  bend(note: number, value: number): number[][] {
    const item = this.active.get(note)
    if (!item) return []
    const next = clamp(value, -8192, 8191)
    if (this.lastBend.get(item.channel) === next) return []
    this.lastBend.set(item.channel, next)
    const raw = next + 8192
    return [[status(0xe0, item.channel), raw & 0x7f, (raw >> 7) & 0x7f]]
  }

  /** 最近按下的活动音 */
  private lastActive(): ActiveNote | null {
    let latest: ActiveNote | null = null
    for (const item of this.active.values()) {
      if (!latest || item.order > latest.order) latest = item
    }
    return latest
  }

  /** 转换输入时：通道压力作用到最近按下的音 */
  pressureLast(value: number): number[][] {
    const item = this.lastActive()
    return item ? this.pressure(item.note, value) : []
  }

  /** 转换输入时：CC74 作用到最近按下的音 */
  slideLast(value: number): number[][] {
    const item = this.lastActive()
    return item ? this.slide(item.note, value) : []
  }

  /** 转换输入时：通道弯音作用到最近按下的音 */
  bendLast(value: number): number[][] {
    const item = this.lastActive()
    return item ? this.bend(item.note, value) : []
  }

  /** 停止所有活动音并归还通道（转换输入收到 CC120/123） */
  allNotesOff(): number[][] {
    const messages: number[][] = []
    for (const item of this.active.values()) {
      messages.push([status(0x80, item.channel), item.note, 0])
    }
    this.active.clear()
    this.pools.lower = lowerMemberChannels(this.config)
    this.pools.upper = upperMemberChannels(this.config)
    return messages
  }

  /**
   * 单通道输入 → MPE 转换：只处理配置的源通道，返回应发往成员通道的消息；
   * 不属于转换范围时返回 null，让调用方继续常规路由。
   */
  convert(bytes: number[]): number[][] | null {
    if (!this.config.convert) return null
    const status = bytes[0] ?? 0
    if (bytes.length < 2 || status < 0x80 || status >= 0xf0) return null
    if ((status & 0x0f) + 1 !== this.config.convertChannel) return null
    const kind = status & 0xf0
    const data1 = bytes[1] ?? 0
    const data2 = bytes[2] ?? 0
    if (kind === 0x90) return data2 === 0 ? this.noteOff(data1) : this.noteOn(data1, data2)
    if (kind === 0x80) return this.noteOff(data1)
    if (kind === 0xd0) return this.pressureLast(data1)
    if (kind === 0xb0) {
      if (data1 === 74) return this.slideLast(data2)
      if (data1 === 120 || data1 === 123) return this.allNotesOff()
      return null
    }
    if (kind === 0xe0) return this.bendLast(((data2 << 7) | data1) - 8192)
    return null
  }

  channelOf(note: number): number | null {
    return this.active.get(note)?.channel ?? null
  }

  /** 最后按下且仍按住的音所在通道；没有活动音符时回 Lower 主通道 */
  lastChannel(): number {
    let latest: ActiveNote | null = null
    for (const item of this.active.values()) {
      if (!latest || item.order > latest.order) latest = item
    }
    return latest?.channel ?? MPE_LOWER_MASTER
  }

  hasActive(): boolean {
    return this.active.size > 0
  }

  /** 16 格通道占用表，供 MPE 卡片展示 */
  usage(): MpeChannelUsage[] {
    const byChannel = new Map<number, number>()
    for (const item of this.active.values()) byChannel.set(item.channel, item.note)
    const masters = new Set(this.masterChannels())
    const upper = new Set(upperMemberChannels(this.config))
    return Array.from({ length: 16 }, (_, index) => {
      const channel = index + 1
      if (masters.has(channel)) {
        return {
          channel,
          zone: 'master' as const,
          note: null
        }
      }
      const zone: MpeZone = upper.has(channel) ? 'upper' : 'lower'
      return { channel, zone, note: byChannel.get(channel) ?? null }
    })
  }

  /** 清空通道池并复位全部 16 个通道（PANIC / 关闭 MPE） */
  resetAll(): number[][] {
    this.active.clear()
    this.pools.lower = lowerMemberChannels(this.config)
    this.pools.upper = upperMemberChannels(this.config)
    this.dirtyBend = new Set([...this.pools.lower, ...this.pools.upper])
    this.lastPressure.clear()
    this.lastSlide.clear()
    this.lastBend.clear()
    this.configured = false
    const messages: number[][] = []
    for (let channel = 1; channel <= 16; channel += 1) {
      messages.push(...resetChannel(channel))
    }
    return messages
  }

  /** 关闭 MPE：两区 MCM=0，再全通道关音与复位 */
  disable(): number[][] {
    const messages = [
      ...mcmMessages(MPE_LOWER_MASTER, 0),
      ...mcmMessages(MPE_UPPER_MASTER, 0),
      ...this.resetAll()
    ]
    this.configured = false
    return messages
  }
}
