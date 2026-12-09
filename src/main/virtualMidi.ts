import type { Input, Output } from '@julusian/midi'
import { APP_NAME } from './brand'

/** 虚拟端口数量上限，与渲染层保持一致 */
export const MAX_VIRTUAL_PORTS = 8
const DEFAULT_OUTPUTS = 1
const DEFAULT_INPUTS = 1

interface NativeMidi {
  Input: new () => Input
  Output: new () => Output
}

export interface VirtualPortStatus {
  ok: boolean
  outputs: number
  inputs: number
}

let native: NativeMidi | null = null
let sources: Output[] = []
let destinations: Input[] = []
let forwarder: ((bytes: number[], port: number) => void) | null = null

function outputPortName(index: number): string {
  return index <= 0 ? APP_NAME : `${APP_NAME} ${index + 1}`
}

function inputPortName(index: number): string {
  return index <= 0 ? `${APP_NAME} In` : `${APP_NAME} In ${index + 1}`
}

function clampCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(MAX_VIRTUAL_PORTS, Math.max(0, Math.round(value)))
}

function loadNative(): NativeMidi | null {
  if (native) return native
  try {
    // 打包后原生模块位于 asar 之外，用 require 保持外部依赖
    native = require('@julusian/midi') as NativeMidi
  } catch (error) {
    console.error('虚拟 MIDI 模块不可用', error)
    return null
  }
  return native
}

function releasePorts(): void {
  for (const input of destinations) {
    try {
      input.closePort()
      input.destroy()
    } catch {
      // 忽略关闭异常
    }
  }
  for (const output of sources) {
    try {
      output.closePort()
      output.destroy()
    } catch {
      // 忽略关闭异常
    }
  }
  destinations = []
  sources = []
}

/**
 * 按配置重建虚拟端口。数量未变化时直接复用已创建的端口，避免 DAW 连接被反复重置。
 * 原生模块加载失败时只记录日志，不影响应用其余功能。
 */
export function applyVirtualPorts(outputs: number, inputs: number): VirtualPortStatus {
  const outCount = clampCount(outputs)
  const inCount = clampCount(inputs)
  if (sources.length === outCount && destinations.length === inCount) {
    return { ok: true, outputs: outCount, inputs: inCount }
  }

  releasePorts()
  const midi = loadNative()
  if (!midi) return { ok: false, outputs: 0, inputs: 0 }

  try {
    for (let index = 0; index < outCount; index += 1) {
      const output = new midi.Output()
      output.openVirtualPort(outputPortName(index))
      sources.push(output)
    }

    for (let index = 0; index < inCount; index += 1) {
      const input = new midi.Input()
      input.ignoreTypes(false, true, true)
      input.openVirtualPort(inputPortName(index))
      const port = index
      input.on('message', (_deltaTime: number, message: number[]) => {
        if (message.length > 0) forwarder?.(Array.from(message), port)
      })
      destinations.push(input)
    }

    return { ok: true, outputs: sources.length, inputs: destinations.length }
  } catch (error) {
    console.error('创建虚拟 MIDI 端口失败', error)
    releasePorts()
    return { ok: false, outputs: 0, inputs: 0 }
  }
}

export function startVirtualMidi(forward: (bytes: number[], port: number) => void): boolean {
  forwarder = forward
  return applyVirtualPorts(DEFAULT_OUTPUTS, DEFAULT_INPUTS).ok
}

export function getVirtualPortStatus(): VirtualPortStatus {
  return {
    ok: native !== null || sources.length > 0 || destinations.length > 0,
    outputs: sources.length,
    inputs: destinations.length
  }
}

export function sendVirtualMidi(bytes: number[], port = 0): boolean {
  const output = sources[port]
  if (!output) return false
  try {
    output.sendMessage(bytes)
    return true
  } catch (error) {
    console.error('虚拟 MIDI 发送失败', error)
    return false
  }
}

export function closeVirtualMidi(): void {
  forwarder = null
  releasePorts()
}
