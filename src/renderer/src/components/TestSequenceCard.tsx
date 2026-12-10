import { useEffect, useMemo, useRef, useState } from 'react'
import { saveTextFile } from '../lib/files'
import { onMidiIn } from '../lib/midiBus'
import { parseHexInput, toHex } from '../lib/midi'
import { LEVIASYNTH_PROFILE, paramAddress, selfCheckProfile } from '../lib/profiles'
import type { ProfileSelfCheckReport } from '../lib/profiles'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import { DragGrip, WidgetClose, useWidgetDragStart } from './Widget'

interface Props {
  collapsed: boolean
  onToggleCollapse: () => void
  onSend: (bytes: number[], options?: { silent?: boolean; log?: boolean }) => boolean
  onNotify: (text: string) => void
}

type StepKind = 'note' | 'cc' | 'pc' | 'sysex' | 'wait' | 'expect'

interface Step {
  id: string
  kind: StepKind
  channel: number
  v1: number
  v2: number
  hold: number
  hex: string
  timeout: number
  delay: number
}

interface StepResult {
  status: 'pass' | 'fail' | 'skip'
  detail: string
}

const STEP_LABELS: Record<StepKind, string> = {
  note: 'Note',
  cc: 'CC',
  pc: 'Program',
  sysex: 'SysEx',
  wait: '等待',
  expect: '断言'
}

const DEFAULT_STEPS: Step[] = [
  { id: 's1', kind: 'note', channel: 1, v1: 60, v2: 100, hold: 120, hex: '', timeout: 800, delay: 20 },
  { id: 's2', kind: 'cc', channel: 1, v1: 74, v2: 64, hold: 0, hex: '', timeout: 800, delay: 20 },
  { id: 's3', kind: 'wait', channel: 1, v1: 200, v2: 0, hold: 0, hex: '', timeout: 800, delay: 0 },
  { id: 's4', kind: 'expect', channel: 1, v1: 0, v2: 0, hold: 0, hex: 'B0 4A 40', timeout: 800, delay: 0 }
]

function newId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
}

function loadSteps(): Step[] {
  const stored = loadJSON<unknown>(STORAGE_KEYS.testseq, null)
  if (!Array.isArray(stored) || stored.length === 0) return DEFAULT_STEPS
  return stored
    .filter((item): item is Partial<Step> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : newId(),
      kind: (['note', 'cc', 'pc', 'sysex', 'wait', 'expect'] as StepKind[]).includes(item.kind as StepKind)
        ? (item.kind as StepKind)
        : 'note',
      channel: typeof item.channel === 'number' ? item.channel : 1,
      v1: typeof item.v1 === 'number' ? item.v1 : 60,
      v2: typeof item.v2 === 'number' ? item.v2 : 100,
      hold: typeof item.hold === 'number' ? item.hold : 120,
      hex: typeof item.hex === 'string' ? item.hex : '',
      timeout: typeof item.timeout === 'number' ? item.timeout : 800,
      delay: typeof item.delay === 'number' ? item.delay : 20
    }))
}

function sameBytes(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function stepBytes(step: Step): { bytes: number[]; error: string | null } {
  const status = 0xb0 | (Math.max(1, Math.min(16, step.channel)) - 1)
  if (step.kind === 'cc') return { bytes: [status, step.v1 & 0x7f, step.v2 & 0x7f], error: null }
  if (step.kind === 'pc') return { bytes: [0xc0 | (status & 0x0f), step.v1 & 0x7f], error: null }
  if (step.kind === 'note') {
    return {
      bytes: [0x90 | (status & 0x0f), step.v1 & 0x7f, step.v2 & 0x7f],
      error: null
    }
  }
  if (step.kind === 'sysex' || step.kind === 'expect') return parseHexInput(step.hex, true)
  return { bytes: [], error: null }
}

export function TestSequenceCard({ collapsed, onToggleCollapse, onSend, onNotify }: Props) {
  const dragStart = useWidgetDragStart()
  const [steps, setSteps] = useState<Step[]>(loadSteps)
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<Record<string, StepResult>>({})
  const [currentId, setCurrentId] = useState('')
  const [selfCheck, setSelfCheck] = useState<ProfileSelfCheckReport | null>(null)

  const stopRef = useRef(false)

  useEffect(() => saveJSON(STORAGE_KEYS.testseq, steps), [steps])

  const update = (id: string, patch: Partial<Step>) => {
    setSteps((prev) => prev.map((step) => (step.id === id ? { ...step, ...patch } : step)))
  }

  const addStep = (kind: StepKind) => {
    setSteps((prev) => [
      ...prev,
      {
        id: newId(),
        kind,
        channel: 1,
        v1: kind === 'note' ? 60 : kind === 'cc' ? 1 : kind === 'wait' ? 200 : 0,
        v2: kind === 'note' ? 100 : kind === 'cc' ? 64 : 0,
        hold: kind === 'note' ? 120 : 0,
        hex: '',
        timeout: 800,
        delay: 20
      }
    ])
  }

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= steps.length) return
    setSteps((prev) => {
      const next = [...prev]
      const temp = next[index]
      next[index] = next[target]
      next[target] = temp
      return next
    })
  }

  const remove = (id: string) => {
    setSteps((prev) => prev.filter((step) => step.id !== id))
  }

  const stop = () => {
    stopRef.current = true
    setRunning(false)
    setCurrentId('')
  }

  const run = async () => {
    if (running) return
    stopRef.current = false
    setRunning(true)
    setResults({})
    const next: Record<string, StepResult> = {}

    for (let index = 0; index < steps.length; index += 1) {
      if (stopRef.current) break
      const step = steps[index]
      setCurrentId(step.id)
      if (step.delay > 0) await sleep(step.delay)
      if (stopRef.current) break

      if (step.kind === 'wait') {
        next[step.id] = { status: 'pass', detail: `等待 ${step.v1} ms` }
        await sleep(Math.max(0, step.v1))
        setResults({ ...next })
        continue
      }

      if (step.kind === 'expect') {
        const parsed = parseHexInput(step.hex, true)
        if (parsed.error || parsed.bytes.length === 0) {
          next[step.id] = { status: 'fail', detail: parsed.error ?? '期望字节为空' }
          setResults({ ...next })
          continue
        }
        const expected = parsed.bytes
        const started = performance.now()
        const matched = await new Promise<boolean>((resolve) => {
          let off: () => void = () => {}
          const timer = window.setTimeout(() => {
            off()
            resolve(false)
          }, Math.max(50, step.timeout))
          off = onMidiIn((bytes) => {
            if (!sameBytes(bytes, expected)) return
            window.clearTimeout(timer)
            off()
            resolve(true)
          })
        })
        const cost = Math.round(performance.now() - started)
        next[step.id] = matched
          ? { status: 'pass', detail: `收到匹配消息（${cost} ms）` }
          : { status: 'fail', detail: `${step.timeout} ms 内未收到 ${toHex(expected)}` }
        setResults({ ...next })
        continue
      }

      const { bytes, error } = stepBytes(step)
      if (error) {
        next[step.id] = { status: 'fail', detail: error }
        setResults({ ...next })
        continue
      }
      const ok = onSend(bytes, { silent: true, log: true })
      if (!ok) {
        next[step.id] = { status: 'fail', detail: '发送失败：未选择输出设备' }
        setResults({ ...next })
        stopRef.current = true
        setRunning(false)
        setCurrentId('')
        onNotify('测试中止：未选择输出设备')
        return
      }
      if (step.kind === 'note' && step.hold > 0) {
        await sleep(step.hold)
        onSend([0x80 | (bytes[0] & 0x0f), bytes[1], 0], { silent: true, log: true })
      }
      next[step.id] = { status: 'pass', detail: step.kind === 'note' ? toHex(bytes) + ' +off' : toHex(bytes) }
      setResults({ ...next })
    }

    if (!stopRef.current) onNotify('测试序列执行完成')
    setRunning(false)
    setCurrentId('')
  }

  const summary = useMemo(() => {
    const list = Object.values(results)
    return {
      total: steps.length,
      done: list.length,
      passed: list.filter((item) => item.status === 'pass').length,
      failed: list.filter((item) => item.status === 'fail').length
    }
  }, [results, steps.length])

  const runSelfCheck = () => {
    const report = selfCheckProfile(LEVIASYNTH_PROFILE)
    setSelfCheck(report)
    if (report.failures.length === 0) {
      onNotify(
        `LS-NRPN 自检通过：${report.total} 个参数 / ${report.samples} 个采样点${
          report.warnings.length > 0 ? `，${report.warnings.length} 个协议上限提示` : ''
        }`
      )
    } else {
      onNotify(`LS-NRPN 自检发现 ${report.failures.length} 个不一致`)
    }
  }

  const exportReport = async (format: 'json' | 'md') => {
    if (format === 'json') {
      const payload = {
        type: 'midi-test-sequence',
        at: new Date().toISOString(),
        summary,
        selfCheck,
        steps: steps.map((step) => ({
          ...step,
          bytes: step.kind === 'expect' || step.kind === 'sysex' ? undefined : stepBytes(step).bytes,
          result: results[step.id] ?? null
        }))
      }
      const ok = await saveTextFile('midi-test-report.json', JSON.stringify(payload, null, 2), 'json')
      if (ok) onNotify('测试报告已导出')
      return
    }

    const lines = [
      '# MIDI 测试报告',
      '',
      `- 时间：${new Date().toLocaleString()}`,
      `- 步骤：${summary.total}，已执行：${summary.done}，通过：${summary.passed}，失败：${summary.failed}`,
      '',
      '| # | 类型 | 目标 | 结果 | 说明 |',
      '| --- | --- | --- | --- | --- |'
    ]
    steps.forEach((step, index) => {
      const target =
        step.kind === 'note'
          ? `Ch${step.channel} Note ${step.v1} Vel ${step.v2}`
          : step.kind === 'cc'
            ? `Ch${step.channel} CC${step.v1}=${step.v2}`
            : step.kind === 'pc'
              ? `Ch${step.channel} PC${step.v1}`
              : step.kind === 'wait'
                ? `${step.v1} ms`
                : step.hex
      const result = results[step.id]
      lines.push(
        `| ${index + 1} | ${STEP_LABELS[step.kind]} | ${target} | ${
          result ? (result.status === 'pass' ? '通过' : '失败') : '未执行'
        } | ${result?.detail ?? ''} |`
      )
    })
    const ok = await saveTextFile('midi-test-report.md', lines.join('\n'), 'csv')
    if (ok) onNotify('测试报告已导出')
  }

  return (
    <div className="msg-card rd-card" style={{ ['--tone' as string]: 'var(--c-cc)' }}>
      <header className="msg-card-head">
        <button
          type="button"
          className="collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? '展开' : '收起'}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        <span className="tone-dot" />
        <div className="msg-heading is-draggable" onPointerDown={dragStart ?? undefined}>
          <DragGrip />
          <h2>测试序列</h2>
          <span className="msg-short">TEST</span>
        </div>
        <div className="msg-card-tools">
          <span className={`rd-count mono${running ? ' is-live' : ''}`}>
            {summary.passed}/{summary.total}
          </span>
          <WidgetClose />
        </div>
      </header>

      {!collapsed && (
        <div className="timed-body rd-body">
          <div className="rd-toolbar">
            <div className="timed-actions">
              {!running ? (
                <button type="button" className="rec-btn" onClick={() => void run()}>
                  运行
                </button>
              ) : (
                <button type="button" className="rec-btn is-stop" onClick={stop}>
                  停止
                </button>
              )}
              <button
                type="button"
                className="text-btn"
                onClick={() => void exportReport('json')}
                disabled={summary.done === 0}
              >
                导出 JSON
              </button>
              <button
                type="button"
                className="text-btn"
                onClick={() => void exportReport('md')}
                disabled={summary.done === 0}
              >
                导出 MD
              </button>
              <button type="button" className="text-btn" disabled={running} onClick={runSelfCheck}>
                LS-NRPN 自检
              </button>
            </div>
            <div className="timed-actions">
              {(['note', 'cc', 'pc', 'sysex', 'wait', 'expect'] as StepKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className="text-btn"
                  disabled={running}
                  onClick={() => addStep(kind)}
                >
                  +{STEP_LABELS[kind]}
                </button>
              ))}
            </div>
          </div>

          {selfCheck && (
            <div className="ts-selftest">
              <div className="ts-selftest-head">
                <span
                  className={`rd-tag ts-result is-${selfCheck.failures.length === 0 ? 'pass' : 'fail'}`}
                >
                  {selfCheck.failures.length === 0 ? '通过' : `${selfCheck.failures.length} 个失败`}
                </span>
                <span className="mono">
                  {selfCheck.name} · {selfCheck.total} 参数 / {selfCheck.samples} 采样点
                  {selfCheck.warnings.length > 0 ? ` · ${selfCheck.warnings.length} 个上限提示` : ''}
                </span>
                <button type="button" className="text-btn" onClick={() => setSelfCheck(null)}>
                  清除
                </button>
              </div>
              {[...selfCheck.failures, ...selfCheck.warnings].map((item, index) => (
                <div className="ts-selftest-row" key={`${item.level}-${index}`}>
                  <span className={`rd-tag ts-result is-${item.level === 'fail' ? 'fail' : 'warn'}`}>
                    {item.level === 'fail' ? '失败' : '提示'}
                  </span>
                  <span className="mono">
                    {item.param.g} / {item.param.n}
                  </span>
                  <span className="mono">{paramAddress(item.param)}</span>
                  <span className="mono">
                    {item.value} → 期望 {item.expected}，实际 {item.actual}
                  </span>
                  <span className="ts-detail">{item.reason}</span>
                </div>
              ))}
              {selfCheck.failures.length === 0 && selfCheck.warnings.length === 0 && (
                <div className="ts-detail">全部参数编码与固件解码一致。</div>
              )}
            </div>
          )}

          <div className="rd-list ts-list">
            {steps.map((step, index) => {
              const result = results[step.id]
              const active = currentId === step.id
              return (
                <div
                  key={step.id}
                  className={`ts-row${active ? ' is-active' : ''}${result ? ` is-${result.status}` : ''}`}
                >
                  <div className="ts-row-head">
                    <span className="ts-index mono">{index + 1}</span>
                    <select
                      className="timed-input"
                      value={step.kind}
                      disabled={running}
                      onChange={(event) => update(step.id, { kind: event.target.value as StepKind })}
                    >
                      {(Object.keys(STEP_LABELS) as StepKind[]).map((kind) => (
                        <option key={kind} value={kind}>
                          {STEP_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                    {step.kind !== 'wait' && step.kind !== 'sysex' && step.kind !== 'expect' && (
                      <input
                        className="timed-input mono ts-ch"
                        type="number"
                        min={1}
                        max={16}
                        value={step.channel}
                        disabled={running}
                        onChange={(event) =>
                          update(step.id, {
                            channel: Math.max(1, Math.min(16, Number(event.target.value) || 1))
                          })
                        }
                        title="通道"
                      />
                    )}
                    <button
                      type="button"
                      className="text-btn"
                      disabled={running || index === 0}
                      onClick={() => move(index, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="text-btn"
                      disabled={running || index === steps.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="text-btn"
                      disabled={running}
                      onClick={() => remove(step.id)}
                    >
                      ×
                    </button>
                  </div>

                  <div className="ts-row-body">
                    {(step.kind === 'note' || step.kind === 'cc' || step.kind === 'pc') && (
                      <>
                        <label className="timed-field">
                          <span>{step.kind === 'note' ? 'note' : step.kind === 'cc' ? 'CC' : 'PC'}</span>
                          <input
                            className="timed-input mono"
                            type="number"
                            min={0}
                            max={127}
                            value={step.v1}
                            disabled={running}
                            onChange={(event) =>
                              update(step.id, { v1: Math.max(0, Math.min(127, Number(event.target.value) || 0)) })
                            }
                          />
                        </label>
                        {step.kind !== 'pc' && (
                          <label className="timed-field">
                            <span>{step.kind === 'note' ? '力度' : '值'}</span>
                            <input
                              className="timed-input mono"
                              type="number"
                              min={0}
                              max={127}
                              value={step.v2}
                              disabled={running}
                              onChange={(event) =>
                                update(step.id, { v2: Math.max(0, Math.min(127, Number(event.target.value) || 0)) })
                              }
                            />
                          </label>
                        )}
                        {step.kind === 'note' && (
                          <label className="timed-field">
                            <span>时长 ms</span>
                            <input
                              className="timed-input mono"
                              type="number"
                              min={0}
                              max={10000}
                              value={step.hold}
                              disabled={running}
                              onChange={(event) =>
                                update(step.id, { hold: Math.max(0, Math.min(10000, Number(event.target.value) || 0)) })
                              }
                            />
                          </label>
                        )}
                      </>
                    )}

                    {step.kind === 'wait' && (
                      <label className="timed-field">
                        <span>等待 ms</span>
                        <input
                          className="timed-input mono"
                          type="number"
                          min={0}
                          max={10000}
                          value={step.v1}
                          disabled={running}
                          onChange={(event) =>
                            update(step.id, { v1: Math.max(0, Math.min(10000, Number(event.target.value) || 0)) })
                          }
                        />
                      </label>
                    )}

                    {(step.kind === 'sysex' || step.kind === 'expect') && (
                      <input
                        className="timed-input rd-search mono"
                        placeholder={step.kind === 'sysex' ? 'F0 7E 06 01 F7' : '期望收到的字节，如 B0 4A 40'}
                        value={step.hex}
                        disabled={running}
                        onChange={(event) => update(step.id, { hex: event.target.value })}
                      />
                    )}

                    {step.kind === 'expect' && (
                      <label className="timed-field">
                        <span>超时 ms</span>
                        <input
                          className="timed-input mono"
                          type="number"
                          min={50}
                          max={10000}
                          value={step.timeout}
                          disabled={running}
                          onChange={(event) =>
                            update(step.id, {
                              timeout: Math.max(50, Math.min(10000, Number(event.target.value) || 50))
                            })
                          }
                        />
                      </label>
                    )}

                    <label className="timed-field">
                      <span>延迟 ms</span>
                      <input
                        className="timed-input mono"
                        type="number"
                        min={0}
                        max={5000}
                        value={step.delay}
                        disabled={running}
                        onChange={(event) =>
                          update(step.id, { delay: Math.max(0, Math.min(5000, Number(event.target.value) || 0)) })
                        }
                      />
                    </label>

                    {result && (
                      <span className={`rd-tag ts-result is-${result.status}`} title={result.detail}>
                        {result.status === 'pass' ? '通过' : '失败'}
                      </span>
                    )}
                  </div>

                  {result && <div className="ts-detail mono">{result.detail}</div>}
                </div>
              )
            })}
            {steps.length === 0 && <div className="timed-hint">点击上方按钮添加步骤</div>}
          </div>

          <div className="timed-hint">
            按顺序执行：Note/CC/PC/SysEx 发送，「等待」暂停，「断言」在超时内收到完全匹配的输入字节即通过。「断言」用于匹配设备主动发出的消息（例如转动设备旋钮、按键时设备输出的 CC/Note）；设备收到外部消息后不会原样回发，若要测发送-回传需接物理 OUT→IN 回环。LS-NRPN 自检不需要连接设备，按固件解码规则校验参数表的 NRPN 编码。
          </div>
        </div>
      )}
    </div>
  )
}
