import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

const ETH_GLYPH = (
  <svg viewBox="0 0 32 32" className="size-[1.4em]" fill="currentColor">
    <path d="M16 3 8.5 15.6 16 20l7.5-4.4z" />
    <path d="m16 21.5-7.5-4.4L16 29l7.5-11.9z" opacity=".75" />
  </svg>
)

/** Token brand colours are data, not theme, so they stay fixed in light and dark mode. */
const KNOWN: Record<string, { color: string; glyph: ReactNode }> = {
  ETH: { color: "#627EEA", glyph: ETH_GLYPH },
  USDC: { color: "#2775CA", glyph: "$" },
  tEUR: { color: "#1B9E77", glyph: "€" },
}

/** A coin's symbol on its brand colour; tokens the wallet doesn't know show their first two letters. Size it with className. */
export function TokenIcon({ symbol, className }: { symbol: string; className?: string }) {
  const known = KNOWN[symbol]
  return (
    <span
      aria-hidden
      className={cn("grid shrink-0 place-items-center rounded-full", known ? "text-white" : "bg-muted font-mono", className)}
      style={known && { background: known.color }}
    >
      {known ? <span className="text-[1.15em] leading-none font-semibold">{known.glyph}</span> : symbol.slice(0, 2)}
    </span>
  )
}
