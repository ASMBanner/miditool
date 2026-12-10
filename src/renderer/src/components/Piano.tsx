import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { PIANO_KEY_COUNT, PIANO_LOWEST_NOTE, clamp, keyHue, noteName } from '../lib/midi'
import { KeyboardIcon } from './icons'
import { DragGrip, WidgetClose } from './Widget'

const BLACK_SEMITONES = new Set([1, 3, 6, 8, 10])

const KEY_MAP: Record<string, number> = {
  a: 0,
  w: 1,
  s: 2,
  e: 3,
  d: 4,
  f: 5,
  t: 6,
  g: 7,
  y: 8,
  h: 9,
  u: 10,
  j: 11,
  k: 12
}

export type AftertouchMode = 'off' | 'poly' | 'channel' | 'mpe'

type HoldSource = 'keyboard' | 'pointer'

interface HoldState {
  timer: number
  pressure: number
  source: HoldSource
  /** 鼠标按下时的坐标，用于纵向上压力 / 横向滑音 */
  startX: number
  startY: number
  lastY: number
  /** MPE 横向拖动换算出的 CC74 值 */
  slide: number
}

/** 鼠标上下拖动多少像素对应满量程 0-127 */
const AT_DRAG_RANGE = 160

interface PianoProps {
  velocity: number
  volume: number
  /** MIDI 输出通道 1–16（MPE 模式下固定由引擎分配） */
  channel: number
  aftertouch: AftertouchMode
  positionVelocity: boolean
  onVelocityChange: (velocity: number) => void
  onVolumeChange: (volume: number) => void
  onChannelChange: (channel: number) => void
  onAftertouchChange: (mode: AftertouchMode) => void
  onPositionVelocityChange: (enabled: boolean) => void
  onNoteOn: (note: number, velocity: number) => void
  onNoteOff: (note: number) => void
  onAftertouch: (note: number, pressure: number, mode: 'poly' | 'channel' | 'mpe') => void
  /** MPE 横向滑音（CC74） */
  onSlide?: (note: number, value: number) => void
  /** MPE 双区分键点，null 表示不显示分键线 */
  mpeSplit?: number | null
  /** 当前音符占用的 MPE 成员通道 */
  mpeChannelOf?: (note: number) => number | null
  /** PANIC 计数变化时清空按住的琴键 */
  panicNonce?: number
}

interface HoverInfo {
  note: number
  x: number
  y: number
  velocity: number | null
}

export function Piano({
  velocity,
  volume,
  channel,
  aftertouch,
  positionVelocity,
  onVelocityChange,
  onVolumeChange,
  onChannelChange,
  onAftertouchChange,
  onPositionVelocityChange,
  onNoteOn,
  onNoteOff,
  onAftertouch,
  onSlide,
  mpeSplit = null,
  mpeChannelOf,
  panicNonce = 0
}: PianoProps) {
  const [activeNotes, setActiveNotes] = useState<number[]>([])
  const [atValues, setAtValues] = useState<Record<number, number>>({})
  const [hover, setHover] = useState<HoverInfo | null>(null)
  const activeRef = useRef<Set<number>>(new Set())
  const holdRef = useRef<Map<number, HoldState>>(new Map())

  const velocityRef = useRef(velocity)
  velocityRef.current = velocity
  const aftertouchRef = useRef(aftertouch)
  aftertouchRef.current = aftertouch
  const onNoteOnRef = useRef(onNoteOn)
  onNoteOnRef.current = onNoteOn
  const onNoteOffRef = useRef(onNoteOff)
  onNoteOffRef.current = onNoteOff
  const onAftertouchRef = useRef(onAftertouch)
  onAftertouchRef.current = onAftertouch
  const onSlideRef = useRef(onSlide)
  onSlideRef.current = onSlide

  /** 电脑键盘 A-K 从 C4 开始弹奏 */
  const baseNote = 60

  const stopHold = useCallback((note: number) => {
    const hold = holdRef.current.get(note)
    if (!hold) return
    if (hold.timer) window.clearInterval(hold.timer)
    holdRef.current.delete(note)
    setAtValues((prev) => {
      if (!(note in prev)) return prev
      const next = { ...prev }
      delete next[note]
      return next
    })
    const mode = aftertouchRef.current
    if (mode === 'poly') {
      onAftertouchRef.current(note, 0, 'poly')
    } else if (mode === 'channel' && holdRef.current.size === 0) {
      onAftertouchRef.current(note, 0, 'channel')
    } else if (mode === 'mpe') {
      onAftertouchRef.current(note, 0, 'mpe')
    }
  }, [])

  const startHold = useCallback(
    (note: number, source: HoldSource = 'keyboard', startY = 0, startX = 0) => {
      const mode = aftertouchRef.current
      if (mode === 'off' || holdRef.current.has(note)) return
      const state: HoldState = {
        timer: 0,
        pressure: 0,
        source,
        startX,
        startY,
        lastY: startY,
        slide: 64
      }
      // 键盘按下时随时间自动爬升；鼠标按下时改由上下拖动控制
      if (source === 'keyboard') {
        state.timer = window.setInterval(() => {
          if (!holdRef.current.has(note)) return
          state.pressure = Math.min(127, state.pressure + 11)
          setAtValues((prev) => ({ ...prev, [note]: state.pressure }))
          onAftertouchRef.current(note, state.pressure, mode)
          if (state.pressure >= 127) {
            window.clearInterval(state.timer)
            state.timer = 0
          }
        }, 120)
      }
      holdRef.current.set(note, state)
    },
    []
  )

  /** 鼠标按住琴键后拖动：纵向换算 0-127 压力，MPE 下横向换算 CC74 滑音 */
  const dragPressure = useCallback((note: number, clientY: number, clientX: number) => {
    const hold = holdRef.current.get(note)
    if (!hold || hold.source !== 'pointer') return
    hold.lastY = clientY
    const mode = aftertouchRef.current
    if (mode === 'off') return
    const pressure = clamp(
      Math.round(((hold.startY - clientY) / AT_DRAG_RANGE) * 127),
      0,
      127
    )
    if (pressure !== hold.pressure) {
      hold.pressure = pressure
      setAtValues((prev) => ({ ...prev, [note]: pressure }))
      onAftertouchRef.current(note, pressure, mode)
    }
    if (mode !== 'mpe') return
    const slide = clamp(
      Math.round(64 + ((clientX - hold.startX) / AT_DRAG_RANGE) * 63),
      0,
      127
    )
    if (slide === hold.slide) return
    hold.slide = slide
    onSlideRef.current?.(note, slide)
  }, [])

  const pressNote = useCallback(
    (
      note: number,
      source: HoldSource = 'keyboard',
      startY = 0,
      velocityOverride?: number,
      startX = 0
    ) => {
      if (activeRef.current.has(note)) return
      activeRef.current.add(note)
      setActiveNotes(Array.from(activeRef.current))
      onNoteOnRef.current(
        note,
        clamp(Math.round(velocityOverride ?? velocityRef.current), 1, 127)
      )
      startHold(note, source, startY, startX)
    },
    [startHold]
  )

  const releaseNote = useCallback((note: number) => {
    if (!activeRef.current.has(note)) return
    activeRef.current.delete(note)
    setActiveNotes(Array.from(activeRef.current))
    stopHold(note)
    onNoteOffRef.current(note)
  }, [stopHold])

  // 切换 Aftertouch 模式时重启当前按住琴键的压力输出
  useEffect(() => {
    const pointerPos = new Map<number, { x: number; y: number }>()
    for (const [note, hold] of holdRef.current) {
      if (hold.timer) window.clearInterval(hold.timer)
      if (hold.source === 'pointer') pointerPos.set(note, { x: hold.startX, y: hold.lastY })
    }
    holdRef.current.clear()
    setAtValues({})
    if (aftertouch === 'off') return
    for (const note of activeRef.current) {
      const pos = pointerPos.get(note)
      if (pos) startHold(note, 'pointer', pos.y, pos.x)
      else startHold(note, 'keyboard')
    }
  }, [aftertouch, startHold])

  useEffect(() => {
    const holds = holdRef.current
    return () => {
      for (const hold of holds.values()) {
        if (hold.timer) window.clearInterval(hold.timer)
      }
      holds.clear()
    }
  }, [])

  // PANIC 后静音已由 App 发送，这里只同步清空琴键与压力显示
  useEffect(() => {
    if (panicNonce === 0) return
    for (const hold of holdRef.current.values()) {
      if (hold.timer) window.clearInterval(hold.timer)
    }
    holdRef.current.clear()
    activeRef.current.clear()
    setActiveNotes([])
    setAtValues({})
  }, [panicNonce])

  // 切换输出通道时清空按住的音符（主进程会向旧通道发送 All Sound Off）
  useEffect(() => {
    for (const hold of holdRef.current.values()) {
      if (hold.timer) window.clearInterval(hold.timer)
    }
    holdRef.current.clear()
    activeRef.current.clear()
    setActiveNotes([])
    setAtValues({})
  }, [channel])

  // 电脑键盘弹奏
  useEffect(() => {
    const pressedKeys = new Map<string, number>()

    const isEditable = (target: EventTarget | null): boolean => {
      const element = target as HTMLElement | null
      if (!element) return false
      return (
        element.tagName === 'INPUT' ||
        element.tagName === 'TEXTAREA' ||
        element.tagName === 'SELECT' ||
        element.isContentEditable
      )
    }

    const handleDown = (event: KeyboardEvent): void => {
      if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (isEditable(event.target)) return
      const key = event.key.toLowerCase()
      const offset = KEY_MAP[key]
      if (offset === undefined) return
      event.preventDefault()
      if (pressedKeys.has(key)) return
      const note = baseNote + offset
      pressedKeys.set(key, note)
      pressNote(note)
    }

    const handleUp = (event: KeyboardEvent): void => {
      const key = event.key.toLowerCase()
      const note = pressedKeys.get(key)
      if (note === undefined) return
      pressedKeys.delete(key)
      releaseNote(note)
    }

    const releaseAll = (): void => {
      for (const note of pressedKeys.values()) releaseNote(note)
      pressedKeys.clear()
    }

    window.addEventListener('keydown', handleDown)
    window.addEventListener('keyup', handleUp)
    window.addEventListener('blur', releaseAll)

    return () => {
      window.removeEventListener('keydown', handleDown)
      window.removeEventListener('keyup', handleUp)
      window.removeEventListener('blur', releaseAll)
      releaseAll()
    }
  }, [baseNote, pressNote, releaseNote])

  const notes = Array.from(
    { length: PIANO_KEY_COUNT },
    (_, index) => PIANO_LOWEST_NOTE + index
  )
  const whites = notes.filter((note) => !BLACK_SEMITONES.has(note % 12))
  const blacks = notes.filter((note) => BLACK_SEMITONES.has(note % 12))
  const whiteWidth = 100 / whites.length
  const splitLeft =
    mpeSplit === null ? null : (whites.filter((note) => note < mpeSplit).length / whites.length) * 100

  const pressureOf = (note: number): number | null => {
    if (aftertouch === 'off' || !activeNotes.includes(note)) return null
    return atValues[note] ?? 0
  }

  // 力度越大，按下后的暗化层略深，但保持彩虹色明亮
  const pressDepth = Math.min(0.24, 0.04 + (velocity / 127) * 0.2)

  // 按音高给每个琴键分配彩虹色相
  const hueFor = (note: number): number => keyHue(note, notes[0])

  /** 按键内纵向位置换算力度：顶部最轻、底部最重 */
  const velocityAt = (element: HTMLElement, clientY: number): number => {
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) return 1
    // 注意不能复用 clamp：clamp 内部会四舍五入，比例会被压成 0/1
    const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
    return Math.min(127, Math.max(1, Math.round(1 + ratio * 126)))
  }

  const updateHover = (note: number, event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (event.buttons !== 0) return
    setHover({
      note,
      x: event.clientX,
      y: event.clientY,
      velocity: positionVelocity ? velocityAt(event.currentTarget, event.clientY) : null
    })
  }

  const handlePointerDown = (note: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault()
    setHover(null)
    event.currentTarget.setPointerCapture(event.pointerId)
    const clickVelocity = positionVelocity ? velocityAt(event.currentTarget, event.clientY) : undefined
    pressNote(note, 'pointer', event.clientY, clickVelocity, event.clientX)
  }
  const handlePointerMove = (note: number) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.buttons === 0) {
      updateHover(note, event)
      return
    }
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    dragPressure(note, event.clientY, event.clientX)
  }
  const handlePointerUp = (note: number) => () => releaseNote(note)

  return (
    <section className="piano-section">
      <div className="piano-head">
        <div className="piano-title">
          <DragGrip title="拖动调整乐器区位置" />
          <span className="piano-icon">
            <KeyboardIcon size={16} />
          </span>
          <h2>虚拟钢琴</h2>
          <span className="piano-hint">A W S E D F T G Y H U J K</span>
        </div>
        <div className="piano-controls">
          <label
            className={`piano-ch ${aftertouch === 'mpe' ? 'is-disabled' : ''}`}
            title={
              aftertouch === 'mpe'
                ? 'MPE 模式下由引擎分配主通道与成员通道，无法手动选择'
                : '虚拟钢琴的 MIDI 输出通道（1–16）'
            }
          >
            <span>Ch</span>
            <select
              value={channel}
              disabled={aftertouch === 'mpe'}
              onChange={(event) => onChannelChange(Number(event.target.value))}
            >
              {Array.from({ length: 16 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <label className="piano-vol" title="发送 CC7 通道音量到当前输出目标">
            <span>Volume</span>
            <input
              type="range"
              min={0}
              max={127}
              value={volume}
              style={{ '--pct': `${(volume / 127) * 100}%` } as CSSProperties}
              onChange={(event) => onVolumeChange(Number(event.target.value))}
            />
            <b>{volume}</b>
          </label>
          <label className={`piano-vel ${positionVelocity ? 'is-disabled' : ''}`}>
            <span>Velocity</span>
            <input
              type="range"
              min={1}
              max={127}
              value={velocity}
              disabled={positionVelocity}
              style={{ '--pct': `${((velocity - 1) / 126) * 100}%` } as CSSProperties}
              onChange={(event) => onVelocityChange(Number(event.target.value))}
            />
            <b>{velocity}</b>
          </label>
          <button
            type="button"
            className={`vel-pos ${positionVelocity ? 'is-active' : ''}`}
            aria-pressed={positionVelocity}
            onClick={() => onPositionVelocityChange(!positionVelocity)}
            title="开启后，鼠标点击琴键的纵向位置决定力度：顶部最轻、底部最重"
          >
            位置力度
          </button>
          <div className="at-control" role="group" aria-label="按住琴键的 Aftertouch 模式">
            <span className="at-label">Hold AT</span>
            <button
              type="button"
              className={`at-btn ${aftertouch === 'off' ? 'is-active' : ''}`}
              onClick={() => onAftertouchChange('off')}
              title="按住琴键时不发送压力"
            >
              关
            </button>
            <button
              type="button"
              className={`at-btn ${aftertouch === 'poly' ? 'is-active' : ''}`}
              onClick={() => onAftertouchChange('poly')}
              title="按住琴键时持续发送 Poly Key Pressure (0xA0)"
            >
              Poly
            </button>
            <button
              type="button"
              className={`at-btn ${aftertouch === 'channel' ? 'is-active' : ''}`}
              onClick={() => onAftertouchChange('channel')}
              title="按住琴键时持续发送 Channel Pressure (0xD0)"
            >
              Channel
            </button>
            <button
              type="button"
              className={`at-btn ${aftertouch === 'mpe' ? 'is-active' : ''}`}
              onClick={() => onAftertouchChange('mpe')}
              title="MPE 演奏：每个音符独立成员通道，纵向压力、横向 CC74 滑音"
            >
              MPE
            </button>
          </div>
          <WidgetClose />
        </div>
      </div>

      <div className="piano-keys">
        <div className="white-keys">
          {whites.map((note) => {
            const pressure = pressureOf(note)
            const active = activeNotes.includes(note)
            const channel = active ? mpeChannelOf?.(note) ?? null : null
            return (
              <button
                key={note}
                type="button"
                className={`piano-key white ${active ? 'is-active' : ''}`}
                style={
                  {
                    '--hue': hueFor(note),
                    ...(active ? { '--press': pressDepth } : {}),
                    ...(pressure === null ? {} : { '--at': pressure / 127 })
                  } as CSSProperties
                }
                onPointerDown={handlePointerDown(note)}
                onPointerUp={handlePointerUp(note)}
                onPointerMove={handlePointerMove(note)}
                onPointerCancel={handlePointerUp(note)}
                onPointerEnter={(event) => updateHover(note, event)}
                onPointerLeave={() => setHover(null)}
                aria-label={`${noteName(note)} (${note})`}
              >
                {note % 12 === 0 && <span className="key-label">{noteName(note)}</span>}
                {channel !== null && <span className="key-ch">CH{channel}</span>}
                {pressure !== null && <span className="key-at">{pressure}</span>}
              </button>
            )
          })}
        </div>
        {blacks.map((note) => {
          const whitesBefore = whites.filter((white) => white < note).length
          const left = whitesBefore * whiteWidth - whiteWidth * 0.31
          const pressure = pressureOf(note)
          const active = activeNotes.includes(note)
          const channel = active ? mpeChannelOf?.(note) ?? null : null
          return (
            <button
              key={note}
              type="button"
              className={`piano-key black ${active ? 'is-active' : ''}`}
              style={
                {
                  left: `${left}%`,
                  width: `${whiteWidth * 0.62}%`,
                  '--hue': hueFor(note),
                  ...(active ? { '--press': pressDepth } : {}),
                  ...(pressure === null ? {} : { '--at': pressure / 127 })
                } as CSSProperties
              }
              onPointerDown={handlePointerDown(note)}
              onPointerUp={handlePointerUp(note)}
              onPointerMove={handlePointerMove(note)}
              onPointerCancel={handlePointerUp(note)}
              onPointerEnter={(event) => updateHover(note, event)}
              onPointerLeave={() => setHover(null)}
              aria-label={`${noteName(note)} (${note})`}
            >
              {channel !== null && <span className="key-ch">CH{channel}</span>}
              {pressure !== null && <span className="key-at">{pressure}</span>}
            </button>
          )
        })}
        {splitLeft !== null && mpeSplit !== null && (
          <div className="piano-split-line" style={{ left: `${splitLeft}%` }} aria-hidden="true">
            <span>{noteName(mpeSplit)}</span>
          </div>
        )}
        {hover && (
          <div
            className="piano-note-tip"
            style={{ left: hover.x, top: hover.y }}
            role="status"
          >
            <b>{noteName(hover.note)}</b>
            <span>NOTE {hover.note}</span>
            {hover.velocity !== null && <em>VEL {hover.velocity}</em>}
          </div>
        )}
      </div>
    </section>
  )
}
