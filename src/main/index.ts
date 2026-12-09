import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  screen,
  session,
  shell
} from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyVirtualPorts,
  closeVirtualMidi,
  getVirtualPortStatus,
  sendVirtualMidi,
  startVirtualMidi
} from './virtualMidi'
import { APP_DESCRIPTION, APP_NAME } from './brand'

// 品牌名同时决定用户数据目录（window-state / localStorage），必须在读取路径之前设置
app.setName(APP_NAME)

type MonitorDir = 'in' | 'out'
type MonitorAction = 'pause' | 'clear'

/** 全局快捷键 / 菜单 → 渲染进程的命令 */
type AppCommand = 'panic' | 'play-stop'

interface MonitorCache {
  entries: unknown[]
  paused: boolean
  monitoring: boolean
}

interface MonitorPublishPayload {
  type?: 'snapshot' | 'append' | 'state'
  entries?: unknown[]
  paused?: boolean
  monitoring?: boolean
}

interface WindowState {
  width: number
  height: number
  x?: number
  y?: number
  maximized: boolean
}

interface SavePayload {
  defaultPath: string
  content: string
  kind: 'json' | 'csv' | 'mid'
}

const DEFAULT_WINDOW_STATE: WindowState = {
  width: 1380,
  height: 900,
  maximized: false
}

const MIDI_PERMISSIONS = new Set(['midi', 'midiSysex'])

const MAX_LOG = 1000
const detachedWindows = new Map<MonitorDir, BrowserWindow>()
const widgetWindows = new Map<string, BrowserWindow>()
const widgetStates = new Map<string, unknown>()
const WIDGET_ID_PATTERN =
  /^(card:[a-z]+|nrpn|raw|instrument|wheel|router|diag|timed|transport|zones|mpe|thrufx|recorder|space:[a-z0-9-]+)$/
let mainWindow: BrowserWindow | null = null
let monitorCache: MonitorCache | null = null

function windowStateFile(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

function loadWindowState(): WindowState {
  try {
    const parsed = JSON.parse(readFileSync(windowStateFile(), 'utf-8')) as Partial<WindowState>
    const width = Number(parsed.width)
    const height = Number(parsed.height)
    return {
      width: Number.isFinite(width) ? Math.max(width, 1120) : DEFAULT_WINDOW_STATE.width,
      height: Number.isFinite(height) ? Math.max(height, 720) : DEFAULT_WINDOW_STATE.height,
      x: Number.isFinite(parsed.x) ? parsed.x : undefined,
      y: Number.isFinite(parsed.y) ? parsed.y : undefined,
      maximized: Boolean(parsed.maximized)
    }
  } catch {
    return { ...DEFAULT_WINDOW_STATE }
  }
}

function saveWindowState(win: BrowserWindow): void {
  try {
    const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds()
    const state: WindowState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized: win.isMaximized()
    }
    writeFileSync(windowStateFile(), JSON.stringify(state, null, 2), 'utf-8')
  } catch {
    // 忽略窗口状态写入失败
  }
}

function resolveWindowPosition(
  point: { x: number; y: number },
  width: number,
  height: number
): { x: number; y: number } {
  const display = screen.getDisplayNearestPoint(point)
  const x = Math.round(
    Math.min(
      Math.max(point.x - 90, display.workArea.x),
      display.workArea.x + display.workArea.width - width
    )
  )
  const y = Math.round(
    Math.min(
      Math.max(point.y - 18, display.workArea.y),
      display.workArea.y + display.workArea.height - height
    )
  )
  return { x, y }
}

function widgetWindowSize(id: string): { width: number; height: number } {
  if (id === 'instrument') return { width: 1000, height: 420 }
  if (id === 'wheel') return { width: 420, height: 300 }
  if (id === 'router') return { width: 680, height: 720 }
  if (id === 'raw') return { width: 520, height: 470 }
  if (id === 'transport') return { width: 460, height: 320 }
  if (id === 'zones') return { width: 540, height: 520 }
  if (id === 'mpe') return { width: 560, height: 620 }
  if (id === 'thrufx') return { width: 520, height: 520 }
  if (id === 'recorder') return { width: 760, height: 620 }
  if (id.startsWith('space:')) return { width: 560, height: 460 }
  return { width: 440, height: 470 }
}

function createWidgetWindow(
  id: string,
  title: string,
  position?: { x: number; y: number }
): BrowserWindow {
  const { width, height } = widgetWindowSize(id)
  const { x, y } = resolveWindowPosition(position ?? screen.getCursorScreenPoint(), width, height)

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: Math.min(width, 360),
    minHeight: 240,
    show: false,
    title: `${APP_NAME} · ${title}`,
    backgroundColor: '#080B10',
    autoHideMenuBar: true,
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => win.show())
  win.on('page-title-updated', (event) => event.preventDefault())

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    const url = new URL(rendererUrl)
    url.searchParams.set('view', 'widget')
    url.searchParams.set('id', id)
    win.loadURL(url.toString())
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { view: 'widget', id }
    })
  }

  win.on('closed', () => {
    widgetWindows.delete(id)
    widgetStates.delete(id)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('widget:closed', id)
    }
  })

  return win
}

function createDetachedWindow(
  dir: MonitorDir,
  position?: { x: number; y: number }
): BrowserWindow {
  const width = 760
  const height = 520
  const { x, y } = resolveWindowPosition(position ?? screen.getCursorScreenPoint(), width, height)

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 460,
    minHeight: 260,
    show: false,
    title: dir === 'in' ? `${APP_NAME} · 输入监视器` : `${APP_NAME} · 输出监视器`,
    backgroundColor: '#080B10',
    autoHideMenuBar: true,
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.once('ready-to-show', () => win.show())

  // 页面自带 <title>，避免独立窗口标题被覆盖
  win.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    const url = new URL(rendererUrl)
    url.searchParams.set('view', 'monitor')
    url.searchParams.set('dir', dir)
    win.loadURL(url.toString())
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), {
      query: { view: 'monitor', dir }
    })
  }

  win.on('closed', () => {
    detachedWindows.delete(dir)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('monitor:closed', dir)
    }
  })

  return win
}

function registerIpc(): void {
  ipcMain.handle('app:info', () => {
    let pkg: Record<string, unknown> = {}
    try {
      pkg = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'))
    } catch {
      // 读取失败时回退到运行时信息
    }
    const pick = (key: string, fallback: string): string =>
      typeof pkg[key] === 'string' ? (pkg[key] as string) : fallback
    return {
      name: APP_NAME,
      version: app.getVersion(),
      author: pick('author', ''),
      description: APP_DESCRIPTION,
      license: pick('license', ''),
      platform: `${process.platform}/${process.arch}`,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node
    }
  })

  ipcMain.handle('virtual:status', () => getVirtualPortStatus())

  ipcMain.handle(
    'virtual:apply',
    (_event, payload: { outputs?: unknown; inputs?: unknown } | undefined) =>
      applyVirtualPorts(
        typeof payload?.outputs === 'number' ? payload.outputs : 0,
        typeof payload?.inputs === 'number' ? payload.inputs : 0
      )
  )

  ipcMain.on(
    'virtual:send',
    (_event, payload: { bytes?: unknown; port?: unknown } | undefined) => {
      const bytes = payload?.bytes
      if (!Array.isArray(bytes)) return
      const clean = bytes.filter(
        (byte): byte is number =>
          typeof byte === 'number' && Number.isInteger(byte) && byte >= 0 && byte <= 255
      )
      const port =
        typeof payload?.port === 'number' && Number.isInteger(payload.port) && payload.port >= 0
          ? payload.port
          : 0
      if (clean.length > 0) sendVirtualMidi(clean, port)
    }
  )

  ipcMain.handle('file:save', async (_event, payload: SavePayload) => {
    const filters =
      payload.kind === 'csv'
        ? [{ name: 'CSV 文件', extensions: ['csv'] }]
        : payload.kind === 'mid'
          ? [{ name: 'MIDI 文件', extensions: ['mid'] }]
          : [{ name: 'JSON 文件', extensions: ['json'] }]
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: payload.defaultPath,
      filters
    })
    if (canceled || !filePath) return { ok: false }
    try {
      if (payload.kind === 'mid') writeFileSync(filePath, Buffer.from(payload.content, 'base64'))
      else writeFileSync(filePath, payload.content, 'utf-8')
      return { ok: true, path: filePath }
    } catch (error) {
      return { ok: false, error: String(error) }
    }
  })

  ipcMain.handle('file:open', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'JSON 文件', extensions: ['json'] }]
    })
    if (canceled || filePaths.length === 0) return { ok: false }
    try {
      return { ok: true, content: readFileSync(filePaths[0], 'utf-8') }
    } catch (error) {
      return { ok: false, error: String(error) }
    }
  })

  ipcMain.handle(
    'monitor:detach',
    (_event, dir: MonitorDir, position?: { x: number; y: number }) => {
      if (dir !== 'in' && dir !== 'out') return { ok: false }
      const existing = detachedWindows.get(dir)
      if (existing && !existing.isDestroyed()) {
        existing.show()
        existing.focus()
        return { ok: true }
      }
      detachedWindows.set(dir, createDetachedWindow(dir, position))
      return { ok: true }
    }
  )

  ipcMain.on('monitor:recall', (_event, dir: MonitorDir) => {
    detachedWindows.get(dir)?.close()
  })

  ipcMain.handle('monitor:list', () => [...detachedWindows.keys()])

  ipcMain.on('monitor:publish', (_event, payload: MonitorPublishPayload) => {
    if (!payload || typeof payload !== 'object') return
    const entries = Array.isArray(payload.entries) ? payload.entries : []
    if (!monitorCache) monitorCache = { entries: [], paused: false, monitoring: false }
    if (payload.type === 'snapshot') {
      monitorCache.entries = entries.slice(-MAX_LOG)
    } else if (payload.type === 'append' && entries.length > 0) {
      const next = monitorCache.entries.concat(entries)
      monitorCache.entries = next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next
    }
    monitorCache.paused = Boolean(payload.paused)
    monitorCache.monitoring = Boolean(payload.monitoring)

    for (const win of detachedWindows.values()) {
      if (!win.isDestroyed()) win.webContents.send('monitor:state', payload)
    }
  })

  // 独立窗口加载完成后主动索取一次快照
  ipcMain.on('monitor:hello', (event) => {
    event.sender.send('monitor:state', {
      type: 'snapshot',
      entries: monitorCache?.entries ?? [],
      paused: monitorCache?.paused ?? false,
      monitoring: monitorCache?.monitoring ?? false
    })
  })

  ipcMain.on('monitor:control', (_event, dir: MonitorDir, action: MonitorAction) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('monitor:control', { dir, action })
  })

  ipcMain.handle(
    'widget:detach',
    (
      _event,
      id: string,
      title: string,
      position?: { x: number; y: number }
    ) => {
      if (typeof id !== 'string' || !WIDGET_ID_PATTERN.test(id)) return { ok: false }
      const existing = widgetWindows.get(id)
      if (existing && !existing.isDestroyed()) {
        existing.show()
        existing.focus()
        return { ok: true }
      }
      const safeTitle = typeof title === 'string' && title.trim() ? title.trim().slice(0, 24) : id
      widgetWindows.set(id, createWidgetWindow(id, safeTitle, position))
      return { ok: true }
    }
  )

  ipcMain.on('widget:recall', (_event, id: string) => {
    widgetWindows.get(id)?.close()
  })

  ipcMain.on('widget:move', (_event, id: string, position?: { x: number; y: number }) => {
    if (typeof id !== 'string' || !position) return
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return
    const win = widgetWindows.get(id)
    if (!win || win.isDestroyed()) return
    win.setPosition(Math.round(position.x), Math.round(position.y), false)
  })

  ipcMain.handle('widget:list', () => [...widgetWindows.keys()])

  ipcMain.on('widget:publish', (_event, payload: { id?: string; state?: unknown }) => {
    if (!payload || typeof payload.id !== 'string') return
    const { id } = payload
    if (!WIDGET_ID_PATTERN.test(id)) return
    widgetStates.set(id, payload.state ?? null)
    const win = widgetWindows.get(id)
    if (win && !win.isDestroyed()) {
      win.webContents.send('widget:state', { id, state: payload.state ?? null })
    }
  })

  ipcMain.on('widget:hello', (event, id: string) => {
    if (typeof id !== 'string' || !WIDGET_ID_PATTERN.test(id)) return
    event.sender.send('widget:state', { id, state: widgetStates.get(id) ?? null })
  })

  ipcMain.on(
    'widget:control',
    (_event, payload: { id?: string; action?: string; data?: unknown }) => {
      if (!payload || typeof payload.id !== 'string' || typeof payload.action !== 'string') return
      if (!mainWindow || mainWindow.isDestroyed()) return
      mainWindow.webContents.send('widget:control', payload)
    }
  )
}

function sendAppCommand(command: AppCommand): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('app:command', command)
}

/** 全局快捷键（系统级，应用在后台也生效） */
const GLOBAL_SHORTCUTS: Array<[string, AppCommand]> = [
  ['CommandOrControl+Alt+Shift+P', 'panic'],
  ['CommandOrControl+Alt+Shift+Space', 'play-stop']
]

function registerGlobalShortcuts(): void {
  for (const [accelerator, command] of GLOBAL_SHORTCUTS) {
    try {
      globalShortcut.register(accelerator, () => sendAppCommand(command))
    } catch {
      // 快捷键被系统或其他应用占用时忽略
    }
  }
}

function buildApplicationMenu(): Menu {
  const key = process.platform === 'darwin' ? '⌘⇧⌥' : 'Ctrl+Shift+Alt+'
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: '控制',
      submenu: [
        {
          label: `Panic（${key}P）`,
          click: () => sendAppCommand('panic')
        },
        {
          label: `开始 / 停止（${key}Space）`,
          click: () => sendAppCommand('play-stop')
        }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: '窗口',
      submenu: [{ role: 'minimize' }, { role: 'close' }]
    }
  ]
  return Menu.buildFromTemplate(template)
}

function createWindow(): void {
  const state = loadWindowState()
  const win = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    title: APP_NAME,
    backgroundColor: '#080B10',
    autoHideMenuBar: true,
    acceptFirstMouse: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (state.maximized) win.maximize()

  mainWindow = win
  win.once('ready-to-show', () => win.show())
  win.on('close', () => saveWindowState(win))
  win.on('closed', () => {
    mainWindow = null
    for (const detached of detachedWindows.values()) {
      if (!detached.isDestroyed()) detached.destroy()
    }
    detachedWindows.clear()
    for (const widget of widgetWindows.values()) {
      if (!widget.isDestroyed()) widget.destroy()
    }
    widgetWindows.clear()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // Web MIDI（含 SysEx）由应用直接放行，其余权限一律拒绝
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(MIDI_PERMISSIONS.has(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return MIDI_PERMISSIONS.has(permission)
  })

  registerIpc()
  createWindow()
  Menu.setApplicationMenu(buildApplicationMenu())
  registerGlobalShortcuts()

  // 创建系统级虚拟端口，供 DAW 把本应用选为输入设备
  startVirtualMidi((bytes, port) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('virtual:midi', { bytes, port })
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('before-quit', () => {
  globalShortcut.unregisterAll()
  closeVirtualMidi()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
