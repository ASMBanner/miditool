export async function saveTextFile(
  defaultPath: string,
  content: string,
  kind: 'json' | 'csv'
): Promise<boolean> {
  if (window.api) {
    const result = await window.api.saveFile({ defaultPath, content, kind })
    return result.ok
  }

  // 浏览器环境兜底：直接触发下载
  const blob = new Blob([content], {
    type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8'
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = defaultPath
  link.click()
  URL.revokeObjectURL(url)
  return true
}

/** 保存二进制文件（.mid）：content 以 base64 传递 */
export async function saveBinaryFile(defaultPath: string, base64: string): Promise<boolean> {
  if (window.api) {
    const result = await window.api.saveFile({ defaultPath, content: base64, kind: 'mid' })
    return result.ok
  }

  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  const blob = new Blob([bytes], { type: 'audio/midi' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = defaultPath
  link.click()
  URL.revokeObjectURL(url)
  return true
}

export async function openTextFile(): Promise<string | null> {
  if (window.api) {
    const result = await window.api.openFile('json')
    return result.ok && result.content ? result.content : null
  }

  // 浏览器环境兜底：使用文件选择框
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.onchange = () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      file
        .text()
        .then(resolve)
        .catch(() => resolve(null))
    }
    input.click()
  })
}
