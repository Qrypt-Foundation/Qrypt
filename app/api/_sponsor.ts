import { isHex, size, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { decodeHegota, maxGas, type HegotaTx } from "../../packages/protocol/src/hegota.js"
import { SPONSOR_MAX_FEE_WEI, SPONSOR_MAX_TIP_WEI, StaleTransaction } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { TIP_WEI } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { SIGNER_CALLDATA } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { chain, client, eoaPrice, reason, usdcOf } from "./_chain.js"
import { SPONSOR_LIMITS, sponsorNow, type SponsorLimit } from "./_budget.js"
import { bursting, BURST_MESSAGE, limited, type LimitCode } from "./_limits.js"
import { fromElsewhere, MOVED_MESSAGE } from "./_network.js"
import { MAX_TX_BYTES, relayableTransaction } from "./hegota.js"

/** What /api/sponsor and /api/station share: the mode, the terms, and reading a signed transaction and its sender. */

/**
 * How the sponsor pays, `SPONSOR_MODE`. `station` (the default) sends an account the ETH it lacks, the only shape the public
 * mempool of devnet-1 forwards. `pay` co-signs a frame that pays from the sponsor. Anything else is `off`.
 */
export type SponsorMode = "station" | "pay" | "off"
export function sponsorMode(): SponsorMode {
  const mode = process.env.SPONSOR_MODE?.trim() || "station"
  return mode === "station" || mode === "pay" ? mode : "off"
}

/** Gas for the station's transfer to a v3 account, which measured 21,040. */
export const TOP_UP_GAS = 60_000n
/** What an account repays for that transfer: its measured gas with some room, at the price Qrypt pays. Flat, so both sides agree. */
const TOP_UP_FEE_WEI = 25_000n * TIP_WEI

/** The most one sponsored transaction may escrow. `SPONSOR_MAX_FEE_WEI` overrides the protocol default. */
const maxFeeWei = () => BigInt(process.env.SPONSOR_MAX_FEE_WEI ?? SPONSOR_MAX_FEE_WEI)

export const terms = () => ({
  sponsor: chain.sponsor,
  usdc: chain.usdc,
  usdcPerEth: chain.usdcPerEth,
  maxFeeWei: maxFeeWei(),
  topUpFeeWei: TOP_UP_FEE_WEI,
})

export class Refusal extends Error {
  status: number
  /** Set when the wallet should show the sentence as is, or rebuild (`stale`). */
  code?: LimitCode
  constructor(message: string, status = 422, code?: LimitCode) {
    super(message)
    this.status = status
    this.code = code
  }
}
export const limitRefusal = (code: SponsorLimit) =>
  new Refusal(SPONSOR_LIMITS[code][0], SPONSOR_LIMITS[code][1], code === "covered" ? "sponsor-account-limit" : code)
export const outOfEth = () => new Refusal("The sponsor is out of test ETH. Try again later.", 503, "sponsor-off")

/** Runs a handler that answers with JSON or throws a `Refusal`. */
export async function answer(run: () => Promise<unknown>): Promise<Response> {
  try {
    return json(await run())
  } catch (err) {
    if (err instanceof Refusal) return err.code ? limited(err.message, err.code, err.status) : json({ error: err.message }, err.status)
    console.error(`The sponsor failed: ${reason(err)}`)
    return json({ error: "the sponsor could not finish this, try again" }, 502)
  }
}

/** The sponsor's key, once the mode, the request rate and the key are right. */
export function sponsorKey(request: Request, mode: SponsorMode): Hex {
  if (fromElsewhere(request)) throw new Refusal(MOVED_MESSAGE, 409, "network-moved")
  if (sponsorMode() !== mode) throw new Refusal(mode === "pay" ? MOVED_MESSAGE : "The gas station is off.", 503, "sponsor-off")
  if (bursting(request)) throw new Refusal(BURST_MESSAGE, 429, "station-ip-limit")
  const key = process.env.SPONSOR_KEY as Hex | undefined
  if (!key) {
    console.error("SPONSOR_KEY is not set")
    throw new Refusal("the gas sponsor is not configured", 500)
  }
  if (privateKeyToAccount(key).address.toLowerCase() !== chain.sponsor.toLowerCase()) throw new Refusal("the sponsor key does not match the deployment", 500)
  return key
}

/** The transaction in a `{ tx: 0x06…, held? }` body and its bytes, if it is one the relay forwards. `held` is in wei. */
export async function transactionIn(request: Request): Promise<{ tx: HegotaTx; raw: Hex; held?: bigint }> {
  let raw: unknown
  let held: unknown
  try {
    ;({ tx: raw, held } = ((await request.json()) ?? {}) as { tx?: unknown; held?: unknown })
  } catch {
    throw new Refusal("expected a JSON body", 400)
  }
  if (!isHex(raw) || size(raw) > MAX_TX_BYTES) throw new Refusal(`tx must be a hex-encoded frame transaction of at most ${MAX_TX_BYTES} bytes`, 400)
  if (held !== undefined && (typeof held !== "string" || !/^\d{1,30}$/.test(held))) throw new Refusal("held must be an amount in wei, as a decimal string", 400)
  let tx: HegotaTx
  try {
    tx = decodeHegota(raw)
  } catch {
    throw new Refusal("tx is not a valid frame transaction", 400)
  }
  if (!relayableTransaction(raw)) throw new Refusal("this transaction is not one the relay forwards")
  return { tx, raw, held: held === undefined ? undefined : BigInt(held as string) }
}

/** What the chain says about the sender and the sponsor now. */
export async function chainState(account: Address) {
  try {
    const [code, signer, nonce, usdcBalance, balance, pendingBalance, sponsor] = await Promise.all([
      client.getCode({ address: account }),
      client.call({ to: account, data: SIGNER_CALLDATA }).then((r) => r.data ?? "0x"),
      client.getTransactionCount({ address: account, blockTag: "latest" }),
      usdcOf(account),
      client.getBalance({ address: account, blockTag: "latest" }),
      // Shows a top-up another instance sent a moment ago, on nodes that keep a pending state.
      client.getBalance({ address: account, blockTag: "pending" }).catch(() => 0n),
      sponsorNow(),
    ])
    return { code: (code ?? "0x") as Hex, signer, nonce: BigInt(nonce), usdcBalance, balance, pendingBalance, sponsor }
  } catch {
    throw new Refusal("could not read the chain", 502)
  }
}

/** What the policy needs besides the terms. */
export const policyOf = (state: Awaited<ReturnType<typeof chainState>>) => ({
  ...terms(),
  chainId: chain.chainId,
  maxTipWei: SPONSOR_MAX_TIP_WEI,
  code: state.code,
  signer: state.signer,
})

/** Runs a policy, turning what it throws into the response's status and code. */
export function checked<T>(policy: () => T): T {
  try {
    return policy()
  } catch (err) {
    throw err instanceof StaleTransaction ? new Refusal(err.message, 409, "stale") : new Refusal((err as Error).message)
  }
}

/**
 * The sponsor commits `maxFee`, so it must be what the transaction can cost: its gas at the wallet's price (twice the base
 * fee plus the tip), with half as much again for a base fee that fell since, or a wallet with older gas rules. Below the
 * base fee it could not land at all.
 */
export function checkPrice(tx: HegotaTx, baseFee: bigint) {
  const gas = maxGas(tx)
  if (tx.maxFee > (gas * eoaPrice(baseFee) * 3n) / 2n) throw new Refusal("the maximum fee is far above what this transaction can cost", 409, "stale")
  if (tx.maxFee < gas * baseFee) throw new Refusal("the maximum fee is below the network's price", 409, "stale")
}
