export type MidiInListener = (bytes: number[], device?: string) => void

const listeners = new Set<MidiInListener>()

/** 订阅输入 MIDI 消息（用于回环延迟测试、补丁捕获、测试序列断言） */
export function onMidiIn(listener: MidiInListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 由 App 的输入回调统一广播 */
export function emitMidiIn(bytes: number[], device?: string): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(bytes, device)
    } catch {
      // 单个监听器出错不影响其他模块
    }
  }
}
