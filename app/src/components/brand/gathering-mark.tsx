import type { CSSProperties } from "react"
import { MARK_DOTS } from "@/components/brand/logo"
import { cn } from "@/lib/utils"

const STAGGER_MS = 35

/** mulberry32: a tiny seeded PRNG so the scatter is identical on the server and the client. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const OFFSETS = (() => {
  const next = seeded(15)
  const round = (n: number) => Math.round(n * 100) / 100
  // 90-180px from the centre of a 150px mark, in viewBox units.
  return MARK_DOTS.map(() => {
    const angle = next() * Math.PI * 2
    const distance = ((90 + next() * 90) / 150) * 22
    return { dx: round(Math.cos(angle) * distance), dy: round(Math.sin(angle) * distance) }
  })
})()

/** The Q mark with its dots flying in from scattered positions. Reduced motion renders the finished mark. */
export function GatheringMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 22 22" fill="currentColor" aria-hidden className={cn("overflow-visible", className)}>
      {MARK_DOTS.map(({ x, y, r }, i) => (
        <circle
          key={i}
          cx={x}
          cy={y}
          r={r}
          className="motion-safe:animate-gather"
          style={{ "--dx": `${OFFSETS[i].dx}px`, "--dy": `${OFFSETS[i].dy}px`, animationDelay: `${i * STAGGER_MS}ms` } as CSSProperties}
        />
      ))}
    </svg>
  )
}
