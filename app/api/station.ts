import { waitUntil } from "@vercel/functions"
import type { Address, Hex } from "viem"
import { txHash, type HegotaTx } from "../../packages/protocol/src/hegota.js"
import { checkStationV3 } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { bookTopUp, unbook, waitingFor, type Funding } from "./_budget.js"
import { broadcast, chain, client, eoaPrice, lostOf, nonceTaken, refused, signNext, spendNonce } from "./_chain.js"
import { clientIp } from "./_limits.js"
import { answer, chainState, checkPrice, checked, outOfEth, overLimit, policyOf, sponsorKey, TOP_UP_GAS, transactionIn } from "./_sponsor.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 60 }

type Ask = Pick<Parameters<typeof bookTopUp>[0], "account" | "nonce" | "maxFee" | "value" | "balance" | "ip">

/** Sends the account what it lacks. Each transfer is signed and booked before it goes out, so no answer is lost with it. */
async function send(key: Hex, ask: Ask): Promise<Exclude<Funding, { kind: "limit" }>> {
  const sign = async (wei: bigint) => {
    const [{ gasWei, ...t }] = await signNext(key, [{ to: ask.account, value: wei, gas: TOP_UP_GAS }])
    return { ...t, wei, cost: wei + gasWei }
  }
  for (let attempt = 0; ; attempt++) {
    const booked = await bookTopUp({ ...ask, lost: (topUps) => lostOf(chain.sponsor, topUps), sign })
    if (booked.kind === "limit") throw overLimit(booked.code)
    if (booked.kind === "sent") {
      // Still on its way. The node may have dropped it, and refuses it if it landed.
      await Promise.all(waitingFor(ask.account).map((t) => broadcast(t.raw).catch(() => undefined)))
      return booked
    }
    try {
      await broadcast(booked.topUp.raw)
      spendNonce(key, booked.topUp.nonce)
      return booked
    } catch (err) {
      if (refused(err)) unbook(ask.account, booked.topUp, ask.ip)
      if (attempt >= 2 || !nonceTaken(err)) throw err
      spendNonce(key, booked.topUp.nonce)
    }
  }
}

/** Leaves `maxDuration` some room. */
const SUBMIT_MS = 50_000

/**
 * Submits the account's transaction once its top-up has landed, so that keeping the ETH takes a race and not just silence.
 * The wallet submits the same bytes, and whichever comes second is already known. The public RPC spreads calls over many
 * nodes, and one that has not seen the top-up refuses the transaction, so this repeats until one takes it or the nonce moves.
 */
async function submit(tx: HegotaTx, raw: Hex, account: Address, need: bigint, until: number): Promise<void> {
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2_000))
    try {
      const [nonce, balance] = await Promise.all([client.getTransactionCount({ address: account, blockTag: "latest" }), client.getBalance({ address: account, blockTag: "latest" })])
      if (BigInt(nonce) > tx.nonce) return
      if (balance < need) continue
      await broadcast(raw)
      return
    } catch {
      // Refused by a node behind the others, or no answer.
    }
  }
}

/**
 * The gas station: sends an account the test ETH it lacks for a transaction it has already signed, when SPONSOR_MODE is
 * `station` (the default). Otherwise 503 `{ error, code: "sponsor-off" }`.
 *
 * POST { tx: 0x06… } -> { account, hash, topUp: { sent: true, hash, amount } | { sent: false } }. `tx` is `encodeHegota` of a
 * signed `buildV3` transaction with the `station` payment, ready to submit, and `hash` is its hash. The leanSPHINCS proof in
 * it is the authentication: `checkStationV3` requires the account's current key and nonce, the exact station shape, and a
 * repay that covers what the account lacks at its balance now. The amount sent is exactly that, in wei as a decimal string.
 * Asking again sends nothing more, or the difference when the fee rose.
 *
 * Posting is submitting. The answer comes before the transfer lands, and then this submits the transaction itself, best
 * effort. The wallet still waits for the balance and sends the same bytes. A transaction that was refused here is never sent.
 *
 * Refusals: 409 `stale` (rebuild), 503 `sponsor-cap` and `sponsor-off`, 429 `sponsor-account-limit` and `station-ip-limit`,
 * and `{ error }` alone for a transaction the station never funds.
 *
 * An account can still race another transaction of its own to the same nonce and keep the ETH without repaying. The day's
 * limits bound that (`_budget.ts`).
 */
export function POST(request: Request): Promise<Response> {
  const until = Date.now() + SUBMIT_MS
  return answer(async () => {
    const key = sponsorKey(request, "station")
    const { tx, raw } = await transactionIn(request)
    const state = await chainState(tx.sender)
    const { account, value, topUp } = checked(() =>
      checkStationV3(tx, { ...policyOf(state), balance: state.balance, nonce: state.nonce, usdcBalance: state.usdcBalance }),
    )
    const done = { account, hash: txHash(tx) }
    if (!topUp) return { ...done, topUp: { sent: false } }
    checkPrice(tx, state.baseFee)
    if (state.sponsorEth < topUp + TOP_UP_GAS * eoaPrice(state.baseFee)) throw outOfEth()
    const balance = state.balance > state.pendingBalance ? state.balance : state.pendingBalance
    const funding = await serially("sponsor", () => send(key, { account, nonce: tx.nonce, maxFee: tx.maxFee, value, balance, ip: clientIp(request) }))
    waitUntil(submit(tx, raw, account, tx.maxFee + value, until))
    return { ...done, topUp: funding.kind === "send" ? { sent: true, hash: funding.topUp.hash, amount: funding.topUp.wei.toString() } : { sent: false } }
  })
}
