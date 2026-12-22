import { createHash } from "node:crypto"
import type { Address, Hex } from "viem"
import { json } from "./_account-auth.js"
import { chain } from "./_chain.js"
import { peek, update } from "./_store.js"

/** Limits per network (IP address) for the test-asset services. The sponsor's own budget is in `_budget.ts`. */

export const today = () => new Date().toISOString().slice(0, 10)
/** Where this deployment's limits live in the store. */
export const limitsPath = (name: string) => `${process.env.LIMITS_PREFIX ?? "limits"}/${chain.chainId}/${name}.json`

/** A refusal the UI shows as is: `error` is the sentence for the user and `code` says which limit it was. */
export type LimitCode = "onboard-limit" | "sponsor-cap" | "sponsor-account-limit" | "station-ip-limit" | "sponsor-off" | "stale"
export const limited = (error: string, code: LimitCode, status: number) => json({ error, code }, status)

/**
 * The caller's address as Vercel saw it. Its edge overwrites `x-forwarded-for` and forwards no value a client sent
 * (vercel.com/docs/headers/request-headers), so it cannot be spoofed. Behind another proxy it would be that proxy's address.
 */
export const clientIp = (request: Request): string =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "unknown"

// ---- In this instance's memory: free, and best effort, since another instance counts for itself ---------------------------

/** Counts per network that start over whenever `period` changes. */
function counter(period: () => string, limit: () => number) {
  let now = ""
  const counts = new Map<string, number>()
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
    giveBack: (ip: string) => void counts.set(ip, Math.max(0, count(ip) - 1)),
  }
}

const bursts = counter(() => Math.floor(Date.now() / 60_000).toString(), () => 60)
/**
 * True when one network sends this instance more than 60 requests in a minute, which no page does. It stands in front of the
 * chain reads and the billed store. Local runs have no address to count.
 */
export const bursting = (request: Request) => clientIp(request) !== "unknown" && !bursts.take(clientIp(request))
export const BURST_MESSAGE = "Too many requests. Try again in a minute."

/**
 * Sponsored transactions one network may take per UTC day. Every payment of an account without ETH is one, so 200 is an
 * office of twenty people paying ten times each, and still under a seventh of the daily cap. `STATION_IP_LIMIT` overrides it.
 */
export const stationIpLimit = () => Number(process.env.STATION_IP_LIMIT ?? 200)
export const sponsoredPerIp = counter(today, stationIpLimit)

export const RECORDS_LIMIT_MESSAGE = "Too many recovery and notification requests from this network today. Try again tomorrow."
/**
 * Recovery and push records one network may write per UTC day. A person writes one of each per device, so 40 leaves room
 * for an office. `RECORDS_IP_LIMIT` overrides it.
 */
export const recordsPerIp = counter(today, () => Number(process.env.RECORDS_IP_LIMIT ?? 40))

/**
 * Recovery lookups and writes one network may ask for per UTC day before the store is read. Uncached reads are billed, and an
 * id cannot be checked without one.
 */
export const lookupsPerIp = counter(today, () => 100)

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
  /** Grants today per network, by a hash of its address. */
  ips: Record<string, number>
  /** Grants of the last ten minutes, by account. */
  grants: Record<string, Grant>
}
const network = (ip: string) => createHash("sha256").update(ip).digest("hex").slice(0, 32)
/** How long a grant is remembered. Any that has not landed by then never will. */
const GRANT_MS = 10 * 60 * 1000
const recent = (grants: Record<string, Grant> | undefined) => Object.fromEntries(Object.entries(grants ?? {}).filter(([, g]) => Date.now() - g.at < GRANT_MS))

/** Networks this instance saw refused today: asking again costs the store nothing. */
const refusedToday = counter(today, () => 1)

/** The starter grant sent to `account` in the last ten minutes, landed or not. One store read. */
export async function grantOf(account: Address): Promise<Grant | undefined> {
  return recent((await peek<Onboarding>(limitsPath("onboard")))?.grants)[account.toLowerCase()]
}

/**
 * Counts one grant to `account` against `ip`, before it is sent: one store read and one write. `replaces` is the hash of an
 * earlier grant the caller knows is over; any other recent one means another request is already granting. Every grant
 * counts, the same account's too.
 */
export async function bookGrant(ip: string, account: Address, hash: Hex, replaces?: Hex): Promise<"booked" | "limit" | "pending"> {
  const result = await update<Onboarding, "booked" | "limit" | "pending">(limitsPath("onboard"), (was) => {
    const doc = { day: today(), ips: was?.day === today() ? was.ips : {}, grants: recent(was?.grants) }
    const running = doc.grants[account.toLowerCase()]
    if (running && running.hash !== replaces) return { result: "pending" }
    const count = doc.ips[network(ip)] ?? 0
    if (count >= onboardLimit()) return { result: "limit" }
    doc.ips[network(ip)] = count + 1
    doc.grants[account.toLowerCase()] = { at: Date.now(), hash }
    return { next: doc, result: "booked" }
  })
  if (result === "limit") refusedToday.take(ip)
  return result
}
export const knownFull = (ip: string) => refusedToday.full(ip)

/** Takes a grant that was never sent off the count. */
export const dropGrant = (ip: string, account: Address, hash: Hex): Promise<void> =>
  update<Onboarding, void>(limitsPath("onboard"), (doc) => {
    if (doc?.grants[account.toLowerCase()]?.hash !== hash) return { result: undefined }
    delete doc.grants[account.toLowerCase()]
    const left = (doc.ips[network(ip)] ?? 0) - 1
    if (left > 0) doc.ips[network(ip)] = left
    else delete doc.ips[network(ip)]
    return { next: doc, result: undefined }
  })
