import { useEffect, useMemo, useRef, useState } from 'react'
import { saveTextFile } from '../lib/files'
import { onMidiIn } from '../lib/midiBus'
import type { DeviceInfo } from '../hooks/useMidi'
import { PatchDumpAssembler, encodePatchFrames, patchStateName } from '../lib/leviaDump'
import { paramToBytes } from '../lib/profiles'
import { DUMP_MAP_SOURCE, analyzeDumps, dumpTargets } from '../lib/nrpnSelfTest'
import type {
  CheckRow,
  CheckSummary,
  ParamCheck,
  ParamStatus,
  ParamTarget,
  RoundDump,
  RoundId
} from '../lib/nrpnSelfTest'
import { LANG_EVENT, getLang } from '../lib/i18n'
import type { Lang } from '../lib/i18n'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { DragGrip, WidgetClose, useWidgetDragStart } from './Widget'

interface Props {
  collapsed: boolean
  onToggleCollapse: () => void
  onSend: (bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  onNotify: (text: string) => void
  /** 可选的输出端口，用于指定被测设备 */
  outputs?: DeviceInfo[]
  /** 已选输入端口，用于接收设备回传的结构 */
  inputs?: DeviceInfo[]
  /** 发送到指定输出端口；缺省时退回 onSend */
  onSendTo?: (target: string, bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  /** 弹出为独立窗口 */
  onDetach?: (position: { x: number; y: number }) => void
}

type Phase = 'idle' | 'backup' | 'send' | 'wait' | 'compare' | 'done'

interface Settings {
  channel: number
  delay: number
  timeout: number
  tolerance: number
  withDefault: boolean
  withBackup: boolean
  /** 被测设备的输出端口 id，空表示全部输出端口 */
  target: string
}

const DEFAULT_SETTINGS: Settings = {
  channel: 1,
  delay: 4,
  timeout: 60,
  tolerance: 1,
  withDefault: true,
  withBackup: true,
  target: ''
}

const ABORT = 'aborted'

/** 操作提示条 */
interface Guide {
  title: string
  action: string
  hint: string
}

/** 日志条目（结构化，渲染时按当前语言生成文案） */
type LogEntry =
  | { t: 'abort' }
  | { t: 'device'; device: string; total: number }
  | { t: 'backup-done'; state: string; size: number }
  | { t: 'round-send'; round: RoundId }
  | { t: 'sent'; count: number }
  | { t: 'round-dump'; round: RoundId; state: string; size: number }
  | { t: 'finished' }
  | { t: 'timeout'; seconds: number }
  | { t: 'send-failed' }
  | { t: 'error'; message: string }
  | { t: 'restore-packets'; packets: number }
  | { t: 'restore-done' }
  | { t: 'ignored'; message: string }

interface Texts {
  title: string
  expand: string
  collapse: string
  detachTitle: string
  paramCount: (count: number) => string
  start: string
  abort: string
  exportReport: string
  sendBackup: string
  channel: string
  interval: string
  timeout: string
  tolerance: string
  device: string
  allPorts: string
  allOutputs: (count: number) => string
  notSelectedOut: string
  noInput: string
  sendReceive: (outgoing: string, incoming: string) => string
  testDefault: string
  backupFirst: string
  mapping: (count: number, firmware: string) => string
  phaseText: Record<Phase, string>
  warnNoOut: string
  warnMulti: (count: number) => string
  warnNoIn: string
  round: Record<RoundId, string>
  backupRound: string
  status: Record<ParamStatus, string>
  onlyIssues: string
  progressParams: (sent: number, total: number) => string
  progressPackets: (packets: number, total: number) => string
  flow: string
  scope: string
  rowLine: (row: CheckRow) => string
  note: (check: ParamCheck) => string
  rest: (count: number) => string
  guideIdle: Guide
  guideBackup: (remain: number) => Guide
  guideSend: (sent: number, total: number, round: string) => Guide
  guideWait: (options: {
    round: string
    index: number
    total: number
    packets: number
    packetsTotal: number
    remain: number
  }) => Guide
  guideCompare: Guide
  guideDone: (summary: CheckSummary | null) => Guide
  log: (entry: LogEntry) => string
  notify: {
    mismatch: (count: number, device: string) => string
    passed: (count: number, device: string) => string
    timeout: string
    sendFailed: string
    restoreFailed: string
    restored: (device: string) => string
    exported: string
  }
}

const ROUND_ZH: Record<RoundId, string> = { min: '最小值', def: '默认值', max: '最大值' }
const ROUND_EN: Record<RoundId, string> = { min: 'Minimum', def: 'Default', max: 'Maximum' }

const ZH: Texts = {
  title: 'NRPN 自检',
  expand: '展开',
  collapse: '收起',
  detachTitle: '弹出为独立窗口（也可以直接把标题栏拖到主窗口之外）',
  paramCount: (count) => `${count} 参数`,
  start: '开始自检',
  abort: '中止',
  exportReport: '导出报告',
  sendBackup: '回发备份',
  channel: '通道',
  interval: '间隔 ms',
  timeout: '超时 s',
  tolerance: '容差',
  device: '被测设备',
  allPorts: '全部输出端口',
  allOutputs: (count) => `全部输出（${count} 个端口）`,
  notSelectedOut: '未选择输出端口',
  noInput: '未选择输入端口',
  sendReceive: (outgoing, incoming) => `发送：${outgoing} · 接收：${incoming}`,
  testDefault: '测试默认值',
  backupFirst: '先备份当前音色',
  mapping: (count, firmware) => `映射：${count} 参数 · 固件 ${firmware}`,
  phaseText: {
    idle: '未开始',
    backup: '请在设备上 Send Patch 备份当前音色',
    send: '正在写入参数…',
    wait: '等待设备 Send Patch',
    compare: '正在比对…',
    done: '自检完成'
  },
  warnNoOut: '未选择输出端口：无法写入参数，请先在顶部 OUT 选择被测设备',
  warnMulti: (count) => `当前有 ${count} 个输出端口，自检会同时写入全部端口；建议在「被测设备」里指定一台`,
  warnNoIn: '未选择输入端口：收不到设备 Send Patch 回传的结构',
  round: ROUND_ZH,
  backupRound: '备份',
  status: {
    ok: '一致',
    near: '近似',
    mismatch: '不一致',
    untestable: '不可测',
    nodata: '无数据'
  },
  onlyIssues: '只看异常',
  progressParams: (sent, total) => `${sent}/${total} 参数`,
  progressPackets: (packets, total) => ` · 结构包 ${packets}/${total}`,
  flow:
    '流程：备份 → 全部参数最小值 → 设备 Send Patch → 默认值 → Send Patch → 最大值 → Send Patch → 逐参数比对。' +
    '测试会改写当前音色，并可能让设备发出声音，请先降低音量。',
  scope: '读取设备回传的 Patch 结构（SysEx），目前只支持 Leviasynth（ASC51 固件）。',
  rowLine: (row) =>
    `${ROUND_ZH[row.round]}: 发 ${row.sent} → 期望 ${row.expected.join('/')}，实际 ${
      row.actual === null ? '—' : row.actual
    }`,
  note: (check) => check.note ?? '',
  rest: (count) => `其余 ${count} 条请导出报告查看。`,
  guideIdle: {
    title: '准备就绪',
    action: '确认「被测设备」是 Leviasynth，然后点击「开始自检」',
    hint: '自检会依次写入最小值 → 默认值 → 最大值，每轮之后都要你在设备上执行一次 Send Patch'
  },
  guideBackup: (remain) => ({
    title: '请在设备上操作',
    action: '执行 Send Patch：把当前音色结构发回本工具（备份）',
    hint: remain > 0 ? `正在等待设备回传结构…剩余 ${remain} 秒` : '正在等待设备回传结构…'
  }),
  guideSend: (sent, total, round) => ({
    title: '正在写入参数',
    action: `已发送 ${sent}/${total} 条 NRPN（${round}）`,
    hint: '写入期间请不要操作设备'
  }),
  guideWait: (options) => ({
    title: '请在设备上操作',
    action: `执行 Send Patch：发送「${options.round}」结构（第 ${options.index}/${options.total} 轮）`,
    hint:
      `结构包 ${options.packets}/${options.packetsTotal || '—'}` +
      (options.remain > 0 ? ` · 剩余 ${options.remain} 秒` : '')
  }),
  guideCompare: { title: '正在比对', action: '逐参数比对设备结构与发送值', hint: '' },
  guideDone: (summary) => ({
    title: '自检完成',
    action: summary
      ? `一致 ${summary.ok} · 近似 ${summary.near} · 不一致 ${summary.mismatch} · 不可测 ${summary.untestable}`
      : '',
    hint: '可导出报告；需要恢复音色请点「回发备份」'
  }),
  log: (entry) => {
    switch (entry.t) {
      case 'abort':
        return '已中止'
      case 'device':
        return `被测设备：${entry.device || '未选择'}；共 ${entry.total} 个参数，请先在设备上执行 Send Patch 备份当前音色`
      case 'backup-done':
        return `已备份：${entry.state} / ${entry.size} 字节`
      case 'round-send':
        return `发送${ROUND_ZH[entry.round]}：开始写入参数`
      case 'sent':
        return `已发送 ${entry.count} 条 NRPN，请在设备上执行 Send Patch`
      case 'round-dump':
        return `收到${ROUND_ZH[entry.round]}结构：${entry.state} / ${entry.size} 字节`
      case 'finished':
        return '测试结束：设备当前是最大值状态，可点击“回发备份”恢复音色'
      case 'timeout':
        return `等待结构超时（${entry.seconds} 秒），请确认设备已执行 Send Patch`
      case 'send-failed':
        return '发送失败：未选择输出设备'
      case 'restore-packets':
        return `回发备份：${entry.packets} 个包`
      case 'restore-done':
        return '备份结构已回发'
      case 'ignored':
        return `忽略异常包：${entry.message}`
      default:
        return `出错：${entry.message}`
    }
  },
  notify: {
    mismatch: (count, device) => `NRPN 自检：${count} 个参数不一致${device ? `（${device}）` : ''}`,
    passed: (count, device) => `NRPN 自检通过：${count} 个参数一致${device ? `（${device}）` : ''}`,
    timeout: '等待设备结构超时',
    sendFailed: '发送失败：未选择输出设备',
    restoreFailed: '回发失败：未选择输出设备',
    restored: (device) => `备份结构已回发${device ? `（${device}）` : ''}，设备会保存当前音色`,
    exported: '自检报告已导出'
  }
}

const EN: Texts = {
  title: 'NRPN self-test',
  expand: 'Expand',
  collapse: 'Collapse',
  detachTitle: 'Open in a separate window (or drag the title bar outside the main window)',
  paramCount: (count) => `${count} params`,
  start: 'Start self-test',
  abort: 'Abort',
  exportReport: 'Export report',
  sendBackup: 'Send backup',
  channel: 'Channel',
  interval: 'Interval ms',
  timeout: 'Timeout s',
  tolerance: 'Tolerance',
  device: 'Device under test',
  allPorts: 'All output ports',
  allOutputs: (count) => `All outputs (${count} ports)`,
  notSelectedOut: 'No output port selected',
  noInput: 'No input port selected',
  sendReceive: (outgoing, incoming) => `Send: ${outgoing} · Receive: ${incoming}`,
  testDefault: 'Test default values',
  backupFirst: 'Back up the current patch',
  mapping: (count, firmware) => `Mapping: ${count} params · Firmware ${firmware}`,
  phaseText: {
    idle: 'Not started',
    backup: 'Run Send Patch on the device to back up the current patch',
    send: 'Writing parameters…',
    wait: 'Waiting for the device Send Patch',
    compare: 'Comparing…',
    done: 'Self-test finished'
  },
  warnNoOut:
    'No output port selected: parameters cannot be written. Pick the device under test in OUT at the top.',
  warnMulti: (count) =>
    `${count} output ports are selected, so the self-test writes to all of them. Pick one under “Device under test”.`,
  warnNoIn: 'No input port selected: the patch structure sent by the device cannot be received.',
  round: ROUND_EN,
  backupRound: 'Backup',
  status: {
    ok: 'Match',
    near: 'Approx.',
    mismatch: 'Mismatch',
    untestable: 'Not testable',
    nodata: 'No data'
  },
  onlyIssues: 'Issues only',
  progressParams: (sent, total) => `${sent}/${total} params`,
  progressPackets: (packets, total) => ` · packets ${packets}/${total}`,
  flow:
    'Flow: backup → all parameters at minimum → Send Patch on the device → default → Send Patch → maximum → Send Patch → compare every parameter. ' +
    'The self-test overwrites the current patch and may make the device produce sound, so lower the volume first.',
  scope: 'Reads the patch structure (SysEx) sent back by the device. Only the Leviasynth (ASC51 firmware) is supported.',
  rowLine: (row) =>
    `${ROUND_EN[row.round]}: sent ${row.sent} → expected ${row.expected.join('/')}, actual ${
      row.actual === null ? '—' : row.actual
    }`,
  note: (check) =>
    check.noteState !== undefined
      ? `The ${patchStateName(check.noteState)} patch has no region for this parameter`
      : (check.note ?? ''),
  rest: (count) => `${count} more rows — export the report to see them all.`,
  guideIdle: {
    title: 'Ready',
    action: 'Make sure “Device under test” is the Leviasynth, then click “Start self-test”.',
    hint: 'The self-test writes minimum → default → maximum; after every round you need to run Send Patch on the device.'
  },
  guideBackup: (remain) => ({
    title: 'Action required on device',
    action: 'Run Send Patch: send the current patch structure back to this tool (backup).',
    hint:
      remain > 0
        ? `Waiting for the device to send the patch… ${remain}s left`
        : 'Waiting for the device to send the patch…'
  }),
  guideSend: (sent, total, round) => ({
    title: 'Writing parameters',
    action: `Sent ${sent}/${total} NRPN messages (${round})`,
    hint: 'Do not operate the device while writing.'
  }),
  guideWait: (options) => ({
    title: 'Action required on device',
    action: `Run Send Patch: send the “${options.round}” patch (round ${options.index}/${options.total})`,
    hint:
      `Packets ${options.packets}/${options.packetsTotal || '—'}` +
      (options.remain > 0 ? ` · ${options.remain}s left` : '')
  }),
  guideCompare: { title: 'Comparing', action: 'Comparing every device patch value with the sent value', hint: '' },
  guideDone: (summary) => ({
    title: 'Self-test finished',
    action: summary
      ? `Match ${summary.ok} · Approx. ${summary.near} · Mismatch ${summary.mismatch} · Not testable ${summary.untestable}`
      : '',
    hint: 'You can export the report; click “Send backup” to restore the patch.'
  }),
  log: (entry) => {
    switch (entry.t) {
      case 'abort':
        return 'Aborted'
      case 'device':
        return `Device under test: ${entry.device || 'not selected'}; ${entry.total} parameters. Run Send Patch on the device to back up the current patch.`
      case 'backup-done':
        return `Backed up: ${entry.state} / ${entry.size} bytes`
      case 'round-send':
        return `Sending ${ROUND_EN[entry.round]}: writing parameters`
      case 'sent':
        return `Sent ${entry.count} NRPN messages; now run Send Patch on the device`
      case 'round-dump':
        return `Received the ${ROUND_EN[entry.round]} patch: ${entry.state} / ${entry.size} bytes`
      case 'finished':
        return 'Self-test finished: the device now holds the maximum values. Click “Send backup” to restore the patch.'
      case 'timeout':
        return `Timed out waiting for the patch (${entry.seconds}s). Make sure Send Patch was run on the device.`
      case 'send-failed':
        return 'Send failed: no output port selected'
      case 'restore-packets':
        return `Sending backup: ${entry.packets} packets`
      case 'restore-done':
        return 'Backup sent'
      case 'ignored':
        return `Ignored malformed packet: ${entry.message}`
      default:
        return `Error: ${entry.message}`
    }
  },
  notify: {
    mismatch: (count, device) => `NRPN self-test: ${count} parameters mismatched${device ? ` (${device})` : ''}`,
    passed: (count, device) => `NRPN self-test passed: ${count} parameters match${device ? ` (${device})` : ''}`,
    timeout: 'Timed out waiting for the device patch',
    sendFailed: 'Send failed: no output port selected',
    restoreFailed: 'Restore failed: no output port selected',
    restored: (device) => `Backup sent${device ? ` (${device})` : ''}; the device saves the current patch`,
    exported: 'Self-test report exported'
  }
}

const TEXTS: Record<Lang, Texts> = { zh: ZH, en: EN }

function currentTexts(): Texts {
  return TEXTS[getLang()]
}

function loadSettings(): Settings {
  const stored = loadJSON<Partial<Settings>>(STORAGE_KEYS.nrpncheck, DEFAULT_SETTINGS)
  if (!stored || typeof stored !== 'object') return DEFAULT_SETTINGS
  return {
    channel: Math.max(1, Math.min(16, Number(stored.channel) || 1)),
    delay: Math.max(0, Math.min(100, Number(stored.delay) ?? DEFAULT_SETTINGS.delay)),
    timeout: Math.max(5, Math.min(300, Number(stored.timeout) ?? DEFAULT_SETTINGS.timeout)),
    tolerance: Math.max(0, Math.min(1024, Number(stored.tolerance) ?? 1)),
    withDefault: stored.withDefault !== false,
    withBackup: stored.withBackup !== false,
    target: typeof stored.target === 'string' ? stored.target : ''
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function NrpnSelfTestCard({
  collapsed,
  onToggleCollapse,
  onSend,
  onNotify,
  outputs,
  inputs,
  onSendTo,
  onDetach
}: Props) {
  const dragStart = useWidgetDragStart()
  const [lang, setLangState] = useState<Lang>(getLang)
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [phase, setPhase] = useState<Phase>('idle')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ sent: 0, total: 0, packets: 0, packetsTotal: 0 })
  const [logs, setLogs] = useState<{ at: string; entry: LogEntry }[]>([])
  const [checks, setChecks] = useState<ParamCheck[]>([])
  const [summary, setSummary] = useState<CheckSummary | null>(null)
  const [onlyIssues, setOnlyIssues] = useState(true)
  const [stateName, setStateName] = useState('')
  const [hasBackup, setHasBackup] = useState(false)
  /** 当前轮次，用于操作提示 */
  const [roundInfo, setRoundInfo] = useState<{
    round: RoundId | 'backup' | null
    index: number
    total: number
  }>({ round: null, index: 0, total: 0 })
  /** 等待结构时的截止时间与刷新时钟，用于倒计时提示 */
  const [waitUntil, setWaitUntil] = useState(0)
  const [tick, setTick] = useState(Date.now())

  const stopRef = useRef(false)
  const dumpsRef = useRef<Partial<Record<RoundId, RoundDump | null>>>({})
  const backupRef = useRef<RoundDump | null>(null)
  const targetsRef = useRef<ParamTarget[]>([])
  const inputNamesRef = useRef<string[]>([])

  /** 语言切换后按当前语言重新渲染文案 */
  useEffect(() => {
    const sync = (): void => setLangState(getLang())
    window.addEventListener(LANG_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(LANG_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const T = TEXTS[lang]

  useEffect(() => saveJSON(STORAGE_KEYS.nrpncheck, settings), [settings])

  const targets = useMemo(() => dumpTargets(), [])

  /** 可写入的输出端口与被测设备 */
  const ports = outputs ?? []
  const inputPorts = inputs ?? []
  const targetPort = ports.find((port) => port.id === settings.target) ?? null
  const inputNames = inputPorts.map((port) => port.name)
  inputNamesRef.current = inputNames
  const deviceLabel = targetPort
    ? targetPort.name
    : ports.length > 1
      ? T.allOutputs(ports.length)
      : ports[0]?.name ?? ''

  /** 写入时只发往被测设备，避免改到其他设备 */
  const sendBytes = (bytes: number[]): boolean => {
    if (targetPort && onSendTo) return onSendTo(targetPort.id, bytes, { silent: true })
    return onSend(bytes, { silent: true })
  }

  const remain = waitUntil > 0 ? Math.max(0, Math.ceil((waitUntil - tick) / 1000)) : 0

  const log = (entry: LogEntry): void => {
    setLogs((prev) => [{ at: new Date().toLocaleTimeString(), entry }, ...prev].slice(0, 60))
  }

  const update = (patch: Partial<Settings>): void => {
    setSettings((prev) => ({ ...prev, ...patch }))
  }

  /** 等待设备发来一个完整 Patch 结构 */
  const waitDump = (): Promise<RoundDump> =>
    new Promise((resolve, reject) => {
      const assembler = new PatchDumpAssembler()
      const timeoutMs = Math.max(5, settings.timeout) * 1000
      let off: () => void = () => {}
      let finished = false
      setWaitUntil(Date.now() + timeoutMs)
      const finish = (action: () => void): void => {
        if (finished) return
        finished = true
        setWaitUntil(0)
        window.clearTimeout(timer)
        window.clearInterval(watch)
        off()
        action()
      }
      const timer = window.setTimeout(
        () => finish(() => reject(new Error('dump-timeout'))),
        timeoutMs
      )
      const watch = window.setInterval(() => {
        setTick(Date.now())
        if (stopRef.current) finish(() => reject(new Error(ABORT)))
      }, 200)
      off = onMidiIn((bytes: number[], device?: string) => {
        // 只接受被测设备的回传，避免多台设备的音色结构互相干扰
        const accepted = inputNamesRef.current
        if (accepted.length > 0 && device) {
          const hit = accepted.some(
            (name) => name === device || device.includes(name) || name.includes(device)
          )
          if (!hit) return
        }
        const result = assembler.feed(bytes)
        if (result.status === 'complete') {
          finish(() =>
            resolve({
              patchState: result.patchState,
              payload: result.payload,
              at: new Date().toISOString()
            })
          )
          return
        }
        if (result.status === 'fragment') {
          setProgress((prev) => ({
            ...prev,
            packets: result.received,
            packetsTotal: result.total
          }))
        }
        if (result.status === 'error') log({ t: 'ignored', message: result.message })
      })
    })

  /** 把一批参数写成同一目标值并发送 */
  const sendRound = async (round: RoundId): Promise<number> => {
    const list = targetsRef.current.filter((target) =>
      round === 'def' ? target.param.d !== undefined : true
    )
    setProgress({ sent: 0, total: list.length, packets: 0, packetsTotal: 0 })
    let sent = 0
    for (const target of list) {
      if (stopRef.current) throw new Error(ABORT)
      const value =
        round === 'min' ? target.param.min : round === 'max' ? target.param.max : (target.param.d as number)
      const bytes = paramToBytes(target.param, settings.channel, value, 'nrpn')
      if (bytes) {
        if (!sendBytes(bytes)) throw new Error('send-failed')
        sent += 1
        if (sent % 10 === 0 || sent === list.length) {
          setProgress((prev) => ({ ...prev, sent }))
        }
      }
      if (settings.delay > 0) await sleep(settings.delay)
    }
    return sent
  }

  const abort = (): void => {
    stopRef.current = true
    setRunning(false)
    setPhase('idle')
    log({ t: 'abort' })
  }

  const run = async (): Promise<void> => {
    if (running) return
    stopRef.current = false
    setRunning(true)
    setChecks([])
    setSummary(null)
    setLogs([])
    dumpsRef.current = {}
    targetsRef.current = targets
    const rounds: RoundId[] = settings.withDefault ? ['min', 'def', 'max'] : ['min', 'max']
    setRoundInfo({ round: null, index: 0, total: rounds.length })

    try {
      if (settings.withBackup) {
        setPhase('backup')
        setRoundInfo({ round: 'backup', index: 0, total: rounds.length })
        log({ t: 'device', device: deviceLabel, total: targets.length })
        const dump = await waitDump()
        backupRef.current = dump
        setHasBackup(true)
        log({ t: 'backup-done', state: patchStateName(dump.patchState), size: dump.payload.length })
      }

      for (const [index, round] of rounds.entries()) {
        setRoundInfo({ round, index: index + 1, total: rounds.length })
        setPhase('send')
        log({ t: 'round-send', round })
        const sent = await sendRound(round)
        setPhase('wait')
        setProgress((prev) => ({ ...prev, sent, packets: 0, packetsTotal: 0 }))
        log({ t: 'sent', count: sent })
        const dump = await waitDump()
        dumpsRef.current[round] = dump
        setStateName(patchStateName(dump.patchState))
        log({
          t: 'round-dump',
          round,
          state: patchStateName(dump.patchState),
          size: dump.payload.length
        })
      }

      setPhase('compare')
      const report = analyzeDumps({
        targets,
        dumps: dumpsRef.current,
        tolerance: settings.tolerance
      })
      setChecks(report.checks)
      setSummary(report.summary)
      setPhase('done')
      if (settings.withBackup) log({ t: 'finished' })
      const notify = currentTexts().notify
      onNotify(
        report.summary.mismatch > 0
          ? notify.mismatch(report.summary.mismatch, deviceLabel)
          : notify.passed(report.summary.ok, deviceLabel)
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message === ABORT) {
        log({ t: 'abort' })
      } else if (message === 'dump-timeout') {
        const notify = currentTexts().notify
        log({ t: 'timeout', seconds: settings.timeout })
        onNotify(notify.timeout)
      } else if (message === 'send-failed') {
        const notify = currentTexts().notify
        log({ t: 'send-failed' })
        onNotify(notify.sendFailed)
      } else {
        log({ t: 'error', message })
      }
    } finally {
      setRunning(false)
      setPhase((prev) => (prev === 'done' ? prev : 'idle'))
    }
  }

  /** 把备份结构回发给设备 */
  const restore = async (): Promise<void> => {
    const backup = backupRef.current
    if (!backup) return
    const frames = encodePatchFrames(backup.payload, { patchState: backup.patchState })
    log({ t: 'restore-packets', packets: frames.length })
    for (const frame of frames) {
      if (!sendBytes(frame)) {
        onNotify(currentTexts().notify.restoreFailed)
        return
      }
      await sleep(Math.max(8, settings.delay * 4))
    }
    onNotify(currentTexts().notify.restored(deviceLabel))
    log({ t: 'restore-done' })
  }

  const exportReport = async (): Promise<void> => {
    if (!summary) return
    const payload = {
      type: 'leviasynth-nrpn-self-test',
      at: new Date().toISOString(),
      firmware: DUMP_MAP_SOURCE,
      patchState: stateName,
      device: { output: targetPort?.name ?? deviceLabel, inputs: inputNames },
      settings,
      summary,
      rounds: Object.fromEntries(
        (Object.keys(dumpsRef.current) as RoundId[]).map((round) => {
          const dump = dumpsRef.current[round]
          return [round, dump ? { patchState: dump.patchState, size: dump.payload.length, at: dump.at } : null]
        })
      ),
      params: checks.map((check) => ({
        name: check.name,
        group: check.group,
        address: check.address,
        bank: check.bank,
        offset: check.offset,
        status: check.status,
        note: T.note(check),
        rounds: check.rows.map((row) => ({
          round: row.round,
          sent: row.sent,
          expected: row.expected,
          actual: row.actual,
          diff: row.diff
        }))
      }))
    }
    const ok = await saveTextFile('leviasynth-nrpn-self-test.json', JSON.stringify(payload, null, 2), 'json')
    if (ok) onNotify(currentTexts().notify.exported)
  }

  const issues = checks.filter((check) => check.status !== 'ok' && check.status !== 'untestable')
  const visible = onlyIssues ? issues : checks
  const phaseText = T.phaseText[phase]

  /** 设备相关问题提示 */
  const deviceWarnings: string[] = []
  if (ports.length === 0) deviceWarnings.push(T.warnNoOut)
  if (ports.length > 1 && !targetPort) deviceWarnings.push(T.warnMulti(ports.length))
  if (inputPorts.length === 0) deviceWarnings.push(T.warnNoIn)

  const roundName =
    roundInfo.round === 'backup'
      ? T.backupRound
      : roundInfo.round
        ? T.round[roundInfo.round]
        : ''

  /** 当前必须让用户在设备上完成的操作 */
  const guide: Guide =
    phase === 'backup'
      ? T.guideBackup(remain)
      : phase === 'send'
        ? T.guideSend(progress.sent, progress.total, roundName)
        : phase === 'wait'
          ? T.guideWait({
              round: roundName,
              index: roundInfo.index,
              total: roundInfo.total,
              packets: progress.packets,
              packetsTotal: progress.packetsTotal,
              remain
            })
          : phase === 'compare'
            ? T.guideCompare
            : phase === 'done'
              ? T.guideDone(summary)
              : T.guideIdle

  return (
    <div className="msg-card rd-card" style={{ ['--tone' as string]: 'var(--c-cc)' }}>
      <header className="msg-card-head">
        <button
          type="button"
          className="collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? T.expand : T.collapse}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <span className="tone-dot" />
        <div className="msg-heading is-draggable" onPointerDown={dragStart ?? undefined} title={guide.action}>
          <DragGrip />
          <h2>{T.title}</h2>
          <span className="msg-short">{running ? phaseText : 'DUMP'}</span>
        </div>
        <div className="msg-card-tools">
          <span className={`rd-count mono${running ? ' is-live' : ''}`}>
            {summary ? `${summary.ok}/${summary.total}` : T.paramCount(targets.length)}
          </span>
          {onDetach && (
            <button
              type="button"
              className="text-btn"
              title={T.detachTitle}
              onClick={() => onDetach({ x: window.screenX + 180, y: window.screenY + 140 })}
            >
              ↗
            </button>
          )}
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="timed-body rd-body">
          <div className="rd-toolbar">
            <div className="timed-actions">
              {!running ? (
                <button type="button" className="rec-btn" onClick={() => void run()}>
                  {T.start}
                </button>
              ) : (
                <button type="button" className="rec-btn is-stop" onClick={abort}>
                  {T.abort}
                </button>
              )}
              <button type="button" className="text-btn" disabled={running || !summary} onClick={() => void exportReport()}>
                {T.exportReport}
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={running || !hasBackup}
                onClick={() => void restore()}
              >
                {T.sendBackup}
              </button>
            </div>
            <div className="timed-actions">
              <label className="timed-field">
                <span>{T.channel}</span>
                <input
                  className="timed-input mono"
                  type="number"
                  min={1}
                  max={16}
                  value={settings.channel}
                  disabled={running}
                  onChange={(event) => update({ channel: Math.max(1, Math.min(16, Number(event.target.value) || 1)) })}
                />
              </label>
              <label className="timed-field">
                <span>{T.interval}</span>
                <input
                  className="timed-input mono"
                  type="number"
                  min={0}
                  max={100}
                  value={settings.delay}
                  disabled={running}
                  onChange={(event) => update({ delay: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })}
                />
              </label>
              <label className="timed-field">
                <span>{T.timeout}</span>
                <input
                  className="timed-input mono"
                  type="number"
                  min={5}
                  max={300}
                  value={settings.timeout}
                  disabled={running}
                  onChange={(event) => update({ timeout: Math.max(5, Math.min(300, Number(event.target.value) || 5)) })}
                />
              </label>
              <label className="timed-field">
                <span>{T.tolerance}</span>
                <input
                  className="timed-input mono"
                  type="number"
                  min={0}
                  max={1024}
                  value={settings.tolerance}
                  disabled={running}
                  onChange={(event) => update({ tolerance: Math.max(0, Math.min(1024, Number(event.target.value) || 0)) })}
                />
              </label>
            </div>
          </div>

          <div className="timed-actions ts-device">
            <label className="timed-field">
              <span>{T.device}</span>
              <select
                className="timed-input"
                value={targetPort ? targetPort.id : ''}
                disabled={running || ports.length === 0}
                onChange={(event) => update({ target: event.target.value })}
              >
                <option value="">{T.allPorts}</option>
                {ports.map((port) => (
                  <option key={port.id} value={port.id}>
                    {port.name}
                  </option>
                ))}
              </select>
            </label>
            <span className="ts-detail mono">
              {T.sendReceive(
                deviceLabel || T.notSelectedOut,
                inputNames.length > 0 ? inputNames.join(' / ') : T.noInput
              )}
            </span>
          </div>

          <div className={`ts-guide is-${phase}`}>
            <div className="ts-guide-head">
              <span className="ts-guide-title">{guide.title}</span>
              {remain > 0 && <span className="rd-tag ts-result is-warn mono">{remain}s</span>}
            </div>
            <div className="ts-guide-action">{guide.action}</div>
            {guide.hint && <div className="ts-guide-hint">{guide.hint}</div>}
          </div>

          {deviceWarnings.map((text) => (
            <div className="ts-guide-warn" key={text}>
              ⚠ {text}
            </div>
          ))}

          <div className="timed-actions">
            <label className="timed-field">
              <input
                type="checkbox"
                checked={settings.withDefault}
                disabled={running}
                onChange={(event) => update({ withDefault: event.target.checked })}
              />
              <span>{T.testDefault}</span>
            </label>
            <label className="timed-field">
              <input
                type="checkbox"
                checked={settings.withBackup}
                disabled={running}
                onChange={(event) => update({ withBackup: event.target.checked })}
              />
              <span>{T.backupFirst}</span>
            </label>
            <span className="ts-detail mono">{T.mapping(targets.length, DUMP_MAP_SOURCE)}</span>
          </div>

          <div className="ts-selftest">
            <div className="ts-selftest-head">
              <span className={`rd-tag ts-result is-${phase === 'done' ? 'pass' : 'warn'}`}>{phaseText}</span>
              <span className="mono">
                {T.progressParams(progress.sent, progress.total)}
                {progress.packetsTotal > 0
                  ? T.progressPackets(progress.packets, progress.packetsTotal)
                  : ''}
                {stateName ? ` · ${stateName}` : ''}
              </span>
            </div>
            {summary && (
              <div className="ts-selftest-row">
                <span className="rd-tag ts-result is-pass mono">
                  {T.status.ok} {summary.ok}
                </span>
                <span className="rd-tag ts-result is-warn mono">
                  {T.status.near} {summary.near}
                </span>
                <span className="rd-tag ts-result is-fail mono">
                  {T.status.mismatch} {summary.mismatch}
                </span>
                <span className="rd-tag ts-result mono">
                  {T.status.untestable} {summary.untestable}
                </span>
                <label className="timed-field">
                  <input
                    type="checkbox"
                    checked={onlyIssues}
                    onChange={(event) => setOnlyIssues(event.target.checked)}
                  />
                  <span>{T.onlyIssues}</span>
                </label>
              </div>
            )}
            {logs.length === 0 && (
              <>
                <div className="ts-detail">{T.flow}</div>
                <div className="ts-detail">{T.scope}</div>
              </>
            )}
            {logs.map((item, index) => (
              <div className="ts-detail mono" key={`${index}-${item.at}`}>
                {`${item.at} ${T.log(item.entry)}`}
              </div>
            ))}
          </div>

          {visible.length > 0 && (
            <div className="rd-list ts-list">
              {visible.slice(0, 200).map((check) => (
                <div key={check.key} className={`ts-row is-${check.status === 'ok' ? 'pass' : check.status === 'near' ? 'active' : 'fail'}`}>
                  <div className="ts-row-head">
                    <span className="ts-index mono">{check.offset ?? '—'}</span>
                    <span className="rd-tag ts-result mono">{T.status[check.status]}</span>
                    <span className="mono">
                      {check.group} / {check.name}
                    </span>
                    <span className="ts-detail mono">{check.address}</span>
                  </div>
                  <div className="ts-detail mono">
                    {check.rows.map((row) => T.rowLine(row)).join(' · ')}
                    {T.note(check) ? ` · ${T.note(check)}` : ''}
                  </div>
                </div>
              ))}
              {visible.length > 200 && (
                <div className="ts-detail mono">{T.rest(visible.length - 200)}</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
