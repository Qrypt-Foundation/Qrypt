import { erc20Abi, isAddress, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { repayUsdc } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { RUNTIME_V3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { chain, client, eoaFees, nonceRace, walletFor } from "./_chain.js"
import { limited, reserveTopUp, SPONSOR_CAP_MESSAGE, SPONSOR_SHARE_MESSAGE, stationTerms, toppedUpRecently } from "./_limits.js"

/** Gas for the top-up itself, a plain transfer to an account with code. */
const TOP_UP_GAS = 60_000n

/** One top-up at a time per instance: they share the sponsor's nonce. Across instances, `send` retries a taken nonce. */
let queue: Promise<unknown> = Promise.resolve()
const serially = <T>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

type TopUp = { sent: true; hash: Hex; amount: bigint } | { sent: false; reason: string } | { limit: "sponsor-cap" | "sponsor-account-limit" }

async function send(key: Hex, to: Address, value: bigint): Promise<Hex> {
  const wallet = walletFor(key)
  for (let attempt = 0; ; attempt++) {
    const [fees, nonce] = await Promise.all([eoaFees(), client.getTransactionCount({ address: wallet.account.address, blockTag: "pending" })])
    try {
      return await wallet.sendTransaction({ to, value, gas: TOP_UP_GAS, nonce, ...fees })
    } catch (err) {
      if (attempt < 2 && nonceRace(err)) continue
      throw err
    }
  }
}

async function topUp(key: Hex, account: Address): Promise<TopUp> {
  const { topUpWei, belowWei } = stationTerms()
  const [code, eth, usdc] = await Promise.all([
    client.getCode({ address: account }),
    // Pending, so a top-up still in the pool already counts.
    client.getBalance({ address: account, blockTag: "pending" }),
    client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
  ])
  if ((code ?? "0x").toLowerCase() !== RUNTIME_V3.toLowerCase()) return { sent: false, reason: "not a Qrypt v3 account" }
  if (eth >= belowWei) return { sent: false, reason: "the account already holds enough test ETH for its gas" }
  if (usdc < repayUsdc(topUpWei, chain.usdcPerEth)) return { sent: false, reason: "the account holds too little test USDC to repay a top-up" }
  if (await toppedUpRecently(account)) return { sent: false, reason: "already topped up a moment ago" }
  // The sponsor's exposure is the top-up plus the most its own transfer can cost.
  const exposure = topUpWei + TOP_UP_GAS * (await eoaFees()).maxFeePerGas
  // Reserved before it goes out, like a co-signature, and released if the send fails so a retry is not blocked.
  const reserved = await reserveTopUp(account, exposure)
  if (!reserved.ok) return reserved.code === "station-recent" ? { sent: false, reason: "already topped up a moment ago" } : { limit: reserved.code }
  try {
    return { sent: true, hash: await send(key, account, topUpWei), amount: topUpWei }
  } catch (err) {
    await reserved.release().catch(() => undefined)
    throw err
  }
}

/**
 * The gas station, for when the public mempool refuses the sponsor's `pay` frame (decision 11 of the devnet-1 plan). Off
 * unless STATION_ENABLED is "1" or "true"; off, every request gets 503 `{ error, code: "station-off" }`.
 * POST { account } -> { account, sent: true, hash, amount } | { account, sent: false, reason }.
 * The sponsor sends a v3 account a fixed amount of test ETH (a plain EIP-1559 transfer) if the account holds less than
 * `belowWei` (pending balance) and at least the test USDC worth of the top-up at the fixed rate. The account then self-pays
 * with `buildV3({ payment: { kind: "station", ... } })`, whose first call repays the sponsor in USDC. At most one top-up per
 * account in any STATION_WINDOW_MS, so repeating the request is harmless; a send that fails is not counted. Top-ups count
 * against the sponsor's daily cap and the account's share; past them the answer is 503 `{ error, code: "sponsor-cap" }`
 * or 429 `{ error, code: "sponsor-account-limit" }`. The hash is returned before the transfer lands.
 */
export async function POST(request: Request): Promise<Response> {
  if (!stationTerms().enabled) return limited("The gas station is off.", "station-off", 503)
  const key = process.env.SPONSOR_KEY as Hex | undefined
  if (!key) return json({ error: "the gas station is not configured (SPONSOR_KEY)" }, 500)
  if (privateKeyToAccount(key).address.toLowerCase() !== chain.sponsor.toLowerCase()) return json({ error: "the sponsor key does not match the deployment" }, 500)
  let account: unknown
  try {
    account = ((await request.json()) as { account?: unknown }).account
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (typeof account !== "string" || !isAddress(account, { strict: false })) return json({ error: "account must be an address" }, 400)
  const lower = account.toLowerCase() as Address
  try {
    const result = await serially(() => topUp(key, lower))
    if ("limit" in result) {
      return result.limit === "sponsor-cap" ? limited(SPONSOR_CAP_MESSAGE, "sponsor-cap", 503) : limited(SPONSOR_SHARE_MESSAGE, "sponsor-account-limit", 429)
    }
    return result.sent
      ? json({ account: lower, sent: true, hash: result.hash, amount: result.amount.toString() })
      : json({ account: lower, sent: false, reason: result.reason })
  } catch (err) {
    return json({ error: `the top-up failed: ${(err as Error).message.split("\n")[0]}` }, 502)
  }
}
