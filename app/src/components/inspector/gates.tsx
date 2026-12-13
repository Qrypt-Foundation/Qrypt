import { CheckIcon, CircleDashedIcon, XIcon } from "lucide-react"
import { motion } from "motion/react"
import { Badge } from "@/components/ui/badge"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { GATES, SCENARIO_LABEL, runPhase, type Run } from "@/lib/run"
import type { Gate } from "@/lib/qpay"
import { short, usdc } from "@/lib/format"
import { formatAsset } from "@/lib/assets"

export function Gates({ run }: { run: Run | null }) {
  return (
    <div className="flex flex-col gap-4">
      {run ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={run.scenario === "send" ? "secondary" : "destructive"}>{SCENARIO_LABEL[run.scenario]}</Badge>
          {run.hash && (
            <Badge variant="outline" className="font-mono">
              {short(run.hash, 6)}
            </Badge>
          )}
          <Badge variant="outline">fee {usdc(run.fee)}</Badge>
          <Badge variant="outline">Falcon sign {run.signMs.toFixed(0)} ms</Badge>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          A transaction passes two gates before it reaches a block: the gas sponsor's co-signature, then the public mempool
          running both VERIFY frames. Send a payment or run a stress test to watch them answer.
        </p>
      )}
      <ItemGroup>
        {GATES.map((g, i) => (
          <GateRow
            key={g.key}
            name={g.name}
            rule={g.rule}
            asked={!!run && (i === 0 || run.gates.sponsor?.ok === true)}
            skipped={!!run && i > 0 && run.gates.sponsor?.ok === false}
            gate={run?.gates[g.key]}
            index={i}
          />
        ))}
      </ItemGroup>
      {run?.gates.mempool?.ok && <Inclusion run={run} />}
      {run?.delta && run.included && (
        <>
          <Separator />
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <Stat label="Included in block" value={run.included.block.toString()} />
            <Stat label="ETH spent on gas" value={`${(-run.delta.gasEth).toString()} wei`} />
            {run.transfer && run.delta.recipient !== undefined && (
              <Stat label="Recipient received" value={formatAsset(run.transfer.asset, run.delta.recipient)} />
            )}
            <Stat label="Sponsor repaid" value={usdc(run.delta.sponsor)} />
          </dl>
        </>
      )}
    </div>
  )
}

function GateRow({ name, rule, asked, skipped, gate, index }: { name: string; rule: string; asked: boolean; skipped: boolean; gate?: Gate; index: number }) {
  return (
    <Item variant="outline">
      <ItemMedia variant="icon">
        {!asked ? <CircleDashedIcon /> : !gate ? <Spinner /> : gate.ok ? <CheckIcon /> : <XIcon />}
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{rule}</ItemDescription>
        {gate && !gate.ok && (
          <motion.p
            key={gate.reason}
            initial={{ opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, delay: index * 0.05 }}
            className="font-mono text-xs break-all text-muted-foreground"
          >
            {gate.reason}
          </motion.p>
        )}
      </ItemContent>
      <ItemActions>
        {gate ? (
          <Badge variant={gate.ok ? "success" : "destructive"}>{gate.ok ? (index === 0 ? "Co-signed" : "Admitted") : "Refused"}</Badge>
        ) : (
          <Badge variant="outline">{skipped ? "Not reached" : asked ? "Asking" : "Idle"}</Badge>
        )}
      </ItemActions>
    </Item>
  )
}

function Inclusion({ run }: { run: Run }) {
  const phase = runPhase(run)
  const label =
    phase === "pending"
      ? "Waiting for a block"
      : phase === "included"
        ? `In block ${run.included?.block}`
        : phase === "reverted"
          ? `In block ${run.included?.block}, a call reverted`
          : "Not included in time"
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-muted-foreground">Status</span>
      <Badge variant={phase === "included" ? "success" : phase === "pending" ? "outline" : "destructive"} className="font-mono">
        {label}
      </Badge>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-mono tabular-nums">{value}</dd>
    </div>
  )
}
