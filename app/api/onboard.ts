import { encodeFunctionData, isHex, parseAbi, size, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { PK_LEN } from "../../packages/lean/hegota/protocol.js"
import { CREATE2_DEPLOYER, deployCalldataV3, identityV3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { broadcast, chain, client, eoaPrice, hasCode, hasReceipt, nonceTaken, reason, refused, signNext, usdcOf, spendNonce, type Call } from "./_chain.js"
import { bookGrant, bursting, BURST_MESSAGE, clientIp, dropGrant, grantOf, knownFull, limited, MOVED_MESSAGE, ONBOARD_LIMIT_MESSAGE, type Grant } from "./_limits.js"
import { serially } from "./_store.js"

export const config = { maxDuration: 60 }

const STARTER_USDC = 100_000_000n
/** Below this an account may not cover one network fee, so it gets the starter grant again. 1 test USDC is several fees. */
const REGRANT_BELOW = 1_000_000n
/** A v3 deploy uses 945,710 on devnet-1, most of it state gas: code deposit and two fresh slots. */
const DEPLOY_GAS_FLOOR = 1_200_000n
const MINT_GAS_FLOOR = 300_000n
/** How long a request waits for the chain, well inside `maxDuration`. */
const WAIT_MS = 45_000
/** A grant that has not landed after this long may be sent again. */
const RESEND_MS = 2 * 60 * 1000
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

const gasFor = async (from: Address, call: Omit<Call, "gas">, floor: bigint): Promise<Call> => {
  const estimate = ((await client.estimateGas({ account: from, ...call }).catch(() => 0n)) * 3n) / 2n
  return { ...call, gas: estimate > floor ? estimate : floor }
}

/** What was asked for: `usdc` alone at sign-up, `account` alone before the first payment, or `both`. */
type Want = "usdc" | "account" | "both"
/** What `account` still lacks of it, or null. */
async function lacks(account: Address, want: Want) {
  const [deployed, usdc] = await Promise.all([hasCode(account), usdcOf(account)])
  const need = { deploy: want !== "usdc" && !deployed, usdc: want !== "account" && usdc < REGRANT_BELOW }
  return need.deploy || need.usdc ? need : null
}

/** Grants this instance sent, so that asking again about them does not read the store. */
const granted = new Map<Address, Grant>()

/** The store did not answer, and nothing goes out uncounted. */
class Paused extends Error {}
const counted = <T>(job: Promise<T>): Promise<T> =>
  job.catch((err) => {
    console.error(`Onboarding is paused, the store that counts it does not answer: ${reason(err)}`)
    throw new Paused("new wallets are paused, because the service that counts them does not answer. Try again later")
  })

/**
 * Nothing goes out for a while after the node refused a grant, since each try costs two store writes and the month has 2,000:
 * a minute at first, then twice as long each time, up to half an hour. A grant that goes out ends it.
 */
const paused = { until: 0, ms: 0 }
function pause() {
  paused.ms = Math.min(Math.max(60_000, 2 * paused.ms), 30 * 60_000)
  paused.until = Date.now() + paused.ms
}
/** Forgets the pause, as a new instance would. For tests. */
export const resume = () => void Object.assign(paused, { until: 0, ms: 0 })
const PAUSED_MESSAGE = "New wallets are paused for the moment. Try again later."

type Sent = { deploy: Hex | null } | "ready" | "pending" | "limit" | "paused"

/**
 * Sends what `account` still needs, the deployment and the starter mint or the mint alone, unless a grant is on its way. It
 * is counted before it goes out and taken off again if the node refuses it. Both transactions go out together and usually
 * share a block; the mint is harmless if the deploy loses a race (open test token).
 */
async function grant(key: Hex, account: Address, pk: Hex, ip: string, want: Want): Promise<Sent> {
  const need = await lacks(account, want)
  if (!need) return "ready"
  const kind = need.usdc ? "ips" : "deploys"
  let last = granted.get(account)
  const onItsWay = async (g?: Grant) => !!g && Date.now() - g.at < RESEND_MS && !(await hasReceipt(g.hash))
  if (await onItsWay(last)) return "pending"
  if (knownFull(ip, kind)) return "limit"
  if (!last && Date.now() < paused.until) return "paused"
  if (!last) {
    last = await counted(grantOf(account))
    if (await onItsWay(last)) return "pending"
  }

  const from = privateKeyToAccount(key).address
  const mint = { to: chain.usdc, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, STARTER_USDC] }) }
  const calls = await Promise.all([
    ...(need.deploy ? [gasFor(from, { to: CREATE2_DEPLOYER, data: deployCalldataV3(pk) }, DEPLOY_GAS_FLOOR)] : []),
    ...(need.usdc ? [gasFor(from, mint, MINT_GAS_FLOOR)] : []),
  ])
  const [block, held] = await Promise.all([client.getBlock(), client.getBalance({ address: from })])
  if (held < calls.reduce((sum, c) => sum + c.gas, 0n) * eoaPrice(block.baseFeePerGas ?? 0n)) {
    console.error(`Onboarding is paused: ${from} is out of test ETH`)
    pause()
    return "paused"
  }
  for (let attempt = 0; ; attempt++) {
    const signed = await signNext(key, calls)
    const { hash } = signed[signed.length - 1]
    const booked = await counted(bookGrant(ip, account, hash, last?.hash, kind))
    if (booked !== "booked") return booked
    if (granted.size > 1_000) granted.clear()
    granted.set(account, { at: Date.now(), hash })
    try {
      for (const t of signed) {
        await broadcast(t.raw)
        spendNonce(key, t.nonce)
      }
      paused.ms = 0
      return { deploy: need.deploy ? signed[0].hash : null }
    } catch (err) {
      if (refused(err)) {
        granted.delete(account)
        await counted(dropGrant(ip, account, hash, kind))
      }
      if (attempt >= 2 || !nonceTaken(err)) {
        if (!refused(err)) throw err
        console.error(`Onboarding is paused, the node refused a grant: ${reason(err)}`)
        pause()
        return "paused"
      }
      spendNonce(key, signed[0].nonce)
    }
  }
}

/** The grant is out and the network is slow. */
class Late extends Error {}
/** Waits until the account lacks nothing it was asked for. `hash` is the deployment's, if this request sent one. */
async function landed(account: Address, want: Want, hash: Hex | null, until: number): Promise<void> {
  for (;;) {
    if (!(await lacks(account, want))) return
    if (hash && !(await hasCode(account))) {
      const receipt = await client.request({ method: "eth_getTransactionReceipt", params: [hash] })
      if (receipt?.status === "0x0" && !(await hasCode(account))) throw Error(`account deployment reverted (${hash})`)
    }
    if (Date.now() > until) throw new Late("the network has not confirmed the new account yet, ask again in a moment")
    await new Promise((r) => setTimeout(r, 2_000))
  }
}

/**
 * POST { pk: 0x<40-byte leanSPHINCS public key>, deploy?: boolean } -> { account, created }.
 *
 * A new wallet asks with `deploy: false` and gets test USDC at an address that has no code yet. The network's public faucet
 * refuses addresses with code, so until its first payment the user can fund the account there. Right before that payment the
 * wallet asks with `deploy: true` and the account is deployed, whatever it holds. Without the field it does both.
 *
 * The v3 account's address is fixed by its first key (CREATE2 through the Arachnid deployer, `identityV3`), so the wallet
 * already knows it. This deploys it with a plain EIP-1559 transaction (the devnet-1 public mempool admits no deploy frame)
 * and mints it 100 test USDC, from a devnet-only operator key (ONBOARD_KEY). No ETH is given on purpose: the sponsor covers
 * the network fee and is repaid in USDC. An account that exists with under 1 test USDC (a restore after a sweep) gets the
 * grant again.
 *
 * Idempotent: a ready account returns `created: false`, and asking again while a grant is on its way waits for that one. A
 * request waits 45 seconds at most, then answers 502, and the grant still lands. Each grant is two store reads and one write,
 * and without the store none goes out (503). A network (IP address) may take
 * ONBOARD_IP_LIMIT (default 5) grants a UTC day, to new accounts or old; the next one gets 429
 * `{ error, code: "onboard-limit" }`. When the key is out of test ETH or the node refuses, new grants pause and callers get 503
 * `{ error, code: "onboard-paused" }`, which the wallet does not repeat on its own.
 */
export async function POST(request: Request): Promise<Response> {
  const until = Date.now() + WAIT_MS
  const key = process.env.ONBOARD_KEY as Hex | undefined
  if (!key) {
    console.error("ONBOARD_KEY is not set")
    return json({ error: "onboarding is not configured" }, 500)
  }
  if (privateKeyToAccount(key).address.toLowerCase() !== chain.onboard.toLowerCase()) {
    return json({ error: "the onboarding key does not match the deployment" }, 500)
  }
  if (bursting(request)) return json({ error: BURST_MESSAGE }, 429)
  let pk: unknown
  let want: Want = "both"
  try {
    const body = (await request.json()) as { pk?: unknown; deploy?: unknown } | null
    pk = body?.pk
    want = body?.deploy === false ? "usdc" : body?.deploy === true ? "account" : "both"
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  // Devnet-0's keys had 36 bytes, so this is a page or an extension from before the move.
  if (isHex(pk) && size(pk) === 36) return limited(MOVED_MESSAGE, "network-moved", 400)
  if (!isHex(pk) || size(pk) !== PK_LEN) return json({ error: `pk must be ${PK_LEN} bytes of hex` }, 400)

  const { address: account } = identityV3(pk)
  try {
    if (!(await lacks(account, want))) return json({ account, created: false })
    // One at a time per instance, since they share the EOA's nonce. The wait for the chain is outside the queue.
    const sent = await serially("onboard", () => grant(key, account, pk, clientIp(request), want))
    if (sent === "limit") return limited(ONBOARD_LIMIT_MESSAGE, "onboard-limit", 429)
    if (sent === "paused") return limited(PAUSED_MESSAGE, "onboard-paused", 503)
    if (sent !== "ready") await landed(account, want, typeof sent === "object" ? sent.deploy : null, until)
    return json({ account, created: typeof sent === "object" && sent.deploy !== null })
  } catch (err) {
    if (err instanceof Paused) return json({ error: err.message }, 503)
    if (err instanceof Late) return json({ error: err.message }, 502)
    console.error(`Onboarding failed: ${reason(err)}`)
    return json({ error: "account creation failed, try again in a moment" }, 502)
  }
}
