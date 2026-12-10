import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

interface WheelProps {
  channel: number
  /** MPE 下 Pitch 单独跟随最后按下的音符通道 */
  pitchChannel?: number
  /** MPE 下 Mod 固定发送到主通道 */
  modChannel?: number
  onSend: (bytes: number[]) => void
  /** 切换 WHEEL 的输出通道 */
  onChannelChange?: (channel: number) => void
}

const PITCH_CENTER = 8192
const PITCH_MAX = 16383
const MOD_MAX = 127
const TRAVEL = 150

interface WheelUnitProps {
  label: string
  hint: string
  variant: 'pitch' | 'mod'
  min: number
  max: number
  center: number
  spring: boolean
  format: (value: number) => string
  buildBytes: (value: number) => number[]
  onSend: (bytes: number[]) => void
}

function WheelUnit({
  label,
  hint,
  variant,
  min,
  max,
  center,
  spring,
  format,
  buildBytes,
  onSend
}: WheelUnitProps) {
  const [value, setValue] = useState(center)
  const [dragging, setDragging] = useState(false)
  const valueRef = useRef(center)
  const dragRef = useRef<{ startY: number; startValue: number } | null>(null)
  const animRef = useRef<number | null>(null)
  const onSendRef = useRef(onSend)
  onSendRef.current = onSend
  const buildRef = useRef(buildBytes)
  buildRef.current = buildBytes

  const applyValue = (next: number): void => {
    const clipped = Math.max(min, Math.min(max, Math.round(next)))
    if (clipped === valueRef.current) return
    valueRef.current = clipped
    setValue(clipped)
    onSendRef.current(buildRef.current(clipped))
  }

  const stopAnimation = (): void => {
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current)
      animRef.current = null
    }
  }

  const springBack = (): void => {
    stopAnimation()
    if (!spring) return
    const from = valueRef.current
    if (from === center) return
    const start = performance.now()
    const animate = (now: number): void => {
      const t = Math.min(1, (now - start) / 260)
      const eased = 1 - Math.pow(1 - t, 3)
      applyValue(from + (center - from) * eased)
      if (t < 1) {
        animRef.current = requestAnimationFrame(animate)
      } else {
        animRef.current = null
        applyValue(center)
      }
    }
    animRef.current = requestAnimationFrame(animate)
  }

  useEffect(() => {
    return () => stopAnimation()
  }, [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    stopAnimation()
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = { startY: event.clientY, startValue: valueRef.current }
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag) return
    const delta = drag.startY - event.clientY
    applyValue(drag.startValue + (delta / TRAVEL) * (max - min))
  }

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    springBack()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 64 : variant === 'pitch' ? 128 : 1
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') {
      event.preventDefault()
      applyValue(valueRef.current + step)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') {
      event.preventDefault()
      applyValue(valueRef.current - step)
    } else if (event.key === 'Home') {
      event.preventDefault()
      applyValue(min)
    } else if (event.key === 'End') {
      event.preventDefault()
      applyValue(max)
    }
  }

  const shift = `${((center - value) / (max - min)) * 52}px`
  const rawPosition = ((max - value) / (max - min)) * 100
  // 贴近端点时保留一点余量，避免指示条被滚轮边缘的阴影完全遮住
  const position = `${Math.min(94, Math.max(6, rawPosition))}%`
  const intensity =
    variant === 'pitch' ? Math.abs(value - center) / (max - center) : value / MOD_MAX
  const level = value === center ? '' : value > center ? 'up' : 'down'
  const meterStyle: CSSProperties =
    variant === 'mod'
      ? { bottom: 0, height: `${Math.max(1.5, (value / max) * 100)}%` }
      : value >= center
        ? {
            bottom: '50%',
            height: `${Math.max(1.5, ((value - center) / (max - center)) * 50)}%`
          }
        : {
            top: '50%',
            height: `${Math.max(1.5, ((center - value) / (center - min)) * 50)}%`
          }

  return (
    <div
      className={`wheel-unit wheel-unit--${variant}${dragging ? ' is-dragging' : ''}`}
      style={{ '--shift': shift } as CSSProperties}
    >
      <span className="wheel-name">{label}</span>
      <div className="wheel-stage">
        <div className="wheel-scale" aria-hidden="true">
          <span>+</span>
          <i />
          <span>−</span>
        </div>
        <div
          className={`wheel${dragging ? ' is-dragging' : ''}`}
          role="slider"
          tabIndex={0}
          aria-label={variant === 'pitch' ? 'Pitch Bend 滚轮' : 'Modulation 滚轮'}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          style={{ '--pos': position, '--glow': intensity } as CSSProperties}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onDoubleClick={() => applyValue(center)}
          onKeyDown={handleKeyDown}
        >
          {variant === 'mod' && <div className="wheel-fill" />}
          <div className="wheel-ridges" />
          <div className="wheel-thumb" />
          {variant === 'pitch' && <div className="wheel-center-line" />}
        </div>
        <div className="wheel-meter" aria-hidden="true">
          <div className="wheel-meter-fill" style={meterStyle} />
        </div>
      </div>
      <div className="wheel-readout">
        <b className={level}>{format(value)}</b>
        <span>{hint}</span>
      </div>
    </div>
  )
}

export function Wheel({
  channel,
  pitchChannel,
  modChannel,
  onSend,
  onChannelChange
}: WheelProps) {
  const pitchStatus = ((pitchChannel ?? channel) - 1) & 0x0f
  const modStatus = ((modChannel ?? channel) - 1) & 0x0f
  const pitchLabel = (value: number): string => {
    const delta = value - PITCH_CENTER
    return delta > 0 ? `+${delta}` : String(delta)
  }

  return (
    <section className="wheel-section" aria-label="Pitch Bend 与 Modulation 滚轮">
      <div className="wheel-head">
        <h2>WHEEL</h2>
        {onChannelChange ? (
          <label className="wheel-ch" title="WHEEL 的 MIDI 输出通道（1–16）">
            <span>CH</span>
            <select
              value={channel}
              onChange={(event) => onChannelChange(Number(event.target.value))}
            >
              {Array.from({ length: 16 }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="wheel-ch">CH {channel}</span>
        )}
      </div>
      <div className="wheel-pair">
        <WheelUnit
          label="Pitch"
          hint="−8192 ~ +8191 · 松开回中"
          variant="pitch"
          min={0}
          max={PITCH_MAX}
          center={PITCH_CENTER}
          spring
          format={pitchLabel}
          buildBytes={(value) => [0xe0 | pitchStatus, value & 0x7f, (value >> 7) & 0x7f]}
          onSend={onSend}
        />
        <WheelUnit
          label="Mod"
          hint="松开保持"
          variant="mod"
          min={0}
          max={MOD_MAX}
          center={0}
          spring={false}
          format={(value) => String(value)}
          buildBytes={(value) => [0xb0 | modStatus, 1, value]}
          onSend={onSend}
        />
      </div>
    </section>
  )
}
