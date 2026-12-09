import { useEffect, useState } from 'react'
import { BrandLogo } from './icons'
import { APP_DESCRIPTION, APP_NAME, IS_BRAND_B } from '../lib/brand'

interface AppInfo {
  name: string
  version: string
  author: string
  description: string
  license: string
  platform: string
  electron: string
  chrome: string
  node: string
}

interface AboutDialogProps {
  open: boolean
  onClose: () => void
}

const PLATFORM_LABEL: Record<string, string> = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux'
}

function fallbackInfo(): AppInfo {
  return {
    name: APP_NAME,
    version: '—',
    author: '—',
    description: APP_DESCRIPTION,
    license: '—',
    platform: window.api?.platform ?? '',
    electron: '—',
    chrome: '—',
    node: '—'
  }
}

function platformText(platform: string): string {
  if (!platform) return '—'
  const [os, arch] = platform.split('/')
  return `${PLATFORM_LABEL[os] ?? os}${arch ? ` · ${arch}` : ''}`
}

export function AboutDialog({ open, onClose }: AboutDialogProps) {
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const api = window.api
    if (!api?.getAppInfo) {
      setInfo(fallbackInfo())
    } else {
      api
        .getAppInfo()
        .then((next) => {
          if (!cancelled) setInfo(next)
        })
        .catch(() => {
          if (!cancelled) setInfo(fallbackInfo())
        })
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelled = true
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  if (!open) return null

  const rows: Array<[string, string]> = [
    ['版本', info?.version ?? '—'],
    ['作者', info?.author || '—'],
    ['运行平台', platformText(info?.platform ?? '')],
    ['Electron', info?.electron ?? '—'],
    ['Chromium', info?.chrome ?? '—'],
    ['Node.js', info?.node ?? '—'],
    ['许可证', info?.license || '—']
  ]

  return (
    <div className="about-overlay" onClick={onClose}>
      <div
        className="about-card"
        role="dialog"
        aria-modal="true"
        aria-label={`关于 ${APP_NAME}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="about-head">
          <div className={`about-logo${IS_BRAND_B ? ' about-logo--b' : ''}`}>
            <BrandLogo size={34} />
          </div>
          <div className="about-title">
            <div className="about-name-row">
              <h2>{info?.name ?? APP_NAME}</h2>
              <span className="about-version">v{info?.version ?? '—'}</span>
            </div>
            <p className="about-tagline">{info?.description || 'MIDI CONTROL SUITE'}</p>
          </div>
        </div>

        <dl className="about-rows">
          {rows.map(([label, value]) => (
            <div className="about-row" key={label}>
              <dt>{label}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
        </dl>

        <div className="about-foot">
          <button type="button" className="about-close" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
