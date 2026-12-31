import type { Address, Hex } from "viem"
import { stationTopUp } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { chain, client } from "./_chain.js"
import { limitsPath, today } from "./_limits.js"
import { update } from "./_store.js"

/**
 * What the sponsor may commit per UTC day. The ledger is the chain: the sponsor's own balance and nonce, which every
 * instance reads and nobody can fake. The store holds one tiny document per day, where the day began, written by the day's
 * first payment and read once per instance.
 *
 * Everything else is in this instance's memory: what it sent that has not landed, and the shares of each account and each
 * network. Another instance counts those for itself, so only the day's cap is shared, and only while the store answers. The
 * bound that always holds is the sponsor's balance.
 */

export const sponsorCapWei = () => BigInt(process.env.SPONSOR_DAILY_CAP_WEI ?? 5n * 10n ** 16n)
/** The most of the cap one account may take per day, a tenth by default. `SPONSOR_ACCOUNT_DAILY_WEI` overrides it. */
export const sponsorShareWei = () => BigInt(process.env.SPONSOR_ACCOUNT_DAILY_WEI ?? sponsorCapWei() / 10n)
/**
 * The most of the cap one network (IP address) may take per day, a tenth by default: about 170 payments from accounts that
 * hold no ETH, an office of twenty paying eight times each. `SPONSOR_IP_DAILY_WEI` overrides it.
 */
export const sponsorIpWei = () => BigInt(process.env.SPONSOR_IP_DAILY_WEI ?? sponsorCapWei() / 10n)
/**
 * What each of the sponsor's transactions counts as at least, about one payment at the wallet's price. An instance that did
 * not see a refill cannot tell it from the balance, but the nonce never goes back.
 */
export const USUAL_WEI = 3n * 10n ** 13n

export const SPONSOR_LIMITS = {
  "sponsor-cap": ["The sponsor is out for today. Try again tomorrow.", 503],
  "sponsor-account-limit": ["This account has used its share of the sponsor for today. Try again tomorrow.", 429],
  "station-ip-limit": ["This network has used its share of the sponsor for today. Try again tomorrow.", 429],
  covered: ["The gas station has already covered a transaction of this account that has not landed yet. Wait for it, or send less test ETH.", 429],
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
  /** The network it was counted for. */
  ip: string
}
interface Entry {
  spent: bigint
  /** The account's nonce the rest is about. Only one transaction can land at a nonce, so only the latest matters. */
  nonce: bigint
  /** The highest maximum fee co-signed at that nonce. It can land until the nonce has passed. */
  cosigned: bigint
  /** All the ETH sent at that nonce. */
  funded: bigint
  /** The balance before `topUps`, the ones that may still be on their way. Until the nonce moves, the ETH can only grow. */
  base: bigint
  topUps: TopUp[]
}

let day = ""
let accounts = new Map<Address, Entry>()
let networks = new Map<string, bigint>()
/** The transfers this instance sent that the chain does not show yet. */
let outgoing: TopUp[] = []

// ---- The sponsor on chain ------------------------------------------------------------------------------------------------

export interface Sponsor {
  block: bigint
  baseFee: bigint
  /** The balance and nonce at that block. */
  balance: bigint
  nonce: number
  /** The nonce after everything the node holds. */
  pending: number
}
const FRESH_MS = 1_000
let seen: { sponsor: Sponsor; at: number } | undefined
let reading: Promise<Sponsor> | undefined
/** ETH that came in since this instance first looked today, such as a refill. */
let received = 0n

/** The sponsor's state, at most a second old, and one read however many requests ask. */
export function sponsorNow(): Promise<Sponsor> {
  if (seen && Date.now() - seen.at < FRESH_MS) return Promise.resolve(seen.sponsor)
  reading ??= readSponsor().finally(() => (reading = undefined))
  return reading
}
/** Reads the sponsor again next time, after the node said something this state does not explain. */
export const lookAgain = () => {
  if (seen) seen.at = 0
}

async function readSponsor(): Promise<Sponsor> {
  const address = chain.sponsor
  const [block, pending] = await Promise.all([client.getBlock(), client.getTransactionCount({ address, blockTag: "pending" })])
  // The public RPC spreads calls over nodes that lag each other. At one block they all agree, and the block never goes back.
  const at = { address, blockNumber: block.number }
  const [balance, nonce] = await Promise.all([client.getBalance(at), client.getTransactionCount(at)])
  const last = seen?.sponsor
  if (last && block.number < last.block) {
    seen = { sponsor: { ...last, pending: Math.max(last.pending, pending) }, at: Date.now() }
    return seen.sponsor
  }
  if (last) {
    const landed = outgoing.filter((t) => t.nonce >= last.nonce && t.nonce < nonce).reduce((sum, t) => sum + t.wei, 0n)
    const gained = balance - last.balance + landed
    if (gained > 0n) received += gained
  }
  outgoing = outgoing.filter((t) => t.nonce >= nonce)
  const sponsor = { block: block.number, baseFee: block.baseFeePerGas ?? 0n, balance, nonce, pending }
  seen = { sponsor, at: Date.now() }
  return sponsor
}

// ---- The day -------------------------------------------------------------------------------------------------------------

interface Start {
  balance: bigint
  nonce: number
}
/** The store's record of where the day began, once it answered, and what this instance saw first today. */
let start: Start | undefined
let first: Start | undefined
let starting: Promise<void> | undefined
let askAgainAt = 0
const ASK_AGAIN_MS = 15_000

function newDay() {
  if (day === today()) return
  day = today()
  start = first = starting = undefined
  askAgainAt = 0
  received = 0n
  networks = new Map()
  for (const [account, entry] of accounts) {
    entry.spent = 0n
    // A transfer on its way at midnight must not be sent again, and a co-signature can still land.
    if (!entry.topUps.length && !entry.cosigned) accounts.delete(account)
  }
}
/** Forgets what this instance remembers, as a new one would. For tests. */
export function forget() {
  day = ""
  accounts = new Map()
  outgoing = []
  seen = undefined
  refusals.clear()
}

/**
 * Where the day began. While the store does not answer, what this instance saw first today stands in, and the store is asked
 * again every 15 seconds. That stand-in is never kept once the store answers, and it is what the store gets if the day has
 * no record yet, so a refill meanwhile is not taken for the start.
 */
async function dayStart(now: Sponsor): Promise<Start> {
  first ??= { balance: now.balance, nonce: now.nonce }
  if (start) return start
  if (Date.now() < askAgainAt) return first
  const [on, mine] = [day, { balance: first.balance.toString(), nonce: first.nonce }]
  starting ??= update<typeof mine, typeof mine>(limitsPath(`sponsor/${on}`), (doc) => (doc ? { result: doc } : { next: mine, result: mine }))
    .then((stored) => {
      if (on === day) start = { balance: BigInt(stored.balance), nonce: stored.nonce }
    })
    .catch((err) => {
      askAgainAt = Date.now() + ASK_AGAIN_MS
      console.warn(`The sponsor's daily cap counts in this instance only, until the store answers: ${(err as Error).message}`)
    })
    .finally(() => (starting = undefined))
  await starting
  return start ?? first
}

/**
 * What the sponsor spent today, in wei: what left its balance since the day began and what is on its way, or its
 * transactions at `USUAL_WEI` each if that is more, plus every co-signature that can still land.
 */
export async function spentToday(): Promise<bigint> {
  newDay()
  const now = await sponsorNow()
  const began = await dayStart(now)
  const next = Math.max(now.pending, ...outgoing.map((t) => t.nonce + 1))
  const waiting = outgoing.reduce((sum, t) => sum + t.cost, 0n) + BigInt(Math.max(0, next - now.nonce - outgoing.length)) * USUAL_WEI
  const left = began.balance + received - now.balance + waiting
  const counted = BigInt(next - began.nonce) * USUAL_WEI
  const spent = left > counted ? left : counted
  return [...accounts.values()].reduce((sum, e) => sum + e.cosigned, spent > 0n ? spent : 0n)
}

// ---- Limits --------------------------------------------------------------------------------------------------------------

/** Which limit `wei` more would break. Changes nothing, so a request is refused before it waits for its turn. */
export async function overLimit(account: Address, ip: string, wei: bigint): Promise<SponsorLimit | null> {
  newDay()
  if ((accounts.get(account)?.spent ?? 0n) + wei > sponsorShareWei()) return "sponsor-account-limit"
  if ((networks.get(ip) ?? 0n) + wei > sponsorIpWei()) return "station-ip-limit"
  if ((await spentToday()) + wei > sponsorCapWei()) return "sponsor-cap"
  return null
}
function spend(entry: Entry, ip: string, wei: bigint) {
  entry.spent = entry.spent + wei > 0n ? entry.spent + wei : 0n
  const network = (networks.get(ip) ?? 0n) + wei
  networks.set(ip, network > 0n ? network : 0n)
}

/**
 * Refusals of the last half minute, by the hash of the bytes that were refused, so that a replay is answered without any
 * work. A network's own limit is remembered for that network only.
 */
const refusals = new Map<string, { code: SponsorLimit; until: number }>()
export function refusedBefore(id: Hex, ip: string): SponsorLimit | undefined {
  for (const key of [id, id + ip]) {
    const r = refusals.get(key)
    if (r && Date.now() < r.until) return r.code
    refusals.delete(key)
  }
}
export function rememberRefusal(id: Hex, ip: string, code: SponsorLimit) {
  if (refusals.size >= 10_000) refusals.clear()
  refusals.set(code === "station-ip-limit" ? id + ip : id, { code, until: Date.now() + 30_000 })
}

/** `account`'s entry at `nonce`, or null when it has moved past that nonce. */
function open(account: Address, nonce: bigint): Entry | null {
  newDay()
  const old = accounts.get(account)
  if (old?.nonce === nonce) return old
  if (old && old.nonce > nonce) return null
  const entry: Entry = { spent: old?.spent ?? 0n, nonce, cosigned: 0n, funded: 0n, base: 0n, topUps: [] }
  accounts.set(account, entry)
  return entry
}

// ---- Top-ups -------------------------------------------------------------------------------------------------------------

/** A transaction the station is asked to fund. */
export interface Ask {
  account: Address
  nonce: bigint
  maxFee: bigint
  value: bigint
  /** What the account holds in the latest block. */
  landed: bigint
  /** The same, or more by a node that shows the pending state. */
  balance: bigint
  ip: string
}
/** Transfers to one account on their way at once: the first, and the difference after a fee rise or two. */
const MAX_WAITING = 4

/**
 * What the account still lacks, or why it gets nothing. The transfers this instance sent at this nonce count as held. They
 * are forgotten only once they have landed: the pool can still lose what the pending state shows, and then they go out again.
 */
function lacking(entry: Entry | null, o: Ask): bigint | "stale" | "covered" {
  if (!entry) return "stale"
  const coming = entry.topUps.reduce((sum, t) => sum + t.wei, entry.base)
  if (coming <= o.landed) Object.assign(entry, { base: o.landed, topUps: [] })
  const short = stationTopUp(o.maxFee, o.value, coming > o.balance ? coming : o.balance)
  if (!short) return 0n
  // One maximum fee is all an account can need at one nonce. More means it now sends ETH that came from here.
  if (entry.funded + short > o.maxFee) return "covered"
  return entry.topUps.length < MAX_WAITING ? short : "stale"
}
export const lacks = (o: Ask) => lacking(open(o.account, o.nonce), o)

export type Funding = { kind: "send"; topUp: TopUp } | { kind: "sent" } | { kind: "limit"; code: SponsorLimit }

/**
 * Books the ETH `o` still lacks, before it is sent, once every limit has been checked again. `sign` makes the transfer. Call
 * it in the sponsor's queue.
 *
 * What holds per account and nonce is one maximum fee, the highest it asked with, in this instance. Another instance does
 * not see this one's transfers until they are pending or land, so two that race can each send that much. The extra stays in
 * the account, makes its next top-ups smaller, and counts against the cap like any other.
 */
export async function bookTopUp(o: Ask, sign: (wei: bigint) => Promise<Omit<TopUp, "ip">>): Promise<Funding> {
  const entry = open(o.account, o.nonce)
  const short = lacking(entry, o)
  if (!entry || typeof short === "string") return { kind: "limit", code: short as SponsorLimit }
  if (!short) return { kind: "sent" }
  const topUp = { ...(await sign(short)), ip: o.ip }
  const over = await overLimit(o.account, o.ip, topUp.cost)
  if (over) return { kind: "limit", code: over }
  spend(entry, o.ip, topUp.cost)
  entry.funded += topUp.wei
  entry.topUps.push(topUp)
  outgoing.push(topUp)
  return { kind: "send", topUp }
}

/** The transfers to `account` that may still be on their way. */
export const waitingFor = (account: Address): TopUp[] => accounts.get(account)?.topUps ?? []

/** What `account` holds at `nonce` once every transfer this instance sent it there has landed, or 0 if it sent none. */
export function bookedAt(account: Address, nonce: bigint): bigint {
  const entry = accounts.get(account)
  return entry?.nonce === nonce ? entry.topUps.reduce((sum, t) => sum + t.wei, entry.base) : 0n
}

/** Takes a transfer that is not going to land off the books. */
export function unbook(account: Address, topUp: TopUp) {
  outgoing = outgoing.filter((t) => t.hash !== topUp.hash)
  const entry = accounts.get(account)
  if (!entry?.topUps.some((t) => t.hash === topUp.hash)) return
  entry.topUps = entry.topUps.filter((t) => t.hash !== topUp.hash)
  entry.funded -= topUp.wei
  spend(entry, topUp.ip, -topUp.cost)
}

// ---- Co-signatures -------------------------------------------------------------------------------------------------------

/**
 * What a co-signature with this maximum fee adds to the count. One nonce counts once, at the highest fee, since only one of
 * its transactions can land.
 */
export function cosignatureAdds(account: Address, nonce: bigint, maxFee: bigint): bigint | "stale" {
  const entry = open(account, nonce)
  if (!entry) return "stale"
  return maxFee > entry.cosigned ? maxFee - entry.cosigned : 0n
}

/** Counts a co-signature before it leaves, or says which limit it breaks. Call it in the sponsor's queue. */
export async function bookCosignature(o: { account: Address; nonce: bigint; maxFee: bigint; ip: string }): Promise<SponsorLimit | null> {
  const adds = cosignatureAdds(o.account, o.nonce, o.maxFee)
  if (adds === "stale") return adds
  if (!adds) return null
  const over = await overLimit(o.account, o.ip, adds)
  if (over) return over
  const entry = accounts.get(o.account)!
  spend(entry, o.ip, adds)
  entry.cosigned = o.maxFee
  return null
}

const COUNT_AT_ONCE = 100
let releasedAt = 0
/**
 * Stops counting the co-signatures whose account has moved past their nonce: they landed, and the balance shows it, or never
 * will. Nothing else ends one. Asked for only when the cap is reached, oldest first, a hundred at a time.
 */
export async function releasePassed(): Promise<void> {
  if (Date.now() - releasedAt < 5_000) return
  releasedAt = Date.now()
  const open = [...accounts].filter(([, e]) => e.cosigned).slice(0, COUNT_AT_ONCE)
  const nonces = await Promise.all(open.map(([address]) => client.getTransactionCount({ address, blockTag: "latest" }).catch(() => 0)))
  open.forEach(([account, entry], i) => {
    accounts.delete(account)
    if (BigInt(nonces[i]) > entry.nonce) accounts.set(account, { ...entry, nonce: BigInt(nonces[i]), cosigned: 0n, funded: 0n, base: 0n, topUps: [] })
    // To the back of the line, so that every one gets its turn.
    else accounts.set(account, entry)
  })
}
