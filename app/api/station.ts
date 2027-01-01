import { waitUntil } from "@vercel/functions"
import { keccak256, type Address, type Hex } from "viem"
import { txHash, type HegotaTx } from "../../packages/protocol/src/hegota.js"
import { checkStationV3 } from "../../packages/protocol/src/hegota-account/sponsor.js"
import { bookedAt, bookTopUp, lacks, lookAgain, overLimit, refusedBefore, rememberRefusal, sponsorNow, unbook, waitingFor, type Ask, type TopUp } from "./_budget.js"
import { broadcast, client, eoaPrice, hasReceipt, nonceTaken, refused, signNext, spendNonce } from "./_chain.js"
import { clientIp } from "./_limits.js"
import { answer, chainState, checkPrice, checked, limitRefusal, outOfEth, policyOf, Refusal, sponsorKey, TOP_UP_GAS, transactionIn } from "./_sponsor.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 60 }

const SEND_ATTEMPTS = 5

/**
 * Books and sends what the account lacks, in the sponsor's queue, since transfers share its nonce. Only that happens there:
 * the limits were checked before and are checked again. Each transfer is signed and booked before it goes out, so no answer
 * is lost with it. Null when transfers already on their way cover the account.
 */
const send = (key: Hex, ask: Ask): Promise<TopUp | null> =>
  serially("sponsor", async () => {
    for (let attempt = 1; ; attempt++) {
      const state = await sponsorNow()
      const booked = await bookTopUp(ask, async (wei) => {
        const [{ gasWei, ...t }] = await signNext(key, [{ to: ask.account, value: wei, gas: TOP_UP_GAS }], state)
        return { ...t, wei, cost: wei + gasWei }
      })
      if (booked.kind === "limit") throw limitRefusal(booked.code)
      if (booked.kind === "sent") return null
      try {
        await broadcast(booked.topUp.raw)
        spendNonce(key, booked.topUp.nonce)
        return booked.topUp
      } catch (err) {
        if (refused(err)) unbook(ask.account, booked.topUp)
        // The transfer may be out and stays booked. The wallet has to know that its transaction may be funded.
        if (!refused(err)) throw new Refusal("The gas station could not tell whether its test ETH went out.", 502, "unsure")
        if (attempt >= SEND_ATTEMPTS || !nonceTaken(err)) throw err
        spendNonce(key, booked.topUp.nonce)
        lookAgain()
      }
    }
  })

const SETTLE_MS = 3_000
/** Two or three blocks: longer than the nodes behind the public RPC lag each other. */
const LOST_MS = 30_000
const settling = new Map<Address, { at: number; job: Promise<boolean> }>()
/** Transfers whose nonce is used while no node showed a receipt, and since when. */
const doubted = new Map<Hex, number>()
/**
 * Looks after the transfers to `account` that are on their way, outside the queue and at most every three seconds. One the
 * node dropped is broadcast again, the very same bytes. One whose nonce went to another transaction can never land, but a
 * node that lags shows the same picture, so it is given up only when that has held for half a minute. True if one was.
 */
function settle(account: Address): Promise<boolean> {
  const last = settling.get(account)
  if (last && Date.now() - last.at < SETTLE_MS) return last.job
  if (settling.size > 1_000) settling.clear()
  const job = (async () => {
    const waiting = waitingFor(account)
    if (!waiting.length) return false
    let gaveUp = false
    const next = (await sponsorNow()).nonce
    await Promise.all(
      waiting.map(async (t) => {
        if (t.nonce >= next) return broadcast(t.raw).catch(() => undefined)
        if (await hasReceipt(t.hash)) return void doubted.delete(t.hash)
        const since = doubted.get(t.hash)
        if (!since) doubted.set(t.hash, Date.now())
        else if (Date.now() - since >= LOST_MS) {
          doubted.delete(t.hash)
          unbook(account, t)
          gaveUp = true
        }
      }),
    )
    return gaveUp
  })().catch(() => false)
  settling.set(account, { at: Date.now(), job })
  return job
}

/** Leaves `maxDuration` some room. */
const SUBMIT_MS = 50_000

/**
 * Submits the account's transaction once its top-up has landed, so that keeping the ETH takes a race and not just silence.
 * The wallet submits the same bytes, and whichever comes second is already known. The public RPC spreads calls over many
 * nodes, and one that has not seen the top-up refuses the transaction, so this repeats until one takes it or the nonce
 * moves. Until the top-up lands it looks after it, and sends it again if it was lost. Other test ETH that comes in meanwhile
 * does not stand in for `paid`, the top-up this request sent: the transaction repays that one.
 */
async function submit(key: Hex, tx: HegotaTx, raw: Hex, ask: Ask, until: number, paid?: Hex): Promise<void> {
  const all = ask.maxFee + ask.value
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2_000))
    try {
      const at = { address: ask.account, blockTag: "latest" } as const
      const [nonce, balance] = await Promise.all([client.getTransactionCount(at), client.getBalance(at)])
      if (BigInt(nonce) > tx.nonce) return
      if (balance === all || (balance > all && (!paid || (await hasReceipt(paid))))) return await broadcast(raw)
      if ((await settle(ask.account)) && balance < all) paid = (await send(key, { ...ask, landed: balance, balance }))?.hash ?? paid
    } catch {
      // Refused by a node behind the others, over a limit by now, or no answer.
    }
  }
}

/** Transactions being submitted, one loop each however often they are posted. */
const submitting = new Set<Hex>()
/** Requests being served, by their exact bytes. The same one again waits for that answer instead of starting over. */
const serving = new Map<Hex, Promise<unknown>>()

/**
 * The gas station: sends an account the test ETH it lacks for a transaction it has already signed, when SPONSOR_MODE is
 * `station` (the default). Otherwise 503 `{ error, code: "sponsor-off" }`.
 *
 * POST { tx: 0x06…, held? } -> { account, hash, topUp: { sent: true, hash, amount } | { sent: false } }. `tx` is `encodeHegota` of a
 * signed `buildV3` transaction with the `station` payment, ready to submit, and `hash` is its hash. The leanSPHINCS proof in
 * it is the authentication: `checkStationV3` requires the account's current key and nonce, the exact station shape, and a
 * repay that covers what the account lacks at its balance now. The amount sent is exactly that, in wei as a decimal string.
 * Asking again sends nothing more, or the difference when the fee rose.
 *
 * `sent: true` means that a node took the transfer, not that it landed: the wallet waits for the balance. `sent: false` means
 * that nothing new was sent, because the account can pay or a transfer is on its way.
 *
 * Posting is submitting. The answer comes before the transfer lands, and then this submits the transaction itself, best
 * effort, for as long as the function may run. The wallet still sends the same bytes. A transaction that was refused here is
 * never sent.
 *
 * `held` is what the account held when the wallet priced the transaction. If other test ETH has come in or is about to,
 * it would pay a fee the transaction also repays in USDC, so nothing is sent. The wallet leaves it out once this said yes.
 *
 * Refusals: 409 `stale` (rebuild), 409 `richer` (`held` is no longer true), 503 `sponsor-cap` and `sponsor-off`, 429 `sponsor-account-limit` and `station-ip-limit`,
 * and `{ error }` alone for a transaction the station never funds.
 *
 * An account can still race another transaction of its own to the same nonce and keep the ETH without repaying. The day's
 * limits bound that (`_budget.ts`).
 */
export function POST(request: Request): Promise<Response> {
  const until = Date.now() + SUBMIT_MS
  return answer(async () => {
    const key = sponsorKey(request, "station")
    const { tx, raw, held } = await transactionIn(request)
    const id = keccak256(raw)
    const ip = clientIp(request)
    const before = refusedBefore(id, ip)
    if (before) throw limitRefusal(before)
    const running = serving.get(id)
    if (running) return running
    const job = serve(key, tx, raw, id, ip, until, held).finally(() => serving.delete(id))
    serving.set(id, job)
    return job
  })
}

async function serve(key: Hex, tx: HegotaTx, raw: Hex, id: Hex, ip: string, until: number, held?: bigint) {
  const state = await chainState(tx.sender)
  const { account, value, topUp } = checked(() =>
    checkStationV3(tx, { ...policyOf(state), balance: state.balance, nonce: state.nonce, usdcBalance: state.usdcBalance }),
  )
  const balance = state.balance > state.pendingBalance ? state.balance : state.pendingBalance
  const ask: Ask = { account, nonce: tx.nonce, maxFee: tx.maxFee, value, landed: state.balance, balance, ip }
  // This station sends exactly what is missing, so a balance of exactly the whole is its own doing, from any instance. What it
  // booked for another transaction at this nonce is also its own.
  const others = (wei: bigint) => held !== undefined && wei > held && wei !== tx.maxFee + value
  if (others(state.balance) || (state.pendingBalance > bookedAt(account, tx.nonce) && others(state.pendingBalance))) throw new Refusal("the account holds more test ETH than this transaction was priced for", 409, "richer")
  const done = { account, hash: txHash(tx) }
  if (!topUp) return { ...done, topUp: { sent: false } }
  checkPrice(tx, state.sponsor.baseFee)

  if (!lacks(ask)) await settle(account)
  const short = lacks(ask)
  let sent: TopUp | null = null
  if (short) {
    if (typeof short === "string") throw limitRefusal(short)
    const cost = short + TOP_UP_GAS * eoaPrice(state.sponsor.baseFee)
    if (state.sponsor.balance < cost) throw outOfEth()
    const over = await overLimit(account, ip, cost)
    if (over) {
      rememberRefusal(id, ip, over)
      throw limitRefusal(over)
    }
    sent = await send(key, ask)
  }
  if (!submitting.has(id)) {
    submitting.add(id)
    waitUntil(submit(key, tx, raw, ask, until, sent?.hash).finally(() => submitting.delete(id)))
  }
  return { ...done, topUp: sent ? { sent: true, hash: sent.hash, amount: sent.wei.toString() } : { sent: false } }
}
