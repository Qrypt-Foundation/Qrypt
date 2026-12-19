// Which form of sponsorship a send uses (devnet-1 plan, decision 11). Pure, so Node tests run it as is.

export type Sponsorship = "sponsor" | "station"

/** What `GET /api/sponsor` answers. `mode` lets the service send every wallet to the gas station at once. */
export type SponsorTerms = {
  mode?: Sponsorship
  station: { topUpWei: bigint; belowWei: bigint }
}

/** The gas station's defaults in app/api/_limits.ts, for when the terms cannot be read. */
export const DEFAULT_STATION = { topUpWei: 10n ** 15n, belowWei: 2n * 10n ** 14n }

export function parseTerms(body: unknown): SponsorTerms {
  const b = (body ?? {}) as { mode?: unknown; station?: { topUpWei?: unknown; belowWei?: unknown } }
  const wei = (v: unknown, fallback: bigint) =>
    typeof v === "string" && /^\d{1,30}$/.test(v) ? BigInt(v) : fallback
  return {
    mode: b.mode === "station" || b.mode === "sponsor" ? b.mode : undefined,
    station: {
      topUpWei: wei(b.station?.topUpWei, DEFAULT_STATION.topUpWei),
      belowWei: wei(b.station?.belowWei, DEFAULT_STATION.belowWei),
    },
  }
}

/** How long a refused sponsor frame keeps this device on the gas station before it tries the sponsor again. */
export const STATION_STICKY_MS = 60 * 60 * 1000

/**
 * The sponsor's `pay` frame unless something says the public mempool will not take it: a build or device flag
 * (`forced`), the service's terms, or a refusal this device saw within the last hour.
 */
export function chooseSponsorship(o: {
  forced?: boolean
  terms?: SponsorTerms
  refusedAt?: number | null
  now: number
}): Sponsorship {
  if (o.forced || o.terms?.mode === "station") return "station"
  if (o.refusedAt != null && o.now - o.refusedAt < STATION_STICKY_MS) return "station"
  return "sponsor"
}

/**
 * True when the RPC refused a sponsored transaction for its shape rather than for its nonce or price, which is how a
 * mempool that admits no `pay` frame answers. Only then does the wallet retry through the gas station.
 */
export const refusesSponsorFrame = (reason: string) =>
  !/nonce|already known|underpriced|replacement/i.test(reason)

/** ETH a top-up adds to an account holding `funds`: the station only sends to accounts below `belowWei`. */
export const topUpFor = (funds: bigint, station: SponsorTerms["station"]) =>
  funds < station.belowWei ? station.topUpWei : 0n
