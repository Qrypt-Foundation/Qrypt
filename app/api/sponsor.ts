import { privateKeyToAccount } from "viem/accounts"
import { checkSponsoredV3 } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { json } from "./_account-auth.js"
import { bookCosignature } from "./_budget.js"
import { clientIp } from "./_limits.js"
import { answer, chainState, checkPrice, checked, outOfEth, overLimit, policyOf, Refusal, sponsorKey, sponsorMode, terms, transactionIn } from "./_sponsor.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 30 }

/**
 * GET -> { mode, sponsor, usdc, usdcPerEth, maxFeeWei, topUpFeeWei }: how the sponsor pays now (`station`, `pay` or `off`)
 * and the terms `buildV3` prices with, wei and rates as decimal strings.
 */
export async function GET(): Promise<Response> {
  const t = terms()
  return json({ mode: sponsorMode(), sponsor: t.sponsor, usdc: t.usdc, usdcPerEth: t.usdcPerEth.toString(), maxFeeWei: t.maxFeeWei.toString(), topUpFeeWei: t.topUpFeeWei.toString() })
}

/**
 * POST { tx: 0x06… } -> { signature }, only when SPONSOR_MODE is `pay`; otherwise 503 `{ error, code: "sponsor-off" }`.
 * `tx` is `encodeHegota` of a `buildV3` transaction with the `sponsor` payment, already carrying the account's leanSPHINCS
 * signature (and a rotation's new key's), the sponsor's proof still zero. The sponsor co-signs (65 bytes `r ‖ s ‖ v`,
 * secp256k1 over the raw 32-byte `sigHash(tx)`, no prefix) if `checkSponsoredV3` accepts it, its maximum fee is what it can
 * cost, the nonce is current, the account holds the repay, the sponsor holds the ETH and the day's limits allow it.
 *
 * The balance check is a courtesy: USDC can still leave the account by an old allowance before the transaction lands, and a
 * reverted repay does not stop the calls after it. That costs the sponsor at most this maximum fee, within the account's
 * share of the day. Only a sponsor contract that collects in its own VERIFY frame could enforce the repay.
 */
export function POST(request: Request): Promise<Response> {
  return answer(async () => {
    const key = sponsorKey(request, "pay")
    const { tx } = await transactionIn(request)
    const state = await chainState(tx.sender)
    if (tx.nonce !== state.nonce) throw new Refusal(`stale nonce: the account is at ${state.nonce}, the transaction uses ${tx.nonce}`, 409, "stale")
    const { repay, digest, account } = checked(() => checkSponsoredV3(tx, policyOf(state)))
    checkPrice(tx, state.baseFee)
    if (state.usdcBalance < repay) throw new Refusal(`the account holds ${state.usdcBalance} USDC base units, below the repay of ${repay}`, 409, "stale")
    if (state.sponsorEth < tx.maxFee) throw outOfEth()
    const over = await serially("sponsor", () => bookCosignature({ account, nonce: tx.nonce, maxFee: tx.maxFee, ip: clientIp(request) }))
    if (over) throw overLimit(over)
    return { signature: await privateKeyToAccount(key).sign({ hash: digest }) }
  })
}
