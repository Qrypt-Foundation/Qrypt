import { cn } from "@/lib/utils"
import { BRAND } from "@/lib/site"

const RING = Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * Math.PI * 2 - Math.PI / 2
  return { x: 11 + 7.6 * Math.cos(a), y: 11 + 7.6 * Math.sin(a), r: 1.45 }
})

/** The Q's 15 lattice points in the 22-unit viewBox: Falcon-512 is a lattice signature, and the tail makes the Q. */
export const MARK_DOTS: readonly { x: number; y: number; r: number }[] = [
  ...RING,
  { x: 11, y: 11, r: 2.6 },
  { x: 16.6, y: 16.6, r: 1.6 },
  { x: 19.4, y: 19.4, r: 1.8 },
]

export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 22 22" fill="currentColor" aria-hidden className={className}>
      {MARK_DOTS.map(({ x, y, r }, i) => (
        <circle key={i} cx={x} cy={y} r={r} />
      ))}
    </svg>
  )
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2 text-base font-semibold tracking-tight", className)}>
      <LogoMark className="size-6" />
      {BRAND}
    </span>
  )
}
