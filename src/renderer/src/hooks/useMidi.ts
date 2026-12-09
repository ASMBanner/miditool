import { useCallback, useEffect, useRef, useState } from 'react'
import { loadJSON, saveJSON, STORAGE_KEYS } from '../lib/storage'
import {
  isVirtualPortName,
  isVirtualTarget,
  normalizeVirtualPorts,
  virtualPortIndex,
  virtualTargetLabel
} from '../lib/virtualPorts'
import type { VirtualPorts } from '../lib/virtualPorts'

export type MidiStatus = 'unsupported' | 'requesting' | 'ready' | 'denied'

export interface DeviceInfo {
  id: string
  name: string
}

interface StoredDevices {
  inputIds: string[]
  outputTargets?: string[]
  /** 1.0.12 及更早版本保存的单个输出目标 */
  outputTarget?: string
}

export interface MidiApi {
  status: MidiStatus
  inputs: DeviceInfo[]
  outputs: DeviceInfo[]
  selectedInputIds: string[]
  /** 输出目标列表：设备 id，可包含 'virtual'（虚拟端口）与 'all'（全部输出） */
  outputTargets: string[]
  selectedOutputNames: string[]
  virtualReady: boolean
  /** 当前配置的虚拟端口数量（输出/输入） */
  virtualPorts: VirtualPorts
  setSelectedInputIds: (ids: string[]) => void
  setOutputTargets: (targets: string[]) => void
  selectAllInputs: () => void
  /** 应用并持久化虚拟端口数量，返回主进程实际创建结果 */
  applyVirtualPorts: (outputs: number, inputs: number) => Promise<{
    ok: boolean
    outputs: number
    inputs: number
  }>
  send: (bytes: number[]) => number
  /** 发送到指定目标（'virtual' | 'virtual:N' | 'all' | 设备 id），用于输出空间路由 */
  sendTo: (target: string, bytes: number[]) => number
  /** 发送到多个目标，返回成功的发送次数 */
  sendToMany: (targets: string[], bytes: number[]) => number
}

function deviceName(device: MIDIInput | MIDIOutput): string {
  const name = device.name?.trim()
  if (name) return name
  const manufacturer = device.manufacturer?.trim()
  return manufacturer ? `${manufacturer} 设备` : '未命名设备'
}

interface UseMidiOptions {
  storageKey?: string
}

/** 读取输出目标；兼容旧版本的单个 outputTarget 字段 */
function loadStoredOutputs(stored: StoredDevices): string[] {
  if (Array.isArray(stored.outputTargets)) {
    return Array.from(
      new Set(
        stored.outputTargets.filter(
          (value): value is string => typeof value === 'string' && value.length > 0
        )
      )
    )
  }
  const legacy = stored.outputTarget
  return typeof legacy === 'string' && legacy !== 'none' ? [legacy] : []
}

export function useMidi(
  onInbound: (bytes: number[], device?: string) => void,
  options?: UseMidiOptions
): MidiApi {
  const storageKey = options?.storageKey ?? STORAGE_KEYS.devices
  const stored = loadJSON<StoredDevices>(storageKey, {
    inputIds: []
  })

  const [status, setStatus] = useState<MidiStatus>('requesting')
  const [access, setAccess] = useState<MIDIAccess | null>(null)
  const [inputs, setInputs] = useState<DeviceInfo[]>([])
  const [outputs, setOutputs] = useState<DeviceInfo[]>([])
  const [selectedInputIds, setSelectedInputIdsState] = useState<string[]>(stored.inputIds ?? [])
  const [outputTargets, setOutputTargetsState] = useState<string[]>(() =>
    loadStoredOutputs(stored)
  )
  const [virtualReady, setVirtualReady] = useState(false)
  const [virtualPorts, setVirtualPortsState] = useState<VirtualPorts>(() =>
    normalizeVirtualPorts(loadJSON<Partial<VirtualPorts>>(STORAGE_KEYS.virtualPorts, {}))
  )

  const accessRef = useRef<MIDIAccess | null>(null)
  const inboundRef = useRef(onInbound)
  inboundRef.current = onInbound

  const refresh = useCallback(() => {
    const current = accessRef.current
    if (!current) return
    const nextInputs = Array.from(current.inputs.values())
      .filter((device) => !isVirtualPortName(deviceName(device)))
      .map((device) => ({
        id: device.id,
        name: deviceName(device)
      }))
    const nextOutputs = Array.from(current.outputs.values())
      .filter((device) => !isVirtualPortName(deviceName(device)))
      .map((device) => ({
        id: device.id,
        name: deviceName(device)
      }))

    setInputs(nextInputs)
    setOutputs(nextOutputs)
    setSelectedInputIdsState((prev) => {
      const valid = prev.filter((id) => nextInputs.some((device) => device.id === id))
      return valid.length === prev.length ? prev : valid
    })
    setOutputTargetsState((prev) => {
      const valid = prev.filter(
        (target) =>
          target === 'all' ||
          isVirtualTarget(target) ||
          nextOutputs.some((device) => device.id === target)
      )
      return valid.length === prev.length ? prev : valid
    })
  }, [])

  useEffect(() => {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
      setStatus('unsupported')
      return
    }

    let cancelled = false
    setStatus('requesting')

    navigator
      .requestMIDIAccess({ sysex: true })
      .then((midiAccess) => {
        if (cancelled) return
        accessRef.current = midiAccess
        setAccess(midiAccess)
        setStatus('ready')
        midiAccess.onstatechange = () => refresh()
        refresh()
      })
      .catch(() => {
        if (!cancelled) setStatus('denied')
      })

    return () => {
      cancelled = true
    }
  }, [refresh])

  // 为选中的输入设备挂载监听
  useEffect(() => {
    if (!access) return

    access.inputs.forEach((input) => {
      if (!selectedInputIds.includes(input.id)) {
        input.onmidimessage = null
        return
      }
      input.onmidimessage = (event: MIDIMessageEvent) => {
        if (!event.data) return
        inboundRef.current(Array.from(event.data), deviceName(input))
      }
    })

    return () => {
      access.inputs.forEach((input) => {
        input.onmidimessage = null
      })
    }
  }, [access, inputs, selectedInputIds])

  useEffect(() => {
    saveJSON(storageKey, { inputIds: selectedInputIds, outputTargets })
  }, [selectedInputIds, outputTargets, storageKey])

  const setSelectedInputIds = useCallback((ids: string[]) => {
    setSelectedInputIdsState(ids)
  }, [])

  const selectAllInputs = useCallback(() => {
    setSelectedInputIdsState(inputs.map((device) => device.id))
  }, [inputs])

  const setOutputTargets = useCallback((targets: string[]) => {
    setOutputTargetsState(targets)
  }, [])

  const applyVirtualPorts = useCallback(
    async (
      outputs: number,
      inputs: number
    ): Promise<{ ok: boolean; outputs: number; inputs: number }> => {
      const next = normalizeVirtualPorts({ outputs, inputs })
      saveJSON(STORAGE_KEYS.virtualPorts, next)
      setVirtualPortsState(next)
      const api = window.api
      if (!api?.applyVirtualPorts) {
        try {
          const status = await api?.virtualStatus?.()
          setVirtualReady(Boolean(status?.ok))
          return { ok: Boolean(status?.ok), outputs: next.outputs, inputs: next.inputs }
        } catch {
          setVirtualReady(false)
          return { ok: false, outputs: 0, inputs: 0 }
        }
      }
      try {
        const result = await api.applyVirtualPorts(next.outputs, next.inputs)
        setVirtualReady(result.ok)
        return result
      } catch {
        setVirtualReady(false)
        return { ok: false, outputs: 0, inputs: 0 }
      }
    },
    []
  )

  // 启动时按本地配置应用虚拟端口数量
  useEffect(() => {
    let cancelled = false
    const api = window.api
    if (!api) return
    const stored = normalizeVirtualPorts(loadJSON<Partial<VirtualPorts>>(STORAGE_KEYS.virtualPorts, {}))
    api
      .applyVirtualPorts(stored.outputs, stored.inputs)
      .then((result) => {
        if (!cancelled) setVirtualReady(result.ok)
      })
      .catch(() => {
        if (!cancelled) setVirtualReady(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const sendToMany = useCallback(
    (targets: string[], bytes: number[]): number => {
      if (targets.length === 0) return 0
      let sent = 0
      const api = window.api
      for (const target of targets) {
        const index = virtualPortIndex(target)
        if (index === null) continue
        if (virtualReady && api) {
          api.sendVirtualMidi(bytes, index)
          sent += 1
        }
      }
      const current = accessRef.current
      if (!current) return sent
      const all = Array.from(current.outputs.values())
      const hardware = targets.filter((target) => target !== 'all' && !isVirtualTarget(target))
      const chosen = targets.includes('all')
        ? all
        : all.filter((device) => hardware.includes(device.id))
      for (const output of chosen) {
        try {
          output.send(bytes)
          sent += 1
        } catch (error) {
          console.error('MIDI 发送失败', error)
        }
      }
      return sent
    },
    [virtualReady]
  )

  const sendTo = useCallback(
    (target: string, bytes: number[]): number => sendToMany([target], bytes),
    [sendToMany]
  )

  const send = useCallback(
    (bytes: number[]): number => sendToMany(outputTargets, bytes),
    [sendToMany, outputTargets]
  )

  const selectedOutputNames = outputTargets.flatMap((target) => {
    const index = virtualPortIndex(target)
    if (index !== null) return [virtualTargetLabel(index)]
    if (target === 'all') return outputs.map((device) => device.name)
    return outputs.filter((device) => device.id === target).map((device) => device.name)
  })

  return {
    status,
    inputs,
    outputs,
    selectedInputIds,
    outputTargets,
    selectedOutputNames,
    virtualReady,
    virtualPorts,
    setSelectedInputIds,
    setOutputTargets,
    selectAllInputs,
    applyVirtualPorts,
    send,
    sendTo,
    sendToMany
  }
}
