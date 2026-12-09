import { contextBridge, ipcRenderer } from 'electron'

type MonitorDir = 'in' | 'out'
type MonitorAction = 'pause' | 'clear'
type MonitorMessageType = 'snapshot' | 'append' | 'state'
type AppCommand = 'panic' | 'play-stop'

interface MonitorStateMessage {
  type: MonitorMessageType
  entries?: unknown[]
  paused: boolean
  monitoring: boolean
}

interface MonitorControlMessage {
  dir: MonitorDir
  action: MonitorAction
}

interface VirtualPortStatus {
  ok: boolean
  outputs: number
  inputs: number
}

interface VirtualMidiMessage {
  bytes: number[]
  port: number
}

const api = {
  platform: process.platform,
  getAppInfo: () =>
    ipcRenderer.invoke('app:info') as Promise<{
      name: string
      version: string
      author: string
      description: string
      license: string
      platform: string
      electron: string
      chrome: string
      node: string
    }>,
  saveFile: (options: { defaultPath: string; content: string; kind: 'json' | 'csv' }) =>
    ipcRenderer.invoke('file:save', options) as Promise<{ ok: boolean; path?: string; error?: string }>,
  openFile: (kind: 'json') =>
    ipcRenderer.invoke('file:open', kind) as Promise<{ ok: boolean; content?: string; error?: string }>,
  detachMonitor: (dir: MonitorDir, position?: { x: number; y: number }) =>
    ipcRenderer.invoke('monitor:detach', dir, position) as Promise<{ ok: boolean }>,
  listDetachedMonitors: () => ipcRenderer.invoke('monitor:list') as Promise<MonitorDir[]>,
  recallMonitor: (dir: MonitorDir): void => {
    ipcRenderer.send('monitor:recall', dir)
  },
  publishMonitor: (payload: MonitorStateMessage): void => {
    ipcRenderer.send('monitor:publish', payload)
  },
  requestMonitorState: (): void => {
    ipcRenderer.send('monitor:hello')
  },
  sendMonitorControl: (dir: MonitorDir, action: MonitorAction): void => {
    ipcRenderer.send('monitor:control', dir, action)
  },
  onAppCommand: (callback: (command: AppCommand) => void): (() => void) => {
    const handler = (_event: unknown, command: AppCommand): void => callback(command)
    ipcRenderer.on('app:command', handler)
    return () => {
      ipcRenderer.off('app:command', handler)
    }
  },
  onMonitorState: (callback: (payload: MonitorStateMessage) => void): (() => void) => {
    const handler = (_event: unknown, payload: MonitorStateMessage): void => callback(payload)
    ipcRenderer.on('monitor:state', handler)
    return () => {
      ipcRenderer.off('monitor:state', handler)
    }
  },
  onMonitorControl: (callback: (payload: MonitorControlMessage) => void): (() => void) => {
    const handler = (_event: unknown, payload: MonitorControlMessage): void => callback(payload)
    ipcRenderer.on('monitor:control', handler)
    return () => {
      ipcRenderer.off('monitor:control', handler)
    }
  },
  onMonitorClosed: (callback: (dir: MonitorDir) => void): (() => void) => {
    const handler = (_event: unknown, dir: MonitorDir): void => callback(dir)
    ipcRenderer.on('monitor:closed', handler)
    return () => {
      ipcRenderer.off('monitor:closed', handler)
    }
  },
  detachWidget: (id: string, title: string, position?: { x: number; y: number }) =>
    ipcRenderer.invoke('widget:detach', id, title, position) as Promise<{ ok: boolean }>,
  listDetachedWidgets: () => ipcRenderer.invoke('widget:list') as Promise<string[]>,
  recallWidget: (id: string): void => {
    ipcRenderer.send('widget:recall', id)
  },
  moveWidget: (id: string, position: { x: number; y: number }): void => {
    ipcRenderer.send('widget:move', id, position)
  },
  publishWidget: (id: string, state: unknown): void => {
    ipcRenderer.send('widget:publish', { id, state })
  },
  requestWidgetState: (id: string): void => {
    ipcRenderer.send('widget:hello', id)
  },
  sendWidgetControl: (id: string, action: string, data?: unknown): void => {
    ipcRenderer.send('widget:control', { id, action, data })
  },
  onWidgetState: (
    callback: (payload: { id: string; state: unknown }) => void
  ): (() => void) => {
    const handler = (_event: unknown, payload: { id: string; state: unknown }): void =>
      callback(payload)
    ipcRenderer.on('widget:state', handler)
    return () => {
      ipcRenderer.off('widget:state', handler)
    }
  },
  onWidgetControl: (
    callback: (payload: { id: string; action: string; data?: unknown }) => void
  ): (() => void) => {
    const handler = (
      _event: unknown,
      payload: { id: string; action: string; data?: unknown }
    ): void => callback(payload)
    ipcRenderer.on('widget:control', handler)
    return () => {
      ipcRenderer.off('widget:control', handler)
    }
  },
  onWidgetClosed: (callback: (id: string) => void): (() => void) => {
    const handler = (_event: unknown, id: string): void => callback(id)
    ipcRenderer.on('widget:closed', handler)
    return () => {
      ipcRenderer.off('widget:closed', handler)
    }
  },
  virtualStatus: () => ipcRenderer.invoke('virtual:status') as Promise<VirtualPortStatus>,
  applyVirtualPorts: (outputs: number, inputs: number) =>
    ipcRenderer.invoke('virtual:apply', { outputs, inputs }) as Promise<VirtualPortStatus>,
  sendVirtualMidi: (bytes: number[], port = 0): void => {
    ipcRenderer.send('virtual:send', { bytes, port })
  },
  onVirtualMidi: (callback: (bytes: number[], port: number) => void): (() => void) => {
    const handler = (_event: unknown, payload: VirtualMidiMessage): void =>
      callback(payload?.bytes ?? [], payload?.port ?? 0)
    ipcRenderer.on('virtual:midi', handler)
    return () => {
      ipcRenderer.off('virtual:midi', handler)
    }
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api)
} else {
  // 理论上不会走到这里，仅作兜底
  ;(window as unknown as { api: typeof api }).api = api
}
