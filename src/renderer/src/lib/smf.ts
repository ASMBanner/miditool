import { clamp } from './midi'

/** 录制到的一条 MIDI 事件（time 为绝对毫秒时间戳） */
export interface RecordedEvent {
  time: number
  bytes: number[]
  /** 编辑用的事件 id（录制 / 导入时分配） */
  id?: number
}

/** 卷帘里对一个音符的编辑：时间均为相对录制约 0 的毫秒值 */
export interface RecordedNoteEdit {
  onId: number
  offId: number
  note?: number
  start?: number
  duration?: number
}

/** 导入文件的轨道信息 */
export interface MidiTrackInfo {
  index: number
  name: string
  eventCount: number
}

/** 导入文件的速度节点（已换算为 BPM 与毫秒时间） */
export interface MidiTempoInfo {
  tick: number
  bpm: number
  time: number
}

/** 导入文件的附加信息，用于在卷帘上方展示 */
export interface MidiFileInfo {
  format: number
  division: number
  trackCount: number
  tracks: MidiTrackInfo[]
  tempos: MidiTempoInfo[]
}

const DIVISION = 480
const REALTIME = new Set([0xf8, 0xfa, 0xfb, 0xfc, 0xfe, 0xff])

function variableLength(value: number): number[] {
  let buffer = Math.max(0, Math.round(value)) & 0x7f
  const out: number[] = []
  let rest = Math.max(0, Math.round(value)) >> 7
  while (rest > 0) {
    buffer <<= 8
    buffer |= (rest & 0x7f) | 0x80
    rest >>= 7
  }
  for (;;) {
    out.push(buffer & 0xff)
    if (buffer & 0x80) buffer >>= 8
    else break
  }
  return out
}

function asciiBytes(text: string): number[] {
  return Array.from(text, (char) => char.charCodeAt(0) & 0xff)
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
}

/** 把录制事件导出为 Format 0 的标准 MIDI 文件（时钟等实时消息不写入） */
export function buildMidiFile(events: RecordedEvent[], bpm: number): Uint8Array {
  const tempo = Math.round(60000000 / clamp(bpm, 20, 300))
  const track: number[] = [
    0x00,
    0xff,
    0x51,
    0x03,
    (tempo >> 16) & 0xff,
    (tempo >> 8) & 0xff,
    tempo & 0xff
  ]

  const usable = events.filter((event) => event.bytes.length > 0)
  let last = usable[0]?.time ?? 0
  for (const event of usable) {
    const status = event.bytes[0] ?? 0
    if (REALTIME.has(status)) continue
    const delta = Math.max(0, Math.round(((event.time - last) / 60000) * bpm * DIVISION))
    last = event.time
    if (status === 0xf0) {
      const body = event.bytes.slice(1)
      const closed = body[body.length - 1] === 0xf7
      const payload = closed ? body.slice(0, -1) : body
      track.push(...variableLength(delta), 0xf0, ...variableLength(payload.length), ...payload)
      if (closed) track.push(0xf7)
    } else if (status < 0xf0) {
      track.push(...variableLength(delta), ...event.bytes)
    }
  }
  track.push(0x00, 0xff, 0x2f, 0x00)

  return new Uint8Array([
    ...asciiBytes('MThd'),
    ...uint32(6),
    0x00,
    0x00,
    0x00,
    0x01,
    (DIVISION >> 8) & 0xff,
    DIVISION & 0xff,
    ...asciiBytes('MTrk'),
    ...uint32(track.length),
    ...track
  ])
}

export function eventDuration(events: RecordedEvent[]): number {
  if (events.length < 2) return 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const event of events) {
    if (event.time < min) min = event.time
    if (event.time > max) max = event.time
  }
  return Math.max(0, max - min)
}

interface ParsedEvent {
  tick: number
  bytes: number[]
  order: number
}

interface TempoEvent {
  tick: number
  us: number
}

function readVarLen(data: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0
  let pos = offset
  for (let guard = 0; guard < 4; guard += 1) {
    if (pos >= data.length) break
    const byte = data[pos] ?? 0
    pos += 1
    value = (value << 7) | (byte & 0x7f)
    if ((byte & 0x80) === 0) break
  }
  return { value, next: pos }
}

function readUint32(data: Uint8Array, offset: number): number {
  return (
    (((data[offset] ?? 0) << 24) |
      ((data[offset + 1] ?? 0) << 16) |
      ((data[offset + 2] ?? 0) << 8) |
      (data[offset + 3] ?? 0)) >>>
    0
  )
}

function parseTrack(
  data: Uint8Array,
  start: number,
  end: number,
  order: { value: number },
  out: ParsedEvent[],
  tempos: TempoEvent[],
  track: MidiTrackInfo
): void {
  let pos = start
  let tick = 0
  let running = 0
  while (pos < end) {
    const delta = readVarLen(data, pos)
    tick += delta.value
    pos = delta.next
    if (pos >= end) break

    let status = data[pos] ?? 0
    if (status < 0x80) {
      if (running === 0) {
        pos += 1
        continue
      }
      status = running
    } else {
      pos += 1
      if (status < 0xf0) running = status
    }

    if (status === 0xff) {
      if (pos >= end) break
      const type = data[pos] ?? 0
      pos += 1
      const length = readVarLen(data, pos)
      pos = length.next
      const payload = data.subarray(pos, Math.min(pos + length.value, end))
      pos += length.value
      if (type === 0x51 && payload.length >= 3) {
        tempos.push({
          tick,
          us: ((payload[0] ?? 0) << 16) | ((payload[1] ?? 0) << 8) | (payload[2] ?? 0)
        })
      } else if ((type === 0x03 || type === 0x04) && !track.name && payload.length > 0) {
        // 轨道名 / 乐器名，解码为可读文本
        track.name = new TextDecoder('utf-8', { fatal: false })
          .decode(payload)
          .replace(/\0/g, '')
          .trim()
      }
      continue
    }

    if (status === 0xf0 || status === 0xf7) {
      // 0xF0 起始、0xF7 续传都带可变长度数据段；续传段不单独回放
      const length = readVarLen(data, pos)
      pos = length.next
      const payload = Array.from(data.subarray(pos, Math.min(pos + length.value, end)))
      pos += length.value
      if (status === 0xf0) {
        out.push({ tick, bytes: [0xf0, ...payload, 0xf7], order: order.value++ })
        track.eventCount += 1
      }
      continue
    }

    if (status >= 0xf0) {
      // F1/F3 一个数据字节，F2 两个，其余系统消息无数据
      pos += status === 0xf2 ? 2 : status === 0xf1 || status === 0xf3 ? 1 : 0
      continue
    }

    const kind = status & 0xf0
    const length = kind === 0xc0 || kind === 0xd0 ? 1 : 2
    const bytes = [status]
    for (let index = 0; index < length; index += 1) {
      if (pos >= end) break
      bytes.push(data[pos] ?? 0)
      pos += 1
    }
    if (bytes.length === length + 1) {
      out.push({ tick, bytes, order: order.value++ })
      track.eventCount += 1
    }
  }
}

/**
 * 解析标准 MIDI 文件（Format 0/1），按文件内速度映射换算成毫秒时间。
 * 返回的事件以文件起点为 0，按时间升序排列；实时/元事件不进入回放。
 * 同时返回格式、轨道与速度映射信息，供界面展示。
 */
export function parseMidiFileInfo(
  data: Uint8Array,
  fallbackBpm: number
): { events: RecordedEvent[]; info: MidiFileInfo } {
  if (data.length < 14) throw new Error('文件太小')
  const header = String.fromCharCode(...data.subarray(0, 4))
  if (header !== 'MThd') throw new Error('不是 MIDI 文件')

  const headerLength = readUint32(data, 4)
  const format = ((data[8] ?? 0) << 8) | (data[9] ?? 0)
  const declaredTracks = ((data[10] ?? 0) << 8) | (data[11] ?? 0)
  const division = ((data[12] ?? 0) << 8) | (data[13] ?? 0)

  const parsed: ParsedEvent[] = []
  const tempos: TempoEvent[] = []
  const tracks: MidiTrackInfo[] = []
  const order = { value: 0 }
  let pos = 8 + headerLength
  for (let index = 0; index < declaredTracks && pos + 8 <= data.length; index += 1) {
    const id = String.fromCharCode(...data.subarray(pos, pos + 4))
    const length = readUint32(data, pos + 4)
    const start = pos + 8
    const end = Math.min(start + length, data.length)
    if (id === 'MTrk') {
      const track: MidiTrackInfo = { index: tracks.length, name: '', eventCount: 0 }
      parseTrack(data, start, end, order, parsed, tempos, track)
      tracks.push(track)
    }
    pos = start + length
  }

  parsed.sort((a, b) => a.tick - b.tick || a.order - b.order)
  tempos.sort((a, b) => a.tick - b.tick)

  const defaultUs = Math.round(60000000 / clamp(fallbackBpm, 20, 400))
  const usesSmpte = (division & 0x8000) !== 0
  const frames = 256 - ((division >> 8) & 0xff)
  const subframes = division & 0xff
  const smpteTicksPerSecond = Math.max(1, frames * subframes)

  let tempoIndex = 0
  let currentUs = defaultUs
  let lastTick = 0
  let elapsedMs = 0
  const timeAt = (tick: number): number => {
    if (usesSmpte) return (tick / smpteTicksPerSecond) * 1000
    while (tempoIndex < tempos.length && (tempos[tempoIndex]?.tick ?? 0) <= tick) {
      const change = tempos[tempoIndex]
      tempoIndex += 1
      if (!change) break
      elapsedMs += ((change.tick - lastTick) / Math.max(1, division)) * (currentUs / 1000)
      lastTick = change.tick
      if (change.us > 0) currentUs = change.us
    }
    elapsedMs += ((tick - lastTick) / Math.max(1, division)) * (currentUs / 1000)
    lastTick = tick
    return elapsedMs
  }

  // 速度节点单独换算时间（timeAt 会消费 tempoIndex，不能复用）
  let tempoTick = 0
  let tempoUs = defaultUs
  let tempoElapsed = 0
  const tempoInfos: MidiTempoInfo[] = tempos.map((tempo) => {
    if (!usesSmpte) {
      tempoElapsed += ((tempo.tick - tempoTick) / Math.max(1, division)) * (tempoUs / 1000)
      tempoTick = tempo.tick
    }
    const us = tempo.us > 0 ? tempo.us : tempoUs
    if (tempo.us > 0) tempoUs = tempo.us
    return {
      tick: tempo.tick,
      bpm: Math.round((60000000 / us) * 10) / 10,
      time: usesSmpte ? (tempo.tick / smpteTicksPerSecond) * 1000 : tempoElapsed
    }
  })

  const events: RecordedEvent[] = parsed.map((event) => ({
    time: timeAt(event.tick),
    bytes: event.bytes
  }))
  const first = events[0]?.time ?? 0
  return {
    events: events.map((event) => ({
      time: Math.max(0, event.time - first),
      bytes: event.bytes
    })),
    info: {
      format,
      division,
      trackCount: tracks.length,
      tracks,
      tempos: tempoInfos.map((tempo) => ({
        ...tempo,
        time: Math.max(0, tempo.time - first)
      }))
    }
  }
}

/** 兼容旧调用：只取事件列表 */
export function parseMidiFile(data: Uint8Array, fallbackBpm: number): RecordedEvent[] {
  return parseMidiFileInfo(data, fallbackBpm).events
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}
