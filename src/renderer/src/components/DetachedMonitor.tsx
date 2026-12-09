import { useCallback, useEffect, useRef, useState } from 'react'
import { useMidi } from '../hooks/useMidi'
import { parseBytes, PIANO_LOWEST_NOTE } from '../lib/midi'
import type { LogEntry } from '../lib/midi'
import { exportLogEntries } from '../lib/logExport'
import { DeviceBar } from './DeviceBar'
import { MonitorCard } from './Monitor'

const MAX_LOG = 1000

interface DetachedMonitorProps {
  dir: 'in' | 'out'
}

export function DetachedMonitor({ dir }: DetachedMonitorProps) {
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [paused, setPaused] = useState(false)
  const [monitoring, setMonitoring] = useState(false)

  const entryId = useRef(1)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const handleInbound = useCallback(
    (bytes: number[]) => {
      if (dir !== 'in' || pausedRef.current) return
      const entry: LogEntry = {
        id: entryId.current++,
        time: Date.now(),
        dir: 'in',
        bytes,
        parsed: parseBytes(bytes)
      }
      setEntries((prev) => {
        const next = [...prev, entry]
        return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next
      })
    },
    [dir]
  )

  const midi = useMidi(handleInbound, { storageKey: `midi-studio.devices.monitor.${dir}` })

  // 输出监视器继续镜像主窗口的发送记录；输入监视器使用自身选择的输入设备独立记录。
  useEffect(() => {
    if (dir !== 'out') return
    const api = window.api
    if (!api) return

    const off = api.onMonitorState((payload) => {
      setPaused(payload.paused)
      setMonitoring(payload.monitoring)
      if (payload.type === 'append') {
        const incoming = (payload.entries ?? []) as LogEntry[]
        if (incoming.length === 0) return
        setEntries((prev) => {
          const next = [...prev, ...incoming]
          return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next
        })
      } else if (payload.type === 'snapshot') {
        setEntries((payload.entries ?? []) as LogEntry[])
      }
    })

    api.requestMonitorState()
    return off
  }, [dir])

  const localMonitoring =
    dir === 'in' ? midi.status === 'ready' && midi.selectedInputIds.length > 0 : monitoring

  const togglePause = (): void => {
    if (dir === 'in') {
      setPaused((value) => !value)
      return
    }
    window.api?.sendMonitorControl(dir, 'pause')
  }

  const clear = (): void => {
    setEntries([])
    if (dir === 'out') window.api?.sendMonitorControl(dir, 'clear')
  }

  return (
    <div className="detached detached--monitor">
      <DeviceBar
        compact
        mode={dir}
        status={midi.status}
        inputs={midi.inputs}
        outputs={midi.outputs}
        selectedInputIds={midi.selectedInputIds}
        outputTargets={midi.outputTargets}
        onInputsChange={midi.setSelectedInputIds}
        onOutputChange={midi.setOutputTargets}
        onSelectAllInputs={midi.selectAllInputs}
      />
      <MonitorCard
        dir={dir}
        entries={entries}
        paused={paused}
        monitoring={localMonitoring}
        collapsed={false}
        height={0}
        keyBaseNote={PIANO_LOWEST_NOTE}
        fillWindow
        onTogglePause={togglePause}
        onClear={clear}
        onToggleCollapse={() => undefined}
        onResize={() => undefined}
        onExport={(kind) => {
          void exportLogEntries(entries, kind)
        }}
        onResend={(bytes) => {
          midi.send(bytes)
        }}
        onDock={() => window.api?.recallMonitor(dir)}
      />
    </div>
  )
}
