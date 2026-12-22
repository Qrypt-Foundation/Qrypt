import type { Address, Hex } from "viem"
import { stationTopUp } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { chain, client } from "./_chain.js"
import { limitsPath, sponsoredPerIp, today } from "./_limits.js"
import { update } from "./_store.js"

/**
 * What the sponsor may commit per UTC day. The ledger is the chain: the sponsor's own balance and nonce, which every
 * instance reads and nobody can fake. The store holds one tiny document per day, where the day began, written by the day's
 * first payment and read once per instance. If the store is unavailable an instance starts its day from what it sees, so
 * payments go on, and the sponsor's balance is the final bound.
 *
 * Everything else is in this instance's memory: what is on its way (until it lands and the chain shows it), each account's
 * share and each network's count.
 */

export const sponsorCapWei = () => BigInt(process.env.SPONSOR_DAILY_CAP_WEI ?? 5n * 10n ** 16n)
/** The most of the cap one account may take per day, a tenth by default. `SPONSOR_ACCOUNT_DAILY_WEI` overrides it. */
export const sponsorShareWei = () => BigInt(process.env.SPONSOR_ACCOUNT_DAILY_WEI ?? sponsorCapWei() / 10n)
/**
 * What each of the sponsor's transactions counts as at least, about one payment at the wallet's price. The balance alone
 * would forget the day's spending when someone refills the sponsor; its nonce never goes back.
 */
export const USUAL_WEI = 3n * 10n ** 13n

export const SPONSOR_LIMITS = {
  "sponsor-cap": ["The sponsor is out for today. Try again tomorrow.", 503],
  "sponsor-account-limit": ["This account has used its share of the sponsor for today. Try again tomorrow.", 429],
  "station-ip-limit": ["This network has used its share of the sponsor for today. Try again tomorrow.", 429],
  stale: ["the account changed since this transaction was built", 409],
} as const
export type SponsorLimit = keyof typeof SPONSOR_LIMITS

/** One of the sponsor's own transfers, signed. A repeat broadcasts the very same bytes, so it can only land once. */
export interface TopUp {
  hash: Hex
  raw: Hex
  /** The sponsor's nonce it uses. */
  nonce: number
  wei: bigint
  /** `wei` and the most its gas can cost. */
  cost: bigint
}
interface Entry {
  spent: bigint
  /** The account's nonce the rest is about. Only one transaction can land at a nonce, so only the latest matters. */
  nonce: bigint
  /** The co-signature at that nonce, at its highest maximum fee. */
  cosigned?: { wei: bigint; at: number }
  /** The balance before `topUps`, the ones that may still be on their way. Until the nonce moves, the ETH can only grow. */
  base: bigint
  topUps: TopUp[]
}
interface Start {
  balance: bigint
  nonce: number
}

let day = ""
let start: Promise<Start> | undefined
let accounts = new Map<string, Entry>()
/** Forgets what this instance remembers, as a new one would. For tests. */
export function forget() {
  day = ""
  start = undefined
  accounts = new Map()
}

/** Transfers to one account on their way at once: the first, and the difference after a fee rise or two. */
const MAX_WAITING = 4
/** The wallet submits a co-signed transaction at once, so after this long it has landed, and the chain counts it, or never will. */
const COSIGNED_MS = 10 * 60 * 1000

function newDay() {
  if (day === today()) return
  day = today()
  start = undefined
  for (const [account, entry] of accounts) {
    entry.spent = 0n
    // A transfer on its way at midnight must not be sent again.
    if (!entry.topUps.length && !entry.cosigned) accounts.delete(account)
  }
}

async function sponsorNow() {
  const address = chain.sponsor
  const [balance, latest, pending] = await Promise.all([
    client.getBalance({ address, blockTag: "latest" }),
    client.getTransactionCount({ address, blockTag: "latest" }),
    client.getTransactionCount({ address, blockTag: "pending" }),
  ])
  return { balance, latest, pending }
}

/** Where the day began: the store's document, created from `now` if this is the day's first payment. */
async function dayStart(on: string, now: Start): Promise<Start> {
  const seen = { balance: now.balance.toString(), nonce: now.nonce }
  try {
    const stored = await update<typeof seen, typeof seen>(limitsPath(`sponsor/${on}`), (doc) => (doc ? { result: doc } : { next: seen, result: seen }))
    return { balance: BigInt(stored.balance), nonce: stored.nonce }
  } catch (err) {
    console.warn(`The sponsor's daily cap counts in this instance only: ${(err as Error).message}`)
    return now
  }
}

/**
 * What the sponsor spent today, in wei: its balance since the day began and what is on its way, or its transactions at
 * `USUAL_WEI` each if that is more, plus the co-signatures that may still land.
 */
export async function spentToday(): Promise<bigint> {
  const now = await sponsorNow()
  newDay()
  start ??= dayStart(day, { balance: now.balance, nonce: now.latest })
  const began = await start
  const mine = [...accounts.values()].flatMap((e) => e.topUps).filter((t) => t.nonce >= now.latest)
  const next = Math.max(now.pending, ...mine.map((t) => t.nonce + 1))
  const waiting = mine.reduce((sum, t) => sum + t.cost, 0n) + BigInt(next - now.latest - mine.length) * USUAL_WEI
  const drop = began.balance - now.balance + waiting
  const counted = BigInt(next - began.nonce) * USUAL_WEI
  const cosigned = [...accounts.values()].reduce((sum, e) => sum + (e.cosigned && Date.now() - e.cosigned.at < COSIGNED_MS ? e.cosigned.wei : 0n), 0n)
  const spent = drop > counted ? drop : counted
  return (spent > 0n ? spent : 0n) + cosigned
}

/** `account`'s entry at `nonce`, or null when it has moved past that nonce. */
function open(account: Address, nonce: bigint): Entry | null {
  newDay()
  const old = accounts.get(account)
  if (old?.nonce === nonce) return old
  if (old && old.nonce > nonce) return null
  const entry: Entry = { spent: old?.spent ?? 0n, nonce, base: 0n, topUps: [] }
  accounts.set(account, entry)
  return entry
}

/** Whether `wei` more fits today, for all, this account and this network. The last one is counted when it does. */
async function admit(entry: Entry, ip: string, wei: bigint): Promise<SponsorLimit | null> {
  const spent = await spentToday()
  if (entry.spent + wei > sponsorShareWei()) return "sponsor-account-limit"
  if (spent + wei > sponsorCapWei()) return "sponsor-cap"
  if (!sponsoredPerIp.take(ip)) return "station-ip-limit"
  entry.spent += wei
  return null
}

export type Funding = { kind: "send"; topUp: TopUp } | { kind: "sent" } | { kind: "limit"; code: SponsorLimit }

/**
 * Books the ETH `account` still lacks for a transaction at `nonce`, before it is sent. `balance` is what it holds or is about
 * to. Transfers this instance sent at this nonce count as held, so asking again sends nothing and asking with a higher fee
 * sends the difference. `lost` picks those that can never land, and `sign` makes the next one. Call it in the sponsor's queue.
 *
 * Another instance does not see this one's transfers until they are pending or land. If two race for one transaction, the
 * account gets its top-up twice, at most one maximum fee too much. That ETH stays in the account and makes its next top-ups
 * smaller, and it counts against the cap like any other.
 */
export async function bookTopUp(o: {
  account: Address
  nonce: bigint
  maxFee: bigint
  value: bigint
  balance: bigint
  ip: string
  lost: (topUps: TopUp[]) => Promise<TopUp[]>
  sign: (wei: bigint) => Promise<TopUp>
}): Promise<Funding> {
  const entry = open(o.account, o.nonce)
  if (!entry) return { kind: "limit", code: "stale" }
  if (entry.topUps.length) for (const t of await o.lost(entry.topUps)) unbook(o.account, t, o.ip)
  const coming = entry.topUps.reduce((sum, t) => sum + t.wei, entry.base)
  if (coming <= o.balance) Object.assign(entry, { base: o.balance, topUps: [] })
  const short = stationTopUp(o.maxFee, o.value, coming > o.balance ? coming : o.balance)
  if (!short) return { kind: "sent" }
  if (entry.topUps.length >= MAX_WAITING) return { kind: "limit", code: "stale" }
  const topUp = await o.sign(short)
  const over = await admit(entry, o.ip, topUp.cost)
  if (over) return { kind: "limit", code: over }
  entry.topUps.push(topUp)
  return { kind: "send", topUp }
}

/** The transfers to `account` that may still be on their way. */
export const waitingFor = (account: Address): TopUp[] => accounts.get(account)?.topUps ?? []

/** Takes a transfer that never went out off the books. */
export function unbook(account: Address, topUp: TopUp, ip: string) {
  const entry = accounts.get(account)
  if (!entry?.topUps.some((t) => t.hash === topUp.hash)) return
  entry.topUps = entry.topUps.filter((t) => t.hash !== topUp.hash)
  entry.spent = entry.spent > topUp.cost ? entry.spent - topUp.cost : 0n
  sponsoredPerIp.giveBack(ip)
}

/**
 * Counts a co-signature before it leaves, or says which limit it breaks. One nonce counts once, at the highest fee: only one
 * of its transactions can land. Call it in the sponsor's queue.
 */
export async function bookCosignature(o: { account: Address; nonce: bigint; maxFee: bigint; ip: string }): Promise<SponsorLimit | null> {
  const entry = open(o.account, o.nonce)
  if (!entry) return "stale"
  const signed = entry.cosigned?.wei ?? 0n
  if (o.maxFee <= signed) return null
  const over = await admit(entry, o.ip, o.maxFee - signed)
  if (over) return over
  if (signed) sponsoredPerIp.giveBack(o.ip)
  entry.cosigned = { wei: o.maxFee, at: Date.now() }
  return null
}
