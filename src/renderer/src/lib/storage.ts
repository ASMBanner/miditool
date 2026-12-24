export const STORAGE_KEYS = {
  cards: 'midi-studio.cards',
  presets: 'midi-studio.presets',
  devices: 'midi-studio.devices',
  piano: 'midi-studio.piano',
  layout: 'midi-studio.layout',
  collapsed: 'midi-studio.collapsed',
  monitorHeights: 'midi-studio.monitor-heights',
  routeThru: 'midi-studio.route.thru',
  nrpn: 'midi-studio.nrpn',
  hiddenWidgets: 'midi-studio.widgets.hidden',
  widgetSizes: 'midi-studio.widgets.size',
  lockedWidgets: 'midi-studio.widgets.locked',
  spaces: 'midi-studio.output.spaces',
  systemProfiles: 'midi-studio.system.profiles',
  virtualPorts: 'midi-studio.virtual.ports',
  layoutFocus: 'midi-studio.layout.focus',
  layoutPreset: 'midi-studio.layout.preset',
  transport: 'midi-studio.transport',
  zones: 'midi-studio.zones',
  mpe: 'midi-studio.mpe',
  mpeInput: 'midi-studio.mpe.input',
  ccMap: 'midi-studio.cc.map',
  thruFx: 'midi-studio.thru.fx',
  timed: 'midi-studio.timed',
  importedProfiles: 'midi-studio.profiles.imported',
  profileSelected: 'midi-studio.profile.selected',
  profileChannel: 'midi-studio.profile.channel',
  profileMode: 'midi-studio.profile.mode',
  profileValues: 'midi-studio.profile.values',
  bench: 'midi-studio.bench',
  patches: 'midi-studio.patches',
  nrpncheck: 'midi-studio.nrpncheck'
} as const

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function saveJSON(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // 存储失败不影响使用
  }
}
