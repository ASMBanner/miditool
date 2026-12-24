import { useCallback, useEffect, useRef, useState } from 'react'
import { useMidi } from '../hooks/useMidi'
import { emitMidiIn } from '../lib/midiBus'
import { MAX_ZONE_FADE, MSG_META, ZONE_DEFAULTS, buildMessage, buildNrpn, clamp, normalizeZoneSplits } from '../lib/midi'
import type { IdentityReply, LogEntry, MessageConfig, MsgType, NrpnConfig, OutputSpace, ZoneConfig } from '../lib/midi'
import { BenchCard } from './BenchCard'
import { DeviceBar } from './DeviceBar'
import { DiagCard } from './DiagCard'
import { MessageCard } from './MessageCard'
import { MpeCard } from './MpeCard'
import { NrpnCard } from './NrpnCard'
import { PatchLibraryCard } from './PatchLibraryCard'
import { Piano } from './Piano'
import type { AftertouchMode } from './Piano'
import { ProfileCard } from './ProfileCard'
import { RawSend } from './RawSend'
import { RecorderCard } from './RecorderCard'
import { RouterCard } from './RouterCard'
import { SpaceMonitorCard } from './SpaceMonitorCard'
import { NrpnSelfTestCard } from './NrpnSelfTestCard'
import { ThruFxCard } from './ThruFxCard'
import { TimedSend } from './TimedSend'
import { TransportCard } from './TransportCard'
import { WheelCard } from './WheelCard'
import { ZonesCard } from './ZonesCard'
import { MPE_DEFAULTS, normalizeMpeConfig } from '../lib/mpe'
import type { MpeChannelUsage, MpeConfig } from '../lib/mpe'
import type { MpeInputSnapshot } from '../lib/mpeInput'
import { THRU_FX_DEFAULTS, normalizeThruFx } from '../lib/thruFx'
import type { ThruFxConfig } from '../lib/thruFx'
import type { MidiFileInfo, RecordedEvent } from '../lib/smf'

interface InstrumentState {
  velocity: number
  volume: number
  channel: number
  aftertouch: AftertouchMode
  positionVelocity: boolean
  pitchChannel: number
}

interface DiagState {
  identity: IdentityReply | null
  externalBpm: number | null
  clockInterval: number | null
  clockJitter: number | null
  externalRunning: boolean
}

interface TransportState {
  bpm: number
  sending: boolean
  externalBpm: number | null
  externalRunning: boolean
  metronome: boolean
  countInEnabled: boolean
  countIn: number | null
  beat: number
}

interface MpeState {
  config: MpeConfig
  enabled: boolean
  usage: MpeChannelUsage[]
  input?: MpeInputSnapshot
}

interface RecorderState {
  recording: boolean
  playing: boolean
  count: number
  duration: number
  events: RecordedEvent[]
  startTime: number | null
  importMeta: { name: string; info: MidiFileInfo } | null
  playhead: number
  loopEnabled: boolean
  loopStart: number
  loopEnd: number
  undoCount: number
  redoCount: number
}

const WIDGET_TITLES: Record<string, string> = {
  nrpn: 'NRPN',
  raw: 'SYSEX',
  instrument: '演奏面板',
  wheel: 'WHEEL',
  router: '输出控件',
  diag: '设备诊断',
  timed: '定时发送',
  transport: '时钟与传输',
  zones: '分区与分层',
  mpe: 'MPE 演奏',
  thrufx: '直通处理',
  recorder: '录制与回放',
  profile: '设备参数',
  bench: '延迟基准',
  patches: '补丁库',
  nrpncheck: 'NRPN 自检'
}

export function DetachedWidget({ id }: { id: string }) {
  const api = window.api
  const isSpaceMonitor = id.startsWith('space:')
  const [cardConfig, setCardConfig] = useState<MessageConfig | null>(null)
  const [nrpn, setNrpn] = useState<NrpnConfig>({ channel: 1, param: 0, value: 0 })
  const [wheelChannel, setWheelChannel] = useState(1)
  const [spaces, setSpaces] = useState<OutputSpace[]>([])
  const [spaceEntries, setSpaceEntries] = useState<Record<string, LogEntry[]>>({})
  const [space, setSpace] = useState<OutputSpace | null>(null)
  const [spaceLog, setSpaceLog] = useState<LogEntry[]>([])
  const [instrument, setInstrument] = useState<InstrumentState>({
    velocity: 100,
    volume: 100,
    channel: 1,
    aftertouch: 'off',
    positionVelocity: false,
    pitchChannel: 1
  })
  const [diag, setDiag] = useState<DiagState>({
    identity: null,
    externalBpm: null,
    clockInterval: null,
    clockJitter: null,
    externalRunning: false
  })
  const [transport, setTransport] = useState<TransportState>({
    bpm: 120,
    sending: false,
    externalBpm: null,
    externalRunning: false,
    metronome: false,
    countInEnabled: false,
    countIn: null,
    beat: -1
  })
  const [zones, setZones] = useState<ZoneConfig>(ZONE_DEFAULTS)
  const [thruFx, setThruFx] = useState<ThruFxConfig>(THRU_FX_DEFAULTS)
  const [mpe, setMpe] = useState<MpeState>({
    config: MPE_DEFAULTS,
    enabled: false,
    usage: []
  })
  const [recorder, setRecorder] = useState<RecorderState>({
    recording: false,
    playing: false,
    count: 0,
    duration: 0,
    events: [],
    startTime: null,
    importMeta: null,
    playhead: 0,
    loopEnabled: false,
    loopStart: 0,
    loopEnd: 0,
    undoCount: 0,
    redoCount: 0
  })

  const cardType: MsgType | null = id.startsWith('card:') ? (id.slice(5) as MsgType) : null

  const noop = useCallback(() => undefined, [])
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)
  const notify = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2600)
  }, [])
  useEffect(() => {
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    }
  }, [])
  const handleInbound = useCallback((bytes: number[], device?: string) => {
    emitMidiIn(bytes, device)
  }, [])
  const midi = useMidi(handleInbound, { storageKey: `midi-studio.devices.widget.${id}` })
  const sendBytes = useCallback(
    (bytes: number[]) => {
      midi.send(bytes)
      return true
    },
    [midi]
  )

  useEffect(() => {
    if (!api) return
    const off = api.onWidgetState((payload) => {
      if (payload.id !== id) return
      const state = payload.state as Record<string, unknown> | null
      if (!state) return
      if (cardType && state.config) {
        setCardConfig(state.config as MessageConfig)
      } else if (id === 'nrpn' && state.config) {
        setNrpn(state.config as NrpnConfig)
      } else if (id === 'wheel') {
        if (typeof state.channel === 'number') setWheelChannel(clamp(state.channel, 1, 16))
      } else if (id === 'router') {
        if (Array.isArray(state.spaces)) setSpaces(state.spaces as OutputSpace[])
        if (state.entries && typeof state.entries === 'object') {
          setSpaceEntries(state.entries as Record<string, LogEntry[]>)
        }
      } else if (id.startsWith('space:')) {
        if (state.space && typeof state.space === 'object') {
          setSpace(state.space as OutputSpace)
        }
        if (Array.isArray(state.entries)) setSpaceLog(state.entries as LogEntry[])
      } else if (id === 'instrument') {
        setInstrument((prev) => ({
          velocity: typeof state.velocity === 'number' ? state.velocity : prev.velocity,
          volume: typeof state.volume === 'number' ? state.volume : prev.volume,
          channel: typeof state.channel === 'number' ? clamp(state.channel, 1, 16) : prev.channel,
          aftertouch:
            state.aftertouch === 'poly' || state.aftertouch === 'channel'
              ? state.aftertouch
              : state.aftertouch === 'off'
                ? 'off'
                : prev.aftertouch,
          positionVelocity:
            typeof state.positionVelocity === 'boolean'
              ? state.positionVelocity
              : prev.positionVelocity,
          pitchChannel: typeof state.pitchChannel === 'number' ? state.pitchChannel : prev.pitchChannel
        }))
      } else if (id === 'diag') {
        setDiag({
          identity:
            state.identity && typeof state.identity === 'object'
              ? (state.identity as IdentityReply)
              : null,
          externalBpm: typeof state.externalBpm === 'number' ? state.externalBpm : null,
          clockInterval: typeof state.clockInterval === 'number' ? state.clockInterval : null,
          clockJitter: typeof state.clockJitter === 'number' ? state.clockJitter : null,
          externalRunning: state.externalRunning === true
        })
      } else if (id === 'transport') {
        setTransport((prev) => ({
          bpm: typeof state.bpm === 'number' ? clamp(state.bpm, 20, 300) : prev.bpm,
          sending: typeof state.sending === 'boolean' ? state.sending : prev.sending,
          externalBpm: typeof state.externalBpm === 'number' ? state.externalBpm : null,
          externalRunning: state.externalRunning === true,
          metronome: typeof state.metronome === 'boolean' ? state.metronome : prev.metronome,
          countInEnabled:
            typeof state.countInEnabled === 'boolean' ? state.countInEnabled : prev.countInEnabled,
          countIn: typeof state.countIn === 'number' ? state.countIn : null,
          beat: typeof state.beat === 'number' ? state.beat : -1
        }))
      } else if (id === 'zones') {
        if (state.config && typeof state.config === 'object') {
          const next = state.config as Partial<ZoneConfig>
          const channels = Array.isArray(next.channels) ? next.channels : null
          setZones({
            enabled: next.enabled === true,
            splits: normalizeZoneSplits(next.splits),
            channels:
              channels && channels.length >= 4
                ? [
                    clamp(Number(channels[0]) || 1, 1, 16),
                    clamp(Number(channels[1]) || 1, 1, 16),
                    clamp(Number(channels[2]) || 1, 1, 16),
                    clamp(Number(channels[3]) || 1, 1, 16)
                  ]
                : ZONE_DEFAULTS.channels,
            fade:
              typeof next.fade === 'number' && Number.isFinite(next.fade)
                ? clamp(next.fade, 0, MAX_ZONE_FADE)
                : ZONE_DEFAULTS.fade
          })
        }
      } else if (id === 'thrufx') {
        setThruFx(
          state.config && typeof state.config === 'object'
            ? normalizeThruFx(state.config as Partial<ThruFxConfig>)
            : THRU_FX_DEFAULTS
        )
      } else if (id === 'mpe') {
        setMpe((prev) => ({
          config:
            state.config && typeof state.config === 'object'
              ? normalizeMpeConfig(state.config)
              : prev.config,
          enabled: typeof state.enabled === 'boolean' ? state.enabled : prev.enabled,
          usage: Array.isArray(state.usage) ? (state.usage as MpeChannelUsage[]) : [],
          input:
            state.input && typeof state.input === 'object'
              ? (state.input as MpeInputSnapshot)
              : undefined
        }))
      } else if (id === 'recorder') {
        setRecorder({
          recording: state.recording === true,
          playing: state.playing === true,
          count: typeof state.count === 'number' ? state.count : 0,
          duration: typeof state.duration === 'number' ? state.duration : 0,
          events: Array.isArray(state.events) ? (state.events as RecordedEvent[]) : [],
          startTime: typeof state.startTime === 'number' ? state.startTime : null,
          importMeta:
            state.importMeta && typeof state.importMeta === 'object'
              ? (state.importMeta as { name: string; info: MidiFileInfo })
              : null,
          playhead: typeof state.playhead === 'number' ? state.playhead : 0,
          loopEnabled: state.loopEnabled === true,
          loopStart: typeof state.loopStart === 'number' ? state.loopStart : 0,
          loopEnd: typeof state.loopEnd === 'number' ? state.loopEnd : 0,
          undoCount: typeof state.undoCount === 'number' ? state.undoCount : 0,
          redoCount: typeof state.redoCount === 'number' ? state.redoCount : 0
        })
      }
    })
    api.requestWidgetState(id)
    return off
  }, [api, id, cardType])

  const send = useCallback(
    (action: string, data?: unknown) => {
      window.api?.sendWidgetControl(id, action, data)
    },
    [id]
  )

  const updateSettings = (patch: Partial<InstrumentState>): void => {
    setInstrument((prev) => ({ ...prev, ...patch }))
    send('instrument:settings', patch)
  }

  const changeInstrumentChannel = (channel: number): void => {
    const next = clamp(Math.round(channel), 1, 16)
    if (next === instrument.channel) return
    midi.send([0xb0 | (instrument.channel - 1), 120, 0])
    midi.send([0xb0 | (instrument.channel - 1), 123, 0])
    updateSettings({ channel: next })
  }

  const changeWheelChannel = (channel: number): void => {
    const next = clamp(Math.round(channel), 1, 16)
    if (next === wheelChannel) return
    midi.send([0xb0 | (wheelChannel - 1), 120, 0])
    midi.send([0xb0 | (wheelChannel - 1), 123, 0])
    setWheelChannel(next)
    send('wheel:channel', { channel: next })
  }

  const title = cardType
    ? MSG_META[cardType]?.label ?? '消息卡片'
    : isSpaceMonitor
      ? space
        ? `输出 · ${space.name}`
        : '输出监视'
      : WIDGET_TITLES[id] ?? '模块'

  let body = null
  if (cardType) {
    const config = cardConfig ?? { channel: 1, v1: 64, v2: 64 }
    body = (
      <MessageCard
        type={cardType}
        config={config}
        collapsed={false}
        onChange={(next) => {
          setCardConfig(next)
          send('card:update', next)
        }}
        onSend={(next) => {
          midi.send(buildMessage(cardType, next ?? config))
        }}
        onReleaseNote={(note) => {
          midi.send([0x80, clamp(note), 0])
        }}
        onSavePreset={(name) => send('card:savePreset', { name })}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'nrpn') {
    body = (
      <NrpnCard
        config={nrpn}
        collapsed={false}
        onChange={(next) => {
          setNrpn(next)
          send('nrpn:update', next)
        }}
        onSend={(next) => midi.send(buildNrpn(next ?? nrpn))}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'raw') {
    body = (
      <RawSend
        collapsed={false}
        onSend={(bytes) => {
          midi.send(bytes)
          return true
        }}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'profile') {
    body = (
      <ProfileCard
        collapsed={false}
        onToggleCollapse={noop}
        onSend={sendBytes}
        onNotify={notify}
      />
    )
  } else if (id === 'bench') {
    body = (
      <BenchCard collapsed={false} onToggleCollapse={noop} onSend={sendBytes} onNotify={notify} />
    )
  } else if (id === 'patches') {
    body = (
      <PatchLibraryCard
        collapsed={false}
        onToggleCollapse={noop}
        onSend={sendBytes}
        onNotify={notify}
      />
    )
  } else if (id === 'nrpncheck') {
    body = (
      <NrpnSelfTestCard
        collapsed={false}
        onToggleCollapse={noop}
        onSend={sendBytes}
        onNotify={notify}
        outputs={midi.outputTargets
          .filter((target) => target !== 'all' && !target.startsWith('virtual'))
          .map((target) => ({
            id: target,
            name: midi.outputs.find((item) => item.id === target)?.name ?? target
          }))}
        inputs={midi.inputs.filter((item) => midi.selectedInputIds.includes(item.id))}
        onSendTo={(target, bytes) => midi.sendTo(target, bytes) > 0}
      />
    )
  } else if (id === 'instrument') {
    body = (
      <Piano
        velocity={instrument.velocity}
        volume={instrument.volume}
        channel={instrument.channel}
        aftertouch={instrument.aftertouch}
        positionVelocity={instrument.positionVelocity}
        onVelocityChange={(velocity) => updateSettings({ velocity })}
        onVolumeChange={(volume) => {
          updateSettings({ volume })
          midi.send([0xb0 | (instrument.channel - 1), 7, clamp(volume)])
        }}
        onChannelChange={changeInstrumentChannel}
        onAftertouchChange={(aftertouch) => updateSettings({ aftertouch })}
        onPositionVelocityChange={(positionVelocity) => updateSettings({ positionVelocity })}
        onNoteOn={(note, velocity) =>
          midi.send([0x90 | (instrument.channel - 1), clamp(note), clamp(velocity)])
        }
        onNoteOff={(note) => midi.send([0x80 | (instrument.channel - 1), clamp(note), 0])}
        onAftertouch={(note, pressure, mode) =>
          midi.send(
            mode === 'poly'
              ? [0xa0 | (instrument.channel - 1), clamp(note), clamp(pressure)]
              : [0xd0 | (instrument.channel - 1), clamp(pressure)]
          )
        }
      />
    )
  } else if (id === 'wheel') {
    body = (
      <WheelCard
        channel={wheelChannel}
        collapsed={false}
        onSend={(bytes) => midi.send(bytes)}
        onChannelChange={changeWheelChannel}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'router') {
    body = (
      <RouterCard
        spaces={spaces}
        entries={spaceEntries}
        outputs={midi.outputs}
        virtualReady={midi.virtualReady}
        virtualPorts={midi.virtualPorts}
        collapsed={false}
        onChange={(next) => {
          setSpaces(next)
          send('router:update', next)
        }}
        onToggleCollapse={() => undefined}
        onClearEntries={(spaceId) => {
          setSpaceEntries((prev) =>
            prev[spaceId]?.length ? { ...prev, [spaceId]: [] } : prev
          )
          send('router:clear', { spaceId })
        }}
      />
    )
  } else if (id === 'diag') {
    body = (
      <DiagCard
        collapsed={false}
        identity={diag.identity}
        externalBpm={diag.externalBpm}
        clockInterval={diag.clockInterval}
        clockJitter={diag.clockJitter}
        externalRunning={diag.externalRunning}
        onIdentityRequest={() => send('diag:identity')}
        onClearIdentity={() => send('diag:clear')}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'timed') {
    body = (
      <TimedSend
        collapsed={false}
        onSend={(bytes) => {
          midi.send(bytes)
          return true
        }}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'transport') {
    body = (
      <TransportCard
        collapsed={false}
        bpm={transport.bpm}
        sending={transport.sending}
        externalBpm={transport.externalBpm}
        externalRunning={transport.externalRunning}
        metronome={transport.metronome}
        countInEnabled={transport.countInEnabled}
        countIn={transport.countIn}
        beat={transport.beat}
        onBpmChange={(bpm) => send('transport:bpm', { bpm })}
        onToggleSending={() => send('transport:toggleSending')}
        onToggleMetronome={() => send('transport:toggleMetronome')}
        onToggleCountIn={() => send('transport:toggleCountIn')}
        onSend={(bytes) => send('transport:send', { bytes })}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'zones') {
    body = (
      <ZonesCard
        config={zones}
        collapsed={false}
        onChange={(next) => {
          setZones(next)
          send('zones:update', next)
        }}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'mpe') {
    body = (
      <MpeCard
        config={mpe.config}
        enabled={mpe.enabled}
        usage={mpe.usage}
        input={mpe.input}
        collapsed={false}
        onChange={(next) => {
          setMpe((prev) => ({ ...prev, config: next }))
          send('mpe:update', { config: next })
        }}
        onToggle={(enabled) => {
          setMpe((prev) => ({ ...prev, enabled }))
          send('mpe:toggle', { enabled })
        }}
        onApply={() => send('mpe:apply')}
        onReset={() => send('mpe:reset')}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'thrufx') {
    body = (
      <ThruFxCard
        config={thruFx}
        collapsed={false}
        onChange={(next) => {
          setThruFx(next)
          send('thrufx:update', next)
        }}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (id === 'recorder') {
    body = (
      <RecorderCard
        collapsed={false}
        recording={recorder.recording}
        playing={recorder.playing}
        count={recorder.count}
        duration={recorder.duration}
        events={recorder.events}
        startTime={recorder.startTime}
        importMeta={recorder.importMeta}
        playhead={recorder.playhead}
        loopEnabled={recorder.loopEnabled}
        loopStart={recorder.loopStart}
        loopEnd={recorder.loopEnd}
        onSeek={(offset) => send('recorder:seek', { offset })}
        onToggleRecord={() => send('recorder:toggleRecord')}
        onPlay={() => send('recorder:play')}
        onStop={() => send('recorder:stop')}
        onExport={() => send('recorder:export')}
        onClear={() => send('recorder:clear')}
        onToggleLoop={() => send('recorder:toggleLoop')}
        onSetLoopStart={() => send('recorder:setLoopStart')}
        onSetLoopEnd={() => send('recorder:setLoopEnd')}
        onImport={(file) => {
          void file.arrayBuffer().then((buffer) => {
            send('recorder:import', {
              name: file.name,
              data: Array.from(new Uint8Array(buffer))
            })
          })
        }}
        onQuantize={(grid) => send('recorder:quantize', { grid })}
        onVelocityChange={(velocity, notes) => send('recorder:velocity', { velocity, notes })}
        onSwing={(grid, percent) => send('recorder:swing', { grid, percent })}
        onVelocityQuantize={(levels, notes) =>
          send('recorder:velocityQuantize', { levels, notes })
        }
        onNoteChange={(edit) => send('recorder:noteChange', { edit })}
        onNoteDelete={(notes) => send('recorder:noteDelete', { notes })}
        onCopyNotes={(notes) => send('recorder:copyNotes', { notes })}
        onPasteNotes={() => send('recorder:pasteNotes')}
        undoCount={recorder.undoCount}
        redoCount={recorder.redoCount}
        onUndo={() => send('recorder:undo')}
        onRedo={() => send('recorder:redo')}
        onToggleCollapse={() => undefined}
      />
    )
  } else if (isSpaceMonitor && space) {
    body = (
      <SpaceMonitorCard
        space={space}
        entries={spaceLog}
        fillWindow
        onClear={() => {
          setSpaceLog([])
          send('space:clear')
        }}
      />
    )
  }

  return (
    <div className="detached-widget">
      {!isSpaceMonitor &&
        id !== 'diag' &&
        id !== 'transport' &&
        id !== 'zones' &&
        id !== 'mpe' &&
        id !== 'thrufx' &&
        id !== 'recorder' && (
        <DeviceBar
          compact
          mode={id === 'nrpncheck' ? 'both' : 'out'}
          status={midi.status}
          inputs={midi.inputs}
          outputs={midi.outputs}
          selectedInputIds={midi.selectedInputIds}
          outputTargets={midi.outputTargets}
          onInputsChange={midi.setSelectedInputIds}
          onOutputChange={midi.setOutputTargets}
          onSelectAllInputs={midi.selectAllInputs}
          virtualReady={midi.virtualReady}
          virtualPorts={midi.virtualPorts}
        />
      )}
      <header className="detached-widget-head">
        <h2>{title}</h2>
        <button type="button" className="text-btn" onClick={() => api?.recallWidget(id)}>
          收回主窗口
        </button>
      </header>
      {notice && <div className="detached-notice">{notice}</div>}
      <div className="detached-widget-body">{body}</div>
    </div>
  )
}
