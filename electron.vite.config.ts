import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** 品牌信息由构建环境变量注入，默认输出 ASM MIDI TOOL */
const APP_NAME = process.env.APP_NAME || 'ASM MIDI TOOL'
const APP_DESCRIPTION =
  process.env.APP_DESCRIPTION || 'ASM MIDI TOOL - Web MIDI 调试与监听桌面工具'
const BRAND = process.env.BRAND || 'asm'

const define = {
  __APP_NAME__: JSON.stringify(APP_NAME),
  __APP_DESCRIPTION__: JSON.stringify(APP_DESCRIPTION),
  __BRAND__: JSON.stringify(BRAND)
}

/** 构建时把 index.html 的标题替换为品牌名 */
const brandHtmlPlugin = {
  name: 'brand-html-title',
  transformIndexHtml(html: string): string {
    return html.replace(/<title>.*?<\/title>/, `<title>${APP_NAME}</title>`)
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    define
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    define
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react(), brandHtmlPlugin],
    define
  }
})
