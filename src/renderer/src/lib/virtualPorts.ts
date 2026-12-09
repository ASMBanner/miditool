import { APP_NAME } from './brand'

export interface VirtualPorts {
  outputs: number
  inputs: number
}

export const MIN_VIRTUAL_PORTS = 0
export const MAX_VIRTUAL_PORTS = 8
export const DEFAULT_VIRTUAL_PORTS: VirtualPorts = { outputs: 4, inputs: 2 }

export function clampPortCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(MAX_VIRTUAL_PORTS, Math.max(MIN_VIRTUAL_PORTS, Math.round(value)))
}

export function normalizeVirtualPorts(value: unknown): VirtualPorts {
  const source = (value ?? {}) as Partial<VirtualPorts>
  return {
    outputs: clampPortCount(source.outputs ?? DEFAULT_VIRTUAL_PORTS.outputs),
    inputs: clampPortCount(source.inputs ?? DEFAULT_VIRTUAL_PORTS.inputs)
  }
}

/** 虚拟端口名（输出）：0 号为应用名，追加端口为「应用名 2/3…」 */
export function virtualPortName(index: number): string {
  return index <= 0 ? APP_NAME : `${APP_NAME} ${index + 1}`
}

/** 虚拟端口名（输入）：0 号为「应用名 In」，追加端口为「应用名 In 2/3…」 */
export function virtualInputPortName(index: number): string {
  return index <= 0 ? `${APP_NAME} In` : `${APP_NAME} In ${index + 1}`
}

/** 输出选择器/路由中的目标 id：0 号为 'virtual'，其余为 'virtual:2'、'virtual:3'… */
export function virtualTargetId(index: number): string {
  return index <= 0 ? 'virtual' : `virtual:${index + 1}`
}

/** 从目标 id 解析虚拟端口序号（0 起），非虚拟目标返回 null */
export function virtualPortIndex(target: string): number | null {
  if (target === 'virtual') return 0
  const match = /^virtual:(\d+)$/.exec(target)
  if (!match) return null
  const index = Number(match[1]) - 1
  return Number.isInteger(index) && index >= 0 ? index : null
}

export function isVirtualTarget(target: string): boolean {
  return virtualPortIndex(target) !== null
}

export function virtualTargetLabel(index: number): string {
  return `${virtualPortName(index)}（虚拟端口）`
}

const VIRTUAL_PORT_PATTERN = new RegExp(
  `^${APP_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?: In)?(?: \\d+)?$`
)

/** 判断 Web MIDI 设备名是否为本应用自己创建的虚拟端口 */
export function isVirtualPortName(name: string): boolean {
  return VIRTUAL_PORT_PATTERN.test(name.trim())
}
