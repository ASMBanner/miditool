import { EN } from './i18n-dict'
import { RULES } from './i18n-rules'

export type Lang = 'zh' | 'en'

const LANG_KEY = 'midi-studio.lang'
export const LANG_EVENT = 'midi-lang-change'
const ZH = /[\u4e00-\u9fff]/

export function getLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'zh'
  } catch {
    return 'zh'
  }
}

/** 把一段中文文本翻译成英文；未命中时原样返回 */
export function translate(raw: string): string {
  if (!ZH.test(raw)) return raw
  const lead = /^\s*/.exec(raw)?.[0] ?? ''
  const trail = /\s*$/.exec(raw)?.[0] ?? ''
  const text = raw.trim()
  const normalized = text.replace(/\s+/g, ' ')
  for (const candidate of [text, normalized]) {
    const hit = EN[candidate]
    if (hit !== undefined) return lead + hit + trail
  }
  for (const [re, to] of RULES) {
    if (re.test(text)) return lead + text.replace(re, to) + trail
  }
  for (const [re, to] of RULES) {
    if (re.test(normalized)) return lead + normalized.replace(re, to) + trail
  }
  return raw
}

/** 需要翻译的属性 */
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'] as const

type AttrRecord = Record<string, string>

const textOrigin = new Map<Node, string>()
const textOutput = new Map<Node, string>()
const attrOrigin = new Map<Element, AttrRecord>()

let applying = false
let observer: MutationObserver | null = null

function shouldSkip(node: Node): boolean {
  const parent = node.parentElement
  if (!parent) return true
  const tag = parent.tagName
  return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA'
}

function applyText(node: Node): void {
  const current = node.nodeValue ?? ''
  // 自己写入的内容：保留最初的原文，避免二次翻译与还原丢失
  if (textOutput.get(node) === current) return
  if (!ZH.test(current)) {
    // 自己写入的英文不会带中文；只有 React 改成别的非中文内容时才丢弃原文
    if (textOutput.get(node) !== current) textOrigin.delete(node)
    return
  }
  textOrigin.set(node, current)
  const next = translate(current)
  if (next !== current) {
    node.nodeValue = next
    textOutput.set(node, next)
  } else {
    textOutput.set(node, current)
  }
}

function applyAttrs(el: Element): void {
  for (const name of ATTRS) {
    const current = el.getAttribute(name)
    if (!current || !ZH.test(current)) continue
    const record = attrOrigin.get(el) ?? {}
    record[name] = current
    attrOrigin.set(el, record)
    const next = translate(current)
    if (next !== current) el.setAttribute(name, next)
  }
}

function walk(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    if (!shouldSkip(root)) applyText(root)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element
    if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') return
    applyAttrs(el)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      node.nodeType === Node.ELEMENT_NODE &&
      ((node as Element).tagName === 'SCRIPT' || (node as Element).tagName === 'STYLE')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  })
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!shouldSkip(node)) applyText(node)
    } else {
      applyAttrs(node as Element)
    }
    node = walker.nextNode()
  }
}

function restore(root: Node): void {
  if (root.nodeType === Node.TEXT_NODE) {
    const original = textOrigin.get(root)
    if (original !== undefined && root.nodeValue !== original) root.nodeValue = original
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return
  if (root.nodeType === Node.ELEMENT_NODE) {
    const el = root as Element
    const record = attrOrigin.get(el)
    if (record) {
      for (const [name, value] of Object.entries(record)) el.setAttribute(name, value)
    }
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const original = textOrigin.get(node)
      if (original !== undefined && node.nodeValue !== original) node.nodeValue = original
    } else {
      const el = node as Element
      const record = attrOrigin.get(el)
      if (record) {
        for (const [name, value] of Object.entries(record)) el.setAttribute(name, value)
      }
    }
    node = walker.nextNode()
  }
}

/** 重新应用当前语言（幂等） */
export function applyLang(): void {
  if (typeof document === 'undefined') return
  const lang = getLang()
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  applying = true
  try {
    if (lang === 'en') walk(document.body)
    else restore(document.body)
  } finally {
    applying = false
  }
}

export function setLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang)
  } catch {
    // 忽略存储失败
  }
  applyLang()
  window.dispatchEvent(new CustomEvent(LANG_EVENT, { detail: lang }))
}

/** 启动时安装：首次翻译 + 监听 React 动态渲染与多窗口语言同步 */
export function installI18n(): void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  applyLang()
  if (observer) observer.disconnect()
  observer = new MutationObserver((records) => {
    if (applying) return
    if (getLang() !== 'en') return
    applying = true
    try {
      for (const record of records) {
        if (record.type === 'characterData') {
          if (record.target.nodeType === Node.TEXT_NODE && !shouldSkip(record.target)) {
            applyText(record.target)
          }
          continue
        }
        if (record.type === 'attributes') {
          applyAttrs(record.target as Element)
          continue
        }
        record.addedNodes.forEach((node) => walk(node))
      }
    } finally {
      applying = false
    }
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRS]
  })
  window.addEventListener('storage', (event) => {
    if (event.key === LANG_KEY) applyLang()
  })
}
