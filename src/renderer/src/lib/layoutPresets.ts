import { MSG_ORDER } from './midi'
import { loadJSON, STORAGE_KEYS } from './storage'

/** 主工作区中全部内置模块，顺序即默认排列顺序 */
export const WIDGET_IDS: string[] = [
  'monitor:in',
  'monitor:out',
  'instrument',
  'wheel',
  'router',
  'transport',
  'diag',
  'zones',
  'mpe',
  'thrufx',
  'recorder',
  'timed',
  ...MSG_ORDER.map((type) => `card:${type}`),
  'nrpn',
  'raw'
]

export type BuiltinLayoutId = 'minimal' | 'standard' | 'monitors' | 'full'

export interface BuiltinLayout {
  id: BuiltinLayoutId
  name: string
  description: string
  /** 显示在工作区中的模块 */
  visible: string[]
  /** 隐藏右侧预设面板，并让主区域铺满 */
  focus?: boolean
}

const MONITORS = ['monitor:in', 'monitor:out']
const MINIMAL = [...MONITORS, 'instrument']

export const BUILTIN_LAYOUTS: BuiltinLayout[] = [
  {
    id: 'minimal',
    name: '极简演奏',
    description: '只有输入/输出监视器与下方演奏键盘，隐藏预设面板，键盘铺满剩余高度。',
    visible: MINIMAL,
    focus: true
  },
  {
    id: 'standard',
    name: '标准工作台',
    description: '监视器、演奏键盘、WHEEL 与输出控件，适合日常演奏和路由。',
    visible: [...MINIMAL, 'wheel', 'router']
  },
  {
    id: 'monitors',
    name: '纯监视',
    description: '只保留输入/输出监视器并铺满主区域，不显示键盘与其他模块。',
    visible: MONITORS,
    focus: true
  },
  {
    id: 'full',
    name: '全功能',
    description: '显示全部模块，包含消息卡片、NRPN 与 RAW 发送。',
    visible: WIDGET_IDS
  }
]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function monitorHeight(ratio: number): number {
  const viewport = typeof window === 'undefined' ? 900 : window.innerHeight
  return clamp(Math.round(viewport * ratio), 200, 520)
}

/** 应用内置布局：只写入布局相关状态，不改动设备、预设与控件配置 */
export function applyBuiltinLayout(id: BuiltinLayoutId): void {
  const preset = BUILTIN_LAYOUTS.find((item) => item.id === id)
  if (!preset) return

  const hidden = WIDGET_IDS.filter((widget) => !preset.visible.includes(widget))
  // 极简与纯监视只保留内置监视器，隐藏输出控件衍生的独立输出窗口
  if (id === 'minimal' || id === 'monitors') {
    const spaces = loadJSON<Array<{ id?: unknown }>>(STORAGE_KEYS.spaces, [])
    for (const space of spaces) {
      if (typeof space.id === 'string') hidden.push(`space:${space.id}`)
    }
  }
  const heights =
    id === 'monitors'
      ? { in: monitorHeight(0.42), out: monitorHeight(0.42) }
      : { in: monitorHeight(0.3), out: monitorHeight(0.3) }

  localStorage.setItem(STORAGE_KEYS.hiddenWidgets, JSON.stringify(hidden))
  localStorage.setItem(STORAGE_KEYS.layout, JSON.stringify(WIDGET_IDS))
  localStorage.setItem(STORAGE_KEYS.widgetSizes, JSON.stringify({}))
  localStorage.setItem(STORAGE_KEYS.monitorHeights, JSON.stringify(heights))
  localStorage.setItem(STORAGE_KEYS.collapsed, JSON.stringify({}))
  localStorage.setItem(STORAGE_KEYS.lockedWidgets, JSON.stringify({}))
  localStorage.setItem(STORAGE_KEYS.layoutFocus, JSON.stringify(preset.focus === true))
  localStorage.setItem(STORAGE_KEYS.layoutPreset, JSON.stringify(preset.id))
  window.location.reload()
}
