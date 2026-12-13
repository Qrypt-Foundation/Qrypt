import { motion } from "motion/react"
import { Badge } from "@/components/ui/badge"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { FRAMES, VERIFY_BUDGET, proof } from "@/lib/site"
import type { Run } from "@/lib/run"

interface Row {
  mode: "VERIFY" | "SENDER"
  name: string
  runsAs: string
  does?: string
  gasUsed?: bigint
}

/** The first three frames are fixed; after them come the run's own calls, which we only know by label. */
function rows(run: Run | null): Row[] {
  if (!run) return FRAMES.map((f) => ({ ...f, gasUsed: f.expectedGas }))
  return run.frames.map((f, i) => ({
    mode: f.mode,
    name: f.label,
    runsAs: FRAMES[i]?.runsAs ?? "Your account",
    does: i < 3 ? FRAMES[i].does : undefined,
    gasUsed: run.included?.frameGas[i],
  }))
}

export function Frames({ run }: { run: Run | null }) {
  const measured = run?.included
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {measured
            ? `Measured onchain in block ${measured.block}`
            : run
              ? "Gas appears once the transaction is included"
              : `Measured onchain in block ${proof.block}`}
        </span>
        <span>VERIFY bars are against the mempool's 500k budget</span>
      </div>
      <ItemGroup>
        {rows(run).map((f, i) => (
          <Item key={`${i}-${f.name}`} variant="outline">
            <ItemContent className="gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">{i}</span>
                <Badge variant={f.mode === "VERIFY" ? "default" : "secondary"} className="font-mono">
                  {f.mode}
                </Badge>
                <ItemTitle>{f.name}</ItemTitle>
                <span className="text-xs text-muted-foreground">{f.runsAs}</span>
              </div>
              {f.does && <ItemDescription className={f.mode === "SENDER" ? "font-mono text-xs" : undefined}>{f.does}</ItemDescription>}
              {f.gasUsed !== undefined &&
                (f.mode === "VERIFY" ? (
                  <GasBar gasUsed={f.gasUsed} />
                ) : (
                  <span className="font-mono text-[11px] text-muted-foreground">{Number(f.gasUsed).toLocaleString()} gas</span>
                ))}
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </div>
  )
}

function GasBar({ gasUsed }: { gasUsed: bigint }) {
  const width = Math.min(100, (Number(gasUsed) / Number(VERIFY_BUDGET)) * 100)
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative h-2 rounded-full bg-muted">
        <motion.div
          className="absolute inset-y-0 left-0 rounded-full bg-success"
          initial={{ width: 0 }}
          animate={{ width: `${width}%` }}
          transition={{ duration: 0.5 }}
        />
      </div>
      <div className="flex justify-between font-mono text-[11px] text-muted-foreground">
        <span>{Number(gasUsed).toLocaleString()} gas</span>
        <span>budget {Number(VERIFY_BUDGET).toLocaleString()}</span>
      </div>
    </div>
  )
}
