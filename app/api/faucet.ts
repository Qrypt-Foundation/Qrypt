import { isAddress, isHex, size, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { identityV3, RUNTIME_V3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { PK_LEN } from "../../packages/lean/hegota/protocol.js"
import { json } from "./_account-auth.js"
import { broadcast, chain, client, nonceTaken, reason, refused, signNext, spendNonce } from "./_chain.js"
import { bookDrip, bursting, BURST_MESSAGE, clientIp, DRIP_LIMITS, dropDrip, limited, moved } from "./_limits.js"
import { fromElsewhere } from "./_network.js"
import { TOP_UP_GAS } from "./_sponsor.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 30 }

/** 0.01 test ETH: over 300 network fees. An account that holds as much needs none. */
export const DRIP_WEI = 10n ** 16n
/** Past this a request sends nothing any more, since its last try has to end before `maxDuration`. */
const SEND_MS = 20_000
/** What the onboarding wallet always keeps, so that test ETH for some never costs others their new wallet. */
const RESERVE_WEI = 3n * 10n ** 17n

/**
 * POST { account, pk? } -> { sent, wei }: 0.01 test ETH for a Qrypt account, from the onboarding key.
 *
 * The network's own faucet refuses every address that has code ("address is a contract"), and a Qrypt account has code from
 * its first minute, so it can never be used from the wallet. Only an account v3 gets any, or its address before the first payment, which `pk`, its first key, proves. It gets some once a day, five a day for
 * one network address and thirty in all. Sending ETH to an address harms nobody, so no signature is asked for.
 */
export async function POST(request: Request): Promise<Response> {
  const until = Date.now() + SEND_MS
  if (fromElsewhere(request)) return moved()
  const key = process.env.ONBOARD_KEY as Hex | undefined
  if (!key || privateKeyToAccount(key).address.toLowerCase() !== chain.onboard.toLowerCase()) {
    console.error("ONBOARD_KEY is not set, or is not the deployment's")
    return json({ error: "test ETH is not configured" }, 500)
  }
  if (bursting(request)) return json({ error: BURST_MESSAGE }, 429)
  let to: unknown
  let pk: unknown
  try {
    const body = (await request.json()) as { account?: unknown; pk?: unknown } | null
    to = body?.account
    pk = body?.pk
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (typeof to !== "string" || !isAddress(to, { strict: false })) return json({ error: "account must be an address" }, 400)
  const account = to.toLowerCase() as Address
  try {
    const [code, held, reserve] = await Promise.all([client.getCode({ address: account }), client.getBalance({ address: account }), client.getBalance({ address: chain.onboard })])
    const own = (code ?? "0x") === "0x" ? isHex(pk) && size(pk) === PK_LEN && identityV3(pk).address === account : code?.toLowerCase() === RUNTIME_V3.toLowerCase()
    if (!own) return json({ error: "only a Qrypt account on this network can ask for test ETH" }, 400)
    if (held >= DRIP_WEI) return limited("This account already has test ETH.", "faucet-limit", 429)
    if (reserve < RESERVE_WEI + DRIP_WEI) return limited(DRIP_LIMITS.day, "faucet-limit", 503)
    return await serially("onboard", () => send(key, account, clientIp(request), until))
  } catch (err) {
    console.error(`Test ETH failed: ${reason(err)}`)
    return json({ error: "test ETH could not be sent, try again in a moment" }, 502)
  }
}

async function send(key: Hex, account: Address, ip: string, until: number): Promise<Response> {
  if (Date.now() > until) throw Error("its turn came too late")
  const booked = await bookDrip(ip, account)
  if ("limit" in booked) return limited(DRIP_LIMITS[booked.limit], "faucet-limit", 429)
  for (;;) {
    const [t] = await signNext(key, [{ to: account, value: DRIP_WEI, gas: TOP_UP_GAS }])
    try {
      await broadcast(t.raw)
      spendNonce(key, t.nonce)
      return json({ sent: t.hash, wei: DRIP_WEI.toString() })
    } catch (err) {
      if (nonceTaken(err) && Date.now() < until) {
        spendNonce(key, t.nonce)
        continue
      }
      // Without an answer it may still arrive, so it stays counted.
      if (refused(err)) await dropDrip(ip, account, booked.day)
      throw err
    }
  }
}
