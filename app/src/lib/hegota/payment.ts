// Which form of sponsorship a send uses (devnet-1 plan, decision 11). Pure, so Node tests run it as is.

export type Sponsorship = "sponsor" | "station"

/**
 * What `GET /api/sponsor` answers: the most the sponsor co-signs per transaction, and the gas station, which serves only
 * when `enabled`. `mode` lets the service send every wallet to the station at once.
 */
export type SponsorTerms = {
  mode?: Sponsorship
  maxFeeWei?: bigint
  station: { enabled: boolean; topUpWei: bigint; belowWei: bigint }
}

/** The gas station's defaults in app/api/_limits.ts, for when the terms cannot be read: off. */
export const DEFAULT_STATION = { enabled: false, topUpWei: 10n ** 15n, belowWei: 2n * 10n ** 14n }

export function parseTerms(body: unknown): SponsorTerms {
  const b = (body ?? {}) as {
    mode?: unknown
    maxFeeWei?: unknown
    station?: { enabled?: unknown; topUpWei?: unknown; belowWei?: unknown }
  }
  const wei = (v: unknown, fallback: bigint) =>
    typeof v === "string" && /^\d{1,30}$/.test(v) ? BigInt(v) : fallback
  const maxFeeWei = wei(b.maxFeeWei, -1n)
  return {
    mode: b.mode === "station" || b.mode === "sponsor" ? b.mode : undefined,
    ...(maxFeeWei >= 0n && { maxFeeWei }),
    station: {
      enabled: b.station?.enabled === true,
      topUpWei: wei(b.station?.topUpWei, DEFAULT_STATION.topUpWei),
      belowWei: wei(b.station?.belowWei, DEFAULT_STATION.belowWei),
    },
  }
}

/** How long a refused sponsor frame keeps this device on the gas station before it tries the sponsor again. */
export const STATION_STICKY_MS = 60 * 60 * 1000

/**
 * The sponsor's `pay` frame unless something says the public mempool will not take it: a build or device flag
 * (`forced`, for tests), or, while the service runs its gas station, its terms or a refusal this device saw within the
 * last hour.
 */
export function chooseSponsorship(o: {
  forced?: boolean
  terms?: SponsorTerms
  refusedAt?: number | null
  now: number
}): Sponsorship {
  if (o.forced) return "station"
  if (!o.terms?.station.enabled) return "sponsor"
  if (o.terms.mode === "station") return "station"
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
