import type { Address, Hex } from "viem"
import type { Call, FrameLabel, Gate, Inclusion, Scenario } from "@/lib/qpay"
import type { Asset } from "@/lib/assets"

/** The two places a transaction can be refused before it reaches a block, in order. */
export const GATES = [
  { key: "sponsor", name: "Gas sponsor", rule: "Co-signs only if frame 2 repays its USDC quote and you hold it" },
  { key: "mempool", name: "Daisugi public mempool", rule: "Runs both VERIFY frames · 500k VERIFY gas budget" },
] as const
export type GateKey = (typeof GATES)[number]["key"]

export interface SwapIntent {
  from: Asset
  to: Asset
  amountIn: bigint
  minOut: bigint
  route: string
}

/** What the user asked for: a title for humans, the calls for the chain, and the transfer or swap to watch, if any. */
export interface Intent {
  title: string
  calls: Call[]
  transfer?: { asset: Asset; recipient: Address; amount: bigint }
  swap?: SwapIntent
  /** Run the calls as one atomic batch (all or nothing). */
  atomic?: boolean
}

export interface Run {
  scenario: Scenario
  /** Known once the sponsor co-signs; the hash covers both signatures. */
  hash?: Hex
  title: string
  transfer?: Intent["transfer"]
  swap?: SwapIntent
  atomic?: boolean
  frames: FrameLabel[]
  fee: bigint
  signMs: number
  at: number
  gates: Partial<Record<GateKey, Gate>>
  /** Set once the wait for a block ends: the receipt, or null if it never came. */
  included?: Inclusion | null
  /** Balance changes after inclusion. `gasEth` is the sender's ETH change not explained by an ETH transfer or swap. */
  delta?: { recipient?: bigint; sponsor: bigint; gasEth: bigint; swapReceived?: bigint }
}

export type RunPhase = "submitting" | "pending" | "included" | "rejected" | "reverted" | "dropped"

export function runPhase(r: Run): RunPhase {
  if (r.included === null) return "dropped"
  if (r.included) return r.included.ok ? "included" : "reverted"
  if (GATES.some((g) => r.gates[g.key]?.ok === false)) return "rejected"
  return r.gates.mempool?.ok ? "pending" : "submitting"
}

export const PHASE_BADGE: Record<RunPhase, { label: string; variant: "success" | "destructive" | "outline" }> = {
  submitting: { label: "Submitting", variant: "outline" },
  pending: { label: "Pending", variant: "outline" },
  included: { label: "Complete", variant: "success" },
  rejected: { label: "Rejected", variant: "destructive" },
  reverted: { label: "Reverted", variant: "destructive" },
  dropped: { label: "Dropped", variant: "destructive" },
}

export const SCENARIO_LABEL: Record<Scenario, string> = {
  send: "Payment",
  tamper: "Tampered signature",
  underpay: "Underpaid fee",
}

/** What the activity list keeps between visits. */
export interface ActivityEntry {
  /** Absent when the sponsor refused, so the transaction never got its final hash. */
  hash?: Hex
  scenario: Scenario
  title: string
  phase: RunPhase
  block?: string
  at: number
}

export const toActivity = (r: Run): ActivityEntry => ({
  hash: r.hash,
  scenario: r.scenario,
  title: r.title,
  phase: runPhase(r),
  block: r.included?.block.toString(),
  at: r.at,
})

const activityKey = (account: Address) => `qpay.activity.${account.toLowerCase()}`

export function loadActivity(account: Address): ActivityEntry[] {
  try {
    return JSON.parse(localStorage.getItem(activityKey(account)) ?? "[]") as ActivityEntry[]
  } catch {
    return []
  }
}

export function saveActivity(account: Address, entries: ActivityEntry[]) {
  localStorage.setItem(activityKey(account), JSON.stringify(entries.slice(0, 20)))
}
