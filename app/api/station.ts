import { createWalletClient, defineChain, erc20Abi, http, isAddress, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { repayUsdc } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { RUNTIME_V3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { chain, client } from "./_chain.js"
import { limited, recordTopUp, SPONSOR_CAP_MESSAGE, sponsorHasRoom, stationTerms, toppedUpRecently } from "./_limits.js"

/** The tip for the sponsor's own top-up transactions. The devnet's base fee is a few wei, so this is nearly all of the price. */
const TIP_WEI = 50_000_000n
const devnet = defineChain({
  id: Number(chain.chainId),
  name: "Hegotá",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [chain.rpc] } },
})

/** One top-up at a time per instance: they share the sponsor's nonce, and the window check must see the last one. */
let queue: Promise<unknown> = Promise.resolve()
const serially = <T>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

type TopUp = { sent: true; hash: Hex; amount: bigint } | { sent: false; reason: string } | { capped: true }

async function topUp(key: Hex, account: Address): Promise<TopUp> {
  const { topUpWei, belowWei } = stationTerms()
  const [code, eth, usdc] = await Promise.all([
    client.getCode({ address: account }),
    client.getBalance({ address: account }),
    client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
  ])
  if ((code ?? "0x").toLowerCase() !== RUNTIME_V3.toLowerCase()) return { sent: false, reason: "not a Qrypt v3 account" }
  if (eth >= belowWei) return { sent: false, reason: "the account already holds enough test ETH for its gas" }
  if (usdc < repayUsdc(topUpWei, chain.usdcPerEth)) return { sent: false, reason: "the account holds too little test USDC to repay a top-up" }
  if (await toppedUpRecently(account)) return { sent: false, reason: "already topped up a moment ago" }
  if (!(await sponsorHasRoom(`station.${account}`, topUpWei))) return { capped: true }
  // Counted before it goes out, like a co-signature: a top-up the cap cannot see would be unbounded spend.
  await recordTopUp(account, topUpWei)
  const wallet = createWalletClient({ account: privateKeyToAccount(key), chain: devnet, transport: http(chain.rpc) })
  const block = await client.getBlock()
  const hash = await wallet.sendTransaction({
    to: account,
    value: topUpWei,
    gas: 60_000n,
    maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + TIP_WEI,
    maxPriorityFeePerGas: TIP_WEI,
    type: "eip1559",
  })
  return { sent: true, hash, amount: topUpWei }
}

/**
 * The gas station, for when the public mempool refuses the sponsor's `pay` frame (decision 11 of the devnet-1 plan).
 * POST { account } -> { account, sent: true, hash, amount } | { account, sent: false, reason }.
 * The sponsor sends a v3 account a fixed amount of test ETH (a plain EIP-1559 transfer) if the account holds less than
 * `belowWei` and at least the test USDC worth of the top-up at the fixed rate. The account then self-pays with
 * `buildV3({ payment: { kind: "station", ... } })`, whose first call repays the sponsor in USDC. At most one top-up per
 * account per STATION_WINDOW_MS, so repeating the request is harmless. Top-ups count against the sponsor's daily cap;
 * past it the answer is 503 `{ error, code: "sponsor-cap" }`. The hash is returned before the transfer lands.
 */
export async function POST(request: Request): Promise<Response> {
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
    if ("capped" in result) return limited(SPONSOR_CAP_MESSAGE, "sponsor-cap", 503)
    return result.sent
      ? json({ account: lower, sent: true, hash: result.hash, amount: result.amount.toString() })
      : json({ account: lower, sent: false, reason: result.reason })
  } catch (err) {
    return json({ error: `the top-up failed: ${(err as Error).message.split("\n")[0]}` }, 502)
  }
}
