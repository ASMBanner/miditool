import { useId } from 'react'
import type { ReactNode } from 'react'
import { IS_BRAND_B } from '../lib/brand'

export interface IconProps {
  size?: number
  className?: string
}

function Icon({ size = 18, className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

export function WaveLogo({ size = 22, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M3 12h2" />
      <path d="M7 8v8" />
      <path d="M11 5v14" />
      <path d="M15 9v6" />
      <path d="M19 7v10" />
      <path d="M21 12h0.01" />
    </Icon>
  )
}

export function InfoIcon({ size = 18, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h0.01" />
    </Icon>
  )
}

/** ASM 官方菱形折线标识 */
export function AsmLogo({ size = 24, className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 564 609"
      fill="#F7941E"
      className={className}
      aria-hidden="true"
    >
      <g transform="translate(0 609) scale(0.1 -0.1)">
        <path d="M2733 5206 c-23 -7 -56 -23 -75 -34 -18 -12 -280 -269 -583 -572 l-550 -550 430 0 430 0 222 296 222 296 220 -296 220 -296 433 0 433 0 -560 559 -560 558 -50 23 -50 23 -70 3 -70 4 -42 -14z" />
        <path d="M2686 3935 l-138 -195 -666 0 -667 0 -340 -340 -340 -340 788 0 787 0 0 -165 0 -165 190 0 190 0 0 315 0 315 495 0 495 0 0 -165 0 -165 837 0 838 0 -360 360 -360 360 -667 0 -666 0 -134 189 c-73 105 -135 190 -139 190 -3 1 -67 -87 -143 -194z" />
        <path d="M2800 2735 l0 -315 -500 0 -500 0 0 165 0 165 -680 0 -680 0 0 -17 c0 -10 10 -38 21 -63 l20 -45 422 -422 422 -423 496 0 497 0 424 290 423 290 5 -284 5 -283 390 282 390 281 3 -313 2 -313 163 0 162 0 447 448 447 447 20 45 20 45 -1024 3 -1025 2 0 165 0 165 -185 0 -185 0 0 -315z" />
        <path d="M2628 1615 l-218 -145 -387 0 -388 0 495 -495 495 -496 65 -32 64 -32 76 0 75 1 60 27 60 28 473 472 472 472 -157 5 -158 5 -3 168 c-1 92 -5 167 -7 167 -3 0 -180 -128 -393 -285 l-387 -285 -3 285 c-1 157 -6 285 -10 285 -4 0 -105 -65 -224 -145z" />
      </g>
    </svg>
  )
}

/** B MIDI TOOL 品牌标识：几何字母 B 与青蓝渐变 */
export function BLogo({ size = 24, className }: IconProps) {
  const rawId = useId()
  const gradientId = `b-midi-grad-${rawId.replace(/:/g, '')}`
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={`url(#${gradientId})`}
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradientId} x1="5" y1="3" x2="19" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#5EEAD4" />
          <stop offset="1" stopColor="#38BDF8" />
        </linearGradient>
      </defs>
      <path d="M6.5 3.5v17" />
      <path d="M6.5 3.5h5.1a3.9 3.9 0 0 1 0 7.8H6.5" />
      <path d="M6.5 11.3h5.9a4.15 4.15 0 0 1 0 8.3H6.5" />
    </svg>
  )
}

/** 按构建品牌选择标识 */
export function BrandLogo(props: IconProps) {
  return IS_BRAND_B ? <BLogo {...props} /> : <AsmLogo {...props} />
}

export function ChevronDown({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  )
}

export function ChevronUp({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="m18 15-6-6-6 6" />
    </Icon>
  )
}

export function ChevronLeft({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="m15 18-6-6 6-6" />
    </Icon>
  )
}

export function ChevronRight({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="m9 18 6-6-6-6" />
    </Icon>
  )
}

export function BookmarkIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </Icon>
  )
}

export function SendIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4z" />
    </Icon>
  )
}

export function TrashIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </Icon>
  )
}

export function DownloadIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
      <path d="M12 15V3" />
    </Icon>
  )
}

export function UploadIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 8 5-5 5 5" />
      <path d="M12 3v12" />
    </Icon>
  )
}

export function PauseIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </Icon>
  )
}

export function PlayIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M6 3l14 9-14 9z" />
    </Icon>
  )
}

export function MusicNoteIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </Icon>
  )
}

export function PianoIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="M15 4v16" />
      <path d="M7 4v8" />
      <path d="M13 4v8" />
      <path d="M17 4v8" />
    </Icon>
  )
}

export function CheckIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="m20 6-11 11-5-5" />
    </Icon>
  )
}

export function XIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Icon>
  )
}

export function PlugIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M9 2v6" />
      <path d="M15 2v6" />
      <path d="M6 8h12v3a6 6 0 0 1-12 0z" />
      <path d="M12 17v5" />
    </Icon>
  )
}

export function DockIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M12 3v9" />
      <path d="m8 8 4 4 4-4" />
      <path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </Icon>
  )
}

export function PopoutIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Icon>
  )
}

export function LockIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" />
    </Icon>
  )
}

export function UnlockIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 7.5-2" />
    </Icon>
  )
}

export function KeyboardIcon({ size = 16, className }: IconProps) {
  return (
    <Icon size={size} className={className}>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <path d="M6 10v4" />
      <path d="M10 10v4" />
      <path d="M14 10v4" />
      <path d="M18 10v4" />
    </Icon>
  )
}
