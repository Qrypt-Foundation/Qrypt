import type { ReactNode } from "react"
import { AlertTriangleIcon, CheckCircle2Icon, CircleIcon, ExternalLinkIcon, InfoIcon, XCircleIcon } from "lucide-react"
import { isAddressEqual, type Address, type Hex } from "viem"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { CopyButton, SOURCES, SourceBadge, gwei, num, wei } from "@/components/tx-inspector/provenance"
import { addressLabel, REVISIONS, type Finding, type Inspected, type InspectedFrame, type Source } from "@/lib/inspect/decode"
import type { FrameResult, Receipt } from "@/lib/inspect/lookup"
import { explorerTx } from "@/lib/site"

export interface ResultProps {
  tx: Inspected
  /** Present for a node lookup. */
  hash?: Hex
  receipt?: Receipt
  pending?: boolean
  raw: Hex
  origin: string
}

export function Result({ tx, hash, receipt, pending, raw, origin }: ResultProps) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Summary tx={tx} hash={hash} receipt={receipt} pending={pending} raw={raw} origin={origin} />
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <Fees tx={tx} receipt={receipt} />
        <Findings findings={tx.findings} />
      </div>
      <Frames tx={tx} receipt={receipt} />
      {tx.signatures.length > 0 && <Signatures tx={tx} />}
      {tx.blobs.length > 0 && <Blobs blobs={tx.blobs} />}
      <Hashes tx={tx} />
      <Legend />
    </div>
  )
}

function AddressText({ address, fallback }: { address: Address | null; fallback?: string }) {
  if (!address) return <span className="text-muted-foreground">{fallback ?? "none"}</span>
  const label = addressLabel(address)
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className="font-mono text-xs break-all">{address}</span>
      {label && <span className="text-xs text-muted-foreground">{label}</span>}
    </span>
  )
}

function Fact({ label, source, children }: { label: string; source: Source; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {label}
        <SourceBadge source={source} />
      </div>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  )
}

function StatusBadge({ receipt, pending }: { receipt?: Receipt; pending?: boolean }) {
  if (receipt)
    return receipt.status === 1 ? (
      <Badge variant="success">
        <CheckCircle2Icon data-icon="inline-start" />
        Success
      </Badge>
    ) : (
      <Badge variant="destructive">
        <XCircleIcon data-icon="inline-start" />
        Reverted
      </Badge>
    )
  if (pending)
    return (
      <Badge variant="outline">
        <CircleIcon data-icon="inline-start" />
        Pending
      </Badge>
    )
  return <Badge variant="outline">Offline decode</Badge>
}

function Summary({ tx, hash, receipt, pending, raw, origin }: ResultProps) {
  const rev = REVISIONS[tx.revision]
  const inferredPayer = tx.payerFrame === undefined ? null : tx.frames[tx.payerFrame].resolvedTarget
  const payer = receipt?.payer ?? inferredPayer
  const sponsored = payer ? !isAddressEqual(payer, tx.sender) : false
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Frame transaction
          <StatusBadge receipt={receipt} pending={pending} />
          {sponsored && <Badge variant="secondary">Sponsored</Badge>}
        </CardTitle>
        <CardDescription>
          {rev.label} · <span className="font-mono">{rev.envelope}</span> · {origin}
        </CardDescription>
        <CardAction className="flex gap-1">
          <CopyButton value={raw} label="raw transaction" />
          {hash && tx.revision==="daisugi" && (
            <Button variant="ghost" size="icon-xs" aria-label="Open in Daisugi explorer" nativeButton={false} render={<a href={explorerTx(hash)} target="_blank" rel="noreferrer" />}>
              <ExternalLinkIcon />
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <Fact label="Sender" source="decoded">
          <AddressText address={tx.sender} />
        </Fact>
        <Fact label={receipt?.payer ? "Payer" : "Expected payer"} source={receipt?.payer ? "node" : "inferred"}>
          <AddressText address={payer} fallback="No VERIFY frame approves payment" />
        </Fact>
        <Fact label="Chain ID" source="decoded">
          <span className="font-mono">{tx.chainId.toString()}</span>
        </Fact>
        <Fact label="Nonce" source="decoded">
          <span className="font-mono">
            {tx.nonce.toString()}
            {tx.revision === "daisugi" && (
              <span className="text-muted-foreground">
                {" "}
                · {tx.nonceKeys.length ? `nonce keys ${tx.nonceKeys.join(", ")}` : "account nonce (empty nonce keys)"}
              </span>
            )}
          </span>
        </Fact>
        {receipt && (
          <Fact label="Block" source="node">
            <span className="font-mono">
              {num(receipt.block.number)}
              <span className="text-muted-foreground"> · {new Date(Number(receipt.block.timestamp) * 1000).toISOString().replace(".000Z", "Z")}</span>
            </span>
          </Fact>
        )}
        <Fact label="Size" source="derived">
          <span className="font-mono">
            {num(tx.rawBytes)} bytes · {tx.frames.length} frames
            {tx.signatures.length ? ` · ${tx.signatures.length} signatures` : ""}
          </span>
        </Fact>
      </CardContent>
    </Card>
  )
}

function Fees({ tx, receipt }: { tx: Inspected; receipt?: Receipt }) {
  const ceiling = tx.gasLimit ?? (tx.intrinsicBound === undefined ? undefined : tx.declaredGas + tx.intrinsicBound)
  const rows: { label: string; value: string; source: Source; note?: string }[] = [
    {
      label: "Max fee (total cap)",
      value: wei(tx.maxFee),
      source: "decoded",
      note: "Total wei the payer can be charged, not a per-gas price",
    },
    { label: "Max priority fee", value: gwei(tx.priorityFee), source: "decoded", note: "Per gas" },
    { label: "Declared frame gas", value: num(tx.declaredGas), source: "derived", note: "Sum of execution and state limits" },
  ]
  if (tx.intrinsicBound !== undefined)
    rows.push({ label: "Intrinsic gas bound", value: num(tx.intrinsicBound), source: "derived", note: "Qrypt builder upper bound" })
  if (tx.gasLimit !== undefined)
    rows.push({
      label: "Total gas limit",
      value: num(tx.gasLimit),
      source: "derived",
      note: "The larger of intrinsic plus frame execution gas and the calldata floor, plus state gas. The max fee must cover it at the base fee",
    })
  if (ceiling)
    rows.push({
      label: "Implied max fee per gas",
      value: gwei(tx.maxFee / ceiling),
      source: "inferred",
      note: tx.gasLimit === undefined ? "Max fee ÷ (frame gas + intrinsic bound), if the builder used that bound" : "Max fee ÷ total gas limit",
    })
  if (receipt) {
    rows.push({ label: "Gas used", value: num(receipt.gasUsed), source: "node" })
    if (receipt.effectiveGasPrice !== undefined)
      rows.push({ label: "Effective gas price", value: gwei(receipt.effectiveGasPrice), source: "node" })
    if (receipt.block.baseFee !== undefined && receipt.effectiveGasPrice !== undefined)
      rows.push(
        { label: "Block base fee", value: gwei(receipt.block.baseFee), source: "node" },
        { label: "Tip per gas", value: gwei(receipt.effectiveGasPrice - receipt.block.baseFee), source: "derived", note: "Effective price − base fee" },
      )
    if (receipt.fee !== undefined)
      rows.push(
        { label: "Fee charged", value: wei(receipt.fee), source: "derived", note: "Gas used × effective gas price" },
        {
          label: "Share of max fee",
          value: tx.maxFee ? `${((Number(receipt.fee) / Number(tx.maxFee)) * 100).toFixed(2)}%` : "n/a",
          source: "derived",
        },
      )
  }
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Fees</CardTitle>
        <CardDescription>{receipt ? "Envelope caps against what the receipt charged." : "Caps from the envelope. Charges need a receipt."}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="flex flex-col gap-3">
          {rows.map((r) => (
            <div key={r.label} className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <dt className="flex items-center gap-2 text-sm">
                  {r.label}
                  <SourceBadge source={r.source} />
                </dt>
                <dd className="font-mono text-xs break-all tabular-nums">{r.value}</dd>
              </div>
              {r.note && <span className="text-xs text-muted-foreground">{r.note}</span>}
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

const TONE = {
  neutral: InfoIcon,
  good: CheckCircle2Icon,
  warn: AlertTriangleIcon,
  bad: XCircleIcon,
} as const

function Findings({ findings }: { findings: Finding[] }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Findings</CardTitle>
        <CardDescription>Observations first. Inferences are labelled and should be checked against a client.</CardDescription>
      </CardHeader>
      <CardContent>
        {findings.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing notable beyond the fields below.</p>
        ) : (
          <ItemGroup className="gap-2">
            {[...findings]
              .sort((a, b) => Number(a.source === "inferred") - Number(b.source === "inferred"))
              .map((f, i) => {
                const Icon = TONE[f.tone]
                return (
                  <Item key={i} variant="outline" size="sm">
                    <ItemMedia variant="icon" className={cn(f.tone === "bad" && "text-destructive", f.tone === "good" && "text-success")}>
                      <Icon />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle className="flex flex-wrap items-center gap-2">
                        {f.title}
                        <SourceBadge source={f.source} />
                      </ItemTitle>
                      <ItemDescription className="line-clamp-none wrap-anywhere">{f.detail}</ItemDescription>
                    </ItemContent>
                  </Item>
                )
              })}
          </ItemGroup>
        )}
      </CardContent>
    </Card>
  )
}

const DATA_PREVIEW_BYTES = 512
const OUTCOME_LABEL: Record<FrameResult, string> = {
  succeeded: "Succeeded",
  rolledBack: "Rolled back",
  failed: "Failed",
  skipped: "Skipped",
}

function FrameRow({ f, outcome, batch, rolledBack }: { f: InspectedFrame; outcome?: Receipt["frames"][number]; batch?: number; rolledBack: boolean }) {
  const modeVariant = f.mode === 1 ? "default" : f.mode === 2 ? "secondary" : "outline"
  const preview = f.dataBytes > DATA_PREVIEW_BYTES ? f.data.slice(0, 2 + DATA_PREVIEW_BYTES * 2) : f.data
  return (
    <Item variant="outline" className="items-start">
      <ItemContent className="min-w-0 gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-muted-foreground">#{f.index}</span>
          <Badge variant={modeVariant} className="font-mono">
            {f.modeName}
          </Badge>
          {f.approvesExecution && <Badge variant="outline">Approves execution</Badge>}
          {f.approvesPayment && <Badge variant="outline">Approves payment</Badge>}
          {batch !== undefined && <Badge variant="outline">Atomic batch {batch + 1}</Badge>}
          {f.unknownFlags > 0 && <Badge variant="destructive">Unknown flags 0x{f.unknownFlags.toString(16)}</Badge>}
          <span className="font-mono text-xs text-muted-foreground">flags 0x{f.flags.toString(16)}</span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            {outcome &&
              (outcome.outcome ? (
                <Badge variant={outcome.status === 1 ? "success" : outcome.outcome === "skipped" ? "outline" : "destructive"}>
                  {OUTCOME_LABEL[outcome.outcome]}
                </Badge>
              ) : outcome.status === 1 ? (
                <Badge variant="success">Status 1</Badge>
              ) : (
                <Badge variant="destructive">Status 0</Badge>
              ))}
            {rolledBack && (
              <Badge variant="secondary">
                Rolled back
                <span className="sr-only"> (inferred)</span>
              </Badge>
            )}
          </span>
        </div>
        <div className="grid min-w-0 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <span className="text-xs text-muted-foreground">Target{f.target === null && " (empty, resolves to sender)"}</span>
            <AddressText address={f.resolvedTarget} />
          </div>
          <Stat label="Gas limit" value={`${num(f.executionGas)} exec${f.stateGas ? ` + ${num(f.stateGas)} state` : ""}`} />
          {outcome ? (
            <Stat
              label="Gas used"
              value={`${num(outcome.gasUsed)}${outcome.stateGasUsed ? ` (${num(outcome.stateGasUsed)} state)` : ""}${outcome.logs ? ` · ${outcome.logs} logs` : ""}`}
            />
          ) : (
            <Stat label="Value" value={wei(f.value)} />
          )}
          {outcome && f.value > 0n && <Stat label="Value" value={wei(f.value)} />}
        </div>
        {f.call && (
          <div className="flex min-w-0 flex-col gap-1.5 rounded-lg bg-muted/60 p-3">
            <span className="flex flex-wrap items-center gap-2 font-mono text-xs">
              {f.call.signature}
              <SourceBadge source="decoded" />
            </span>
            <dl className="grid gap-1 text-xs">
              {f.call.args.map((a) => (
                <div key={a.name} className="grid min-w-0 gap-x-3 sm:grid-cols-[8rem_1fr]">
                  <dt className="text-muted-foreground">{a.name}</dt>
                  <dd className="font-mono break-all">{a.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {f.proof && (
          <div className="flex min-w-0 flex-col gap-1.5 rounded-lg bg-muted/60 p-3 text-xs">
            <span className="flex items-center gap-2 font-medium">
              Proof claim
              <SourceBadge source="derived" />
            </span>
            <dl className="grid gap-1">
              {[
                ["key", f.proof.key],
                ["message", `${f.proof.message}${f.proof.messageIsSigHash ? " (signing hash)" : ""}`],
                ["proof", `${num(f.proof.proofBytes)} bytes`],
                ["proof digest", f.proof.proofDigest],
              ].map(([k, v]) => (
                <div key={k} className="grid min-w-0 gap-x-3 sm:grid-cols-[8rem_1fr]">
                  <dt className="text-muted-foreground">{k}</dt>
                  <dd className="font-mono break-all">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        {f.dataBytes > 0 && (
          <details className="group min-w-0 text-xs">
            <summary className="cursor-pointer text-muted-foreground select-none hover:text-foreground">
              Data · {num(f.dataBytes)} bytes
            </summary>
            <div className="mt-2 flex items-start gap-1">
              <code className="max-h-48 min-w-0 flex-1 overflow-y-auto rounded-lg bg-muted/60 p-2 font-mono text-[11px] leading-relaxed break-all">
                {preview}
                {preview !== f.data && <span className="text-muted-foreground">… {num(f.dataBytes - DATA_PREVIEW_BYTES)} more bytes</span>}
              </code>
              <CopyButton value={f.data} label={`frame ${f.index} data`} />
            </div>
          </details>
        )}
      </ItemContent>
    </Item>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono text-xs break-all tabular-nums">{value}</span>
    </div>
  )
}

function Frames({ tx, receipt }: { tx: Inspected; receipt?: Receipt }) {
  const batchOf = new Map<number, number>()
  tx.batches.forEach((b, i) => b.forEach((f) => batchOf.set(f, i)))
  const rolledBack = new Set<number>()
  if (receipt)
    for (const b of tx.batches)
      if (b.some((i) => receipt.frames[i]?.status === 0))
        b.forEach((i) => receipt.frames[i]?.status === 1 && rolledBack.add(i))
  return (
    <Card>
      <CardHeader>
        <CardTitle>Frames</CardTitle>
        <CardDescription>
          Mode, approval scope and atomic-batch flags are decoded. {receipt ? "Status and gas used come from frame receipts. " : ""}
          {rolledBack.size > 0 && "“Rolled back” is inferred from the batch rule."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ItemGroup className="gap-3">
          {tx.frames.map((f) => (
            <FrameRow key={f.index} f={f} outcome={receipt?.frames[f.index]} batch={batchOf.get(f.index)} rolledBack={rolledBack.has(f.index)} />
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  )
}

function Signatures({ tx }: { tx: Inspected }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Signature list</CardTitle>
        <CardDescription>Daisugi carries signatures outside the frames. Shown by size only and not verified here.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>Scheme</TableHead>
              <TableHead>Signer</TableHead>
              <TableHead>Message</TableHead>
              <TableHead className="text-right">Bytes</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tx.signatures.map((s, i) => (
              <TableRow key={i}>
                <TableCell className="font-mono">{i}</TableCell>
                <TableCell className="font-mono">{s.schemeName}</TableCell>
                <TableCell className="font-mono text-xs">{s.signer ? `${s.signer.slice(0, 10)}…${s.signer.slice(-6)}` : "sender"}</TableCell>
                <TableCell className="text-xs">{s.msg ? <span className="font-mono">{s.msg.slice(0, 18)}…</span> : "Canonical signature hash"}</TableCell>
                <TableCell className="text-right font-mono">{num(s.bytes)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}

function Blobs({ blobs }: { blobs: Hex[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Blob versioned hashes</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        {blobs.map((b) => (
          <code key={b} className="font-mono text-xs break-all">
            {b}
          </code>
        ))}
      </CardContent>
    </Card>
  )
}

function Hashes({ tx }: { tx: Inspected }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Hashes</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {tx.hashes.map((h, i) => (
          <div key={h.label} className="flex min-w-0 flex-col gap-1">
            {i > 0 && <Separator className="mb-2" />}
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {h.label}
              <SourceBadge source={h.source} />
            </div>
            <div className="flex items-center gap-1">
              <code className="min-w-0 font-mono text-xs break-all">{h.value}</code>
              <CopyButton value={h.value} label={h.label} />
            </div>
            <span className="text-xs text-muted-foreground">{h.note}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
      {(Object.keys(SOURCES) as Source[]).map((s) => (
        <span key={s} className="flex items-center gap-2">
          <SourceBadge source={s} />
          {SOURCES[s].description}
        </span>
      ))}
    </div>
  )
}
