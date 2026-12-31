import { createHash, createHmac } from "node:crypto"
import { isIPv6 } from "node:net"
import type { Address, Hex } from "viem"
import { json } from "./_account-auth.js"
import { chain } from "./_chain.js"
import { peek, update } from "./_store.js"

/** Limits per network (IP address) for the test-asset services. The sponsor's own budget is in `_budget.ts`. */

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
export const today = () => dayOf(Date.now())
/** Where this deployment's limits live in the store. */
export const limitsPath = (name: string) => `${process.env.LIMITS_PREFIX ?? "limits"}/${chain.chainId}/${name}.json`

/** A refusal the UI shows as is: `error` is the sentence for the user and `code` says which limit it was. */
export type LimitCode = "onboard-limit" | "onboard-paused" | "faucet-limit" | "network-moved" | "unsure" | "sponsor-cap" | "sponsor-account-limit" | "station-ip-limit" | "sponsor-off" | "stale" | "richer"
/** For a page or an extension built for the network before this one. */
export const MOVED_MESSAGE = "Qrypt has moved to a new network. Reload this page, or install the current extension from qrypt.money and remove the old one."
export const limited = (error: string, code: LimitCode, status: number) => json({ error, code }, status)

/**
 * The network a request comes from: the caller's address as Vercel saw it, and for IPv6 its /64, since one customer holds at
 * least that many. Vercel's edge overwrites `x-forwarded-for` and forwards no value a client sent
 * (vercel.com/docs/headers/request-headers), so it cannot be spoofed. Behind another proxy it would be that proxy's address.
 */
export const clientIp = (request: Request): string =>
  networkOf(request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown")

export function networkOf(ip: string): string {
  if (!isIPv6(ip)) return ip
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) return mapped[1]
  const [head, tail] = ip.toLowerCase().split("%")[0].split("::")
  const groups = head ? head.split(":") : []
  // An IPv4 tail fills two groups. It only matters here for how many zeros `::` stands for.
  const after = tail ? tail.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []
  if (tail !== undefined) groups.push(...Array<string>(Math.max(0, 8 - groups.length - after.length)).fill("0"), ...after)
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":") + "::/64"
}

// ---- In this instance's memory: free, and best effort, since another instance counts for itself ---------------------------

const all: Map<string, number>[] = []
/** Forgets what this instance counted, as a new one would. For tests. */
export const forgetCounts = () => all.forEach((counts) => counts.clear())

/** Counts that start over whenever `period` changes. */
function counter(period: () => string, limit: () => number) {
  let now = ""
  const counts = new Map<string, number>()
  all.push(counts)
  const count = (ip: string) => {
    if (now !== period() || counts.size > 50_000) counts.clear()
    now = period()
    return counts.get(ip) ?? 0
  }
  return {
    full: (ip: string) => count(ip) >= limit(),
    /** Counts one for `ip`. False, and not counted, once it is at the limit. */
    take(ip: string) {
      if (count(ip) >= limit()) return false
      counts.set(ip, count(ip) + 1)
      return true
    },
    clear: (ip: string) => void counts.delete(ip),
  }
}

const bursts = counter(() => Math.floor(Date.now() / 60_000).toString(), () => 60)
/**
 * True when one network sends this instance more than 60 requests in a minute, which no page does. It stands in front of the
 * chain reads and the billed store. Local runs have no address to count.
 */
export const bursting = (request: Request) => clientIp(request) !== "unknown" && !bursts.take(clientIp(request))
export const BURST_MESSAGE = "Too many requests. Try again in a minute."

export const RECORDS_LIMIT_MESSAGE = "Too many recovery and notification changes from this network today. Try again tomorrow."
/**
 * Recovery and push records one network may write per UTC day. A person writes one of each per device, so 40 leaves room
 * for an office. `RECORDS_IP_LIMIT` overrides it.
 */
export const recordsPerIp = counter(today, () => Number(process.env.RECORDS_IP_LIMIT ?? 40))

/** The same for one account, whichever networks it writes from, since each write is one of 2,000 a month. */
export const recordsPerAccount = counter(today, () => 10)

/**
 * Recovery lookups this instance may read from the store per UTC day. Anyone may ask, and the Hobby plan blocks the whole
 * store for 30 days after 10,000 reads in a month, so losing lookups until midnight is better than losing every record for a
 * month. Each kind has reads of its own, so strangers who guess cannot use up those of people with a record, or of a wallet
 * that saves its first one while its account is being set up. Together 60 a day.
 */
const lookups = { known: counter(today, () => 30), guess: counter(today, () => 20), setup: counter(today, () => 10) }
/** One id's part of them, so that one record of their own does not let anyone use up the known ones. */
const lookupsPerId = counter(today, () => 8)
/** One network's part of them. A restore takes one or two. */
const lookupsPerIp = counter(today, () => 15)
export function takeLookup(kind: keyof typeof lookups, ip: string, id: string): boolean {
  if (lookups[kind].full("all") || lookupsPerIp.full(ip) || !lookupsPerId.take(id)) return false
  return lookupsPerIp.take(ip) && lookups[kind].take("all")
}
/** Passkeys one account may add to the list of known ones per UTC day. A person has one or two. */
export const listedPerAccount = counter(today, () => 2)
export const LOOKUPS_MESSAGE = "Passkey recovery has reached its limit for today. Restore with your 24-word recovery phrase, or try again tomorrow."

// ---- In the store: onboarding, which costs real ETH and is rare ----------------------------------------------------------

export const ONBOARD_LIMIT_MESSAGE = "Too many new wallets from this network today."
/** Starter grants one network may take per UTC day. `ONBOARD_IP_LIMIT` overrides it. */
export const onboardLimit = () => Number(process.env.ONBOARD_IP_LIMIT ?? 5)

export interface Grant {
  /** When it was sent, unix ms, and its last transaction. */
  at: number
  hash: Hex
}
interface Onboarding {
  day: string
  /** Grants today per network, by a keyed hash of its address. */
  ips: Record<string, number>
  /** The same for accounts created at their first payment, whose test USDC was counted in `ips` before. */
  deploys?: Record<string, number>
  /** Grants of the last ten minutes, by account. */
  grants: Record<string, Grant>
}
/**
 * Names a network in the store. A plain hash of an IPv4 address is undone by trying all of them, so it is keyed, with a key
 * derived from the onboarding key, the secret that every grant needs anyway.
 */
function network(ip: string) {
  const key = createHash("sha256").update(`qrypt limits v1 ${process.env.ONBOARD_KEY ?? ""}`).digest()
  return createHmac("sha256", key).update(ip).digest("hex").slice(0, 32)
}
/** How long a grant is remembered. Any that has not landed by then never will. */
const GRANT_MS = 10 * 60 * 1000
const recent = (grants: Record<string, Grant> | undefined) => Object.fromEntries(Object.entries(grants ?? {}).filter(([, g]) => Date.now() - g.at < GRANT_MS))

/** Networks this instance saw refused today: asking again costs the store nothing. */
const refusedToday = counter(today, () => 1)

/** The starter grants of the last ten minutes, landed or not, by account in lower case. One store read. */
export const recentGrants = async (): Promise<Record<string, Grant | undefined>> => recent((await peek<Onboarding>(limitsPath("onboard")))?.grants)
export const grantOf = async (account: Address): Promise<Grant | undefined> => (await recentGrants())[account.toLowerCase()]

export interface Booking {
  ip: string
  account: Address
  hash: Hex
  /** The hash of an earlier grant the caller knows is over. Any other recent one means another request is already granting. */
  replaces?: Hex
  /** Which of the network's counts it goes to. */
  kind: "ips" | "deploys"
}
/**
 * Counts grants against their networks, before they are sent: one store read and one write, however many there are. Every
 * grant counts, the same account's too.
 */
export async function bookGrants(asked: Booking[]): Promise<("booked" | "limit" | "pending")[]> {
  let day = ""
  const results = await update<Onboarding, ("booked" | "limit" | "pending")[]>(limitsPath("onboard"), (was) => {
    day = today()
    const mine = was?.day === day ? was : null
    const doc = { day, ips: mine?.ips ?? {}, deploys: mine?.deploys ?? {}, grants: recent(was?.grants) }
    const result = asked.map(({ ip, account, hash, replaces, kind }) => {
      const running = doc.grants[account.toLowerCase()]
      if (running && running.hash !== replaces) return "pending"
      const count = doc[kind][network(ip)] ?? 0
      // A first payment is refused later than a new wallet: that user already has one.
      if (count >= (kind === "ips" ? 1 : 3) * onboardLimit()) return "limit"
      doc[kind][network(ip)] = count + 1
      doc.grants[account.toLowerCase()] = { at: Date.now(), hash }
      return "booked"
    })
    return { next: result.includes("booked") ? doc : undefined, result }
  })
  // The write may have taken until after midnight.
  if (day === today()) results.forEach((r, i) => r === "limit" && refusedToday.take(asked[i].kind + asked[i].ip))
  return results
}
export const knownFull = (ip: string, kind: Booking["kind"]) => refusedToday.full(kind + ip)

/** Corrects booked grants once it is known what went out: `sent` is the hash that did, and one without is taken off the count. */
export const settleGrants = (booked: (Booking & { sent?: Hex })[]): Promise<void> =>
  update<Onboarding, void>(limitsPath("onboard"), (doc) => {
    const mine = booked.filter((b) => doc?.grants[b.account.toLowerCase()]?.hash === b.hash)
    if (!doc || !mine.length) return { result: undefined }
    for (const { ip, account, sent, kind } of mine) {
      const grant = doc.grants[account.toLowerCase()]
      if (sent) {
        grant.hash = sent
        continue
      }
      delete doc.grants[account.toLowerCase()]
      // Yesterday's is not in today's count.
      if (dayOf(grant.at) !== doc.day) continue
      refusedToday.clear(kind + ip)
      const counts = (doc[kind] ??= {})
      const left = (counts[network(ip)] ?? 0) - 1
      if (left > 0) counts[network(ip)] = left
      else delete counts[network(ip)]
    }
    return { next: doc, result: undefined }
  })

// ---- In the store: test ETH for accounts, which comes from the onboarding key ----------------------------------------------

interface Drips {
  day: string
  /** Today's per network, by the same keyed hash, and the accounts that had theirs. */
  ips: Record<string, number>
  accounts: Address[]
}
const DRIPS_PER_IP = 5
const DRIPS_PER_DAY = 30
export const DRIP_LIMITS = {
  account: "This account already got its test ETH for today. It can take half a minute to arrive.",
  ip: "This network has used up its test ETH for today. Swap a little test USDC for ETH, or try again tomorrow.",
  day: "Qrypt has given out today's test ETH. Swap a little test USDC for ETH, or try again tomorrow.",
} as const

/** Counts one gift of test ETH before it is sent, and gives the day it counts for, or the limit it breaks. One store read and one write. */
export const bookDrip = (ip: string, account: Address) =>
  update<Drips, { limit: keyof typeof DRIP_LIMITS } | { day: string }>(limitsPath("faucet"), (was) => {
    const doc: Drips = was?.day === today() ? was : { day: today(), ips: {}, accounts: [] }
    const count = doc.ips[network(ip)] ?? 0
    if (doc.accounts.includes(account)) return { result: { limit: "account" } }
    if (count >= DRIPS_PER_IP) return { result: { limit: "ip" } }
    if (doc.accounts.length >= DRIPS_PER_DAY) return { result: { limit: "day" } }
    return { next: { ...doc, ips: { ...doc.ips, [network(ip)]: count + 1 }, accounts: [...doc.accounts, account] }, result: { day: doc.day } }
  })
/** Takes one that was never sent off the count of its `day`. The account may have had another since. */
export const dropDrip = (ip: string, account: Address, day: string): Promise<void> =>
  update<Drips, void>(limitsPath("faucet"), (doc) =>
    doc?.day === day && doc.accounts.includes(account)
      ? { next: { ...doc, ips: { ...doc.ips, [network(ip)]: Math.max(0, (doc.ips[network(ip)] ?? 1) - 1) }, accounts: doc.accounts.filter((a) => a !== account) }, result: undefined }
      : { result: undefined },
  )
