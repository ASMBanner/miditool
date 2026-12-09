/**
 * MPE 输入识别：被动解析设备发来的 MPE 消息，把成员通道上的
 * Note / Channel Pressure / CC74 / Pitch Bend 还原成"每个音一个声部"。
 * 只做监听与展示，不参与任何发送或转发逻辑。
 */

export type MpeInputZone = 'lower' | 'upper'

export interface MpeInputVoice {
  /** 成员通道（1–16） */
  channel: number
  /** 所在区；设备未发送 MCM 时为 null */
  zone: MpeInputZone | null
  note: number
  velocity: number
  /** Channel Pressure 0–127 */
  pressure: number
  /** CC74 0–127，默认 64 居中 */
  slide: number
  /** Pitch Bend 偏移，-8192 ~ +8191 */
  bend: number
  /** 该声部所属区的弯音范围（半音） */
  bendRange: number
  /** 已收到 Note Off，正在淡出显示 */
  released: boolean
}

export interface MpeInputSnapshot {
  /** 是否识别到 MPE（收到 MCM 或出现 MPE 特征消息） */
  detected: boolean
  /** 识别来源：RPN 配置 / 行为特征 */
  source: 'rpn' | 'heuristic' | null
  lowerMembers: number
  upperMembers: number
  /** Lower / Upper 区各自的弯音范围（半音） */
  lowerBendRange: number
  upperBendRange: number
  /** 主通道全局 Channel Pressure（MPE 规范允许在 CH1/CH16 发送） */
  lowerPressure: number
  upperPressure: number
  /** 最近一条有效 MPE 消息的来源设备 */
  device: string | null
  /** 当前按住的声部（含刚释放正在淡出的），按音高排序 */
  voices: MpeInputVoice[]
}

export const MPE_INPUT_DEFAULT_BEND = 48

/** 启发式识别：特征消息后多久内仍视为 MPE（毫秒） */
const HEURISTIC_WINDOW = 6000

/** Note Off 后保留声部用于淡出显示的时长（毫秒） */
const RELEASE_HOLD = 420

const MCM_RPN_LSB = 6

interface VoiceState {
  channel: number
  note: number
  velocity: number
  pressure: number
  slide: number
  bend: number
  /** 收到 Note Off 的时间；null 表示仍按住 */
  releasedAt: number | null
}

export function emptyMpeInput(): MpeInputSnapshot {
  return {
    detected: false,
    source: null,
    lowerMembers: 0,
    upperMembers: 0,
    lowerBendRange: MPE_INPUT_DEFAULT_BEND,
    upperBendRange: MPE_INPUT_DEFAULT_BEND,
    lowerPressure: 0,
    upperPressure: 0,
    device: null,
    voices: []
  }
}

export class MpeInputTracker {
  /** 每个通道当前选择的 RPN（CC101 MSB / CC100 LSB），127 表示未选择 */
  private rpn = Array.from({ length: 16 }, () => ({ msb: 127, lsb: 127 }))
  private voices = new Map<number, VoiceState>()
  private lowerMembers = 0
  private upperMembers = 0
  private lowerBendRange = MPE_INPUT_DEFAULT_BEND
  private upperBendRange = MPE_INPUT_DEFAULT_BEND
  private lowerPressure = 0
  private upperPressure = 0
  private device: string | null = null
  private heuristicAt = 0

  reset(): void {
    this.rpn = Array.from({ length: 16 }, () => ({ msb: 127, lsb: 127 }))
    this.voices.clear()
    this.lowerMembers = 0
    this.upperMembers = 0
    this.lowerBendRange = MPE_INPUT_DEFAULT_BEND
    this.upperBendRange = MPE_INPUT_DEFAULT_BEND
    this.lowerPressure = 0
    this.upperPressure = 0
    this.device = null
    this.heuristicAt = 0
  }

  /** 只清空声部，保留已识别的区配置（用于清理卡住的音） */
  clearVoices(): void {
    this.voices.clear()
    this.lowerPressure = 0
    this.upperPressure = 0
  }

  /** 成员通道所属的区；没有收到 MCM 时返回 null */
  private zoneOf(channel: number): MpeInputZone | null {
    if (this.lowerMembers > 0 && channel >= 2 && channel <= 1 + this.lowerMembers) return 'lower'
    const upperStart = 16 - this.upperMembers
    if (this.upperMembers > 0 && channel >= upperStart && channel <= 15) return 'upper'
    return null
  }

  private hasRpnConfig(): boolean {
    return this.lowerMembers > 0 || this.upperMembers > 0
  }

  private markMpe(now: number): void {
    this.heuristicAt = now
  }

  /** 标记声部释放；同通道同音高才生效 */
  private releaseVoice(channel: number, note: number, now: number): boolean {
    const voice = this.voices.get(channel)
    if (!voice || voice.note !== note || voice.releasedAt !== null) return false
    voice.releasedAt = now
    return true
  }

  /**
   * 喂入一条输入消息；返回值表示展示用的状态是否变化。
   * 会忽略系统消息与与 MPE 无关的消息。
   */
  feed(bytes: number[], now: number, device?: string): boolean {
    const changed = this.feedCore(bytes, now)
    if (changed && device) this.device = device
    return changed
  }

  private feedCore(bytes: number[], now: number): boolean {
    const status = bytes[0] ?? 0
    if (bytes.length < 2 || status < 0x80 || status >= 0xf0) return false
    const kind = status & 0xf0
    const channel = (status & 0x0f) + 1

    if (kind === 0xb0) {
      const cc = bytes[1] ?? 0
      const value = bytes[2] ?? 0
      const state = this.rpn[channel - 1]

      if (cc === 101) {
        state.msb = value
        return false
      }
      if (cc === 100) {
        state.lsb = value
        return false
      }
      if (cc === 6 || cc === 38) {
        // RPN 0：弯音范围（按区分别记录）；RPN 6：MPE Configuration（MCM）
        if (state.msb === 0 && state.lsb === 0 && cc === 6 && value > 0) {
          if (channel === 16) {
            if (this.upperBendRange === value) return false
            this.upperBendRange = value
            return true
          }
          if (this.lowerBendRange === value) return false
          this.lowerBendRange = value
          return true
        }
        if (state.msb === 0 && state.lsb === MCM_RPN_LSB && cc === 6) {
          if (channel !== 1 && channel !== 16) return false
          const changed =
            channel === 1
              ? value !== this.lowerMembers
              : value !== this.upperMembers
          if (!changed) return false
          if (channel === 1) this.lowerMembers = value
          else this.upperMembers = value
          // 配置变化后旧的声部归属已不可靠，直接清空
          if (this.voices.size > 0) this.voices.clear()
          return true
        }
        return false
      }
      if (cc === 74) {
        const voice = this.voices.get(channel)
        if (!voice || voice.releasedAt !== null) return false
        if (voice.slide === value) return false
        voice.slide = value
        this.markMpe(now)
        return true
      }
      if (cc === 120 || cc === 123) {
        let changed = this.voices.delete(channel)
        if (channel === 1 && this.lowerPressure !== 0) {
          this.lowerPressure = 0
          changed = true
        } else if (channel === 16 && this.upperPressure !== 0) {
          this.upperPressure = 0
          changed = true
        }
        return changed
      }
      return false
    }

    if (kind === 0x90) {
      const note = bytes[1] ?? 0
      const velocity = bytes[2] ?? 0
      if (channel === 1 || channel === 16) return false
      if (velocity === 0) return this.releaseVoice(channel, note, now)
      const previous = this.voices.get(channel)
      if (previous && previous.note === note) {
        previous.velocity = velocity
        previous.releasedAt = null
        return true
      }
      this.voices.set(channel, {
        channel,
        note,
        velocity,
        pressure: 0,
        slide: 64,
        bend: 0,
        releasedAt: null
      })
      return true
    }

    if (kind === 0x80) {
      const note = bytes[1] ?? 0
      return this.releaseVoice(channel, note, now)
    }

    if (kind === 0xd0) {
      const pressure = bytes[1] ?? 0
      // 主通道压力属于整区，单独记录
      if (channel === 1 || channel === 16) {
        if (channel === 1) {
          if (this.lowerPressure === pressure) return false
          this.lowerPressure = pressure
        } else {
          if (this.upperPressure === pressure) return false
          this.upperPressure = pressure
        }
        this.markMpe(now)
        return true
      }
      const voice = this.voices.get(channel)
      if (!voice || voice.releasedAt !== null) return false
      if (voice.pressure === pressure) return false
      voice.pressure = pressure
      this.markMpe(now)
      return true
    }

    if (kind === 0xe0) {
      const voice = this.voices.get(channel)
      if (!voice || voice.releasedAt !== null) return false
      const raw = ((bytes[2] ?? 0) << 7) | (bytes[1] ?? 0)
      const bend = raw - 8192
      if (voice.bend === bend) return false
      voice.bend = bend
      this.markMpe(now)
      return true
    }

    return false
  }

  snapshot(now = Date.now()): MpeInputSnapshot {
    const rpnDetected = this.hasRpnConfig()
    const heuristic = !rpnDetected && this.heuristicAt > 0 && now - this.heuristicAt < HEURISTIC_WINDOW
    const voices: MpeInputVoice[] = []
    for (const [channel, voice] of this.voices) {
      if (voice.releasedAt !== null && now - voice.releasedAt > RELEASE_HOLD) {
        this.voices.delete(channel)
        continue
      }
      const zone = this.zoneOf(channel)
      voices.push({
        channel,
        zone,
        note: voice.note,
        velocity: voice.velocity,
        pressure: voice.pressure,
        slide: voice.slide,
        bend: voice.bend,
        bendRange: zone === 'upper' ? this.upperBendRange : this.lowerBendRange,
        released: voice.releasedAt !== null
      })
    }
    voices.sort((left, right) => left.note - right.note || left.channel - right.channel)
    return {
      detected: rpnDetected || heuristic,
      source: rpnDetected ? 'rpn' : heuristic ? 'heuristic' : null,
      lowerMembers: this.lowerMembers,
      upperMembers: this.upperMembers,
      lowerBendRange: this.lowerBendRange,
      upperBendRange: this.upperBendRange,
      lowerPressure: this.lowerPressure,
      upperPressure: this.upperPressure,
      device: this.device,
      voices
    }
  }
}
