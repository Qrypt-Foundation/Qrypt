import { useState } from "react"
import { BinaryIcon, CalculatorIcon, CheckIcon, CopyIcon, LightbulbIcon, ServerIcon } from "lucide-react"
import { formatEther, formatGwei } from "viem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Source } from "@/lib/inspect/decode"

export const SOURCES: Record<Source, { label: string; icon: typeof BinaryIcon; description: string }> = {
  decoded: { label: "Decoded", icon: BinaryIcon, description: "Read directly from the transaction bytes." },
  node: { label: "Node", icon: ServerIcon, description: "Reported by the selected RPC, live or in the Daisugi archive." },
  derived: { label: "Derived", icon: CalculatorIcon, description: "Computed deterministically from observed values." },
  inferred: {
    label: "Inferred",
    icon: LightbulbIcon,
    description: "An interpretation using EIP-8141 rules or a heuristic. Check it against a client before relying on it.",
  },
}

export function SourceBadge({ source }: { source: Source }) {
  const { label, icon: Icon, description } = SOURCES[source]
  return (
    <Tooltip>
      <TooltipTrigger render={<Badge variant={source === "inferred" ? "secondary" : "outline"} />}>
        <Icon data-icon="inline-start" />
        {label}
      </TooltipTrigger>
      <TooltipContent>{description}</TooltipContent>
    </Tooltip>
  )
}

export function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={`Copy ${label}`}
      onClick={() =>
        void navigator.clipboard.writeText(value).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        })
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}

export const wei = (v: bigint) => `${formatEther(v)} ETH`
export const gwei = (v: bigint) => `${formatGwei(v)} gwei`
export const num = (v: bigint | number) => v.toLocaleString()
