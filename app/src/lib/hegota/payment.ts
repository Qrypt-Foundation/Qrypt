// How a network fee is paid, and what an unsettled transaction can still do. Pure, so Node tests run it as is.
import { formatEther, formatUnits } from "viem"

/** How the service sponsors: the gas station, the sponsor's `pay` frame, or not at all. The server decides. */
export type SponsorMode = "station" | "pay" | "off"
/** `GET /api/sponsor`. */
export type SponsorTerms = {
  mode: SponsorMode
  sponsor: string
  usdc: string
  /** USDC base units per 1 ETH. */
  usdcPerEth: bigint
  /** The most one sponsored transaction may escrow. */
  maxFeeWei: bigint
  /** What the sponsor's own transfer costs, which the account repays too. */
  topUpFeeWei: bigint
}

/** The terms, or null when the answer is not the service's: then the account can only pay in its own test ETH. */
export function parseTerms(body: unknown): SponsorTerms | null {
  const b = (body ?? {}) as Record<string, unknown>
  const wei = (v: unknown) => (typeof v === "string" && /^\d{1,30}$/.test(v) ? BigInt(v) : null)
  const address = (v: unknown) => (typeof v === "string" && /^0x[0-9a-f]{40}$/i.test(v) ? v : null)
  const mode = (["station", "pay", "off"] as const).find((m) => m === b.mode)
  const sponsor = address(b.sponsor)
  const usdc = address(b.usdc)
  const usdcPerEth = wei(b.usdcPerEth)
  const maxFeeWei = wei(b.maxFeeWei)
  const topUpFeeWei = wei(b.topUpFeeWei)
  if (!mode || !sponsor || !usdc || !usdcPerEth || maxFeeWei === null || topUpFeeWei === null) return null
  return { mode, sponsor, usdc, usdcPerEth, maxFeeWei, topUpFeeWei }
}

/** What the fee costs the account: `maximumFee` of its own test ETH at most, and `sponsorFee` of test USDC exactly. */
export type Fee = { maximumFee: bigint; sponsorFee?: bigint }

/** The fee line of every review. */
export function feeLine({ maximumFee, sponsorFee }: Fee) {
  const eth = formatEther(maximumFee) + " test ETH"
  if (sponsorFee === undefined) return "Maximum network fee " + eth + "."
  return (
    "Network fee " +
    formatUnits(sponsorFee, 6) +
    " test USDC, repaid to Qrypt's gas sponsor" +
    (maximumFee ? ", and up to " + eth + " from this account" : "") +
    ". It is charged even if the rest fails."
  )
}

const OWN_ETH = "add test ETH to this account and pay the network fee with it"
export const TO_SEND_NOW = " To send now, " + OWN_ETH + "."
export const SPONSOR_OFF = "Qrypt is not covering network fees right now." + TO_SEND_NOW
/** An attempt the station never took and nobody holds. */
export const STATION_SILENT =
  "The gas station is not answering, so this has not gone out. Qrypt keeps it signed and offers it again while this wallet is open."
/** Test ETH has come in for an attempt that nobody took, so the account can pay by itself, with other bytes. */
export const HAS_ETH = "This has not gone out. The account has test ETH for the network fee now, so review it again to pay with that."
/** The same, when it may not be enough: the station does not fund a fee that this ETH would pay part of. */
export const ETH_CAME = "This has not gone out. Test ETH has arrived since, so the network fee is a different one. Review it again."
/** The station funds a replacement only up to one and a half times today's price (app/api/_sponsor.ts). */
export const TOO_DEAR =
  "Earlier versions of this transaction are still waiting on the network, and the gas station does not pay more to replace them again. Wait until one goes through." + TO_SEND_NOW
/** Marks an error that test ETH in the account would solve, so a screen can say where to get it. */
export const needsFunds = <E extends Error>(e: E) => Object.assign(e, { funds: true })
export const wantsFunds = (e: unknown) => e instanceof Error && "funds" in e
/** Names the transaction an error is about, so a screen can take the error down once that one lands. */
export const about = <E extends Error>(e: E, attempt: string) => Object.assign(e, { attempt })
export const attemptOf = (e: unknown) => (e instanceof Error && "attempt" in e ? String(e.attempt) : undefined)
/** What the user reads when the sponsor or the gas station refuses, always with a way on. */
export function refusal(code?: string, sentence?: string) {
  if (code === "sponsor-off") return SPONSOR_OFF
  // A limit is written by the service for the user to read. Any other error is an internal reason.
  if (code && sentence) return sentence + TO_SEND_NOW
  return sentence
    ? "The gas sponsor declined (" + sentence + "). Nothing was sent. Review it again."
    : "The gas sponsor is unavailable. Nothing was sent. Try again."
}

export type Fees = { maxFeePerGas: bigint; priorityFeePerGas: bigint }
type Offer = Fees & { maxFee: bigint }
/** Just over the 10% more a pool asks of a replacement. The gas station funds up to 1.5 times today's price: four steps. */
const tenth = (x: bigint) => x + x / 10n + 1n
/**
 * Builds with `at`, at a price that replaces every transaction already tried at the same nonce, since a node may still hold
 * one. Both the fee and the tip have to rise, and pools compare whole maximum fees, so a smaller transaction than the one
 * it replaces pays more per gas.
 */
export function outbid<T extends { tx: { maxFee: bigint } }>(at: (fees: Fees) => T, now: Fees, tried: Offer[]) {
  const over = (own: bigint, earlier: bigint[]) => [own, ...earlier.map(tenth)].reduce((a, b) => (a > b ? a : b))
  const fees = {
    maxFeePerGas: over(now.maxFeePerGas, tried.map((t) => t.maxFeePerGas)),
    priorityFeePerGas: over(now.priorityFeePerGas, tried.map((t) => t.priorityFeePerGas)),
  }
  const built = at(fees)
  const least = over(0n, tried.map((t) => t.maxFee))
  if (built.tx.maxFee >= least) return { ...built, fees }
  const more = { ...fees, maxFeePerGas: (fees.maxFeePerGas * least) / built.tx.maxFee + 1n }
  return { ...at(more), fees: more }
}

/** Blocks a transaction waits before the wallet stops asking the user to wait: about five minutes of 12-second slots. */
export const LATE_BLOCKS = 25
/** Blocks between the nonce moving past a transaction and calling it dropped, since a receipt can trail the nonce. */
export const FINAL_BLOCKS = 5
export type Unsettled = {
  status: "pending" | "delayed"
  nonce?: string
  /** The chain's head when it was sent, and when the wallet first saw the account's nonce past it. */
  sent?: number
  passed?: number
}
/**
 * Where a transaction stands while neither of its hashes has a receipt, counted in blocks so a stalled chain does not age
 * it. It stays valid until the account's nonce moves past it: `delayed` may still land, only `dropped` never can.
 */
export function standing(
  a: Unsettled,
  now: { block: number; nonce: bigint }
): { status: "pending" | "delayed" | "dropped"; passed?: number } {
  if (a.nonce !== undefined && now.nonce > BigInt(a.nonce)) {
    const passed = a.passed ?? now.block
    return { status: now.block - passed >= FINAL_BLOCKS ? "dropped" : a.status, passed }
  }
  return { status: now.block - (a.sent ?? 0) >= LATE_BLOCKS ? "delayed" : a.status, passed: undefined }
}
