const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

// 未签名打包产物在 macOS 上创建 CoreMIDI 客户端会失败（-304），
// 这里对 .app 做 ad-hoc 签名，保证虚拟 MIDI 端口可用。
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = join(context.appOutDir, appName)
  try {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], {
      stdio: 'inherit'
    })
  } catch (error) {
    console.error('ad-hoc 签名失败', error)
  }
}
