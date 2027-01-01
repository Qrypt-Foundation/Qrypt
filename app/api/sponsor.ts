import { privateKeyToAccount } from "viem/accounts"
import { networkId } from "../../packages/protocol/src/networks.js"
import { checkSponsoredV3 } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { bookCosignature, cosignatureAdds, overLimit, releasePassed } from "./_budget.js"
import { clientIp } from "./_limits.js"
import { answer, chainState, checkPrice, checked, limitRefusal, outOfEth, policyOf, Refusal, sponsorKey, sponsorMode, terms, transactionIn } from "./_sponsor.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 30 }

/**
 * GET -> { network, mode, sponsor, usdc, usdcPerEth, maxFeeWei, topUpFeeWei }: how the sponsor pays now (`station`, `pay` or `off`)
 * and the terms `buildV3` prices with, wei and rates as decimal strings. The same for everyone, so Vercel's cache answers for a
 * minute and open wallets do not each run the function.
 */
export async function GET(): Promise<Response> {
  const t = terms()
  const body = { network: networkId, mode: sponsorMode(), sponsor: t.sponsor, usdc: t.usdc, usdcPerEth: t.usdcPerEth.toString(), maxFeeWei: t.maxFeeWei.toString(), topUpFeeWei: t.topUpFeeWei.toString() }
  return Response.json(body, { headers: { "cache-control": "public, max-age=0, s-maxage=60" } })
}

/**
 * POST { tx: 0x06… } -> { signature }, only when SPONSOR_MODE is `pay`; otherwise 503 `{ error, code: "sponsor-off" }`.
 * `tx` is `encodeHegota` of a `buildV3` transaction with the `sponsor` payment, already carrying the account's leanSPHINCS
 * signature (and a rotation's new key's), the sponsor's proof still zero. The sponsor co-signs (65 bytes `r ‖ s ‖ v`,
 * secp256k1 over the raw 32-byte `sigHash(tx)`, no prefix) if `checkSponsoredV3` accepts it, its maximum fee is what it can
 * cost, the nonce is current, the account holds the repay, the sponsor holds the ETH and the day's limits allow it.
 * Nothing expires a co-signature, so it counts until the account's nonce has passed it.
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
    checkPrice(tx, state.sponsor.baseFee)
    if (state.usdcBalance < repay) throw new Refusal(`the account holds ${state.usdcBalance} USDC base units, below the repay of ${repay}`, 409, "stale")
    if (state.sponsor.balance < tx.maxFee) throw outOfEth()
    const o = { account, nonce: tx.nonce, maxFee: tx.maxFee, ip: clientIp(request) }
    const refusal = async () => {
      const adds = cosignatureAdds(o.account, o.nonce, o.maxFee)
      return adds === "stale" ? adds : adds ? overLimit(o.account, o.ip, adds) : null
    }
    let over = await refusal()
    if (over === "sponsor-cap") {
      await releasePassed()
      over = await refusal()
    }
    over ??= await serially("sponsor", () => bookCosignature(o))
    if (over) throw limitRefusal(over)
    return { signature: await privateKeyToAccount(key).sign({ hash: digest }) }
  })
}
