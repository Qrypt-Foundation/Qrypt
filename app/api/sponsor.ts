import { erc20Abi, isHex, size, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { decodeHegota, type HegotaTx } from "../../packages/protocol/src/hegota.js"
import { checkSponsored } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { authorizeSponsoredProofs, needsSigner } from "../../packages/protocol/src/hegota-account/server.js"
import { sponsorDigest, SELECTOR } from "../../packages/protocol/src/hegota-account/v2.js"
import { json } from "./_account-auth.js"
import { chain, client } from "./_chain.js"
import { limited, recordSponsored, SPONSOR_CAP_MESSAGE, sponsorHasRoom } from "./_limits.js"
import { MAX_TX_BYTES, relayableTransaction } from "./hegota.js"

/** The most one sponsored transaction may escrow, and the highest tip it may pay: the sponsor's own ETH is on the line. */
const MAX_FEE_WEI = 10n ** 16n
const MAX_TIP_WEI = 10n ** 9n

const terms = { sponsor: chain.sponsor, usdc: chain.usdc, usdcPerEth: chain.usdcPerEth }

/** GET -> { sponsor, usdc, usdcPerEth }: what the wallet needs to build a sponsored transaction with `buildSponsored`. */
export async function GET(): Promise<Response> {
  return json({ sponsor: chain.sponsor, usdc: chain.usdc, usdcPerEth: chain.usdcPerEth.toString() })
}

class Refusal extends Error {
  status: number
  /** Set for the daily cap, so the UI can tell it from other refusals. */
  code?: "sponsor-cap"
  constructor(message: string, status = 422, code?: "sponsor-cap") {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * POST { tx: 0x06… } -> { signature }.
 * `tx` is `encodeHegota` of a transaction built with `buildSponsored`, already carrying the account's leanSPHINCS signature and
 * the sponsor's proof still zero. The sponsor pays the gas in ETH and is repaid in USDC by the transaction's first call.
 * It co-signs (65 bytes `r ‖ s ‖ v` over `sponsorDigest(tx)`) only if
 *   - `checkSponsored` accepts the frame layout, the fee caps and the repay amount,
 *   - the account's leanSPHINCS proof verifies and its key controls the sender (as the chain says today),
 *   - the nonce is the sender's current one and the account holds the repay in USDC,
 *   - the sponsor holds the maximum fee in ETH.
 * The wallet fills the signature in with `fillSponsorProof` and sends the transaction itself.
 * The sponsor also stops co-signing for the rest of the UTC day once the maximum fees it has co-signed add up to
 * SPONSOR_DAILY_CAP_WEI (api/_limits.ts); then the answer is 503 `{ error, code: "sponsor-cap" }`.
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

  const digest = sponsorDigest(tx)
  try {
    const { repay } = checkSponsored(tx, { ...terms, chainId: chain.chainId, maxFeeWei: MAX_FEE_WEI, maxTipWei: MAX_TIP_WEI })
    // The relay has the final say on what it forwards: do not co-sign what the wallet could not send.
    if (!relayableTransaction(raw)) throw new Refusal("this transaction is not one the relay forwards")
    const account = tx.sender
    let state
    try {
      const [code, nonce, usdc, eth] = await Promise.all([
        client.getCode({ address: account }),
        client.getTransactionCount({ address: account, blockTag: "latest" }),
        client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
        client.getBalance({ address: chain.sponsor }),
      ])
      state = { code: (code ?? "0x") as Hex, nonce: BigInt(nonce), usdc, eth }
    } catch {
      throw new Refusal("could not read the chain", 502)
    }
    if (tx.nonce !== state.nonce) throw new Refusal(`stale nonce: the account is at ${state.nonce}, the transaction uses ${tx.nonce}`, 409)
    let signerWord: Hex | null = null
    if (needsSigner(state.code)) {
      try {
        signerWord = (await client.call({ to: account, data: SELECTOR.signer })).data ?? null
      } catch {
        throw new Refusal("could not read the account's signer", 502)
      }
    }
    const proof = authorizeSponsoredProofs(tx, { code: state.code, signerWord })
    if (!proof.ok) throw new Refusal(proof.reason)
    if (proof.kind === "v2-undeployed" || proof.kind === "v1-undeployed") {
      if (!tx.frames.some((f) => f.mode === 0)) throw new Refusal("the account is not deployed and the transaction does not deploy it")
    } else if (tx.frames.some((f) => f.mode === 0)) {
      throw new Refusal("the account is already deployed")
    }
    if (state.usdc < repay) throw new Refusal(`the account holds ${state.usdc} USDC base units, below the repay of ${repay}`)
    if (state.eth < tx.maxFee) throw new Refusal("the sponsor is out of ETH for this transaction", 503)
    try {
      if (!(await sponsorHasRoom(digest, tx.maxFee))) throw new Refusal(SPONSOR_CAP_MESSAGE, 503, "sponsor-cap")
    } catch (err) {
      throw err instanceof Refusal ? err : new Refusal("could not check the sponsor's budget for today", 502)
    }
  } catch (err) {
    if (err instanceof Refusal) return err.code ? limited(err.message, err.code, err.status) : json({ error: err.message }, err.status)
    return json({ error: (err as Error).message }, 422)
  }

  // Count it before the signature leaves: an uncounted signature would be spend the cap cannot see.
  try {
    await recordSponsored(digest, tx.maxFee)
  } catch {
    return json({ error: "could not record the sponsor's spend for today" }, 502)
  }
  const signature = await sponsor.sign({ hash: digest })
  return json({ signature })
}

