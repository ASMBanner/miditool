export interface SaveFileOptions {
  defaultPath: string
  content: string
  kind: 'json' | 'csv' | 'mid'
}

export interface SaveFileResult {
  ok: boolean
  path?: string
  error?: string
}

export interface OpenFileResult {
  ok: boolean
  content?: string
  error?: string
}

export type MonitorDir = 'in' | 'out'
export type MonitorAction = 'pause' | 'clear'
export type MonitorMessageType = 'snapshot' | 'append' | 'state'
export type AppCommand = 'panic' | 'play-stop'

export interface MonitorStateMessage {
  type: MonitorMessageType
  entries?: unknown[]
  paused: boolean
  monitoring: boolean
}

export interface MonitorControlMessage {
  dir: MonitorDir
  action: MonitorAction
}

export interface MonitorDetachResult {
  ok: boolean
}

export interface WidgetStateMessage {
  id: string
  state: unknown
}

export interface WidgetControlMessage {
  id: string
  action: string
  data?: unknown
}

export interface VirtualPortStatus {
  ok: boolean
  outputs: number
  inputs: number
}

export interface AppInfo {  name: string
  version: string
  author: string
  description: string
  license: string
  platform: string
  electron: string
  chrome: string
  node: string
}

export interface DesktopApi {
  platform: string
  getAppInfo: () => Promise<AppInfo>
  saveFile: (options: SaveFileOptions) => Promise<SaveFileResult>
  openFile: (kind: 'json') => Promise<OpenFileResult>
  detachMonitor: (dir: MonitorDir, position?: { x: number; y: number }) => Promise<MonitorDetachResult>
  listDetachedMonitors: () => Promise<MonitorDir[]>
  recallMonitor: (dir: MonitorDir) => void
  publishMonitor: (payload: MonitorStateMessage) => void
  requestMonitorState: () => void
  sendMonitorControl: (dir: MonitorDir, action: MonitorAction) => void
  onAppCommand: (callback: (command: AppCommand) => void) => () => void
  onMonitorState: (callback: (payload: MonitorStateMessage) => void) => () => void
  onMonitorControl: (callback: (payload: MonitorControlMessage) => void) => () => void
  onMonitorClosed: (callback: (dir: MonitorDir) => void) => () => void
  detachWidget: (
    id: string,
    title: string,
    position?: { x: number; y: number }
  ) => Promise<{ ok: boolean }>
  listDetachedWidgets: () => Promise<string[]>
  recallWidget: (id: string) => void
  moveWidget: (id: string, position: { x: number; y: number }) => void
  publishWidget: (id: string, state: unknown) => void
  requestWidgetState: (id: string) => void
  sendWidgetControl: (id: string, action: string, data?: unknown) => void
  onWidgetState: (callback: (payload: WidgetStateMessage) => void) => () => void
  onWidgetControl: (callback: (payload: WidgetControlMessage) => void) => () => void
  onWidgetClosed: (callback: (id: string) => void) => () => void
  virtualStatus: () => Promise<VirtualPortStatus>
  applyVirtualPorts: (outputs: number, inputs: number) => Promise<VirtualPortStatus>
  sendVirtualMidi: (bytes: number[], port?: number) => void
  onVirtualMidi: (callback: (bytes: number[], port: number) => void) => () => void
}

declare global {
  interface Window {
    api?: DesktopApi
  }
}

export {}
