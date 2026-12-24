import { useCallback, useEffect, useRef, useState } from 'react'
import { DeviceBar } from './components/DeviceBar'
import { AboutDialog } from './components/AboutDialog'
import { DiagCard } from './components/DiagCard'
import { MessageCard } from './components/MessageCard'
import { MonitorCard, defaultMonitorHeight } from './components/Monitor'
import { MpeCard } from './components/MpeCard'
import { NrpnCard } from './components/NrpnCard'
import { PatchLibraryCard } from './components/PatchLibraryCard'
import { Piano } from './components/Piano'
import type { AftertouchMode } from './components/Piano'
import { Presets } from './components/Presets'
import { ProfileCard } from './components/ProfileCard'
import { RawSend } from './components/RawSend'
import { RecorderCard } from './components/RecorderCard'
import { RouterCard } from './components/RouterCard'
import { BenchCard } from './components/BenchCard'
import { NrpnSelfTestCard } from './components/NrpnSelfTestCard'
import { SpaceMonitorCard } from './components/SpaceMonitorCard'
import { SystemProfilesDialog } from './components/SystemProfilesDialog'
import { ThruFxCard } from './components/ThruFxCard'
import { TimedSend } from './components/TimedSend'
import { TransportCard } from './components/TransportCard'
import { WheelCard } from './components/WheelCard'
import { ZonesCard } from './components/ZonesCard'
import { XIcon } from './components/icons'
import { Widget } from './components/Widget'
import { useMidi } from './hooks/useMidi'
import { openTextFile, saveBinaryFile, saveTextFile } from './lib/files'
import { exportLogEntries } from './lib/logExport'
import {
  MAX_ZONE_FADE,
  MSG_META,
  MSG_ORDER,
  PIANO_LOWEST_NOTE,
  ZONE_DEFAULTS,
  applyZones,
  buildMessage,
  buildNrpn,
  clamp,
  createPreset,
  defaultCards,
  isValidPreset,
  mapCcValue,
  normalizeZoneSplits,
  parseBytes,
  routeMessage,
  toHex,
  toHexByte
} from './lib/midi'
import type {
  CardState,
  CcMap,
  IdentityReply,
  LogEntry,
  MessageConfig,
  MsgType,
  NrpnConfig,
  OutputSpace,
  Preset,
  ZoneConfig
} from './lib/midi'
import { MPE_LOWER_MASTER, MpeEngine, normalizeMpeConfig } from './lib/mpe'
import type { MpeConfig } from './lib/mpe'
import { MpeInputTracker, emptyMpeInput } from './lib/mpeInput'
import type { MpeInputSnapshot } from './lib/mpeInput'
import { mapThruMessage, normalizeThruFx } from './lib/thruFx'
import type { ThruFxConfig } from './lib/thruFx'
import { buildMidiFile, bytesToBase64, eventDuration, parseMidiFileInfo } from './lib/smf'
import type { MidiFileInfo, RecordedEvent, RecordedNoteEdit } from './lib/smf'
import { loadJSON, saveJSON, STORAGE_KEYS } from './lib/storage'
import { emitMidiIn } from './lib/midiBus'
import { WIDGET_IDS } from './lib/layoutPresets'
import { isVirtualTarget } from './lib/virtualPorts'

interface PianoSettings {
  velocity: number
  volume: number
  channel: number
  aftertouch: AftertouchMode
  positionVelocity: boolean
}

interface Toast {
  id: number
  text: string
}

type MonitorDir = 'in' | 'out'

/** 录制编辑的可撤销快照（事件深拷贝 + 导入信息 + 循环区间） */
interface RecordSnapshot {
  events: RecordedEvent[]
  importMeta: { name: string; info: MidiFileInfo } | null
  loopStart: number
  loopEnd: number
  loopEnabled: boolean
}

/** 卷帘剪贴板里的单个音符（相对时间 + 原始事件字节） */
interface NoteClipItem {
  onBytes: number[]
  offBytes: number[]
  onTime: number
  offTime: number
}

/** 撤销栈上限 */
const HISTORY_LIMIT = 50

const MAX_LOG = 1000
const MAX_SPACE_LOG = 200
const MAX_SPACES = 8
/** 录制卡片中展示的最近消息条数 */
const RECORD_PREVIEW_LIMIT = 300

/** 录制事件按时间插入，循环叠加录制时也不会打乱顺序 */
function insertRecorded(list: RecordedEvent[], event: RecordedEvent): void {
  const last = list[list.length - 1]
  if (!last || event.time >= last.time) {
    list.push(event)
    return
  }
  let index = list.length - 1
  while (index >= 0 && (list[index]?.time ?? 0) > event.time) index -= 1
  list.splice(index + 1, 0, event)
}

/** 把按时间排序的事件里的 Note On / Note Off 配对（同通道同音高） */
function pairRecordedNotes(sorted: RecordedEvent[]): Array<[RecordedEvent, RecordedEvent]> {
  const open = new Map<string, RecordedEvent>()
  const pairs: Array<[RecordedEvent, RecordedEvent]> = []
  for (const event of sorted) {
    const status = event.bytes[0] ?? 0
    const kind = status & 0xf0
    if (kind !== 0x80 && kind !== 0x90) continue
    const key = `${status & 0x0f}:${event.bytes[1] ?? 0}`
    if (kind === 0x90 && (event.bytes[2] ?? 0) > 0) {
      const previous = open.get(key)
      if (previous) pairs.push([previous, event])
      open.set(key, event)
    } else {
      const previous = open.get(key)
      if (previous) {
        pairs.push([previous, event])
        open.delete(key)
      }
    }
  }
  return pairs
}

const WIDGET_ID_SET = new Set(WIDGET_IDS)

/** 输出控件的独立输出窗口使用 space:<spaceId> 作为动态模块 id */
const SPACE_WIDGET_PREFIX = 'space:'
const SPACE_WIDGET_PATTERN = /^space:[a-z0-9-]+$/
const isValidWidgetId = (id: string): boolean =>
  WIDGET_ID_SET.has(id) || SPACE_WIDGET_PATTERN.test(id)

/** 首次启动默认只显示：输入监视器、输出监视器、演奏面板（WHEEL 默认隐藏，可从 VIEW 菜单打开） */
const DEFAULT_HIDDEN_WIDGETS = WIDGET_IDS.filter(
  (id) =>
    id !== 'monitor:in' && id !== 'monitor:out' && id !== 'instrument' && id !== 'diag'
)

function loadCards(): CardState {
  const stored = loadJSON<Partial<CardState>>(STORAGE_KEYS.cards, {})
  const cards = defaultCards()
  for (const type of MSG_ORDER) {
    const value = stored[type]
    if (!value || typeof value !== 'object') continue
    cards[type] = {
      channel: clamp(value.channel, 1, 16),
      v1: clamp(Number.isFinite(value.v1) ? value.v1 : cards[type].v1),
      v2: clamp(Number.isFinite(value.v2) ? value.v2 : cards[type].v2)
    }
    if (type === 'pc') {
      cards[type].bankEnabled = value.bankEnabled === true
      cards[type].bankMsb = clamp(Number.isFinite(value.bankMsb) ? (value.bankMsb as number) : 0)
      cards[type].bankLsb = clamp(Number.isFinite(value.bankLsb) ? (value.bankLsb as number) : 0)
    }
  }
  return cards
}

function loadPresets(): Preset[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.presets, [])
  return Array.isArray(stored) ? stored.filter(isValidPreset) : []
}

function loadPiano(): PianoSettings {
  const stored = loadJSON<Partial<PianoSettings>>(STORAGE_KEYS.piano, {})
  const mode = stored.aftertouch
  return {
    velocity: clamp(Number.isFinite(stored.velocity) ? (stored.velocity as number) : 100, 1, 127),
    volume: clamp(Number.isFinite(stored.volume) ? (stored.volume as number) : 100, 0, 127),
    channel: clamp(Number.isFinite(stored.channel) ? (stored.channel as number) : 1, 1, 16),
    aftertouch:
      mode === 'poly' || mode === 'channel' || mode === 'mpe' ? mode : 'off',
    positionVelocity: stored.positionVelocity === true
  }
}

function loadMpe(): MpeConfig {
  return normalizeMpeConfig(loadJSON<unknown>(STORAGE_KEYS.mpe, null))
}

function loadNrpn(): NrpnConfig {
  const stored = loadJSON<Partial<NrpnConfig>>(STORAGE_KEYS.nrpn, {})
  return {
    channel: clamp(Number.isFinite(stored.channel) ? (stored.channel as number) : 1, 1, 16),
    param: clamp(Number.isFinite(stored.param) ? (stored.param as number) : 0, 0, 16383),
    value: clamp(Number.isFinite(stored.value) ? (stored.value as number) : 0, 0, 16383)
  }
}

function loadTransportBpm(): number {
  const stored = loadJSON<{ bpm?: unknown }>(STORAGE_KEYS.transport, {})
  return clamp(Number.isFinite(stored.bpm) ? (stored.bpm as number) : 120, 20, 300)
}

function loadTransportFlags(): { metronome: boolean; countIn: boolean } {
  const stored = loadJSON<{ metronome?: unknown; countIn?: unknown }>(
    STORAGE_KEYS.transport,
    {}
  )
  return { metronome: stored.metronome === true, countIn: stored.countIn === true }
}

function loadZones(): ZoneConfig {
  const stored = loadJSON<Record<string, unknown>>(STORAGE_KEYS.zones, {})
  const legacySplit =
    typeof stored.splitNote === 'number' && Number.isFinite(stored.splitNote)
      ? clamp(stored.splitNote)
      : null
  const rawSplits = Array.isArray(stored.splits) ? stored.splits : null
  const splits =
    rawSplits && rawSplits.filter((value) => typeof value === 'number').length >= 3
      ? normalizeZoneSplits(rawSplits)
      : legacySplit !== null
        ? normalizeZoneSplits([legacySplit, legacySplit + 12, legacySplit + 24])
        : normalizeZoneSplits(null)
  const pickChannel = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, 1, 16) : fallback
  const rawChannels = Array.isArray(stored.channels) ? stored.channels : []
  // 只有旧版两层配置存在时才沿用高低区通道，否则使用四层默认通道
  const legacy =
    typeof stored.splitNote === 'number' ||
    typeof stored.lowerChannel === 'number' ||
    typeof stored.upperChannel === 'number'
  const legacyLower = pickChannel(stored.lowerChannel, ZONE_DEFAULTS.channels[0])
  const legacyUpper = pickChannel(stored.upperChannel, ZONE_DEFAULTS.channels[1])
  const fallbackChannels = legacy
    ? [legacyLower, legacyUpper, legacyUpper, legacyUpper]
    : ZONE_DEFAULTS.channels
  const channels: [number, number, number, number] = [
    pickChannel(rawChannels[0], fallbackChannels[0]),
    pickChannel(rawChannels[1], fallbackChannels[1]),
    pickChannel(rawChannels[2], fallbackChannels[2]),
    pickChannel(rawChannels[3], fallbackChannels[3])
  ]
  return {
    enabled: stored.enabled === true,
    splits,
    channels,
    fade:
      typeof stored.fade === 'number' && Number.isFinite(stored.fade)
        ? clamp(stored.fade, 0, MAX_ZONE_FADE)
        : ZONE_DEFAULTS.fade
  }
}

function loadCcMap(): CcMap {
  const stored = loadJSON<Partial<CcMap>>(STORAGE_KEYS.ccMap, {})
  const curve = stored.curve === 'log' || stored.curve === 'exp' ? stored.curve : 'linear'
  return {
    enabled: stored.enabled === true,
    curve,
    min: clamp(Number.isFinite(stored.min) ? (stored.min as number) : 0, 0, 127),
    max: clamp(Number.isFinite(stored.max) ? (stored.max as number) : 127, 0, 127)
  }
}

function loadHiddenWidgets(): string[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.hiddenWidgets, null)
  if (!Array.isArray(stored)) return [...DEFAULT_HIDDEN_WIDGETS]
  return stored.filter((id): id is string => typeof id === 'string' && isValidWidgetId(id))
}

function loadLayout(): string[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.layout, null)
  const layout: string[] = []
  if (Array.isArray(stored)) {
    for (const id of stored) {
      if (typeof id === 'string' && isValidWidgetId(id) && !layout.includes(id)) {
        layout.push(id)
      }
    }
  }
  for (const id of WIDGET_IDS) {
    if (!layout.includes(id)) layout.push(id)
  }
  return layout
}

function loadCollapsed(): Record<string, boolean> {
  const stored = loadJSON<Record<string, unknown>>(STORAGE_KEYS.collapsed, {})
  const collapsed: Record<string, boolean> = {}
  for (const id of Object.keys(stored)) {
    if (isValidWidgetId(id) && stored[id] === true) collapsed[id] = true
  }
  return collapsed
}

function loadLocked(): Record<string, boolean> {
  const stored = loadJSON<Record<string, unknown>>(STORAGE_KEYS.lockedWidgets, {})
  const locked: Record<string, boolean> = {}
  for (const id of Object.keys(stored)) {
    if (isValidWidgetId(id) && stored[id] === true) locked[id] = true
  }
  return locked
}

function loadMonitorHeights(): Record<MonitorDir, number> {
  const fallback = defaultMonitorHeight()
  const stored = loadJSON<Partial<Record<MonitorDir, number>>>(
    STORAGE_KEYS.monitorHeights,
    {}
  )
  const pick = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value)
      ? clamp(value, 120, Math.round(window.innerHeight * 0.65))
      : fallback
  return { in: pick(stored.in), out: pick(stored.out) }
}

interface WidgetSize {
  span?: number
  height?: number
}

function loadWidgetSizes(): Record<string, WidgetSize> {
  const stored = loadJSON<Record<string, unknown>>(STORAGE_KEYS.widgetSizes, {})
  const sizes: Record<string, WidgetSize> = {}
  for (const id of Object.keys(stored)) {
    if (!isValidWidgetId(id)) continue
    const value = stored[id]
    if (!value || typeof value !== 'object') continue
    const raw = value as { span?: unknown; height?: unknown }
    const span =
      typeof raw.span === 'number' && Number.isFinite(raw.span)
        ? clamp(Math.round(raw.span), 1, 12)
        : undefined
    const height =
      typeof raw.height === 'number' && Number.isFinite(raw.height)
        ? clamp(Math.round(raw.height), 120, 2000)
        : undefined
    if (span === undefined && height === undefined) continue
    sizes[id] = { span, height }
  }
  return sizes
}

function normalizeSpaces(stored: unknown): OutputSpace[] {
  if (!Array.isArray(stored)) return []
  const spaces: OutputSpace[] = []
  for (const value of stored) {
    if (!value || typeof value !== 'object') continue
    const item = value as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.slice(0, 40) : ''
    if (!id) continue
    const channels = Array.isArray(item.channels)
      ? Array.from(
          new Set(
            item.channels.filter(
              (channel): channel is number =>
                Number.isInteger(channel) && (channel as number) >= 1 && (channel as number) <= 16
            )
          )
        ).sort((a, b) => a - b)
      : []
    const targets = Array.isArray(item.targets)
      ? Array.from(
          new Set(
            item.targets.filter(
              (target): target is string => typeof target === 'string' && target.length > 0
            )
          )
        )
      : typeof item.target === 'string' && item.target !== 'none'
        ? [item.target]
        : []
    const remap =
      Number.isInteger(item.remap) && (item.remap as number) >= 1 && (item.remap as number) <= 16
        ? (item.remap as number)
        : null
    spaces.push({
      id,
      name: typeof item.name === 'string' ? item.name.slice(0, 24) : '输出控件',
      targets,
      enabled: item.enabled !== false,
      channels,
      remap
    })
    if (spaces.length >= MAX_SPACES) break
  }
  return spaces
}

function loadSpaces(): OutputSpace[] {
  return normalizeSpaces(loadJSON<unknown>(STORAGE_KEYS.spaces, null))
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
}

export default function App() {
  const [cards, setCards] = useState<CardState>(loadCards)
  const [presets, setPresets] = useState<Preset[]>(loadPresets)
  const [piano, setPiano] = useState<PianoSettings>(loadPiano)
  const [nrpn, setNrpn] = useState<NrpnConfig>(loadNrpn)
  const [hiddenWidgets, setHiddenWidgets] = useState<string[]>(loadHiddenWidgets)
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [paused, setPaused] = useState(false)
  const [layout, setLayout] = useState<string[]>(loadLayout)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed)
  const [locked, setLocked] = useState<Record<string, boolean>>(loadLocked)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [focusMode, setFocusMode] = useState(
    () => loadJSON<boolean>(STORAGE_KEYS.layoutFocus, false) === true
  )
  const [layoutPreset, setLayoutPreset] = useState(() =>
    loadJSON<string>(STORAGE_KEYS.layoutPreset, '')
  )
  const [monitorHeights, setMonitorHeights] = useState<Record<MonitorDir, number>>(loadMonitorHeights)
  const [widgetSizes, setWidgetSizes] = useState<Record<string, WidgetSize>>(loadWidgetSizes)
  const [spaces, setSpaces] = useState<OutputSpace[]>(loadSpaces)
  const [spaceEntries, setSpaceEntries] = useState<Record<string, LogEntry[]>>({})
  const [detached, setDetached] = useState<Record<MonitorDir, boolean>>({ in: false, out: false })
  const [detachedWidgets, setDetachedWidgets] = useState<Record<string, boolean>>({})
  const [toast, setToast] = useState<Toast | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [profilesOpen, setProfilesOpen] = useState(false)
  const [thru, setThru] = useState(() => loadJSON<boolean>(STORAGE_KEYS.routeThru, true) === true)
  const [learningCC, setLearningCC] = useState(false)
  const [transportBpm, setTransportBpm] = useState(loadTransportBpm)
  const [clockSending, setClockSending] = useState(false)
  /** 节拍器：发送时钟 / 录制 / 回放时按拍播放 click */
  const [metronomeEnabled, setMetronomeEnabled] = useState(
    () => loadTransportFlags().metronome
  )
  /** 预备拍：开始录制或回放前先打 1 小节 */
  const [countInEnabled, setCountInEnabled] = useState(() => loadTransportFlags().countIn)
  /** 预备拍剩余拍数（未进行时为 null） */
  const [countIn, setCountIn] = useState<number | null>(null)
  /** 节拍器当前拍位 0-3（未运行为 -1） */
  const [metroBeat, setMetroBeat] = useState(-1)
  const [externalBpm, setExternalBpm] = useState<number | null>(null)
  const [externalRunning, setExternalRunning] = useState(false)
  /** 外部时钟平均间隔与抖动（标准差，毫秒） */
  const [clockInterval, setClockInterval] = useState<number | null>(null)
  const [clockJitter, setClockJitter] = useState<number | null>(null)
  /** 最近一次 SysEx Identity Reply */
  const [identity, setIdentity] = useState<IdentityReply | null>(null)
  const [zones, setZones] = useState<ZoneConfig>(loadZones)
  const [mpe, setMpe] = useState<MpeConfig>(loadMpe)
  const [, setMpeVersion] = useState(0)
  const [panicNonce, setPanicNonce] = useState(0)
  const mpeEngineRef = useRef<MpeEngine | null>(null)
  if (!mpeEngineRef.current) mpeEngineRef.current = new MpeEngine(mpe)
  const mpeInputRef = useRef<MpeInputTracker | null>(null)
  if (!mpeInputRef.current) mpeInputRef.current = new MpeInputTracker()
  const [mpeInput, setMpeInput] = useState<MpeInputSnapshot>(emptyMpeInput)
  const [mpeInputOn, setMpeInputOn] = useState(
    () => loadJSON<boolean>(STORAGE_KEYS.mpeInput, true) !== false
  )
  const mpeInputOnRef = useRef(mpeInputOn)
  mpeInputOnRef.current = mpeInputOn
  const [ccMap, setCcMap] = useState<CcMap>(loadCcMap)
  const [thruFx, setThruFx] = useState<ThruFxConfig>(() =>
    normalizeThruFx(loadJSON<Partial<ThruFxConfig>>(STORAGE_KEYS.thruFx, {}))
  )
  const [recording, setRecording] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [recordCount, setRecordCount] = useState(0)
  const [recordDuration, setRecordDuration] = useState(0)
  const [recordPreview, setRecordPreview] = useState<RecordedEvent[]>([])
  const [recordStart, setRecordStart] = useState<number | null>(null)
  /** 最近导入的 .mid 文件信息（文件名 + 轨道 / 速度映射） */
  const [importMeta, setImportMeta] = useState<{ name: string; info: MidiFileInfo } | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [playhead, setPlayhead] = useState(0)
  const [loopEnabled, setLoopEnabled] = useState(false)
  const [loopStart, setLoopStart] = useState(0)
  const [loopEnd, setLoopEnd] = useState(0)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)

  const entryId = useRef(1)
  const spaceEntryId = useRef(1)
  const recordEventId = useRef(1)
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const learningCCRef = useRef(learningCC)
  learningCCRef.current = learningCC
  const cardsRef = useRef(cards)
  cardsRef.current = cards
  const zonesRef = useRef(zones)
  zonesRef.current = zones
  const ccMapRef = useRef(ccMap)
  ccMapRef.current = ccMap
  const transportBpmRef = useRef(transportBpm)
  transportBpmRef.current = transportBpm
  const countInEnabledRef = useRef(countInEnabled)
  countInEnabledRef.current = countInEnabled
  /** 预备拍倒计时 interval */
  const countInTimerRef = useRef<number | null>(null)
  /** 节拍器 Web Audio 上下文（首次点击时创建） */
  const audioCtxRef = useRef<AudioContext | null>(null)
  const recordingRef = useRef(false)
  const recordedRef = useRef<RecordedEvent[]>([])
  const importMetaRef = useRef(importMeta)
  importMetaRef.current = importMeta
  const undoStackRef = useRef<RecordSnapshot[]>([])
  const redoStackRef = useRef<RecordSnapshot[]>([])
  const noteClipRef = useRef<NoteClipItem[]>([])
  const playingRef = useRef(false)
  const playIndexRef = useRef(0)
  const playFromRef = useRef(0)
  const playStartedAtRef = useRef(0)
  const playTimerRef = useRef<number | null>(null)
  const playheadTimerRef = useRef<number | null>(null)
  const playheadRef = useRef(0)
  const loopRef = useRef({ enabled: false, start: 0, end: 0 })
  const recordLoopRef = useRef<{
    base: number
    start: number
    end: number
    length: number
    wall: number
  } | null>(null)
  const overdubTimerRef = useRef<number | null>(null)
  loopRef.current = { enabled: loopEnabled, start: loopStart, end: loopEnd }
  const clockRef = useRef({ lastTick: 0, intervals: [] as number[], ticks: 0 })
  const toastTimer = useRef<number | null>(null)
  const thruRef = useRef(thru)
  thruRef.current = thru
  const thruFxRef = useRef(thruFx)
  thruFxRef.current = thruFx
  /** Hold 保持中的音符，key = `${channel}:${note}` */
  const holdNotesRef = useRef(new Map<string, { channel: number; note: number }>())
  const spacesRef = useRef(spaces)
  spacesRef.current = spaces
  const spaceEntriesRef = useRef(spaceEntries)
  spaceEntriesRef.current = spaceEntries
  const routerRef = useRef<((bytes: number[], options?: { fromVirtual?: boolean }) => boolean) | null>(
    null
  )
  const targetRef = useRef<string[]>([])
  const routeSendRef = useRef<
    | ((
        bytes: number[],
        options?: { silent?: boolean; route?: boolean; skipVirtual?: boolean }
      ) => boolean)
    | null
  >(
    null
  )
  const publishRef = useRef({
    snapshot: false,
    lastId: 0,
    paused: false,
    monitoring: false
  })

  const notify = useCallback((text: string) => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    setToast({ id: Date.now(), text })
    toastTimer.current = window.setTimeout(() => setToast(null), 2600)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current)
    }
  }, [])

  const appendEntry = useCallback((dir: 'in' | 'out', bytes: number[], device?: string) => {
    if (pausedRef.current) return
    const entry: LogEntry = {
      id: entryId.current++,
      time: Date.now(),
      dir,
      bytes,
      parsed: parseBytes(bytes),
      device
    }
    setEntries((prev) => {
      const next = [...prev, entry]
      return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next
    })
  }, [])

  const appendSpaceEntry = useCallback((spaceId: string, bytes: number[]) => {
    if (pausedRef.current) return
    const entry: LogEntry = {
      id: spaceEntryId.current++,
      time: Date.now(),
      dir: 'out',
      bytes,
      parsed: parseBytes(bytes)
    }
    setSpaceEntries((prev) => {
      const list = prev[spaceId] ?? []
      const next = [...list, entry]
      return {
        ...prev,
        [spaceId]: next.length > MAX_SPACE_LOG ? next.slice(next.length - MAX_SPACE_LOG) : next
      }
    })
  }, [])

  /** 释放 Hold 保持中的所有音符 */
  const releaseHeldNotes = useCallback(() => {
    const held = holdNotesRef.current
    if (held.size === 0) return
    for (const { channel, note } of held.values()) {
      routeSendRef.current?.([0x80 | (channel - 1), note, 0], { silent: true, route: false })
    }
    held.clear()
  }, [])

  /** 直通 FX：移调 / 力度曲线 / 通道重映射 / 音域过滤 / Hold */
  const processThru = useCallback((bytes: number[]): number[] | null => {
    const config = thruFxRef.current
    if (!config.enabled) return bytes
    const mapped = mapThruMessage(bytes, config)
    if (!mapped || !config.hold) return mapped
    const type = mapped[0] & 0xf0
    const channel = (mapped[0] & 0x0f) + 1
    const note = mapped[1]
    const velocity = mapped[2] ?? 0
    if (type === 0x90 && velocity > 0) {
      const key = `${channel}:${note}`
      // 重复按下已保持的音符：先补发 Note Off 以便重新触发
      if (holdNotesRef.current.has(key)) {
        routeSendRef.current?.([0x80 | (channel - 1), note, 0], { silent: true, route: false })
      }
      holdNotesRef.current.set(key, { channel, note })
      return mapped
    }
    // Hold 期间忽略 Note Off（以及力度为 0 的 Note On）
    if (type === 0x80 || type === 0x90) return null
    return mapped
  }, [])

  // 关闭 Hold 或停用直通处理时，统一释放保持的音符
  useEffect(() => {
    if (!thruFx.enabled || !thruFx.hold) releaseHeldNotes()
  }, [thruFx.enabled, thruFx.hold, releaseHeldNotes])

  const handleInbound = useCallback(
    (bytes: number[], device?: string) => {
      // 广播给参数表、基准、补丁捕获与测试序列等模块
      emitMidiIn(bytes, device)

      // 被动识别设备发来的 MPE：还原成员通道上的声部（只监听，不转发）
      if (!pausedRef.current && mpeInputOnRef.current) {
        const tracker = mpeInputRef.current
        if (tracker && tracker.feed(bytes, Date.now())) setMpeInput(tracker.snapshot())
      }

      // MIDI Learn：捕获第一个 CC，把通道与控制器号写入 CC 卡片
      if (learningCCRef.current && bytes.length >= 3 && (bytes[0] & 0xf0) === 0xb0) {
        setCards((prev) => ({
          ...prev,
          cc: { ...prev.cc, channel: (bytes[0] & 0x0f) + 1, v1: bytes[1] }
        }))
        setLearningCC(false)
      }

      // 外部时钟测量 / 传输状态
      const status = bytes[0] ?? 0
      if (bytes.length === 1 && status === 0xf8) {
        const clock = clockRef.current
        const now = performance.now()
        if (clock.lastTick > 0 && now - clock.lastTick < 500) {
          clock.intervals.push(now - clock.lastTick)
          if (clock.intervals.length > 24) clock.intervals.shift()
          clock.ticks += 1
          if (clock.ticks >= 24 && clock.intervals.length > 0) {
            const average = clock.intervals.reduce((sum, value) => sum + value, 0) / clock.intervals.length
            const variance =
              clock.intervals.reduce((sum, value) => sum + (value - average) ** 2, 0) /
              clock.intervals.length
            clock.ticks = 0
            setExternalBpm(Math.round((60000 / (average * 24)) * 10) / 10)
            setClockInterval(Math.round(average * 100) / 100)
            setClockJitter(Math.round(Math.sqrt(variance) * 100) / 100)
          }
        } else {
          clock.intervals = []
          clock.ticks = 0
        }
        clock.lastTick = now
      } else if (bytes.length === 1 && (status === 0xfa || status === 0xfb)) {
        setExternalRunning(true)
      } else if (bytes.length === 1 && status === 0xfc) {
        setExternalRunning(false)
      }

      // SysEx Identity Reply：解析制造商 / 家族 / 型号 / 固件版本
      if (
        bytes.length >= 6 &&
        status === 0xf0 &&
        bytes[1] === 0x7e &&
        bytes[3] === 0x06 &&
        bytes[4] === 0x02
      ) {
        let index = 5
        let manufacturer = ''
        if (bytes[index] === 0x00 && bytes.length >= index + 3) {
          manufacturer = `00 ${toHexByte(bytes[index + 1] ?? 0)} ${toHexByte(bytes[index + 2] ?? 0)}`
          index += 3
        } else {
          manufacturer = toHexByte(bytes[index] ?? 0)
          index += 1
        }
        const at = (offset: number): number => bytes[offset] ?? 0
        const word = (offset: number): string =>
          `0x${(((at(offset + 1) << 8) | at(offset)) & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`
        const version = [0, 1, 2, 3].map((offset) => toHexByte(at(index + 4 + offset))).join(' ')
        setIdentity({
          at: Date.now(),
          device: bytes[2] ?? 0x7f,
          manufacturer,
          family: word(index),
          model: word(index + 2),
          version,
          raw: toHex(bytes)
        })
        notify(`收到设备身份：制造商 ${manufacturer} · 型号 ${word(index + 2)}`)
      }

      appendEntry('in', bytes, device)

      // CC 输入曲线：匹配 CC 卡片的通道与控制器号时，重塑数值后再转发
      let outbound = bytes
      const map = ccMapRef.current
      if (
        map.enabled &&
        bytes.length >= 3 &&
        (status & 0xf0) === 0xb0 &&
        (status & 0x0f) + 1 === cardsRef.current.cc.channel &&
        bytes[1] === cardsRef.current.cc.v1
      ) {
        outbound = [bytes[0], bytes[1], mapCcValue(bytes[2], map)]
      }

      // 录制（跳过实时时钟与传输消息）
      if (recordingRef.current && !(bytes.length === 1 && status >= 0xf8)) {
        const win = recordLoopRef.current
        let time = Date.now()
        if (win) {
          // 循环录制：把墙钟时间折回 A/B 区间
          time = win.base + win.start + ((Date.now() - win.wall) % win.length)
        }
        insertRecorded(recordedRef.current, {
          time,
          bytes: [...bytes],
          id: recordEventId.current++
        })
      }

      // 单通道输入 → MPE：开启转换后把源通道消息重新编码到成员通道
      const mpeEngine = mpeEngineRef.current
      if (mpeEngine) {
        const converted = mpeEngine.convert(bytes)
        if (converted) {
          for (const message of converted) {
            routeSendRef.current?.(message, { silent: true, route: false })
          }
          return
        }
      }

      // 输出控件路由（按控件自己的通道筛选与改道规则）
      routerRef.current?.(bytes)
      // 双向直通：选中的输入转发到当前输出（应用直通 FX、分区/分层与 CC 曲线）
      if (thruRef.current && targetRef.current.length > 0) {
        const processed = processThru(outbound)
        if (processed) {
          const messages = zonesRef.current.enabled
            ? applyZones(processed, zonesRef.current)
            : [processed]
          for (const message of messages) {
            routeSendRef.current?.(message, { silent: true, route: false })
          }
        }
      }
    },
    [appendEntry, processThru]
  )

  const midi = useMidi(handleInbound)
  targetRef.current = midi.outputTargets

  // MIDI Learn 等待超时后自动取消，避免一直占用输入
  useEffect(() => {
    if (!learningCC) return
    const timer = window.setTimeout(() => setLearningCC(false), 15000)
    return () => window.clearTimeout(timer)
  }, [learningCC])

  const routeToSpaces = useCallback(
    (bytes: number[], options?: { fromVirtual?: boolean }): boolean => {
      const list = spacesRef.current
      if (list.length === 0) return false
      let delivered = false
      for (const space of list) {
        if (!space.enabled || space.targets.length === 0) continue
        // 来自虚拟端口时不再回送任何虚拟端口，避免自环
        const targets = options?.fromVirtual
          ? space.targets.filter((target) => !isVirtualTarget(target))
          : space.targets
        if (targets.length === 0) continue
        const routed = routeMessage(bytes, space.channels, space.remap)
        if (!routed) continue
        const sent = midi.sendToMany(targets, routed)
        if (sent > 0) {
          appendSpaceEntry(space.id, routed)
          delivered = true
        }
      }
      return delivered
    },
    [midi.sendToMany, appendSpaceEntry]
  )

  routerRef.current = routeToSpaces

  const sendBytes = useCallback(
    (
      bytes: number[],
      options?: { silent?: boolean; route?: boolean; skipVirtual?: boolean; log?: boolean }
    ): boolean => {
      const targets = options?.skipVirtual
        ? targetRef.current.filter((target) => !isVirtualTarget(target))
        : targetRef.current
      const sent = midi.sendToMany(targets, bytes)
      const routed = options?.route === false ? false : routeToSpaces(bytes)
      if (sent === 0 && !routed) {
        if (!options?.silent) {
          notify('未选择输出设备，请在顶部 OUT 中选择目标，或在输出控件里配置输出设备')
        }
        return false
      }
      if (sent > 0 && options?.log !== false) appendEntry('out', bytes)
      return true
    },
    [midi.sendToMany, routeToSpaces, appendEntry, notify]
  )

  routeSendRef.current = sendBytes

  /** 通用 SysEx Identity Request（广播），兼容设备会回 Identity Reply */
  const requestIdentity = useCallback(() => {
    sendBytes([0xf0, 0x7e, 0x7f, 0x06, 0x01, 0xf7])
  }, [sendBytes])

  /** 用 Web Audio 合成短促 click：重音在每小节第一拍 */
  const playMetroClick = useCallback((accent: boolean) => {
    try {
      const Ctor = window.AudioContext
      if (!Ctor) return
      let ctx = audioCtxRef.current
      if (!ctx) {
        ctx = new Ctor()
        audioCtxRef.current = ctx
      }
      if (ctx.state === 'suspended') void ctx.resume()
      const now = ctx.currentTime
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'square'
      osc.frequency.value = accent ? 1760 : 1180
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(accent ? 0.3 : 0.16, now + 0.004)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now)
      osc.stop(now + 0.09)
    } catch {
      // 音频设备不可用时静默忽略
    }
  }, [])

  const cancelCountIn = useCallback(() => {
    if (countInTimerRef.current !== null) {
      window.clearInterval(countInTimerRef.current)
      countInTimerRef.current = null
    }
    setCountIn(null)
  }, [])

  /** 预备拍：先打 1 小节（4 拍），最后一拍落点才真正开始 */
  const runCountIn = useCallback(
    (onDone: () => void) => {
      cancelCountIn()
      const interval = 60000 / clamp(transportBpmRef.current, 20, 300)
      let remaining = 3
      setCountIn(4)
      playMetroClick(true)
      countInTimerRef.current = window.setInterval(() => {
        if (remaining > 0) {
          playMetroClick(false)
          setCountIn(remaining)
          remaining -= 1
          return
        }
        if (countInTimerRef.current !== null) {
          window.clearInterval(countInTimerRef.current)
          countInTimerRef.current = null
        }
        setCountIn(null)
        onDone()
      }, interval)
    },
    [cancelCountIn, playMetroClick]
  )

  // 节拍器：时钟发送 / 录制 / 回放时随 BPM 打拍（预备拍进行中不重复发声）
  const metronomeActive =
    metronomeEnabled && countIn === null && (clockSending || recording || playing)

  useEffect(() => {
    if (!metronomeActive) return
    let beat = 0
    const tick = (): void => {
      playMetroClick(beat % 4 === 0)
      setMetroBeat(beat % 4)
      beat += 1
    }
    tick()
    const timer = window.setInterval(tick, Math.max(60, 60000 / clamp(transportBpm, 20, 300)))
    return () => window.clearInterval(timer)
  }, [metronomeActive, transportBpm, playMetroClick])

  useEffect(() => {
    if (!metronomeActive) setMetroBeat(-1)
  }, [metronomeActive])

  // 组件卸载时清理预备拍与音频上下文
  useEffect(
    () => () => {
      if (countInTimerRef.current !== null) window.clearInterval(countInTimerRef.current)
      if (audioCtxRef.current) void audioCtxRef.current.close()
    },
    []
  )

  // 发送 MIDI 时钟：按 BPM 以 24 PPQN 向当前输出静默发送 F8
  useEffect(() => {
    if (!clockSending) return
    const interval = Math.max(4, 60000 / (transportBpm * 24))
    const timer = window.setInterval(() => {
      midi.sendToMany(targetRef.current, [0xf8])
    }, interval)
    return () => window.clearInterval(timer)
  }, [clockSending, transportBpm, midi.sendToMany])

  const toggleClockSending = useCallback(() => {
    setClockSending((value) => {
      if (!value) notify(`开始发送 MIDI 时钟 · ${transportBpmRef.current} BPM`)
      return !value
    })
  }, [notify])

  const stopPlayback = useCallback(() => {
    if (playingRef.current) {
      const total = eventDuration(recordedRef.current)
      const loop = loopRef.current
      const limit = loop.enabled && loop.end > loop.start ? Math.min(total, loop.end) : total
      const position = Math.min(
        limit,
        playFromRef.current + (Date.now() - playStartedAtRef.current)
      )
      playFromRef.current = position
      playheadRef.current = position
      setPlayhead(position)
    }
    if (playTimerRef.current !== null) {
      window.clearTimeout(playTimerRef.current)
      playTimerRef.current = null
    }
    if (playheadTimerRef.current !== null) {
      window.clearInterval(playheadTimerRef.current)
      playheadTimerRef.current = null
    }
    playingRef.current = false
    setPlaying(false)
  }, [])

  const stopOverdub = useCallback(() => {
    if (overdubTimerRef.current !== null) {
      window.clearInterval(overdubTimerRef.current)
      overdubTimerRef.current = null
    }
  }, [])

  const captureRecordSnapshot = useCallback(
    (): RecordSnapshot => ({
      events: recordedRef.current.map((event) => ({ ...event, bytes: [...event.bytes] })),
      importMeta: importMetaRef.current,
      loopStart: loopRef.current.start,
      loopEnd: loopRef.current.end,
      loopEnabled: loopRef.current.enabled
    }),
    []
  )

  /** 在修改录制内容前压入撤销栈，并清空重做栈 */
  const pushRecordHistory = useCallback(() => {
    undoStackRef.current.push(captureRecordSnapshot())
    if (undoStackRef.current.length > HISTORY_LIMIT) undoStackRef.current.shift()
    redoStackRef.current = []
    setUndoCount(undoStackRef.current.length)
    setRedoCount(0)
  }, [captureRecordSnapshot])

  const applyRecordSnapshot = useCallback(
    (snapshot: RecordSnapshot) => {
      stopPlayback()
      stopOverdub()
      recordedRef.current = snapshot.events.map((event) => ({
        ...event,
        bytes: [...event.bytes]
      }))
      const events = recordedRef.current
      const duration = eventDuration(events)
      setRecordCount(events.length)
      setRecordDuration(duration)
      setRecordStart(events.length > 0 ? 0 : null)
      setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
      setImportMeta(snapshot.importMeta)
      setLoopEnabled(snapshot.loopEnabled)
      setLoopStart(Math.min(snapshot.loopStart, duration))
      setLoopEnd(Math.min(snapshot.loopEnd, duration))
      playheadRef.current = 0
      playFromRef.current = 0
      setPlayhead(0)
    },
    [stopOverdub, stopPlayback]
  )

  const undoRecording = useCallback(() => {
    const previous = undoStackRef.current.pop()
    if (!previous) {
      notify('没有可撤销的操作')
      return
    }
    redoStackRef.current.push(captureRecordSnapshot())
    applyRecordSnapshot(previous)
    setUndoCount(undoStackRef.current.length)
    setRedoCount(redoStackRef.current.length)
    notify(`已撤销（剩余 ${undoStackRef.current.length} 步）`)
  }, [applyRecordSnapshot, captureRecordSnapshot, notify])

  const redoRecording = useCallback(() => {
    const next = redoStackRef.current.pop()
    if (!next) {
      notify('没有可重做的操作')
      return
    }
    undoStackRef.current.push(captureRecordSnapshot())
    applyRecordSnapshot(next)
    setUndoCount(undoStackRef.current.length)
    setRedoCount(redoStackRef.current.length)
    notify(`已重做（剩余 ${redoStackRef.current.length} 步）`)
  }, [applyRecordSnapshot, captureRecordSnapshot, notify])

  /** 结束录制：把墙钟时间换算成相对录制起点的 0 基准并刷新统计 */
  const stopRecording = useCallback(() => {
    recordingRef.current = false
    setRecording(false)
    stopOverdub()
    const win = recordLoopRef.current
    recordLoopRef.current = null
    const events = recordedRef.current
    const origin = win ? win.base : (events[0]?.time ?? 0)
    if (origin !== 0) {
      for (const event of events) event.time = Math.max(0, event.time - origin)
    }
    const duration = win ? Math.max(eventDuration(events), win.end) : eventDuration(events)
    setRecordCount(events.length)
    setRecordDuration(duration)
    setRecordStart(events.length > 0 ? 0 : null)
    setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
    if (!win && duration > 0) {
      setLoopStart(0)
      setLoopEnd(duration)
    }
    notify(`录制完成：${events.length} 条消息`)
  }, [notify, stopOverdub])

  /** 真正开始录制（跳过预备拍后的动作） */
  const startRecording = useCallback(() => {
    stopPlayback()
    stopOverdub()
    pushRecordHistory()
    const loop = loopRef.current
    const validLoop = loop.enabled && loop.end - loop.start > 100
    if (!validLoop) recordedRef.current = []
    const kept = validLoop ? recordedRef.current : []
    recordingRef.current = true
    setRecording(true)
    if (validLoop) {
      const base = kept[0]?.time ?? Date.now()
      const length = loop.end - loop.start
      recordLoopRef.current = {
        base,
        start: loop.start,
        end: loop.end,
        length,
        wall: Date.now()
      }
      const posRef = { current: loop.start }
      // 每 30ms 扫描已录内容，在本轮循环中播放，形成叠加录制
      overdubTimerRef.current = window.setInterval(() => {
        const win = recordLoopRef.current
        if (!win || !recordingRef.current) return
        const pos = win.start + ((Date.now() - win.wall) % win.length)
        const sendRange = (from: number, to: number): void => {
          for (const event of recordedRef.current) {
            const rel = event.time - win.base
            if (rel >= from && rel < to) routeSendRef.current?.(event.bytes, { silent: true })
          }
        }
        const from = posRef.current
        if (pos >= from) sendRange(from, pos)
        else {
          sendRange(from, win.end)
          sendRange(win.start, pos)
        }
        posRef.current = pos
      }, 30)
      playheadRef.current = loop.start
      playFromRef.current = loop.start
      setPlayhead(loop.start)
      setRecordCount(kept.length)
      setRecordDuration(Math.max(eventDuration(kept), loop.end))
      setRecordStart(kept[0]?.time ?? null)
      setRecordPreview(kept.slice(-RECORD_PREVIEW_LIMIT).reverse())
      notify('开始循环录制：在 A/B 区间内叠加')
      return
    }
    setRecordCount(0)
    setRecordDuration(0)
    setRecordStart(null)
    setRecordPreview([])
    playheadRef.current = 0
    playFromRef.current = 0
    setPlayhead(0)
    notify('开始录制输入消息…')
  }, [notify, pushRecordHistory, stopOverdub, stopPlayback])

  /** 录制按钮 / R 键：开录前按设置先走 1 小节预备拍 */
  const toggleRecording = useCallback(() => {
    if (recordingRef.current) {
      stopRecording()
      return
    }
    if (countInTimerRef.current !== null) {
      cancelCountIn()
      notify('已取消预备拍')
      return
    }
    if (countInEnabledRef.current) {
      notify('预备拍 1 小节，随后开始录制')
      runCountIn(startRecording)
      return
    }
    startRecording()
  }, [cancelCountIn, notify, runCountIn, startRecording, stopRecording])

  /** 从指定位置（毫秒，相对录制起点）开始回放 */
  const playFrom = useCallback(
    (offset: number) => {
      const events = recordedRef.current
      if (events.length === 0) {
        notify('还没有录制内容')
        return
      }
      if (recordingRef.current) toggleRecording()
      stopPlayback()
      const total = eventDuration(events)
      const loop = loopRef.current
      const loopLength = loop.end - loop.start
      const validLoop = loop.enabled && loopLength > 100
      let start = offset >= total ? (validLoop ? loop.start : 0) : Math.max(0, offset)
      if (validLoop && (start < loop.start || start >= loop.end)) start = loop.start
      const base = 0
      playFromRef.current = start
      playStartedAtRef.current = Date.now()
      playheadRef.current = start
      setPlayhead(start)
      playingRef.current = true
      setPlaying(true)
      const foundIndex = events.findIndex((event) => event.time - base >= start)
      playIndexRef.current = foundIndex < 0 ? events.length : foundIndex

      const finish = (): void => {
        playingRef.current = false
        if (playheadTimerRef.current !== null) {
          window.clearInterval(playheadTimerRef.current)
          playheadTimerRef.current = null
        }
        setPlaying(false)
        playFromRef.current = total
        playheadRef.current = total
        setPlayhead(total)
      }

      const scheduleWrap = (): void => {
        const elapsed = playFromRef.current + (Date.now() - playStartedAtRef.current)
        const delay = Math.max(0, loop.end - elapsed)
        playTimerRef.current = window.setTimeout(() => {
          playTimerRef.current = null
          if (!playingRef.current) return
          playFromRef.current = loop.start
          playStartedAtRef.current = Date.now()
          playheadRef.current = loop.start
          setPlayhead(loop.start)
          const found = events.findIndex((event) => event.time - base >= loop.start)
          playIndexRef.current = found < 0 ? events.length : found
          scheduleNext()
        }, delay)
      }

      const scheduleNext = (): void => {
        const index = playIndexRef.current
        const event = events[index]
        if (!event) {
          if (validLoop) scheduleWrap()
          else finish()
          return
        }
        const target = event.time - base
        if (validLoop && target >= loop.end) {
          scheduleWrap()
          return
        }
        const elapsed = playFromRef.current + (Date.now() - playStartedAtRef.current)
        const delay = Math.max(0, target - elapsed)
        playTimerRef.current = window.setTimeout(() => {
          playTimerRef.current = null
          if (!playingRef.current) return
          const next = events[playIndexRef.current]
          if (!next) {
            if (validLoop) scheduleWrap()
            else finish()
            return
          }
          routeSendRef.current?.(next.bytes, { silent: true })
          playIndexRef.current += 1
          scheduleNext()
        }, delay)
      }

      scheduleNext()
      playheadTimerRef.current = window.setInterval(() => {
        if (!playingRef.current) return
        let position = playFromRef.current + (Date.now() - playStartedAtRef.current)
        if (validLoop && position > loop.end) {
          position = loop.start + ((position - loop.start) % loopLength)
        }
        position = Math.min(position, validLoop ? loop.end : total)
        playheadRef.current = position
        setPlayhead(position)
      }, 80)
    },
    [notify, stopPlayback, toggleRecording]
  )

  const playRecording = useCallback(() => {
    if (recordedRef.current.length === 0) {
      playFrom(playheadRef.current)
      return
    }
    if (countInTimerRef.current !== null) {
      notify('预备拍进行中…')
      return
    }
    if (countInEnabledRef.current) {
      notify('预备拍 1 小节，随后开始回放')
      runCountIn(() => playFrom(playheadRef.current))
      return
    }
    playFrom(playheadRef.current)
  }, [notify, playFrom, runCountIn])

  /** 拖动时间轴指针：播放中实时跳转，停止时只移动指针 */
  const seekRecording = useCallback(
    (offset: number) => {
      const total = eventDuration(recordedRef.current)
      const next = Math.max(0, Math.min(total, offset))
      if (playingRef.current) {
        if (next >= total) {
          stopPlayback()
          playFromRef.current = total
          playheadRef.current = total
          setPlayhead(total)
          return
        }
        playFrom(next)
        return
      }
      playFromRef.current = next
      playheadRef.current = next
      setPlayhead(next)
    },
    [playFrom, stopPlayback]
  )

  const stopAll = useCallback(() => {
    cancelCountIn()
    stopPlayback()
    if (recordingRef.current) toggleRecording()
  }, [cancelCountIn, stopPlayback, toggleRecording])

  /** PANIC：绕过分区与 CC 曲线，向所有输出发全通道静音/关音/复位控制器 */
  const panic = useCallback(() => {
    stopAll()
    setPanicNonce((value) => value + 1)
    let delivered = 0
    for (let channel = 0; channel < 16; channel += 1) {
      for (const controller of [120, 123, 121]) {
        if (sendBytes([0xb0 | channel, controller, 0], { silent: true })) delivered += 1
      }
    }
    if (piano.aftertouch === 'mpe') {
      const engine = mpeEngineRef.current
      if (engine) {
        for (const bytes of engine.resetAll()) {
          if (sendBytes(bytes, { silent: true })) delivered += 1
        }
      }
      setMpeVersion((value) => value + 1)
    }
    notify(
      delivered > 0
        ? 'PANIC：已发送全通道 All Sound Off / All Notes Off / Reset All Controllers'
        : '未选择输出设备，PANIC 未发送'
    )
  }, [notify, piano.aftertouch, sendBytes, stopAll])

  const clearRecording = useCallback(() => {
    if (recordedRef.current.length > 0) pushRecordHistory()
    stopPlayback()
    stopOverdub()
    recordLoopRef.current = null
    recordedRef.current = []
    setRecordCount(0)
    setRecordDuration(0)
    setRecordStart(null)
    setImportMeta(null)
    setRecordPreview([])
    setLoopEnabled(false)
    setLoopStart(0)
    setLoopEnd(0)
    playheadRef.current = 0
    playFromRef.current = 0
    setPlayhead(0)
  }, [pushRecordHistory, stopOverdub, stopPlayback])

  /** 导入 .mid：解析后直接铺到卷帘，可回放/继续编辑 */
  const importRecording = useCallback(
    async (file: File) => {
      try {
        const buffer = new Uint8Array(await file.arrayBuffer())
        const { events: parsedEvents, info } = parseMidiFileInfo(
          buffer,
          transportBpmRef.current
        )
        const events = parsedEvents.map((event) => ({
          ...event,
          id: recordEventId.current++
        }))
        if (events.length === 0) {
          notify('文件里没有可回放的消息')
          return
        }
        if (recordingRef.current) toggleRecording()
        stopPlayback()
        pushRecordHistory()
        const total = eventDuration(events)
        recordedRef.current = events
        setRecordCount(events.length)
        setRecordDuration(total)
        setRecordStart(events.length > 0 ? 0 : null)
        setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
        setImportMeta({ name: file.name, info })
        setLoopEnabled(false)
        setLoopStart(0)
        setLoopEnd(total)
        playheadRef.current = 0
        playFromRef.current = 0
        setPlayhead(0)
        notify(
          `已导入 ${file.name}：Format ${info.format} · ${info.trackCount} 轨 · ${info.tempos.length} 个速度节点 · ${events.length} 条消息，时长 ${(total / 1000).toFixed(1)}s`
        )
      } catch {
        notify('无法解析这个 MIDI 文件')
      }
    },
    [notify, pushRecordHistory, stopPlayback, toggleRecording]
  )

  // 拖放 .mid / .midi 文件到窗口任意位置即可导入
  useEffect(() => {
    const hasFiles = (event: DragEvent): boolean =>
      Boolean(event.dataTransfer?.types.includes('Files'))
    const isMidi = (file: File): boolean =>
      /\.(mid|midi)$/i.test(file.name) ||
      file.type === 'audio/midi' ||
      file.type === 'audio/x-midi'
    let depth = 0
    const onDragEnter = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      depth += 1
      setDropActive(true)
    }
    const onDragOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDragLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDropActive(false)
    }
    const onDrop = (event: DragEvent): void => {
      if (!event.dataTransfer) return
      depth = 0
      setDropActive(false)
      event.preventDefault()
      const file = Array.from(event.dataTransfer.files).find(isMidi)
      if (!file) {
        if (event.dataTransfer.files.length > 0) notify('请拖入 .mid / .midi 文件')
        return
      }
      void importRecording(file)
    }
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [importRecording, notify])

  /** 卷帘编辑：移动 / 改音高 / 改时值（时间均相对 0 起点） */
  const changeRecordedNote = useCallback((edit: RecordedNoteEdit) => {
    const events = recordedRef.current
    const on = events.find((event) => event.id === edit.onId)
    const off = events.find((event) => event.id === edit.offId)
    if (!on || !off) return
    pushRecordHistory()
    if (edit.start !== undefined) {
      const delta = Math.max(-on.time, edit.start - on.time)
      on.time += delta
      off.time = Math.max(on.time + 1, off.time + delta)
    }
    if (edit.duration !== undefined) {
      off.time = on.time + Math.max(1, edit.duration)
    }
    if (edit.note !== undefined) {
      const note = clamp(edit.note)
      on.bytes = [on.bytes[0] ?? 0x90, note, ...on.bytes.slice(2)]
      off.bytes = [off.bytes[0] ?? 0x80, note, ...off.bytes.slice(2)]
    }
    events.sort((a, b) => a.time - b.time)
    const total = eventDuration(events)
    setRecordDuration(total)
    setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
    setLoopEnd((end) => (end > total ? total : end))
  }, [pushRecordHistory])

  const deleteRecordedNote = useCallback((pairs: Array<{ onId: number; offId: number }>) => {
    if (pairs.length === 0) return
    pushRecordHistory()
    const removed = new Set<number>()
    for (const pair of pairs) {
      removed.add(pair.onId)
      removed.add(pair.offId)
    }
    const events = recordedRef.current.filter(
      (event) => event.id === undefined || !removed.has(event.id)
    )
    recordedRef.current = events
    const total = eventDuration(events)
    setRecordCount(events.length)
    setRecordDuration(total)
    setRecordStart(events.length > 0 ? 0 : null)
    setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
    setLoopEnd((end) => (end > total ? total : end))
  }, [pushRecordHistory])

  /** 复制选中的音符到内部剪贴板（时间相对最早音符） */
  const copyRecordedNotes = useCallback(
    (pairs: Array<{ onId: number; offId: number }>) => {
      if (pairs.length === 0) {
        notify('先在卷帘里选中要复制的音符')
        return
      }
      const byId = new Map<number, RecordedEvent>()
      for (const event of recordedRef.current) {
        if (event.id !== undefined) byId.set(event.id, event)
      }
      const items: NoteClipItem[] = []
      let base = Number.POSITIVE_INFINITY
      for (const pair of pairs) {
        const on = byId.get(pair.onId)
        const off = byId.get(pair.offId)
        if (!on || !off) continue
        base = Math.min(base, on.time)
        items.push({
          onBytes: [...on.bytes],
          offBytes: [...off.bytes],
          onTime: on.time,
          offTime: Math.max(on.time + 1, off.time)
        })
      }
      if (items.length === 0 || !Number.isFinite(base)) {
        notify('选中内容里没有完整音符')
        return
      }
      noteClipRef.current = items.map((item) => ({
        ...item,
        onTime: Math.round(item.onTime - base),
        offTime: Math.round(item.offTime - base)
      }))
      notify(`已复制 ${items.length} 个音符`)
    },
    [notify]
  )

  /** 在回放指针处粘贴剪贴板里的音符 */
  const pasteRecordedNotes = useCallback(() => {
    const clip = noteClipRef.current
    if (clip.length === 0) {
      notify('剪贴板里还没有音符，先选中并按 Ctrl/Cmd+C')
      return
    }
    if (recordingRef.current) {
      notify('录制中不能粘贴')
      return
    }
    stopOverdub()
    stopPlayback()
    pushRecordHistory()
    const at = playheadRef.current
    const events = recordedRef.current
    for (const item of clip) {
      insertRecorded(events, {
        time: at + item.onTime,
        bytes: [...item.onBytes],
        id: recordEventId.current++
      })
      insertRecorded(events, {
        time: at + item.offTime,
        bytes: [...item.offBytes],
        id: recordEventId.current++
      })
    }
    const total = eventDuration(events)
    setRecordCount(events.length)
    setRecordDuration(total)
    setRecordStart(events.length > 0 ? 0 : null)
    setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
    setLoopEnd((end) => (end > total ? total : end))
    notify(`已在 ${(at / 1000).toFixed(1)}s 处粘贴 ${clip.length} 个音符`)
  }, [notify, pushRecordHistory, stopOverdub, stopPlayback])

  /** 量化：按 BPM 与网格把音符起点吸到最近格线，时值保持不变 */
  const quantizeRecording = useCallback(
    (grid: number) => {
      const events = recordedRef.current
      if (events.length === 0) return
      const step = (60000 / clamp(transportBpmRef.current, 20, 300)) * (4 / grid)
      if (!Number.isFinite(step) || step <= 0) return
      const sorted = [...events].sort((a, b) => a.time - b.time)
      const open = new Map<string, number>()
      const pairs: Array<[number, number]> = []
      sorted.forEach((event, index) => {
        const status = event.bytes[0] ?? 0
        const kind = status & 0xf0
        if (kind !== 0x80 && kind !== 0x90) return
        const key = `${status & 0x0f}:${event.bytes[1] ?? 0}`
        if (kind === 0x90 && (event.bytes[2] ?? 0) > 0) {
          const previous = open.get(key)
          if (previous !== undefined) pairs.push([previous, index])
          open.set(key, index)
        } else {
          const previous = open.get(key)
          if (previous !== undefined) {
            pairs.push([previous, index])
            open.delete(key)
          }
        }
      })
      if (pairs.length === 0) {
        notify('卷帘里还没有可量化的音符')
        return
      }
      pushRecordHistory()
      for (const [onIndex, offIndex] of pairs) {
        const on = sorted[onIndex]
        const off = sorted[offIndex]
        if (!on || !off) continue
        const target = Math.round(on.time / step) * step
        const delta = target - on.time
        on.time = Math.max(0, target)
        off.time = Math.max(on.time + 1, off.time + delta)
      }
      sorted.sort((a, b) => a.time - b.time)
      recordedRef.current = sorted
      const total = eventDuration(sorted)
      setRecordDuration(total)
      setRecordPreview(sorted.slice(-RECORD_PREVIEW_LIMIT).reverse())
      setLoopEnd((end) => (end > total ? total : end))
      notify(`已按 1/${grid} 量化 ${pairs.length} 个音符`)
    },
    [notify, pushRecordHistory]
  )

  /** 力度编辑：给选中音符（未选中则全部）写入 Note On 力度 */
  const changeRecordedVelocity = useCallback(
    (velocity: number, pairs: Array<{ onId: number; offId: number }>) => {
      const events = recordedRef.current
      if (events.length === 0) return
      const wanted = pairs.length > 0 ? new Set(pairs.map((pair) => pair.onId)) : null
      const notes = events.filter(
        (event) =>
          event.id !== undefined &&
          (event.bytes[0] ?? 0) >> 4 === 0x9 &&
          (event.bytes[2] ?? 0) > 0 &&
          (wanted === null || wanted.has(event.id))
      )
      if (notes.length === 0) {
        notify('没有可修改力度的音符')
        return
      }
      pushRecordHistory()
      const value = clamp(Math.round(velocity), 1, 127)
      for (const note of notes) {
        note.bytes = [note.bytes[0] ?? 0x90, note.bytes[1] ?? 0, value]
      }
      setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
      notify(`已把 ${notes.length} 个音符力度设为 ${value}`)
    },
    [notify, pushRecordHistory]
  )

  /** Swing：把当前网格中奇数格的音符延后，50% 为直拍，75% 为最大摇摆 */
  const swingRecording = useCallback(
    (grid: number, percent: number) => {
      const events = recordedRef.current
      if (events.length === 0) return
      const step = (60000 / clamp(transportBpmRef.current, 20, 300)) * (4 / grid)
      const amount = (clamp(percent, 50, 75) - 50) / 50
      if (!Number.isFinite(step) || step <= 0 || amount <= 0) {
        notify('Swing 需大于 50% 才会改变音符位置')
        return
      }
      const sorted = [...events].sort((a, b) => a.time - b.time)
      const pairs = pairRecordedNotes(sorted)
      if (pairs.length === 0) {
        notify('卷帘里还没有可调整的音符')
        return
      }
      pushRecordHistory()
      const shift = amount * step
      let moved = 0
      for (const [on, off] of pairs) {
        const gridIndex = Math.round(on.time / step)
        if (gridIndex % 2 === 0) continue
        on.time += shift
        off.time += shift
        moved += 1
      }
      sorted.sort((a, b) => a.time - b.time)
      recordedRef.current = sorted
      const total = eventDuration(sorted)
      setRecordDuration(total)
      setRecordPreview(sorted.slice(-RECORD_PREVIEW_LIMIT).reverse())
      setLoopEnd((end) => (end > total ? total : end))
      notify(`已对 ${moved} 个反拍音符应用 ${percent}% Swing（1/${grid}）`)
    },
    [notify, pushRecordHistory]
  )

  /** 按力度量化：把力度吸附到离散档位（默认 8 档） */
  const quantizeRecordedVelocity = useCallback(
    (levels: number, pairs: Array<{ onId: number; offId: number }>) => {
      const events = recordedRef.current
      if (events.length === 0) return
      const wanted = pairs.length > 0 ? new Set(pairs.map((pair) => pair.onId)) : null
      const notes = events.filter(
        (event) =>
          event.id !== undefined &&
          (event.bytes[0] ?? 0) >> 4 === 0x9 &&
          (event.bytes[2] ?? 0) > 0 &&
          (wanted === null || wanted.has(event.id))
      )
      if (notes.length === 0) {
        notify('没有可量化力度的音符')
        return
      }
      pushRecordHistory()
      const steps = Math.max(2, Math.round(levels)) - 1
      const size = 127 / steps
      for (const note of notes) {
        const snapped = clamp(Math.round(Math.round((note.bytes[2] ?? 0) / size) * size), 1, 127)
        note.bytes = [note.bytes[0] ?? 0x90, note.bytes[1] ?? 0, snapped]
      }
      setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
      notify(`已把 ${notes.length} 个音符力度吸附到 ${levels} 档`)
    },
    [notify, pushRecordHistory]
  )

  const toggleLoop = useCallback(() => {
    const total = eventDuration(recordedRef.current)
    if (total <= 0) {
      notify('先录制或导入内容再设置循环')
      return
    }
    if (!loopEnabled && loopEnd <= loopStart) {
      setLoopStart(0)
      setLoopEnd(total)
    }
    setLoopEnabled((value) => !value)
  }, [loopEnabled, loopEnd, loopStart, notify])

  const setLoopStartAtPlayhead = useCallback(() => {
    const total = eventDuration(recordedRef.current)
    if (total <= 0) return
    const position = Math.max(0, Math.min(total, playheadRef.current))
    setLoopStart(position)
    setLoopEnd((end) => (end > position + 100 ? end : total))
  }, [])

  const setLoopEndAtPlayhead = useCallback(() => {
    const total = eventDuration(recordedRef.current)
    if (total <= 0) return
    const position = Math.max(0, Math.min(total, playheadRef.current))
    setLoopEnd(position)
    setLoopStart((start) => (start < position - 100 ? start : 0))
  }, [])

  const exportRecording = useCallback(async () => {
    const events = recordedRef.current
    if (events.length === 0) return
    const file = buildMidiFile(events, transportBpmRef.current)
    const ok = await saveBinaryFile(
      `asm-midi-recording-${stamp()}.mid`,
      bytesToBase64(file)
    )
    if (ok) notify('已导出 .mid 文件')
  }, [notify])

  useEffect(() => {
    return () => {
      if (playTimerRef.current !== null) window.clearTimeout(playTimerRef.current)
      if (playheadTimerRef.current !== null) window.clearInterval(playheadTimerRef.current)
      if (overdubTimerRef.current !== null) window.clearInterval(overdubTimerRef.current)
    }
  }, [])

  // 录制过程中实时刷新卡片里的消息列表、条数与时长
  useEffect(() => {
    if (!recording) return
    const update = (): void => {
      const events = recordedRef.current
      const win = recordLoopRef.current
      if (win) {
        setRecordCount(events.length)
        setRecordDuration(Math.max(eventDuration(events), win.end))
        setRecordStart(win.base)
        setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
        const position = win.start + ((Date.now() - win.wall) % win.length)
        playheadRef.current = position
        setPlayhead(position)
        return
      }
      const first = events[0]?.time
      setRecordCount(events.length)
      setRecordDuration(first ? Math.max(Date.now() - first, eventDuration(events)) : 0)
      setRecordStart(first ?? null)
      setRecordPreview(events.slice(-RECORD_PREVIEW_LIMIT).reverse())
    }
    update()
    const timer = window.setInterval(update, 150)
    return () => window.clearInterval(timer)
  }, [recording])

  // 全局快捷键：空格＝时钟，R＝录制，P＝回放，Esc＝停止，Shift＝延音踏板，Ctrl/Cmd+Z＝撤销
  useEffect(() => {
    const isTyping = (target: EventTarget | null): boolean => {
      const element = target as HTMLElement | null
      if (!element) return false
      return (
        element.tagName === 'INPUT' ||
        element.tagName === 'TEXTAREA' ||
        element.tagName === 'SELECT' ||
        element.isContentEditable
      )
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (isTyping(event.target)) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        const key = event.key.toLowerCase()
        if (key === 'z') {
          event.preventDefault()
          if (event.shiftKey) redoRecording()
          else undoRecording()
        } else if (key === 'y') {
          event.preventDefault()
          redoRecording()
        }
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Shift') {
        if (!event.repeat) sendBytes([0xb0 | (cardsRef.current.cc.channel - 1), 64, 127], { silent: true })
        return
      }
      if (event.code === 'Space') {
        event.preventDefault()
        toggleClockSending()
      } else if (event.key === 'r' || event.key === 'R') {
        event.preventDefault()
        toggleRecording()
      } else if (event.key === 'p' || event.key === 'P') {
        event.preventDefault()
        playRecording()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        stopAll()
      }
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.key === 'Shift') {
        sendBytes([0xb0 | (cardsRef.current.cc.channel - 1), 64, 0], { silent: true })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('keyup', onKeyUp)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('keyup', onKeyUp)
    }
  }, [sendBytes, toggleClockSending, toggleRecording, playRecording, stopAll, undoRecording, redoRecording])

  // 虚拟端口收到 DAW 的消息：记入输入日志，路由到输出控件，并按直通开关转发到硬件输出
  useEffect(() => {
    const api = window.api
    if (!api?.onVirtualMidi) return
    return api.onVirtualMidi((bytes) => {
      appendEntry('in', bytes, '虚拟输入')
      routerRef.current?.(bytes, { fromVirtual: true })
      // 当前输出包含非虚拟目标、直通开启时转发到硬件输出（跳过所有虚拟端口，避免自环）
      if (thruRef.current && targetRef.current.some((target) => !isVirtualTarget(target))) {
        const processed = processThru(bytes)
        if (processed) {
          routeSendRef.current?.(processed, { silent: true, route: false, skipVirtual: true })
        }
      }
    })
  }, [appendEntry, processThru])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.routeThru, thru)
  }, [thru])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.spaces, spaces)
  }, [spaces])

  const sendCard = (
    type: MsgType,
    config: MessageConfig = cards[type],
    options?: { silent?: boolean }
  ): void => {
    const bytes = buildMessage(type, config)
    if (sendBytes(bytes, { silent: options?.silent }) && !options?.silent) {
      notify(`${MSG_META[type].label} 已发送 · ${toHex(bytes)}`)
    }
  }

  const sendNrpn = (
    config: NrpnConfig = nrpn,
    options?: { silent?: boolean }
  ): void => {
    const bytes = buildNrpn(config)
    if (sendBytes(bytes, { silent: options?.silent }) && !options?.silent) {
      notify(`NRPN 已发送 · ${toHex(bytes)}`)
    }
  }

  // 菜单 / 系统级全局快捷键：Panic、开始停止
  useEffect(() => {
    const api = window.api
    if (!api?.onAppCommand) return
    return api.onAppCommand((command) => {
      if (command === 'panic') {
        panic()
        return
      }
      if (command === 'play-stop') {
        if (playing || recording) stopAll()
        else if (recordCount > 0) playRecording()
        else notify('还没有录制内容，先录一段或加载 MIDI')
      }
    })
  }, [notify, panic, playRecording, playing, recordCount, recording, stopAll])

  const savePreset = (type: MsgType, config: MessageConfig, name: string): void => {
    const preset = createPreset(type, config, name)
    setPresets((prev) => [preset, ...prev])
    notify(`已保存预设「${preset.name}」`)
  }

  const sendPreset = (preset: Preset): void => {
    sendBytes(buildMessage(preset.type, preset.config))
  }

  const applyPreset = (preset: Preset): void => {
    setCards((prev) => ({ ...prev, [preset.type]: { ...preset.config } }))
    notify(`已载入「${preset.name}」到 ${MSG_META[preset.type].label} 卡片`)
  }

  const deletePreset = (id: string): void => {
    setPresets((prev) => prev.filter((preset) => preset.id !== id))
  }

  const exportPresets = async (): Promise<void> => {
    const content = JSON.stringify({ version: 1, presets }, null, 2)
    const ok = await saveTextFile(`asm-midi-tool-presets-${stamp()}.json`, content, 'json')
    if (ok) notify('预设已导出')
  }

  const importPresets = async (): Promise<void> => {
    const content = await openTextFile()
    if (!content) return
    try {
      const data = JSON.parse(content) as unknown
      const list = Array.isArray(data)
        ? data
        : data && typeof data === 'object' && Array.isArray((data as { presets?: unknown }).presets)
          ? (data as { presets: unknown[] }).presets
          : []
      const imported = list.filter(isValidPreset).map((preset) => ({
        ...preset,
        id: createPreset(preset.type, preset.config, preset.name).id,
        config: {
          channel: clamp(preset.config.channel, 1, 16),
          v1: clamp(preset.config.v1),
          v2: clamp(preset.config.v2)
        }
      }))
      if (imported.length === 0) {
        notify('文件中没有可导入的预设')
        return
      }
      setPresets((prev) => [...imported, ...prev])
      notify(`已导入 ${imported.length} 个预设`)
    } catch {
      notify('导入失败：文件不是有效的 JSON')
    }
  }

  const exportLog = async (kind: 'csv' | 'json'): Promise<void> => {
    const ok = await exportLogEntries(entries, kind)
    if (!ok) notify('导出已取消')
  }

  /** 切换 MPE 模式：进入时广播配置，离开时发送关闭与复位 */
  const changeAftertouch = useCallback(
    (mode: AftertouchMode) => {
      if (mode === piano.aftertouch) return
      const engine = mpeEngineRef.current
      if (engine) {
        const messages =
          mode === 'mpe'
            ? engine.applyConfig()
            : piano.aftertouch === 'mpe'
              ? engine.disable()
              : []
        for (const bytes of messages) sendBytes(bytes, { silent: true })
      }
      setPiano((prev) => ({ ...prev, aftertouch: mode }))
      setMpeVersion((value) => value + 1)
    },
    [piano.aftertouch, sendBytes]
  )

  const changeMpeConfig = useCallback((config: MpeConfig) => {
    const next = normalizeMpeConfig(config)
    setMpe(next)
    mpeEngineRef.current?.setConfig(next)
    setMpeVersion((value) => value + 1)
  }, [])

  const applyMpe = useCallback(() => {
    const engine = mpeEngineRef.current
    if (engine) {
      for (const bytes of engine.applyConfig()) sendBytes(bytes, { silent: true })
    }
    setPiano((prev) =>
      prev.aftertouch === 'mpe' ? prev : { ...prev, aftertouch: 'mpe' }
    )
    setMpeVersion((value) => value + 1)
  }, [sendBytes])

  const resetMpe = useCallback(() => {
    const engine = mpeEngineRef.current
    if (engine) {
      for (const bytes of engine.disable()) sendBytes(bytes, { silent: true })
    }
    setPiano((prev) => ({ ...prev, aftertouch: 'off' }))
    setMpeVersion((value) => value + 1)
  }, [sendBytes])

  /** 把设备上报的 MCM 成员数与弯音范围同步为输出配置 */
  const syncMpeFromInput = useCallback(() => {
    const tracker = mpeInputRef.current
    const snapshot = tracker ? tracker.snapshot() : mpeInput
    if (snapshot.lowerMembers === 0 && snapshot.upperMembers === 0) {
      notify('设备尚未上报 MPE 配置')
      return
    }
    const next = normalizeMpeConfig({
      zones: snapshot.upperMembers > 0 ? 2 : 1,
      lowerMembers: Math.max(1, snapshot.lowerMembers),
      upperMembers: Math.max(1, snapshot.upperMembers),
      bendRange: snapshot.lowerBendRange,
      splitNote: mpe.splitNote
    })
    changeMpeConfig(next)
    // 同步后立即启用 MPE 并把新配置下发，保证按钮点击有可见结果
    setPiano((prev) => (prev.aftertouch === 'mpe' ? prev : { ...prev, aftertouch: 'mpe' }))
    for (const bytes of mpeEngineRef.current?.applyConfig() ?? []) {
      sendBytes(bytes, { silent: true })
    }
    notify(
      `已同步设备配置并启用 MPE：Lower ${next.lowerMembers}${
        next.zones === 2 ? ` / Upper ${next.upperMembers}` : ''
      } · 弯音 ±${next.bendRange}`
    )
  }, [changeMpeConfig, mpe.splitNote, mpeInput, notify, sendBytes])

  const playNote = useCallback(
    (note: number, velocity: number) => {
      if (piano.aftertouch === 'mpe') {
        const engine = mpeEngineRef.current
        if (engine) {
          for (const bytes of engine.noteOn(note, velocity)) {
            sendBytes(bytes, { silent: true })
          }
          setMpeVersion((value) => value + 1)
        }
        return
      }
      sendBytes([0x90 | (piano.channel - 1), clamp(note), clamp(velocity)], { silent: true })
    },
    [piano.aftertouch, piano.channel, sendBytes]
  )

  const stopNote = useCallback(
    (note: number) => {
      if (piano.aftertouch === 'mpe') {
        const engine = mpeEngineRef.current
        if (engine) {
          for (const bytes of engine.noteOff(note)) sendBytes(bytes, { silent: true })
          setMpeVersion((value) => value + 1)
        }
        return
      }
      sendBytes([0x80 | (piano.channel - 1), clamp(note), 0], { silent: true })
    },
    [piano.aftertouch, piano.channel, sendBytes]
  )

  const sendAftertouch = useCallback(
    (note: number, pressure: number, mode: 'poly' | 'channel' | 'mpe') => {
      if (mode === 'mpe') {
        const engine = mpeEngineRef.current
        if (engine) {
          for (const bytes of engine.pressure(note, pressure)) {
            sendBytes(bytes, { silent: true })
          }
        }
        return
      }
      const status = mode === 'poly' ? 0xa0 : 0xd0
      const bytes =
        mode === 'poly'
          ? [status | (piano.channel - 1), clamp(note), clamp(pressure)]
          : [status | (piano.channel - 1), clamp(pressure)]
      sendBytes(bytes, { silent: true })
    },
    [piano.channel, sendBytes]
  )

  /** MPE 横向拖动（CC74），发送到该音自己的成员通道 */
  const sendSlide = useCallback(
    (note: number, value: number) => {
      const engine = mpeEngineRef.current
      if (!engine) return
      for (const bytes of engine.slide(note, value)) sendBytes(bytes, { silent: true })
    },
    [sendBytes]
  )

  const sendWheel = useCallback(
    (bytes: number[]) => {
      sendBytes(bytes, { silent: true })
    },
    [sendBytes]
  )

  const changeWheelChannel = useCallback(
    (channel: number) => {
      const next = clamp(Math.round(channel), 1, 16)
      if (next === cards.pitch.channel) return
      // 切换前先静音旧通道，避免按住的音符卡住
      sendBytes([0xb0 | (cards.pitch.channel - 1), 120, 0], { silent: true })
      sendBytes([0xb0 | (cards.pitch.channel - 1), 123, 0], { silent: true })
      setCards((prev) => ({ ...prev, pitch: { ...prev.pitch, channel: next } }))
    },
    [cards.pitch.channel, sendBytes]
  )

  const setVolume = useCallback(
    (volume: number) => {
      const value = clamp(volume, 0, 127)
      setPiano((prev) => ({ ...prev, volume: value }))
      if (piano.aftertouch === 'mpe') {
        const engine = mpeEngineRef.current
        const channels = engine?.masterChannels() ?? [MPE_LOWER_MASTER]
        for (const channel of channels) {
          sendBytes([0xb0 | (channel - 1), 7, value], { silent: true })
        }
        return
      }
      sendBytes([0xb0 | (piano.channel - 1), 7, value], { silent: true })
    },
    [piano.aftertouch, piano.channel, sendBytes]
  )

  const changePianoChannel = useCallback(
    (channel: number) => {
      const next = clamp(Math.round(channel), 1, 16)
      if (next === piano.channel) return
      // 切换前先静音旧通道，避免按住的音符卡住
      sendBytes([0xb0 | (piano.channel - 1), 120, 0], { silent: true })
      sendBytes([0xb0 | (piano.channel - 1), 123, 0], { silent: true })
      setPiano((prev) => ({ ...prev, channel: next }))
    },
    [piano.channel, sendBytes]
  )

  const toggleCollapse = useCallback((id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))
  }, [])

  const toggleWidgetLock = useCallback((id: string) => {
    setLocked((prev) => ({ ...prev, [id]: !prev[id] }))
  }, [])

  const clearSpaceEntries = useCallback((spaceId: string) => {
    setSpaceEntries((prev) => (prev[spaceId]?.length ? { ...prev, [spaceId]: [] } : prev))
  }, [])

  /** 极简/纯监视的铺满布局只适用于它们各自的模块组合，一旦显示额外模块就退出 */
  const exitFocusLayout = useCallback(() => {
    setFocusMode((prev) => {
      if (!prev) return prev
      saveJSON(STORAGE_KEYS.layoutFocus, false)
      return false
    })
    setLayoutPreset((prev) => {
      if (!prev) return prev
      saveJSON(STORAGE_KEYS.layoutPreset, '')
      return ''
    })
  }, [])

  const toggleWidgetVisibility = useCallback(
    (id: string) => {
      const revealing = hiddenWidgets.includes(id)
      setHiddenWidgets((prev) =>
        revealing ? prev.filter((item) => item !== id) : [...prev, id]
      )
      if (revealing) exitFocusLayout()
    },
    [hiddenWidgets, exitFocusLayout]
  )

  const showAllWidgets = useCallback(() => {
    setHiddenWidgets([])
    exitFocusLayout()
  }, [exitFocusLayout])

  const moveWidget = useCallback(
    (from: string, to: string) => {
      if (locked[from] || locked[to]) return
      setLayout((prev) => {
        const fromIndex = prev.indexOf(from)
        const toIndex = prev.indexOf(to)
        if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return prev
        const next = [...prev]
        next[fromIndex] = to
        next[toIndex] = from
        return next
      })
    },
    [locked]
  )

  const resizeMonitor = useCallback((dir: MonitorDir, height: number) => {
    setMonitorHeights((prev) => ({ ...prev, [dir]: height }))
  }, [])

  const resizeWidget = useCallback(
    (id: string, size: WidgetSize) => {
      if (locked[id]) return
      setWidgetSizes((prev) => ({ ...prev, [id]: size }))
    },
    [locked]
  )

  const resetWidgetSize = useCallback(
    (id: string) => {
      if (locked[id]) return
      setWidgetSizes((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    },
    [locked]
  )

  useEffect(() => {
    saveJSON(STORAGE_KEYS.cards, cards)
  }, [cards])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.presets, presets)
  }, [presets])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.piano, piano)
  }, [piano])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.nrpn, nrpn)
  }, [nrpn])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.transport, {
      bpm: transportBpm,
      metronome: metronomeEnabled,
      countIn: countInEnabled
    })
  }, [transportBpm, metronomeEnabled, countInEnabled])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.zones, zones)
  }, [zones])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.mpe, mpe)
  }, [mpe])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.mpeInput, mpeInputOn)
  }, [mpeInputOn])

  /** 开关 MPE 输入识别：关闭时清空已识别的声部 */
  const toggleMpeInput = useCallback(() => {
    const next = !mpeInputOnRef.current
    setMpeInputOn(next)
    if (!next) {
      mpeInputRef.current?.reset()
      setMpeInput(emptyMpeInput())
    }
  }, [])

  /** 清空已识别声部，但保留设备的区配置 */
  const clearMpeVoices = useCallback(() => {
    mpeInputRef.current?.clearVoices()
    setMpeInput(mpeInputRef.current?.snapshot() ?? emptyMpeInput())
  }, [])

  /** 释放淡出与启发式过期需要定时刷新快照 */
  const mpeFading = mpeInput.voices.some((voice) => voice.released)
  useEffect(() => {
    if (!mpeInputOn || !mpeInput.detected) return
    const id = window.setInterval(
      () => {
        const tracker = mpeInputRef.current
        if (tracker) setMpeInput(tracker.snapshot())
      },
      mpeFading ? 220 : 1000
    )
    return () => window.clearInterval(id)
  }, [mpeInputOn, mpeInput.detected, mpeInput.source, mpeFading])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.ccMap, ccMap)
  }, [ccMap])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.thruFx, thruFx)
  }, [thruFx])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.hiddenWidgets, hiddenWidgets)
  }, [hiddenWidgets])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.layout, layout)
  }, [layout])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.collapsed, collapsed)
  }, [collapsed])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.lockedWidgets, locked)
  }, [locked])

  useEffect(() => {
    if (!presetsOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPresetsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [presetsOpen])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.monitorHeights, monitorHeights)
  }, [monitorHeights])

  useEffect(() => {
    saveJSON(STORAGE_KEYS.widgetSizes, widgetSizes)
  }, [widgetSizes])

  // 窗口变小时避免监视器占用过多空间
  useEffect(() => {
    const handleResize = (): void => {
      const max = Math.round(window.innerHeight * 0.65)
      setMonitorHeights((prev) => ({
        in: Math.min(prev.in, max),
        out: Math.min(prev.out, max)
      }))
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  useEffect(() => {
    const api = window.api
    if (!api) return
    const offClosed = api.onMonitorClosed((dir) => {
      publishRef.current.snapshot = false
      setDetached((prev) => (prev[dir] ? { ...prev, [dir]: false } : prev))
    })
    const offControl = api.onMonitorControl(({ action }) => {
      if (action === 'pause') setPaused((prev) => !prev)
      else setEntries([])
    })
    const offWidgetClosed = api.onWidgetClosed((id) => {
      setDetachedWidgets((prev) => (prev[id] ? { ...prev, [id]: false } : prev))
    })
    return () => {
      offClosed()
      offControl()
      offWidgetClosed()
    }
  }, [])

  // 主窗口刷新后重新接管仍然存在的独立监视器窗口
  useEffect(() => {
    const api = window.api
    if (!api) return
    void api.listDetachedMonitors().then((dirs) => {
      if (dirs.length === 0) return
      publishRef.current.snapshot = false
      setDetached((prev) => {
        const next = { ...prev }
        for (const dir of dirs) next[dir] = true
        return next
      })
    })
    void api.listDetachedWidgets().then((ids) => {
      if (ids.length === 0) return
      setDetachedWidgets((prev) => {
        const next = { ...prev }
        for (const id of ids) next[id] = true
        return next
      })
    })
  }, [])

  const detachMonitor = useCallback((dir: MonitorDir, position: { x: number; y: number }) => {
    const api = window.api
    if (!api) return
    publishRef.current.snapshot = false
    setDetached((prev) => ({ ...prev, [dir]: true }))
    void api.detachMonitor(dir, position)
  }, [])

  const recallMonitor = useCallback((dir: MonitorDir) => {
    window.api?.recallMonitor(dir)
  }, [])

  const widgetTitle = useCallback((id: string): string => {
    if (id.startsWith('card:')) {
      const type = id.slice(5) as MsgType
      return MSG_META[type]?.label ?? '消息卡片'
    }
    if (id === 'raw') return 'SYSEX'
    if (id === 'nrpn') return 'NRPN'
    if (id === 'instrument') return '演奏面板'
    if (id === 'wheel') return 'WHEEL'
    if (id === 'router') return '输出控件'
    if (id === 'transport') return '时钟与传输'
    if (id === 'diag') return '设备诊断'
    if (id === 'zones') return '分区与分层'
    if (id === 'mpe') return 'MPE 演奏'
    if (id === 'thrufx') return '直通处理'
    if (id === 'recorder') return '录制与回放'
    if (id === 'timed') return '定时发送'
    if (id === 'profile') return '设备参数'
    if (id === 'bench') return '延迟基准'
    if (id === 'patches') return '补丁库'
    if (id === 'nrpncheck') return 'NRPN 自检'
    if (id === 'monitor:in') return '输入监视器'
    if (id === 'monitor:out') return '输出监视器'
    if (id.startsWith(SPACE_WIDGET_PREFIX)) {
      const space = spacesRef.current.find(
        (item) => item.id === id.slice(SPACE_WIDGET_PREFIX.length)
      )
      return space ? `输出 · ${space.name}` : '输出监视'
    }
    return id
  }, [])

  const detachWidget = useCallback(
    (id: string, position: { x: number; y: number }) => {
      const api = window.api
      if (!api) return
      setDetachedWidgets((prev) => ({ ...prev, [id]: true }))
      void api.detachWidget(id, widgetTitle(id), position)
    },
    [widgetTitle]
  )

  const recallWidget = useCallback((id: string) => {
    window.api?.recallWidget(id)
  }, [])

  /** 关闭控件：隐藏模块，并关闭对应的独立窗口 */
  const closeWidget = useCallback((id: string) => {
    if (id === 'monitor:in' || id === 'monitor:out') {
      window.api?.recallMonitor(id === 'monitor:in' ? 'in' : 'out')
    } else {
      window.api?.recallWidget(id)
      setDetachedWidgets((prev) => (prev[id] ? { ...prev, [id]: false } : prev))
    }
    setHiddenWidgets((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }, [])

  const controlRef = useRef<(payload: { id: string; action: string; data?: unknown }) => void>(
    () => undefined
  )
  controlRef.current = (payload) => {
    const { id, action } = payload
    const data = (payload.data ?? {}) as Record<string, unknown>
    if (id.startsWith('card:')) {
      const type = id.slice(5) as MsgType
      if (action === 'card:update' && payload.data) {
        setCards((prev) => ({ ...prev, [type]: payload.data as MessageConfig }))
      } else if (action === 'card:send') {
        sendCard(type)
      } else if (action === 'card:savePreset') {
        const name = typeof data.name === 'string' ? data.name : ''
        savePreset(type, cards[type], name)
      }
      return
    }
    if (id === 'raw' && action === 'raw:send') {
      const bytes = Array.isArray(data.bytes) ? (data.bytes as number[]) : []
      if (bytes.length > 0) sendBytes(bytes)
      return
    }
    if (id === 'nrpn') {
      if (action === 'nrpn:update' && payload.data) {
        const next = payload.data as Partial<NrpnConfig>
        setNrpn((prev) => ({
          channel: typeof next.channel === 'number' ? clamp(next.channel, 1, 16) : prev.channel,
          param: typeof next.param === 'number' ? clamp(next.param, 0, 16383) : prev.param,
          value: typeof next.value === 'number' ? clamp(next.value, 0, 16383) : prev.value
        }))
      } else if (action === 'nrpn:send') {
        sendNrpn()
      }
      return
    }
    if (id.startsWith(SPACE_WIDGET_PREFIX)) {
      if (action === 'space:clear') {
        const spaceId = id.slice(SPACE_WIDGET_PREFIX.length)
        setSpaceEntries((prev) => (prev[spaceId]?.length ? { ...prev, [spaceId]: [] } : prev))
      }
      return
    }
    if (id === 'router') {
      if (action === 'router:update' && Array.isArray(payload.data)) {
        setSpaces(normalizeSpaces(payload.data))
      } else if (action === 'router:clear' && typeof data.spaceId === 'string') {
        setSpaceEntries((prev) => (prev[data.spaceId as string]?.length ? { ...prev, [data.spaceId as string]: [] } : prev))
      }
      return
    }
    if (id === 'diag') {
      if (action === 'diag:identity') {
        requestIdentity()
      } else if (action === 'diag:clear') {
        setIdentity(null)
      }
      return
    }
    if (id === 'transport') {
      if (action === 'transport:bpm') {
        const bpm = Number(data.bpm)
        if (Number.isFinite(bpm)) setTransportBpm(clamp(bpm, 20, 300))
      } else if (action === 'transport:toggleSending') {
        toggleClockSending()
      } else if (action === 'transport:toggleMetronome') {
        setMetronomeEnabled((value) => !value)
      } else if (action === 'transport:toggleCountIn') {
        setCountInEnabled((value) => !value)
      } else if (action === 'transport:send') {
        const bytes = Array.isArray(data.bytes) ? (data.bytes as number[]) : []
        if (bytes.length > 0) sendBytes(bytes, { silent: true })
      }
      return
    }
    if (id === 'zones') {
      if (action === 'zones:update' && payload.data) {
        const next = payload.data as Partial<ZoneConfig>
        setZones((prev) => {
          const rawChannels = Array.isArray(next.channels) ? next.channels : null
          const channels: [number, number, number, number] =
            rawChannels && rawChannels.length >= 4
              ? [
                  clamp(Number(rawChannels[0]) || 1, 1, 16),
                  clamp(Number(rawChannels[1]) || 1, 1, 16),
                  clamp(Number(rawChannels[2]) || 1, 1, 16),
                  clamp(Number(rawChannels[3]) || 1, 1, 16)
                ]
              : prev.channels
          return {
            enabled: typeof next.enabled === 'boolean' ? next.enabled : prev.enabled,
            splits: Array.isArray(next.splits) ? normalizeZoneSplits(next.splits) : prev.splits,
            channels,
            fade:
              typeof next.fade === 'number' && Number.isFinite(next.fade)
                ? clamp(next.fade, 0, MAX_ZONE_FADE)
                : prev.fade
          }
        })
      }
      return
    }
    if (id === 'thrufx') {
      if (action === 'thrufx:update' && payload.data) {
        setThruFx(normalizeThruFx(payload.data as Partial<ThruFxConfig>))
      }
      return
    }
    if (id === 'mpe') {
      if (action === 'mpe:update' && payload.data) {
        const config = (payload.data as { config?: unknown }).config
        changeMpeConfig(normalizeMpeConfig(config))
      } else if (action === 'mpe:toggle') {
        changeAftertouch(data.enabled ? 'mpe' : 'off')
      } else if (action === 'mpe:apply') {
        applyMpe()
      } else if (action === 'mpe:reset') {
        resetMpe()
      }
      return
    }
    if (id === 'recorder') {
      const notes = Array.isArray(data.notes)
        ? (data.notes as Array<{ onId: number; offId: number }>)
        : []
      if (action === 'recorder:seek') {
        seekRecording(Number(data.offset) || 0)
      } else if (action === 'recorder:toggleRecord') {
        toggleRecording()
      } else if (action === 'recorder:play') {
        playRecording()
      } else if (action === 'recorder:stop') {
        stopAll()
      } else if (action === 'recorder:export') {
        void exportRecording()
      } else if (action === 'recorder:clear') {
        clearRecording()
      } else if (action === 'recorder:toggleLoop') {
        toggleLoop()
      } else if (action === 'recorder:setLoopStart') {
        setLoopStartAtPlayhead()
      } else if (action === 'recorder:setLoopEnd') {
        setLoopEndAtPlayhead()
      } else if (action === 'recorder:quantize') {
        quantizeRecording(Number(data.grid) || 16)
      } else if (action === 'recorder:velocity') {
        changeRecordedVelocity(clamp(Number(data.velocity) || 1, 1, 127), notes)
      } else if (action === 'recorder:swing') {
        swingRecording(Number(data.grid) || 16, Number(data.percent) || 50)
      } else if (action === 'recorder:velocityQuantize') {
        quantizeRecordedVelocity(Number(data.levels) || 8, notes)
      } else if (action === 'recorder:noteChange') {
        if (data.edit && typeof data.edit === 'object') {
          changeRecordedNote(data.edit as RecordedNoteEdit)
        }
      } else if (action === 'recorder:noteDelete') {
        deleteRecordedNote(notes)
      } else if (action === 'recorder:copyNotes') {
        copyRecordedNotes(notes)
      } else if (action === 'recorder:pasteNotes') {
        pasteRecordedNotes()
      } else if (action === 'recorder:undo') {
        undoRecording()
      } else if (action === 'recorder:redo') {
        redoRecording()
      } else if (action === 'recorder:import') {
        const name = typeof data.name === 'string' ? data.name : 'import.mid'
        const bytes = Array.isArray(data.data) ? (data.data as number[]) : []
        if (bytes.length > 0) {
          void importRecording(new File([new Uint8Array(bytes)], name))
        }
      }
      return
    }
    if (id === 'wheel') {
      if (action === 'wheel:channel') {
        changeWheelChannel(Number(data.channel) || 1)
      }
      return
    }
    if (id !== 'instrument') return
    if (action === 'instrument:settings') {
      setPiano((prev) => ({
        velocity:
          typeof data.velocity === 'number' ? clamp(data.velocity, 1, 127) : prev.velocity,
        volume:
          typeof data.volume === 'number' ? clamp(data.volume, 0, 127) : prev.volume,
        channel:
          typeof data.channel === 'number' ? clamp(data.channel, 1, 16) : prev.channel,
        aftertouch:
          data.aftertouch === 'poly' || data.aftertouch === 'channel' || data.aftertouch === 'off'
            ? data.aftertouch
            : prev.aftertouch,
        positionVelocity:
          typeof data.positionVelocity === 'boolean'
            ? data.positionVelocity
            : prev.positionVelocity
      }))
    } else if (action === 'instrument:noteOn') {
      playNote(Number(data.note) || 0, Number(data.velocity) || 0)
    } else if (action === 'instrument:noteOff') {
      stopNote(Number(data.note) || 0)
    } else if (action === 'instrument:aftertouch') {
      sendAftertouch(
        Number(data.note) || 0,
        Number(data.pressure) || 0,
        data.mode === 'channel' ? 'channel' : 'poly'
      )
    }
  }

  useEffect(() => {
    return window.api?.onWidgetControl((payload) => controlRef.current(payload))
  }, [])

  // 卡片配置变化时同步到对应的独立窗口
  useEffect(() => {
    const api = window.api
    if (!api) return
    for (const id of Object.keys(detachedWidgets)) {
      if (!detachedWidgets[id] || !id.startsWith('card:')) continue
      const type = id.slice(5) as MsgType
      api.publishWidget(id, { config: cards[type] })
    }
  }, [cards, detachedWidgets])

  // NRPN 配置同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.nrpn) return
    api.publishWidget('nrpn', { config: nrpn })
  }, [nrpn, detachedWidgets])

  // 演奏面板设置同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.instrument) return
    api.publishWidget('instrument', {
      velocity: piano.velocity,
      volume: piano.volume,
      channel: piano.channel,
      aftertouch: piano.aftertouch,
      positionVelocity: piano.positionVelocity,
      pitchChannel: cards.pitch.channel
    })
  }, [piano, cards.pitch.channel, detachedWidgets])

  // WHEEL 通道同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.wheel) return
    api.publishWidget('wheel', { channel: cards.pitch.channel })
  }, [cards.pitch.channel, detachedWidgets])

  // 时钟与传输状态同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.transport) return
    api.publishWidget('transport', {
      bpm: transportBpm,
      sending: clockSending,
      externalBpm,
      externalRunning,
      metronome: metronomeEnabled,
      countInEnabled,
      countIn,
      beat: metroBeat
    })
  }, [
    transportBpm,
    clockSending,
    externalBpm,
    externalRunning,
    metronomeEnabled,
    countInEnabled,
    countIn,
    metroBeat,
    detachedWidgets.transport
  ])

  // 分区配置同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.zones) return
    api.publishWidget('zones', { config: zones })
  }, [zones, detachedWidgets.zones])

  // 直通处理配置同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.thrufx) return
    api.publishWidget('thrufx', { config: thruFx })
  }, [thruFx, detachedWidgets.thrufx])

  // MPE 配置与通道占用同步到独立窗口（占用与输入声部节流推送）
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.mpe) return
    const publish = (): void => {
      api.publishWidget('mpe', {
        config: mpe,
        enabled: piano.aftertouch === 'mpe',
        usage: mpeEngineRef.current?.usage() ?? [],
        input: mpeInputOnRef.current ? mpeInputRef.current?.snapshot() : undefined
      })
    }
    publish()
    const timer = window.setInterval(publish, 250)
    return () => window.clearInterval(timer)
  }, [mpe, piano.aftertouch, detachedWidgets.mpe])

  // 录制状态同步到独立窗口（回放指针与事件数变化频繁，节流推送）
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.recorder) return
    const publish = (): void => {
      const events = recordedRef.current
      api.publishWidget('recorder', {
        recording: recordingRef.current,
        playing: playingRef.current,
        count: events.length,
        duration: eventDuration(events),
        events: events.slice(-RECORD_PREVIEW_LIMIT).reverse(),
        startTime: recordStart,
        importMeta: importMetaRef.current,
        playhead: playheadRef.current,
        loopEnabled: loopRef.current.enabled,
        loopStart: loopRef.current.start,
        loopEnd: loopRef.current.end,
        undoCount: undoStackRef.current.length,
        redoCount: redoStackRef.current.length
      })
    }
    publish()
    const timer = window.setInterval(publish, 200)
    return () => window.clearInterval(timer)
  }, [detachedWidgets.recorder, recordStart])

  // 诊断数据同步到独立窗口
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.diag) return
    api.publishWidget('diag', {
      identity,
      externalBpm,
      clockInterval,
      clockJitter,
      externalRunning
    })
  }, [identity, externalBpm, clockInterval, clockJitter, externalRunning, detachedWidgets])

  // 输出控件的配置与监视记录同步到独立窗口（节流推送，避免每条消息都 IPC）
  useEffect(() => {
    const api = window.api
    if (!api || !detachedWidgets.router) return
    const publish = (): void => {
      api.publishWidget('router', {
        spaces: spacesRef.current,
        entries: spaceEntriesRef.current
      })
    }
    publish()
    const timer = window.setInterval(publish, 200)
    return () => window.clearInterval(timer)
  }, [detachedWidgets.router])

  // 每个已启动的输出控件在主窗口中对应一个独立输出窗口（模块）
  useEffect(() => {
    const activeIds = spaces
      .filter((space) => space.enabled)
      .map((space) => `${SPACE_WIDGET_PREFIX}${space.id}`)
    setLayout((prev) => {
      const next = prev.filter(
        (id) => !id.startsWith(SPACE_WIDGET_PREFIX) || activeIds.includes(id)
      )
      const missing = activeIds.filter((id) => !next.includes(id))
      if (missing.length === 0 && next.length === prev.length) return prev
      const routerIndex = next.indexOf('router')
      const insertAt = routerIndex >= 0 ? routerIndex + 1 : next.length
      next.splice(insertAt, 0, ...missing)
      return next
    })
  }, [spaces])

  // 输出控件的转发记录同步到对应的独立输出窗口
  useEffect(() => {
    const api = window.api
    if (!api) return
    const ids = Object.keys(detachedWidgets).filter(
      (id) => detachedWidgets[id] && id.startsWith(SPACE_WIDGET_PREFIX)
    )
    if (ids.length === 0) return
    const publish = (): void => {
      for (const id of ids) {
        const spaceId = id.slice(SPACE_WIDGET_PREFIX.length)
        const space = spacesRef.current.find((item) => item.id === spaceId)
        if (!space) continue
        api.publishWidget(id, { space, entries: spaceEntriesRef.current[spaceId] ?? [] })
      }
    }
    publish()
    const timer = window.setInterval(publish, 200)
    return () => window.clearInterval(timer)
  }, [detachedWidgets])

  // 控件被删除或停用后，收回它对应的独立输出窗口
  useEffect(() => {
    const api = window.api
    if (!api) return
    let cancelled = false
    const recallInactive = (ids: string[]): void => {
      for (const id of ids) {
        if (!id.startsWith(SPACE_WIDGET_PREFIX)) continue
        const spaceId = id.slice(SPACE_WIDGET_PREFIX.length)
        if (spaces.some((space) => space.id === spaceId && space.enabled)) continue
        api.recallWidget(id)
        setDetachedWidgets((prev) => (prev[id] ? { ...prev, [id]: false } : prev))
      }
    }
    // 以主进程实际存在的窗口为准，避免渲染层记录过期时窗口残留在屏幕上
    void api.listDetachedWidgets().then((ids) => {
      if (!cancelled) recallInactive(ids)
    })
    recallInactive(
      Object.keys(detachedWidgets).filter((id) => detachedWidgets[id])
    )
    return () => {
      cancelled = true
    }
  }, [spaces, detachedWidgets])

  const monitoring = midi.status === 'ready' && midi.selectedInputIds.length > 0

  // 有独立监视器窗口时，把新日志同步过去
  useEffect(() => {
    const api = window.api
    if (!api || (!detached.in && !detached.out)) return
    const pub = publishRef.current
    if (!pub.snapshot) {
      api.publishMonitor({ type: 'snapshot', entries, paused, monitoring })
      pub.snapshot = true
      pub.lastId = entries.length > 0 ? entries[entries.length - 1].id : 0
      pub.paused = paused
      pub.monitoring = monitoring
      return
    }
    if (entries.length === 0 && pub.lastId !== 0) {
      api.publishMonitor({ type: 'snapshot', entries: [], paused, monitoring })
      pub.lastId = 0
      pub.paused = paused
      pub.monitoring = monitoring
      return
    }
    const fresh = entries.filter((entry) => entry.id > pub.lastId)
    if (fresh.length > 0) {
      api.publishMonitor({ type: 'append', entries: fresh, paused, monitoring })
      pub.lastId = fresh[fresh.length - 1].id
      pub.paused = paused
      pub.monitoring = monitoring
      return
    }
    if (paused !== pub.paused || monitoring !== pub.monitoring) {
      api.publishMonitor({ type: 'state', paused, monitoring })
      pub.paused = paused
      pub.monitoring = monitoring
    }
  }, [entries, paused, monitoring, detached])

  const outputLabel =
    midi.outputTargets.length === 0
      ? '未选择输出'
      : midi.selectedOutputNames.length > 1
        ? `输出到 ${midi.selectedOutputNames.length} 个设备`
        : `输出到 ${midi.selectedOutputNames[0] ?? '设备'}`

  const widgetSizeProps = (id: string) => ({
    size: widgetSizes[id],
    resizeHeight: !id.startsWith('monitor:'),
    onResize: (size: WidgetSize) => resizeWidget(id, size),
    onResizeReset: () => resetWidgetSize(id),
    locked: Boolean(locked[id]),
    onToggleLock: () => toggleWidgetLock(id),
    onClose: () => closeWidget(id)
  })

  const renderDockedPlaceholder = (
    id: string,
    kind: 'card' | 'instrument' | 'router' | 'monitor',
    title: string
  ) => (
    <Widget key={id} id={id} kind={kind} onMove={moveWidget} {...widgetSizeProps(id)}>
      <div className="widget-docked">
        <div className="widget-docked-head">
          <h2>{title}已在独立窗口显示</h2>
          <button
            type="button"
            className="widget-close widget-docked-close"
            title="关闭这个模块（独立窗口会一并关闭）"
            aria-label="关闭这个模块"
            onClick={() => closeWidget(id)}
          >
            <XIcon size={11} />
          </button>
        </div>
        <p>拖动独立窗口可移动，关闭该窗口或点击下方按钮即可收回。</p>
        <button
          type="button"
          className="text-btn monitor-docked-btn"
          onClick={() => recallWidget(id)}
        >
          收回主窗口
        </button>
      </div>
    </Widget>
  )

  const renderWidget = (id: string) => {
    if (id.startsWith(SPACE_WIDGET_PREFIX)) {
      const spaceId = id.slice(SPACE_WIDGET_PREFIX.length)
      const space = spaces.find((item) => item.id === spaceId)
      if (!space) return null
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'monitor', `输出 · ${space.name}`)
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="monitor"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <SpaceMonitorCard
            space={space}
            entries={spaceEntries[space.id] ?? []}
            collapsed={isCollapsed}
            height={widgetSizes[id]?.height ?? 240}
            onToggleCollapse={() => toggleCollapse(id)}
            onClear={() => clearSpaceEntries(space.id)}
          />
        </Widget>
      )
    }

    if (id === 'profile' || id === 'bench' || id === 'patches' || id === 'nrpncheck') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', widgetTitle(id))
      }
      const cardProps = {
        collapsed: isCollapsed,
        onToggleCollapse: () => toggleCollapse(id),
        onSend: sendBytes,
        onNotify: notify
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          {id === 'profile' && <ProfileCard {...cardProps} />}
          {id === 'bench' && <BenchCard {...cardProps} />}
          {id === 'patches' && <PatchLibraryCard {...cardProps} />}
          {id === 'nrpncheck' && (
            <NrpnSelfTestCard
              {...cardProps}
              outputs={midi.outputTargets
                .filter((target) => target !== 'all' && !target.startsWith('virtual'))
                .map((target) => ({
                  id: target,
                  name: midi.outputs.find((item) => item.id === target)?.name ?? target
                }))}
              inputs={midi.inputs.filter((item) => midi.selectedInputIds.includes(item.id))}
              onSendTo={(target, bytes) => midi.sendTo(target, bytes) > 0}
              onDetach={(position) => detachWidget(id, position)}
            />
          )}
        </Widget>
      )
    }

    if (id === 'transport') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '时钟与传输')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <TransportCard
            collapsed={isCollapsed}
            bpm={transportBpm}
            sending={clockSending}
            externalBpm={externalBpm}
            externalRunning={externalRunning}
            metronome={metronomeEnabled}
            countInEnabled={countInEnabled}
            countIn={countIn}
            beat={metroBeat}
            onBpmChange={setTransportBpm}
            onToggleSending={toggleClockSending}
            onToggleMetronome={() => setMetronomeEnabled((value) => !value)}
            onToggleCountIn={() => setCountInEnabled((value) => !value)}
            onSend={(bytes) => sendBytes(bytes, { silent: true })}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'diag') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '设备诊断')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <DiagCard
            collapsed={isCollapsed}
            identity={identity}
            externalBpm={externalBpm}
            clockInterval={clockInterval}
            clockJitter={clockJitter}
            externalRunning={externalRunning}
            onIdentityRequest={requestIdentity}
            onClearIdentity={() => setIdentity(null)}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'zones') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '分区与分层')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <ZonesCard
            config={zones}
            collapsed={isCollapsed}
            onChange={setZones}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'mpe') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', 'MPE 演奏')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <MpeCard
            config={mpe}
            enabled={piano.aftertouch === 'mpe'}
            usage={mpeEngineRef.current?.usage() ?? []}
            input={mpeInputOn ? mpeInput : undefined}
            collapsed={isCollapsed}
            onChange={changeMpeConfig}
            onToggle={(enabled) => changeAftertouch(enabled ? 'mpe' : 'off')}
            onApply={applyMpe}
            onReset={resetMpe}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'thrufx') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '直通处理')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <ThruFxCard
            config={thruFx}
            collapsed={isCollapsed}
            onChange={setThruFx}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'recorder') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '录制与回放')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <RecorderCard
            collapsed={isCollapsed}
            recording={recording}
            playing={playing}
            count={recordCount}
            duration={recordDuration}
            events={recordPreview}
            startTime={recordStart}
            importMeta={importMeta}
            playhead={playhead}
            loopEnabled={loopEnabled}
            loopStart={loopStart}
            loopEnd={loopEnd}
            onSeek={seekRecording}
            onToggleRecord={toggleRecording}
            onPlay={playRecording}
            onStop={stopAll}
            onExport={exportRecording}
            onClear={clearRecording}
            onToggleLoop={toggleLoop}
            onSetLoopStart={setLoopStartAtPlayhead}
            onSetLoopEnd={setLoopEndAtPlayhead}
            onImport={importRecording}
            onQuantize={quantizeRecording}
            onVelocityChange={changeRecordedVelocity}
            onSwing={swingRecording}
            onVelocityQuantize={quantizeRecordedVelocity}
            onNoteChange={changeRecordedNote}
            onNoteDelete={deleteRecordedNote}
            onCopyNotes={copyRecordedNotes}
            onPasteNotes={pasteRecordedNotes}
            undoCount={undoCount}
            redoCount={redoCount}
            onUndo={undoRecording}
            onRedo={redoRecording}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'timed') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', '定时发送')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <TimedSend
            collapsed={isCollapsed}
            onSend={(bytes) => sendBytes(bytes, { silent: true, route: false, log: false })}
            onNotify={notify}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id.startsWith('card:')) {
      const type = id.slice(5) as MsgType
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', MSG_META[type].label)
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <MessageCard
            type={type}
            config={cards[type]}
            collapsed={isCollapsed}
            learning={type === 'cc' ? learningCC : undefined}
            ccMap={type === 'cc' ? ccMap : undefined}
            onChange={(config) => setCards((prev) => ({ ...prev, [type]: config }))}
            onSend={(next, options) => sendCard(type, next, { silent: options?.live })}
            onReleaseNote={stopNote}
            onSavePreset={(name) => savePreset(type, cards[type], name)}
            onToggleCollapse={() => toggleCollapse(id)}
            onToggleLearn={type === 'cc' ? () => setLearningCC((value) => !value) : undefined}
            onCcMapChange={type === 'cc' ? setCcMap : undefined}
          />
        </Widget>
      )
    }

    if (id === 'nrpn') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', 'NRPN')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <NrpnCard
            config={nrpn}
            collapsed={isCollapsed}
            onChange={setNrpn}
            onSend={(config, options) => sendNrpn(config, { silent: options?.live })}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'raw') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', 'SYSEX')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <RawSend
            collapsed={isCollapsed}
            onSend={sendBytes}
            onToggleCollapse={() => toggleCollapse(id)}
            onNotify={notify}
          />
        </Widget>
      )
    }

    if (id === 'instrument') {
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'instrument', '演奏面板')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="instrument"
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <Piano
            velocity={piano.velocity}
            volume={piano.volume}
            channel={piano.channel}
            aftertouch={piano.aftertouch}
            positionVelocity={piano.positionVelocity}
            onVelocityChange={(velocity) => setPiano((prev) => ({ ...prev, velocity }))}
            onVolumeChange={setVolume}
            onChannelChange={changePianoChannel}
            onAftertouchChange={changeAftertouch}
            onPositionVelocityChange={(positionVelocity) =>
              setPiano((prev) => ({ ...prev, positionVelocity }))
            }
            onNoteOn={playNote}
            onNoteOff={stopNote}
            onAftertouch={sendAftertouch}
            onSlide={sendSlide}
            mpeSplit={piano.aftertouch === 'mpe' && mpe.zones === 2 ? mpe.splitNote : null}
            mpeChannelOf={(note) => mpeEngineRef.current?.channelOf(note) ?? null}
            panicNonce={panicNonce}
          />
        </Widget>
      )
    }

    if (id === 'wheel') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'card', 'WHEEL')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="card"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <WheelCard
            channel={cards.pitch.channel}
            pitchChannel={
              piano.aftertouch === 'mpe'
                ? (mpeEngineRef.current?.lastChannel() ?? MPE_LOWER_MASTER)
                : undefined
            }
            modChannel={piano.aftertouch === 'mpe' ? MPE_LOWER_MASTER : undefined}
            collapsed={isCollapsed}
            onSend={sendWheel}
            onChannelChange={changeWheelChannel}
            onToggleCollapse={() => toggleCollapse(id)}
          />
        </Widget>
      )
    }

    if (id === 'router') {
      const isCollapsed = Boolean(collapsed[id])
      if (detachedWidgets[id]) {
        return renderDockedPlaceholder(id, 'router', '输出控件')
      }
      return (
        <Widget
          key={id}
          id={id}
          kind="router"
          collapsed={isCollapsed}
          onMove={moveWidget}
          onDetach={(position) => detachWidget(id, position)}
          {...widgetSizeProps(id)}
        >
          <RouterCard
            spaces={spaces}
            entries={spaceEntries}
            outputs={midi.outputs}
            virtualReady={midi.virtualReady}
            virtualPorts={midi.virtualPorts}
            collapsed={isCollapsed}
            onChange={setSpaces}
            onToggleCollapse={() => toggleCollapse(id)}
            onClearEntries={clearSpaceEntries}
          />
        </Widget>
      )
    }

    const dir: MonitorDir = id === 'monitor:in' ? 'in' : 'out'
    const isCollapsed = Boolean(collapsed[id])

    if (detached[dir]) {
      return (
        <Widget key={id} id={id} kind="monitor" onMove={moveWidget} {...widgetSizeProps(id)}>
          <div className="monitor-docked">
            <div className="monitor-docked-head">
              <span className={`dir-badge dir-${dir}`}>{dir.toUpperCase()}</span>
              <h2>{dir === 'in' ? '输入' : '输出'}监视器已在独立窗口显示</h2>
              <button
                type="button"
                className="widget-close widget-docked-close"
                title="关闭这个模块（独立窗口会一并关闭）"
                aria-label="关闭这个模块"
                onClick={() => closeWidget(id)}
              >
                <XIcon size={11} />
              </button>
            </div>
            <p>拖动独立窗口标题可移动，关闭该窗口或点击下方按钮即可收回。</p>
            <button
              type="button"
              className="text-btn monitor-docked-btn"
              onClick={() => recallMonitor(dir)}
            >
              收回主窗口
            </button>
          </div>
        </Widget>
      )
    }

    return (
      <Widget
        key={id}
        id={id}
        kind="monitor"
        collapsed={isCollapsed}
        onMove={moveWidget}
        onDetach={(position) => detachMonitor(dir, position)}
        {...widgetSizeProps(id)}
      >
        <MonitorCard
          dir={dir}
          entries={entries}
          paused={paused}
          monitoring={monitoring}
          collapsed={isCollapsed}
          height={monitorHeights[dir]}
          keyBaseNote={PIANO_LOWEST_NOTE}
          mpeInput={dir === 'in' ? mpeInput : undefined}
          mpeInputEnabled={dir === 'in' ? mpeInputOn : undefined}
          onToggleMpeInput={dir === 'in' ? toggleMpeInput : undefined}
          onClearMpeVoices={dir === 'in' ? clearMpeVoices : undefined}
          onSyncMpeConfig={dir === 'in' ? syncMpeFromInput : undefined}
          onTogglePause={() => setPaused((prev) => !prev)}
          onClear={() => {
            setEntries([])
            if (dir === 'in') {
              mpeInputRef.current?.reset()
              setMpeInput(emptyMpeInput())
            }
          }}
          onToggleCollapse={() => toggleCollapse(id)}
          onResize={(height) => resizeMonitor(dir, height)}
          onExport={exportLog}
          onResend={(bytes) => {
            sendBytes(bytes)
          }}
          locked={Boolean(locked[id])}
          onDetach={(position) => detachMonitor(dir, position)}
        />
      </Widget>
    )
  }

  const viewItems = [
    ...WIDGET_IDS.map((id) => ({ id, label: widgetTitle(id) })),
    ...spaces.map((space) => ({
      id: `${SPACE_WIDGET_PREFIX}${space.id}`,
      label: `输出 · ${space.name}`
    }))
  ]

  return (
    <div className="app">
      <DeviceBar
        status={midi.status}
        inputs={midi.inputs}
        outputs={midi.outputs}
        selectedInputIds={midi.selectedInputIds}
        outputTargets={midi.outputTargets}
        onInputsChange={midi.setSelectedInputIds}
        onOutputChange={midi.setOutputTargets}
        onSelectAllInputs={midi.selectAllInputs}
        virtualReady={midi.virtualReady}
        virtualPorts={midi.virtualPorts}
        thru={thru}
        onToggleThru={() => setThru((value) => !value)}
        viewItems={viewItems}
        hiddenViews={hiddenWidgets}
        onToggleView={toggleWidgetVisibility}
        onShowAllViews={showAllWidgets}
        onShowAbout={() => setAboutOpen(true)}
        onShowPresets={() => setPresetsOpen(true)}
        presetCount={presets.length}
        onShowSystemProfiles={() => setProfilesOpen(true)}
        onPanic={panic}
      />

      <div className="workspace">
        <main
          className={`workspace-main${focusMode ? ' is-focus' : ''}${
            layoutPreset === 'monitors' ? ' is-monitors' : ''
          }`}
        >
          <div className="section-head">
            <div>
              <h2>工作区</h2>
              <p>拖动模块左侧手柄可调整位置，拖动右下角可调整宽高（双击恢复默认）；点击箭头可折叠卡片；拖动监视器标题到窗口外或点击弹出按钮，可独立成窗。</p>
            </div>
            <span className={`out-note ${midi.outputTargets.length === 0 ? 'is-off' : ''}`}>
              <i />
              {outputLabel}
            </span>
          </div>

          <div className="dashboard">
            {layout
              .filter((id) => !hiddenWidgets.includes(id))
              .map(renderWidget)}
          </div>
        </main>
      </div>

      {presetsOpen && (
        <div className="presets-drawer" role="dialog" aria-label="预设库">
          <button
            type="button"
            className="presets-backdrop"
            aria-label="关闭预设库"
            onClick={() => setPresetsOpen(false)}
          />
          <Presets
            presets={presets}
            onClose={() => setPresetsOpen(false)}
            onSend={sendPreset}
            onApply={applyPreset}
            onDelete={deletePreset}
            onExport={exportPresets}
            onImport={importPresets}
          />
        </div>
      )}

      {dropActive && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-overlay-box">
            <strong>松开导入 MIDI</strong>
            <span>支持 .mid / .midi，解析后直接铺到卷帘</span>
          </div>
        </div>
      )}

      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
      <SystemProfilesDialog
        open={profilesOpen}
        onClose={() => setProfilesOpen(false)}
        virtualPorts={midi.virtualPorts}
        onApplyVirtualPorts={midi.applyVirtualPorts}
      />

      {toast && (
        <div className="toast" key={toast.id} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}
