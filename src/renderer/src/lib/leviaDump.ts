/**
 * Leviasynth 设备 SysEx（规范第 2 章）解析与打包。
 *
 * 帧格式：F0 00 20 2B 31 <product> <session> <channel> <cmd> <7-bit 编码数据> <CRC 低> <CRC 高> F7
 * 解码后的 Data 前 10 字节为包头：数据状态 / Patch 状态 / Bank / Patch / 包总数 / 包序号 / 数据长度(2)
 */

/** Leviasynth 家族 ID */
export const LEVIA_FAMILY_ID = 0x31
/** Patch 传输命令 */
export const LEVIA_CMD_PATCH = 0x04

/** Patch 状态（与固件 SYSEX_PATCH_STATE_TYPE 一致） */
export const PATCH_STATE = {
  single: 0x01,
  lower: 0x02,
  upper: 0x03,
  multi: 0x04
} as const

/** Single 结构长度（字节） */
export const SINGLE_PATCH_SIZE = 5120
/** Multi 结构长度：256 字节 SPAR_MULTI_PATCH + 5120 Lower + 5120 Upper */
export const MULTI_PATCH_SIZE = 10496
/** Multi 结构里 Multi 参数区的长度 */
export const MULTI_HEADER_SIZE = 256

export function patchStateName(state: number): string {
  if (state === PATCH_STATE.single) return 'Single'
  if (state === PATCH_STATE.lower) return 'Lower'
  if (state === PATCH_STATE.upper) return 'Upper'
  if (state === PATCH_STATE.multi) return 'Multi'
  return `未知(${state})`
}

/** Patch 状态对应的结构长度 */
export function patchPayloadSize(state: number): number {
  return state === PATCH_STATE.single ? SINGLE_PATCH_SIZE : MULTI_PATCH_SIZE
}

const CRC_TABLE = (() => {
  const table = new Array<number>(256).fill(0)
  for (let index = 0; index < 256; index += 1) {
    let crc = index << 8
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
    }
    table[index] = crc
  }
  return table
})()

/** CRC16：多项式 0x1021、初值 0、不反转、不异或，最终 & 0x7F7F（与固件 calculateCRC 一致） */
export function crc16(bytes: ArrayLike<number>, length = bytes.length): number {
  let crc = 0
  for (let index = 0; index < length; index += 1) {
    const high = crc >> 8
    crc = ((crc << 8) ^ CRC_TABLE[(high ^ bytes[index]) & 0xff]) & 0xffff
  }
  return crc & 0x7f7f
}

/** 7 位解包：每组 1 控制字节 + 最多 7 数据字节，控制位 6-0 对应各字节的 bit7 */
export function decode7to8(encoded: ArrayLike<number>): number[] {
  const out: number[] = []
  let index = 0
  while (index + 8 <= encoded.length) {
    const control = encoded[index]
    for (let offset = 0; offset < 7; offset += 1) {
      const bit = (control >> (6 - offset)) & 0x01
      out.push((encoded[index + 1 + offset] & 0x7f) | (bit << 7))
    }
    index += 8
  }
  const remaining = encoded.length - index
  if (remaining > 1) {
    const control = encoded[index]
    for (let offset = 1; offset < remaining; offset += 1) {
      const bit = (control >> (6 - (offset - 1))) & 0x01
      out.push((encoded[index + offset] & 0x7f) | (bit << 7))
    }
  }
  return out
}

/** 7 位打包（与 decode7to8 对称） */
export function encode8to7(input: ArrayLike<number>): number[] {
  const out: number[] = []
  let index = 0
  while (index < input.length) {
    const count = Math.min(7, input.length - index)
    let control = 0
    const group: number[] = []
    for (let offset = 0; offset < count; offset += 1) {
      const byte = input[index + offset] & 0xff
      if ((byte & 0x80) !== 0) control |= 1 << (6 - offset)
      group.push(byte & 0x7f)
    }
    out.push(control, ...group)
    index += count
  }
  return out
}

export interface LeviaFrame {
  product: number
  session: number
  channel: number
  cmd: number
  /** 7 位解码后的完整 Data（含 10 字节包头） */
  data: number[]
  crcOk: boolean
}

/** 解析一条完整的 Leviasynth SysEx 帧；不是本设备的帧返回 null */
export function parseLeviaFrame(bytes: number[]): LeviaFrame | null {
  if (bytes.length < 13) return null
  if (bytes[0] !== 0xf0) return null
  if (bytes[1] !== 0x00 || bytes[2] !== 0x20 || bytes[3] !== 0x2b) return null
  if (bytes[4] !== LEVIA_FAMILY_ID) return null
  const end = bytes.lastIndexOf(0xf7)
  if (end < 11) return null
  const encoded = bytes.slice(9, end - 2)
  const received = (bytes[end - 2] & 0x7f) | ((bytes[end - 1] & 0x7f) << 8)
  return {
    product: bytes[5],
    session: bytes[6],
    channel: bytes[7],
    cmd: bytes[8],
    data: decode7to8(encoded),
    crcOk: received === crc16(encoded)
  }
}

export interface PatchFragment {
  dataState: number
  patchState: number
  bankId: number
  patchId: number
  packetCount: number
  packetIndex: number
  dataLen: number
  payload: number[]
}

/** 解析 Patch 包的 10 字节包头与数据片段 */
export function parsePatchFragment(data: number[]): PatchFragment | null {
  if (data.length < 10) return null
  const dataLen = (data[8] & 0xff) | ((data[9] & 0xff) << 8)
  if (data.length < 10 + dataLen) return null
  return {
    dataState: data[0],
    patchState: data[1],
    bankId: data[2],
    patchId: data[3],
    packetCount: (data[4] & 0xff) | ((data[5] & 0xff) << 8),
    packetIndex: (data[6] & 0xff) | ((data[7] & 0xff) << 8),
    dataLen,
    payload: data.slice(10, 10 + dataLen)
  }
}

export type DumpFeed =
  | { status: 'ignored' }
  | { status: 'fragment'; patchState: number; received: number; total: number }
  | {
      status: 'complete'
      patchState: number
      bankId: number
      patchId: number
      payload: number[]
    }
  | { status: 'error'; message: string }

/** 把一个 Patch 的多条 SysEx 片段拼成完整结构 */
export class PatchDumpAssembler {
  private parts = new Map<number, number[]>()
  private total = 0
  private patchState = 0
  private bankId = 0
  private patchId = 0

  reset(): void {
    this.parts.clear()
    this.total = 0
    this.patchState = 0
  }

  get progress(): { received: number; total: number } {
    return { received: this.parts.size, total: this.total }
  }

  feed(bytes: number[]): DumpFeed {
    const frame = parseLeviaFrame(bytes)
    if (!frame || frame.cmd !== LEVIA_CMD_PATCH) return { status: 'ignored' }
    if (!frame.crcOk) return { status: 'error', message: 'CRC 校验失败' }
    const fragment = parsePatchFragment(frame.data)
    if (!fragment) return { status: 'error', message: '包头长度不合法' }
    if (fragment.packetCount === 0 || fragment.packetIndex >= fragment.packetCount) {
      return { status: 'error', message: '包序号超出范围' }
    }
    if (this.total !== 0 && fragment.patchState !== this.patchState) this.reset()
    if (this.total !== 0 && fragment.packetCount !== this.total) this.reset()
    if (this.total === 0) {
      this.total = fragment.packetCount
      this.patchState = fragment.patchState
      this.bankId = fragment.bankId
      this.patchId = fragment.patchId
    }
    this.parts.set(fragment.packetIndex, fragment.payload)
    if (this.parts.size < this.total) {
      return {
        status: 'fragment',
        patchState: this.patchState,
        received: this.parts.size,
        total: this.total
      }
    }
    const payload: number[] = []
    for (let index = 0; index < this.total; index += 1) {
      const part = this.parts.get(index)
      if (!part) return { status: 'fragment', patchState: this.patchState, received: this.parts.size, total: this.total }
      payload.push(...part)
    }
    const result: DumpFeed = {
      status: 'complete',
      patchState: this.patchState,
      bankId: this.bankId,
      patchId: this.patchId,
      payload
    }
    this.reset()
    return result
  }
}

/** 读取结构中的 INT16（小端有符号） */
export function readPatchInt16(payload: number[], offset: number): number | null {
  if (offset < 0 || offset + 1 >= payload.length) return null
  const raw = (payload[offset] & 0xff) | ((payload[offset + 1] & 0xff) << 8)
  return raw >= 0x8000 ? raw - 0x10000 : raw
}

export interface EncodePatchOptions {
  patchState: number
  bankId?: number
  patchId?: number
  product?: number
  channel?: number
  /** 每个包的最大原始片段长度（默认 512，编码后仍远小于固件 1024 的上限） */
  fragmentSize?: number
}

/** 把完整结构打包成若干条 Patch SysEx 帧（用于把备份回发给设备） */
export function encodePatchFrames(payload: number[], options: EncodePatchOptions): number[][] {
  const fragmentSize = Math.max(1, Math.min(1024, options.fragmentSize ?? 512))
  const packetCount = Math.max(1, Math.ceil(payload.length / fragmentSize))
  const product = options.product ?? 0x01
  const channel = options.channel ?? 0
  const frames: number[][] = []
  for (let index = 0; index < packetCount; index += 1) {
    const chunk = payload.slice(index * fragmentSize, (index + 1) * fragmentSize)
    const data = [
      0x00,
      options.patchState & 0x7f,
      (options.bankId ?? 0) & 0x7f,
      (options.patchId ?? 0) & 0x7f,
      packetCount & 0xff,
      (packetCount >> 8) & 0xff,
      index & 0xff,
      (index >> 8) & 0xff,
      chunk.length & 0xff,
      (chunk.length >> 8) & 0xff,
      ...chunk
    ]
    const encoded = encode8to7(data)
    const crc = crc16(encoded)
    frames.push([
      0xf0,
      0x00,
      0x20,
      0x2b,
      LEVIA_FAMILY_ID,
      product & 0x7f,
      index & 0x7f,
      channel & 0x7f,
      LEVIA_CMD_PATCH,
      ...encoded,
      crc & 0x7f,
      (crc >> 8) & 0x7f,
      0xf7
    ])
  }
  return frames
}
