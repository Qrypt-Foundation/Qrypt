import { createHash, randomBytes } from "node:crypto"
import { del, list, put } from "@vercel/blob"
import { json } from "./_account-auth.js"

/**
 * Abuse limits for the test-asset services, kept as small marker files in Vercel Blob (the same store as recovery and push).
 * One marker per event, named by what it counts, so recording is idempotent (the same event writes the same path) and counting
 * is a listing. Without BLOB_READ_WRITE_TOKEN (local runs) the markers live in this process's memory instead.
 *
 *   <prefix>/onboard/<utc day>/<sha-256 of the client IP>/<account>        one new wallet from one network
 *   <prefix>/sponsor/<utc day>/<account>/tx.<nonce>.<wei>.<order>          a co-signature at that nonce and its maximum fee
 *   <prefix>/sponsor/<utc day>/<account>/station.<unix ms>.<wei>.<order>   a gas-station top-up and what it sent
 *
 * `<order>` is the write's unix ms and a random tag, which ranks parallel writes the same way for every reader.
 *
 * Onboarding counts then writes, so parallel requests from one network can overshoot its limit by a few. The sponsor's
 * ledger writes first and checks after (see `reserveSponsor`).
 * Old days are read for one window at most and are tiny; delete `<prefix>/*` whenever.
 */
const prefix = () => process.env.LIMITS_PREFIX ?? "limits"
const memory = new Set<string>()
const persistent = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN)

async function paths(under: string): Promise<string[]> {
  if (!persistent()) return [...memory].filter((p) => p.startsWith(under))
  const found: string[] = []
  let cursor: string | undefined
  do {
    const page = await list({ prefix: under, cursor })
    found.push(...page.blobs.map((b) => b.pathname))
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return found
}

async function unmark(path: string): Promise<void> {
  if (!persistent()) memory.delete(path)
  else await del(path)
}

async function mark(path: string): Promise<void> {
  if (!persistent()) {
    memory.add(path)
    return
  }
  await put(path, "1", { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "text/plain" })
}

/** Removes everything under this process's prefix. For tests. */
export async function clearLimits(): Promise<void> {
  const all = await paths(`${prefix()}/`)
  if (!persistent()) all.forEach((p) => memory.delete(p))
  else if (all.length) await del(all)
}

const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10)
const today = () => day()

/** A refusal the UI shows as is: `error` is the sentence for the user and `code` says which limit it was. */
export type LimitCode = "onboard-limit" | "sponsor-cap" | "sponsor-account-limit" | "station-off"
export const limited = (error: string, code: LimitCode, status: number) => json({ error, code }, status)

// ---- Onboarding: new wallets per network per day -----------------------------------------------------------------------

export const ONBOARD_LIMIT_MESSAGE = "Too many new wallets from this network today."
/** New wallets one network (IP address) may create per UTC day. `ONBOARD_IP_LIMIT` overrides it. */
export const onboardLimit = () => Number(process.env.ONBOARD_IP_LIMIT ?? 5)

/** The caller's address as Vercel saw it: its edge sets `x-forwarded-for` (client first) and `x-real-ip`. */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown"
}

const onboardFolder = (ip: string) => `${prefix()}/onboard/${today()}/${createHash("sha256").update(ip).digest("hex").slice(0, 32)}/`

export async function onboardingsToday(ip: string): Promise<number> {
  return (await paths(onboardFolder(ip))).length
}

/** Counts `account` against `ip` for today. Writing the same account twice counts it once. */
export async function recordOnboarding(ip: string, account: string): Promise<void> {
  await mark(`${onboardFolder(ip)}${account.toLowerCase()}`)
}

// ---- Sponsor: the most the sponsor may owe per day -----------------------------------------------------------------------

export const SPONSOR_CAP_MESSAGE = "The sponsor is out for today. Try again tomorrow."
export const SPONSOR_SHARE_MESSAGE = "This account has used its share of the sponsor for today. Try again tomorrow."
/**
 * The most gas the sponsor commits to per UTC day: the maximum fees of the transactions it co-signs plus the gas station's
 * top-ups (an upper bound: transactions pay less). A sponsored payment escrows about 0.00004 ETH at the wallet's price, so
 * 0.05 ETH is over a thousand a day. `SPONSOR_DAILY_CAP_WEI` overrides it.
 */
export const sponsorCapWei = () => BigInt(process.env.SPONSOR_DAILY_CAP_WEI ?? 5n * 10n ** 16n)
/** The most of that one account may take per UTC day, 10% of the cap by default. `SPONSOR_ACCOUNT_DAILY_WEI` overrides it. */
export const sponsorShareWei = () => BigInt(process.env.SPONSOR_ACCOUNT_DAILY_WEI ?? sponsorCapWei() / 10n)

type Kind = "tx" | "station"
interface Entry {
  path: string
  account: string
  kind: Kind
  /** The nonce for `tx`, the unix ms of the send for `station`. */
  id: bigint
  wei: bigint
  order: string
}
const sponsorFolder = (on = today()) => `${prefix()}/sponsor/${on}/`
const newOrder = () => `${Date.now().toString().padStart(15, "0")}-${randomBytes(4).toString("hex")}`
const sponsorPath = (account: string, kind: Kind, id: bigint, wei: bigint, order: string, on = today()) =>
  `${sponsorFolder(on)}${account.toLowerCase()}/${kind}.${id}.${wei}.${order}`

async function ledger(under: string): Promise<Entry[]> {
  return (await paths(under)).flatMap((path) => {
    const m = /\/(0x[0-9a-f]{40})\/(tx|station)\.(\d+)\.(\d+)\.(\d{15}-[0-9a-f]{8})$/.exec(path)
    return m ? [{ path, account: m[1], kind: m[2] as Kind, id: BigInt(m[3]), wei: BigInt(m[4]), order: m[5] }] : []
  })
}

/**
 * What the sponsor can lose, by account. Records of one account's one nonce count once, at the highest maximum fee: only
 * one transaction per nonce can land, and the sponsor co-signs only at an account's current nonce, so asking again for the
 * same nonce (another digest, a higher fee) replaces rather than adds.
 */
function exposure(entries: Entry[]): { total: bigint; byAccount: Map<string, bigint> } {
  const top = new Map<string, Entry>()
  for (const e of entries) {
    const key = `${e.account}/${e.kind}.${e.id}`
    if ((top.get(key)?.wei ?? -1n) < e.wei) top.set(key, e)
  }
  const byAccount = new Map<string, bigint>()
  let total = 0n
  for (const e of top.values()) {
    total += e.wei
    byAccount.set(e.account, (byAccount.get(e.account) ?? 0n) + e.wei)
  }
  return { total, byAccount }
}

/** The sponsor's exposure today. */
export async function sponsorSpentToday(): Promise<bigint> {
  return exposure(await ledger(sponsorFolder())).total
}

export type Reservation =
  | { ok: true; release: () => Promise<void>; path?: string; order?: string }
  | { ok: false; code: "sponsor-cap" | "sponsor-account-limit" | "station-recent" }

const overLimit = (entries: Entry[], account: string): Reservation | null => {
  const { total, byAccount } = exposure(entries)
  if (total > sponsorCapWei()) return { ok: false, code: "sponsor-cap" }
  if ((byAccount.get(account) ?? 0n) > sponsorShareWei()) return { ok: false, code: "sponsor-account-limit" }
  return null
}

/**
 * Records `wei` of sponsor exposure for `account` before the spend leaves (a co-signature or a top-up), within today's cap
 * and the account's share. It writes, lists again, and keeps its record only if the records ranked up to its own (by
 * `<order>`) fit, so parallel requests on any number of instances cannot all pass on one stale listing, and the earliest
 * that fit still pass. The residual overshoot is a write that lands after a later-ranked request listed (Vercel Blob's
 * listing lag, or a slow instance), and per account one co-signature that is held back and broadcast on a later day: it
 * counts on the day it was signed, and the sponsor signs only at the account's current nonce, so there is one at a time.
 */
async function reserve(account: string, kind: Kind, id: bigint, wei: bigint, on = today()): Promise<Reservation> {
  account = account.toLowerCase()
  const before = await ledger(sponsorFolder(on))
  if (kind === "tx" && before.some((e) => e.account === account && e.kind === "tx" && e.id === id && e.wei >= wei)) {
    return { ok: true, release: async () => undefined } // already counted at this nonce: no new exposure
  }
  const order = newOrder()
  const path = sponsorPath(account, kind, id, wei, order, on)
  const early = overLimit([...before, { path, account, kind, id, wei, order }], account)
  if (early) return early
  await mark(path)
  const release = () => unmark(path)
  const after = await ledger(sponsorFolder(on))
  const late = overLimit(
    after.filter((e) => e.order <= order),
    account,
  )
  if (late) {
    await release()
    return late
  }
  return { ok: true, release, path, order }
}

/** Counts a co-signature of `account`'s transaction at `nonce` with this maximum fee, within the cap and the account's share. */
export const reserveSponsored = (account: string, nonce: bigint, maxFee: bigint) => reserve(account, "tx", nonce, maxFee)

// ---- Gas station: test ETH top-ups, counted against the sponsor's daily cap ------------------------------------------------

/**
 * When the sponsor's `pay` frame is not admitted, an account pays its own gas in test ETH that the sponsor gave it and
 * repays the sponsor in test USDC. /api/station is off unless STATION_ENABLED is "1" or "true". It sends `topUpWei` to a v3
 * account holding less than `belowWei` and at least the USDC worth of the top-up, a few transactions' fees at the wallet's
 * price. `STATION_TOPUP_WEI` and `STATION_BELOW_WEI` override them.
 */
export const stationTerms = () => ({
  enabled: /^(1|true)$/i.test(process.env.STATION_ENABLED ?? ""),
  topUpWei: BigInt(process.env.STATION_TOPUP_WEI ?? 2n * 10n ** 14n),
  belowWei: BigInt(process.env.STATION_BELOW_WEI ?? 10n ** 14n),
})
/** At most one top-up per account in any window of this length, across UTC midnight too. */
export const STATION_WINDOW_MS = 10 * 60 * 1000

async function topUps(account: string, now: number): Promise<Entry[]> {
  const days = [...new Set([day(now - STATION_WINDOW_MS), day(now)])]
  const lists = await Promise.all(days.map((d) => ledger(`${sponsorFolder(d)}${account.toLowerCase()}/station.`)))
  return lists.flat()
}

/** True if `account` was topped up within the last window. */
export async function toppedUpRecently(account: string, now = Date.now()): Promise<boolean> {
  return (await topUps(account, now)).some((e) => BigInt(now) - e.id < BigInt(STATION_WINDOW_MS))
}

/**
 * Reserves a top-up of `wei` for `account` at `now`, within the cap, the account's share and one per window. Two parallel
 * requests for one account both write; the later one (by time, then path) sees the earlier one and withdraws. Call
 * `release` if the send fails, so a failed send does not block a retry.
 */
export async function reserveTopUp(account: string, wei: bigint, now = Date.now()): Promise<Reservation> {
  // Another top-up in the window, ranked before this one (by time, then write order).
  const id = BigInt(now)
  const recent = async (mine?: { path: string; order: string }) =>
    (await topUps(account, now)).some(
      (e) => e.path !== mine?.path && id - e.id < BigInt(STATION_WINDOW_MS) && (!mine || e.id < id || (e.id === id && e.order < mine.order)),
    )
  if (await recent()) return { ok: false, code: "station-recent" }
  const r = await reserve(account, "station", id, wei, day(now))
  if (r.ok && r.path && r.order && (await recent({ path: r.path, order: r.order }))) {
    await r.release()
    return { ok: false, code: "station-recent" }
  }
  return r
}
