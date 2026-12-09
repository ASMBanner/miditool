import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { LockIcon, UnlockIcon, XIcon } from './icons'

type WidgetKind = 'card' | 'instrument' | 'monitor' | 'router'

interface WidgetDragContextValue {
  start: (event: ReactPointerEvent<HTMLElement>) => void
  /** 锁定后禁止拖动排序、拖出独立窗口与调整大小 */
  locked: boolean
  toggleLock?: () => void
  /** 关闭该控件：隐藏模块，并关闭对应的独立窗口 */
  close?: () => void
}

const WidgetDragContext = createContext<WidgetDragContextValue | null>(null)

const OUTSIDE_MARGIN = 8

interface PointerLike {
  clientX: number
  clientY: number
  screenX: number
  screenY: number
}

function isOutsideWindow(event: PointerLike): boolean {
  return (
    event.clientX < -OUTSIDE_MARGIN ||
    event.clientX > window.innerWidth + OUTSIDE_MARGIN ||
    event.clientY < -OUTSIDE_MARGIN ||
    event.clientY > window.innerHeight + OUTSIDE_MARGIN ||
    event.screenX < window.screenX ||
    event.screenX > window.screenX + window.outerWidth ||
    event.screenY < window.screenY ||
    event.screenY > window.screenY + window.outerHeight
  )
}

interface WidgetSize {
  span?: number
  height?: number
}

interface WidgetProps {
  id: string
  kind: WidgetKind
  collapsed?: boolean
  /** 自定义尺寸：span 为占用列数（1–12），height 为最小高度 */
  size?: WidgetSize
  /** 右下角拖拽时是否同时调整高度（监视器由自身底边调整） */
  resizeHeight?: boolean
  onResize?: (size: WidgetSize) => void
  onResizeReset?: () => void
  /** 锁定后不可拖动、不可拖出独立窗口、不可调整大小 */
  locked?: boolean
  onToggleLock?: () => void
  /** 关闭按钮：隐藏该模块，若已拖出为独立窗口则一并关闭 */
  onClose?: () => void
  onMove: (from: string, to: string) => void
  onDetach?: (position: { x: number; y: number }) => void
  children: ReactNode
}

interface DragGhost {
  node: HTMLDivElement
  offsetX: number
  offsetY: number
}

let followCleanup: (() => void) | null = null

function stopWindowFollow(): void {
  followCleanup?.()
  followCleanup = null
}

/**
 * 拖出主窗口后，独立窗口跟着指针移动，形成可跨窗口的拖动动画；
 * 若拖回主窗口内松手，则把窗口收回。
 */
function followDetachedWindow(id: string, offsetX: number, offsetY: number): void {
  stopWindowFollow()
  const move = (event: PointerEvent): void => {
    window.api?.moveWidget(id, {
      x: Math.round(event.screenX - offsetX),
      y: Math.round(event.screenY - offsetY)
    })
  }
  const up = (event: PointerEvent): void => {
    const inside =
      event.clientX >= 0 &&
      event.clientX <= window.innerWidth &&
      event.clientY >= 0 &&
      event.clientY <= window.innerHeight
    if (inside) window.api?.recallWidget(id)
    stopWindowFollow()
  }
  const cancel = (): void => stopWindowFollow()
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', cancel, true)
  followCleanup = () => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', cancel, true)
  }
}

function createDragGhost(source: HTMLElement, event: PointerLike): DragGhost {
  const rect = source.getBoundingClientRect()
  const node = document.createElement('div')
  node.className = 'widget-drag-ghost'
  node.style.width = `${rect.width}px`
  node.style.height = `${rect.height}px`
  node.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`

  const clone = source.cloneNode(true) as HTMLElement
  clone.removeAttribute('data-widget-id')
  clone.classList.remove('is-dragging', 'is-drop-target')
  clone.classList.add('widget-drag-ghost-inner')
  node.appendChild(clone)
  document.body.appendChild(node)

  // 下一帧再加 is-lifted，让“抬起”的缩放/阴影走一次过渡
  requestAnimationFrame(() => node.classList.add('is-lifted'))

  return {
    node,
    offsetX: rect.left - event.clientX,
    offsetY: rect.top - event.clientY
  }
}

interface DragTarget {
  id: string
  el: HTMLElement
  left: number
  top: number
  right: number
  bottom: number
}

/** 用拖动开始时缓存的矩形做命中测试：不依赖 elementFromPoint，拖拽期间其他控件收不到 hover */
function pickDropTarget(targets: DragTarget[], x: number, y: number): DragTarget | null {
  for (let index = targets.length - 1; index >= 0; index -= 1) {
    const target = targets[index]
    if (x >= target.left && x <= target.right && y >= target.top && y <= target.bottom) {
      return target
    }
  }
  return null
}

export function Widget({
  id,
  kind,
  collapsed,
  size,
  resizeHeight = true,
  onResize,
  onResizeReset,
  locked = false,
  onToggleLock,
  onClose,
  onMove,
  onDetach,
  children
}: WidgetProps) {
  const [isDragging, setIsDragging] = useState(false)
  const dragRef = useRef<{
    overId: string | null
    overEl: HTMLElement | null
    targets: DragTarget[]
    ghost: DragGhost | null
    offsetX: number
    offsetY: number
    detached: boolean
  } | null>(null)
  const propsRef = useRef({ id, onMove, onDetach })
  propsRef.current = { id, onMove, onDetach }
  const cleanupRef = useRef<(() => void) | null>(null)
  const resizeRef = useRef<{
    startX: number
    startY: number
    span: number
    height: number
    colWidth: number
    gap: number
  } | null>(null)

  const startResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const element = event.currentTarget.closest('[data-widget-id]') as HTMLElement | null
    const dashboard = element?.closest('.dashboard') as HTMLElement | null
    if (!element || !dashboard) return
    event.preventDefault()
    event.stopPropagation()
    const style = window.getComputedStyle(dashboard)
    const columns = style.gridTemplateColumns.split(' ').map((value) => Number.parseFloat(value))
    const gap = Number.parseFloat(style.columnGap) || 0
    const colWidth = columns[0] || 80
    const rect = element.getBoundingClientRect()
    resizeRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      span: Math.max(1, Math.round((rect.width + gap) / (colWidth + gap))),
      height: rect.height,
      colWidth,
      gap
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 指针捕获失败时依旧可以拖动
    }
  }

  const moveResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    const drag = resizeRef.current
    if (!drag) return
    const step = drag.colWidth + drag.gap
    const span = Math.min(
      12,
      Math.max(1, Math.round(drag.span + (event.clientX - drag.startX) / step))
    )
    const height = Math.max(120, Math.round(drag.height + (event.clientY - drag.startY)))
    onResize?.(resizeHeight ? { span, height } : { span })
  }

  const endResize = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (!resizeRef.current) return
    resizeRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const resetSize = (): void => {
    resizeRef.current = null
    onResizeReset?.()
  }

  const finish = useCallback((event: PointerLike | null) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    setIsDragging(false)
    drag.overEl?.classList.remove('is-drop-target')
    cleanupRef.current?.()
    cleanupRef.current = null
    drag.ghost?.node.remove()
    document.body.classList.remove('is-widget-dragging')
    if (drag.detached) return
    if (!event) return
    const { id: currentId, onMove: move, onDetach: detach } = propsRef.current
    if (isOutsideWindow(event)) {
      detach?.({ x: event.screenX, y: event.screenY })
      return
    }
    if (drag.overId) move(currentId, drag.overId)
  }, [])

  const start = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (locked) return
      if (event.button !== 0) return
      event.preventDefault()
      const source = event.currentTarget.closest('[data-widget-id]') as HTMLElement | null
      const rect = source?.getBoundingClientRect()
      const targets: DragTarget[] = source
        ? Array.from(document.querySelectorAll<HTMLElement>('[data-widget-id]'))
            .filter((element) => element !== source)
            .map((element) => {
              const box = element.getBoundingClientRect()
              return {
                id: element.getAttribute('data-widget-id') ?? '',
                el: element,
                left: box.left,
                top: box.top,
                right: box.right,
                bottom: box.bottom
              }
            })
            .filter((target) => target.id)
        : []
      dragRef.current = {
        overId: null,
        overEl: null,
        targets,
        ghost: source ? createDragGhost(source, event) : null,
        offsetX: rect ? event.clientX - rect.left : 0,
        offsetY: rect ? event.clientY - rect.top : 0,
        detached: false
      }
      setIsDragging(true)
      document.body.classList.add('is-widget-dragging')
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 指针捕获失败时依赖 window 级监听兜底
      }

      const handleMove = (moveEvent: PointerEvent): void => {
        const drag = dragRef.current
        if (!drag) return
        if (drag.ghost) {
          drag.ghost.node.style.transform = `translate3d(${moveEvent.clientX + drag.ghost.offsetX}px, ${
            moveEvent.clientY + drag.ghost.offsetY
          }px, 0)`
        }
        if (isOutsideWindow(moveEvent)) {
          drag.overEl?.classList.remove('is-drop-target')
          drag.overEl = null
          drag.overId = null
          if (drag.detached) return
          const { id: dragId, onDetach: detach } = propsRef.current
          if (!detach) return
          // 一出窗口就弹出独立窗口，并让窗口跟着指针移动，保证拖动动画延续到桌面
          drag.detached = true
          drag.ghost?.node.remove()
          drag.ghost = null
          cleanupRef.current?.()
          cleanupRef.current = null
          document.body.classList.remove('is-widget-dragging')
          setIsDragging(false)
          detach({ x: moveEvent.screenX, y: moveEvent.screenY })
          followDetachedWindow(dragId, drag.offsetX, drag.offsetY)
          return
        }
        const target = pickDropTarget(drag.targets, moveEvent.clientX, moveEvent.clientY)
        if (target?.id !== drag.overId) {
          drag.overEl?.classList.remove('is-drop-target')
          drag.overEl = target?.el ?? null
          drag.overId = target?.id ?? null
          drag.overEl?.classList.add('is-drop-target')
        }
      }
      const handleUp = (upEvent: PointerEvent): void => finish(upEvent)
      const handleCancel = (): void => finish(null)

      window.addEventListener('pointermove', handleMove, true)
      window.addEventListener('pointerup', handleUp, true)
      window.addEventListener('pointercancel', handleCancel, true)
      cleanupRef.current = () => {
        window.removeEventListener('pointermove', handleMove, true)
        window.removeEventListener('pointerup', handleUp, true)
        window.removeEventListener('pointercancel', handleCancel, true)
      }
    },
    [finish, locked]
  )

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
      cleanupRef.current = null
      dragRef.current?.overEl?.classList.remove('is-drop-target')
      dragRef.current?.ghost?.node.remove()
      dragRef.current = null
      document.body.classList.remove('is-widget-dragging')
    }
  }, [])

  return (
    <WidgetDragContext.Provider value={{ start, locked, toggleLock: onToggleLock, close: onClose }}>
      <div
        className={`widget widget--${kind}${collapsed ? ' is-collapsed' : ''}${
          isDragging ? ' is-dragging' : ''
        }${locked ? ' is-locked' : ''}`}
        data-widget-id={id}
        style={
          size
            ? {
                gridColumn: size.span ? `span ${size.span}` : undefined,
                minHeight: size.height
              }
            : undefined
        }
      >
        {children}
        {onResize && !locked && (
          <span
            className="widget-resizer"
            role="separator"
            aria-label="拖动调整模块大小"
            title="拖动调整宽高，双击恢复默认大小"
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={resetSize}
          />
        )}
      </div>
    </WidgetDragContext.Provider>
  )
}

export function DragGrip({ title = '拖动排序，拖到窗口外可弹出为独立窗口' }: { title?: string }) {
  const drag = useContext(WidgetDragContext)
  if (!drag) return null
  const lockTitle = drag.locked ? '已锁定位置和大小，点击解锁' : '锁定位置和大小'
  return (
    <>
      <span
        className={`drag-grip${drag.locked ? ' is-locked' : ''}`}
        title={drag.locked ? '已锁定，点击右侧锁图标解锁' : title}
        aria-label={title}
        aria-disabled={drag.locked}
        onPointerDown={drag.locked ? undefined : drag.start}
      >
        <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true">
          <circle cx="2" cy="2" r="1" />
          <circle cx="6" cy="2" r="1" />
          <circle cx="2" cy="6" r="1" />
          <circle cx="6" cy="6" r="1" />
          <circle cx="2" cy="10" r="1" />
          <circle cx="6" cy="10" r="1" />
        </svg>
      </span>
      {drag.toggleLock && (
        <button
          type="button"
          className={`widget-lock${drag.locked ? ' is-on' : ''}`}
          title={lockTitle}
          aria-label={lockTitle}
          aria-pressed={drag.locked}
          onClick={drag.toggleLock}
        >
          {drag.locked ? <LockIcon size={11} /> : <UnlockIcon size={11} />}
        </button>
      )}
    </>
  )
}

/** 控件头部的关闭按钮：隐藏模块，并关闭对应的独立窗口；无拖拽上下文时不渲染 */
export function WidgetClose() {
  const drag = useContext(WidgetDragContext)
  if (!drag?.close) return null
  return (
    <button
      type="button"
      className="widget-close"
      title="关闭这个模块（独立窗口会一并关闭，可从 VIEW 菜单重新打开）"
      aria-label="关闭这个模块"
      onClick={drag.close}
    >
      <XIcon size={12} />
    </button>
  )
}
