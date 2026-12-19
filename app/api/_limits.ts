import { createHash } from "node:crypto"
import { del, list, put } from "@vercel/blob"
import { json } from "./_account-auth.js"

/**
 * Abuse limits for the test-asset services, kept as small marker files in Vercel Blob (the same store as recovery and push).
 * One marker per event, named by what it counts, so recording is idempotent (the same event writes the same path) and counting
 * is a listing. Without BLOB_READ_WRITE_TOKEN (local runs) the markers live in this process's memory instead.
 *
 *   <prefix>/onboard/<utc day>/<sha-256 of the client IP>/<account>        one new wallet from one network
 *   <prefix>/sponsor/<utc day>/<max fee in wei>-<sponsor digest>            one co-signed transaction and the most it can cost
 *   <prefix>/sponsor/<utc day>/<top-up in wei>-station.<account>.<window>  one gas-station top-up (same cap)
 *
 * Counting then writing is not atomic, so a burst of parallel requests can overshoot a limit by a few; that is fine here.
 * Old days are never read again and are tiny; delete `<prefix>/*` whenever.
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

const today = () => new Date().toISOString().slice(0, 10)

/** A refusal the UI shows as is: `error` is the sentence for the user and `code` says which limit it was. */
export type LimitCode = "onboard-limit" | "sponsor-cap"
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
/**
 * The most gas the sponsor commits to per UTC day, as the sum of the maximum fees of the transactions it co-signs (an upper
 * bound: transactions pay less). A first spend that deploys the account has a maximum fee near 0.00003 ETH and a plain
 * payment somewhat less, so 0.05 ETH is over a thousand spends a day. `SPONSOR_DAILY_CAP_WEI` overrides it.
 */
export const sponsorCapWei = () => BigInt(process.env.SPONSOR_DAILY_CAP_WEI ?? 5n * 10n ** 16n)

const sponsorFolder = () => `${prefix()}/sponsor/${today()}/`

async function sponsoredToday(): Promise<{ digest: string; maxFee: bigint }[]> {
  return (await paths(sponsorFolder())).map((p) => {
    const [maxFee, digest] = p.slice(sponsorFolder().length).split("-")
    return { digest, maxFee: BigInt(maxFee) }
  })
}

/** The total maximum fee of what the sponsor has co-signed today. */
export async function sponsorSpentToday(): Promise<bigint> {
  return (await sponsoredToday()).reduce((sum, s) => sum + s.maxFee, 0n)
}

/** True if co-signing a transaction with this maximum fee keeps today's total within the cap. Asking again about one already counted is fine. */
export async function sponsorHasRoom(digest: string, maxFee: bigint): Promise<boolean> {
  const spent = await sponsoredToday()
  if (spent.some((s) => s.digest === digest)) return true
  return spent.reduce((sum, s) => sum + s.maxFee, 0n) + maxFee <= sponsorCapWei()
}

export async function recordSponsored(digest: string, maxFee: bigint): Promise<void> {
  await mark(`${sponsorFolder()}${maxFee}-${digest}`)
}

// ---- Gas station: test ETH top-ups, counted against the sponsor's daily cap ------------------------------------------------

/**
 * When the sponsor's `pay` frame is not admitted, an account pays its own gas in test ETH that the sponsor gave it and
 * repays the sponsor in test USDC. /api/station sends `topUpWei` to a v3 account holding less than `belowWei` and at
 * least the USDC worth of the top-up. `STATION_TOPUP_WEI` and `STATION_BELOW_WEI` override them.
 */
export const stationTerms = () => ({
  topUpWei: BigInt(process.env.STATION_TOPUP_WEI ?? 10n ** 15n),
  belowWei: BigInt(process.env.STATION_BELOW_WEI ?? 2n * 10n ** 14n),
})
/** One top-up per account per window, so a retried or doubled request sends nothing new. */
export const STATION_WINDOW_MS = 10 * 60 * 1000

const stationKey = (account: string, now = Date.now()) => `station.${account.toLowerCase()}.${Math.floor(now / STATION_WINDOW_MS)}`

/** True if `account` was already topped up in the current window. */
export async function toppedUpRecently(account: string): Promise<boolean> {
  return (await sponsoredToday()).some((s) => s.digest === stationKey(account))
}

export async function recordTopUp(account: string, amount: bigint): Promise<void> {
  await recordSponsored(stationKey(account), amount)
}
