import { erc20Abi, isHex, size, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { decodeHegota, type HegotaTx } from "../../packages/protocol/src/hegota.js"
import { SPONSOR_MAX_FEE_WEI, SPONSOR_MAX_TIP_WEI, checkSponsoredV3 } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { SIGNER_CALLDATA } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { chain, client } from "./_chain.js"
import { limited, reserveSponsored, SPONSOR_CAP_MESSAGE, SPONSOR_SHARE_MESSAGE, stationTerms, type LimitCode } from "./_limits.js"
import { MAX_TX_BYTES, relayableTransaction } from "./hegota.js"

/** The most one sponsored transaction may escrow. `SPONSOR_MAX_FEE_WEI` overrides the protocol default. */
const maxFeeWei = () => BigInt(process.env.SPONSOR_MAX_FEE_WEI ?? SPONSOR_MAX_FEE_WEI)

/**
 * GET -> { sponsor, usdc, usdcPerEth, maxFeeWei, station: { enabled, topUpWei, belowWei } }: the terms for `buildV3`'s
 * `sponsor` and `station` payments, the most one sponsored transaction may escrow, and whether and when /api/station tops
 * an account up.
 */
export async function GET(): Promise<Response> {
  const station = stationTerms()
  return json({
    sponsor: chain.sponsor,
    usdc: chain.usdc,
    usdcPerEth: chain.usdcPerEth.toString(),
    maxFeeWei: maxFeeWei().toString(),
    station: { enabled: station.enabled, topUpWei: station.topUpWei.toString(), belowWei: station.belowWei.toString() },
  })
}

class Refusal extends Error {
  status: number
  /** Set for the daily limits, so the UI can tell them from other refusals. */
  code?: LimitCode
  constructor(message: string, status = 422, code?: LimitCode) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * POST { tx: 0x06… } -> { signature }.
 * `tx` is `encodeHegota` of a `buildV3` transaction with the `sponsor` payment, already carrying the account's leanSPHINCS
 * signature (and a rotation's new key's), the sponsor's proof still zero. The sponsor pays the gas in ETH through its `pay`
 * frame and is repaid in USDC by the first call. It co-signs (65 bytes `r ‖ s ‖ v`, secp256k1 over the raw 32-byte
 * `sigHash(tx)`, no prefix) only if
 *   - `checkSponsoredV3` accepts the layout, the fee caps, the repay, the account's v3 code and current key, and every
 *     leanSPHINCS proof verifies,
 *   - the nonce is the sender's current one and the account holds the repay in USDC,
 *   - the sponsor holds the maximum fee in ETH, today's exposure stays under SPONSOR_DAILY_CAP_WEI and this account's under
 *     its share, SPONSOR_ACCOUNT_DAILY_WEI (api/_limits.ts). Past the cap the answer is 503 `{ error, code: "sponsor-cap" }`,
 *     past the share 429 `{ error, code: "sponsor-account-limit" }`. Co-signatures count per (account, nonce) at the
 *     highest maximum fee, so asking again at the same nonce costs nothing more.
 * The wallet fills the signature in with `fillSecpProof(tx, sponsor, signature)` and sends the transaction itself.
 */
export async function POST(request: Request): Promise<Response> {
  const key = process.env.SPONSOR_KEY as Hex | undefined
  if (!key) return json({ error: "the gas sponsor is not configured (SPONSOR_KEY)" }, 500)
  const sponsor = privateKeyToAccount(key)
  if (sponsor.address.toLowerCase() !== chain.sponsor.toLowerCase()) return json({ error: "the sponsor key does not match the deployment" }, 500)

  let raw: unknown
  try {
    raw = ((await request.json()) as { tx?: unknown }).tx
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (!isHex(raw) || size(raw) > MAX_TX_BYTES) return json({ error: `tx must be a hex-encoded frame transaction of at most ${MAX_TX_BYTES} bytes` }, 400)
  let tx: HegotaTx
  try {
    tx = decodeHegota(raw)
  } catch (err) {
    return json({ error: (err as Error).message }, 400)
  }

  let digest: Hex
  try {
    // The relay has the final say on what it forwards: do not co-sign what the wallet could not send.
    if (!relayableTransaction(raw)) throw new Refusal("this transaction is not one the relay forwards")
    const account = tx.sender
    let state
    try {
      const [code, signer, nonce, usdc, eth] = await Promise.all([
        client.getCode({ address: account }),
        client.call({ to: account, data: SIGNER_CALLDATA }).then((r) => r.data ?? "0x", () => "0x"),
        client.getTransactionCount({ address: account, blockTag: "latest" }),
        client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
        client.getBalance({ address: chain.sponsor }),
      ])
      state = { code: (code ?? "0x") as Hex, signer: signer as Hex, nonce: BigInt(nonce), usdc, eth }
    } catch {
      throw new Refusal("could not read the chain", 502)
    }
    let repay: bigint
    try {
      ;({ repay, digest } = checkSponsoredV3(tx, {
        sponsor: chain.sponsor,
        usdc: chain.usdc,
        usdcPerEth: chain.usdcPerEth,
        chainId: chain.chainId,
        maxFeeWei: maxFeeWei(),
        maxTipWei: SPONSOR_MAX_TIP_WEI,
        code: state.code,
        signer: state.signer,
      }))
    } catch (err) {
      throw new Refusal((err as Error).message)
    }
    if (tx.nonce !== state.nonce) throw new Refusal(`stale nonce: the account is at ${state.nonce}, the transaction uses ${tx.nonce}`, 409)
    if (state.usdc < repay) throw new Refusal(`the account holds ${state.usdc} USDC base units, below the repay of ${repay}`)
    if (state.eth < tx.maxFee) throw new Refusal("the sponsor is out of ETH for this transaction", 503)
    // Counted before the signature leaves: an uncounted signature would be spend the cap cannot see.
    let reserved
    try {
      reserved = await reserveSponsored(tx.sender, tx.nonce, tx.maxFee)
    } catch {
      throw new Refusal("could not record the sponsor's spend for today", 502)
    }
    if (!reserved.ok && reserved.code === "sponsor-account-limit") throw new Refusal(SPONSOR_SHARE_MESSAGE, 429, "sponsor-account-limit")
    if (!reserved.ok) throw new Refusal(SPONSOR_CAP_MESSAGE, 503, "sponsor-cap")
  } catch (err) {
    if (err instanceof Refusal) return err.code ? limited(err.message, err.code, err.status) : json({ error: err.message }, err.status)
    return json({ error: (err as Error).message }, 422)
  }

  const signature = await sponsor.sign({ hash: digest })
  return json({ signature })
}
