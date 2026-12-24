import dumpMapJson from './profiles/leviasynth-dump-map.json'
import { LEVIASYNTH_PROFILE, decodeNrpnValue, encodeNrpnValue, paramAddress, paramKey } from './profiles'
import type { DeviceProfile, ProfileParam } from './profiles'
import { MULTI_HEADER_SIZE, PATCH_STATE, patchStateName, readPatchInt16 } from './leviaDump'

interface DumpMapEntry {
  o: number
  b: 'voice' | 'multi'
}

const DUMP_MAP = dumpMapJson.params as Record<string, DumpMapEntry>

/** 偏移映射来源（固件提交号与日期） */
export const DUMP_MAP_SOURCE = `${dumpMapJson.source.commit} · ${dumpMapJson.source.date}`

export type DumpBank = 'voice' | 'multi'

export interface ParamTarget {
  key: string
  param: ProfileParam
  /** 结构内的字节偏移 */
  offset: number
  bank: DumpBank
}

/** 参数在设备结构里的位置；无对应偏移时返回 null */
export function dumpTarget(param: ProfileParam): ParamTarget | null {
  if (param.m === undefined || param.l === undefined) return null
  const entry = DUMP_MAP[`${param.m}:${param.l}:${param.i ?? 'x'}`]
  if (!entry) return null
  return {
    key: paramKey(param),
    param,
    offset: entry.o,
    bank: entry.b === 'multi' ? 'multi' : 'voice'
  }
}

/** 参数表里所有可在 dump 中定位的参数 */
export function dumpTargets(profile: DeviceProfile = LEVIASYNTH_PROFILE): ParamTarget[] {
  const list: ParamTarget[] = []
  for (const param of profile.params) {
    const target = dumpTarget(param)
    if (target) list.push(target)
  }
  return list
}

/** 发送 display 值后，设备结构里应保存的值（按固件解码规则反算） */
export function expectedPatchValue(param: ProfileParam, display: number): number | null {
  const { msb, lsb } = encodeNrpnValue(param, display)
  return decodeNrpnValue(param, msb, lsb)
}

/**
 * 期望值候选：
 * 子索引参数（sub7）的 Data LSB 只有 7 位，固件把 >= 0x40 视为负值，
 * 当参数表允许大于 63 时，两种解释都算合理，避免误报。
 */
export function expectedCandidates(param: ProfileParam, display: number): number[] {
  const { msb, lsb } = encodeNrpnValue(param, display)
  const primary = decodeNrpnValue(param, msb, lsb)
  const list = primary === null ? [] : [primary]
  if (param.e === 'sub7' && (param.max > 63 || param.min < -64) && lsb < 0x80) {
    if (!list.includes(lsb)) list.push(lsb)
  }
  return list
}

/** 结构里存放该参数的偏移候选（Multi 结构下 voice 参数可能在 Lower 或 Upper） */
export function candidateOffsets(target: ParamTarget, patchState: number): number[] {
  if (target.bank === 'multi') return patchState === PATCH_STATE.multi ? [target.offset] : []
  if (patchState === PATCH_STATE.multi) {
    return [MULTI_HEADER_SIZE + target.offset, MULTI_HEADER_SIZE + 5120 + target.offset]
  }
  return [target.offset]
}

export type RoundId = 'min' | 'def' | 'max'

export const ROUND_LABELS: Record<RoundId, string> = {
  min: '最小值',
  def: '默认值',
  max: '最大值'
}

export interface RoundDump {
  patchState: number
  payload: number[]
  at: string
}

export type ParamStatus = 'ok' | 'near' | 'mismatch' | 'untestable' | 'nodata'

export interface CheckRow {
  round: RoundId
  sent: number
  /** 期望值候选（设备结构内） */
  expected: number[]
  /** 结构里读到的实际值 */
  actual: number | null
  /** 与最接近的候选值之差 */
  diff: number | null
  offset: number | null
}

export interface ParamCheck {
  key: string
  name: string
  group: string
  address: string
  bank: DumpBank | null
  offset: number | null
  status: ParamStatus
  rows: CheckRow[]
  note?: string
  /** 说明对应的结构状态，供界面按语言生成文案 */
  noteState?: number
}

export interface CheckSummary {
  total: number
  ok: number
  near: number
  mismatch: number
  untestable: number
  nodata: number
}

export interface AnalyzeOptions {
  targets: ParamTarget[]
  dumps: Partial<Record<RoundId, RoundDump | null>>
  /** 允许的量化误差（按结构内单位） */
  tolerance: number
}

function roundValue(param: ProfileParam, round: RoundId): number | null {
  if (round === 'min') return param.min
  if (round === 'max') return param.max
  return param.d ?? null
}

function pickActual(
  payload: number[],
  offsets: number[],
  expected: number[]
): { actual: number | null; offset: number | null } {
  let best: { actual: number | null; offset: number | null; score: number } = {
    actual: null,
    offset: null,
    score: Number.POSITIVE_INFINITY
  }
  for (const offset of offsets) {
    const value = readPatchInt16(payload, offset)
    if (value === null) continue
    const score = Math.min(...expected.map((item) => Math.abs(item - value)))
    if (score < best.score) best = { actual: value, offset, score }
    if (score === 0) break
  }
  return { actual: best.actual, offset: best.offset }
}

/** 逐参数比对三轮 dump */
export function analyzeDumps(options: AnalyzeOptions): { checks: ParamCheck[]; summary: CheckSummary } {
  const { targets, dumps, tolerance } = options
  const rounds = (Object.keys(dumps) as RoundId[]).filter((round) => dumps[round])

  const checks: ParamCheck[] = targets.map((target) => {
    const base: ParamCheck = {
      key: target.key,
      name: target.param.n,
      group: target.param.g,
      address: paramAddress(target.param),
      bank: target.bank,
      offset: target.offset,
      status: 'nodata',
      rows: []
    }
    const firstState = rounds.map((round) => dumps[round]?.patchState).find((value) => value !== undefined) ?? 0
    const testable = candidateOffsets(target, firstState).length > 0
    if (!testable) {
      return {
        ...base,
        status: 'untestable',
        note: `${patchStateName(firstState)} 结构里不含该参数区`,
        noteState: firstState
      }
    }
    const rows: CheckRow[] = []
    for (const round of rounds) {
      const dump = dumps[round]
      const value = roundValue(target.param, round)
      if (!dump || value === null) continue
      const offsets = candidateOffsets(target, dump.patchState)
      if (offsets.length === 0) continue
      const expected = expectedCandidates(target.param, value)
      const { actual, offset } = pickActual(dump.payload, offsets, expected)
      const diff =
        actual === null || expected.length === 0
          ? null
          : Math.min(...expected.map((item) => Math.abs(item - actual)))
      rows.push({ round, sent: value, expected, actual, diff, offset })
    }
    if (rows.length === 0) return { ...base, status: 'nodata', rows }
    if (rows.some((row) => row.actual === null)) return { ...base, status: 'nodata', rows }
    const exact = rows.every((row) => row.diff === 0)
    const within = rows.every((row) => (row.diff ?? 0) <= tolerance)
    return { ...base, status: exact ? 'ok' : within ? 'near' : 'mismatch', rows }
  })

  const summary: CheckSummary = {
    total: checks.length,
    ok: 0,
    near: 0,
    mismatch: 0,
    untestable: 0,
    nodata: 0
  }
  for (const check of checks) summary[check.status] += 1
  return { checks, summary }
}

/** 状态说明（中文） */
export function statusLabel(status: ParamStatus): string {
  if (status === 'ok') return '一致'
  if (status === 'near') return '近似'
  if (status === 'mismatch') return '不一致'
  if (status === 'untestable') return '不可测'
  return '无数据'
}
