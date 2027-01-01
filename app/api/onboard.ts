import { encodeFunctionData, isHex, parseAbi, size, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { PK_LEN } from "../../packages/lean/hegota/protocol.js"
import { CREATE2_DEPLOYER, deployCalldataV3, identityV3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { blockOf, broadcast, chain, chainFor, client, eoaPrice, hasCode, hasReceipt, NONCE_RACE_MS, nonceTaken, reason, refused, signNext, usdcOf, spendNonce, type Call, type Signed } from "./_chain.js"
import { bookGrants, bursting, BURST_MESSAGE, clientIp, knownFull, limited, moved, ONBOARD_LIMIT_MESSAGE, recentGrants, settleGrants, type Booking, type Grant } from "./_limits.js"
import { fromElsewhere } from "./_network.js"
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
/** No transaction goes out this close to the end of that: two tries without an answer take 16 s, and the store comes after. */
const SPARE_MS = 10_000
/** A grant that has not landed after this long may be sent again. */
const RESEND_MS = 2 * 60 * 1000
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

const gasFor = async (from: Address, call: Omit<Call, "gas">, floor: bigint): Promise<Call> => {
  const estimate = ((await client.estimateGas({ account: from, ...call }).catch(() => 0n)) * 3n) / 2n
  return { ...call, gas: estimate > floor ? estimate : floor }
}

/** What was asked for: `usdc` alone at sign-up, `account` alone before the first payment, or `both`. */
type Want = "usdc" | "account" | "both"
/** What `account` still lacks of it, or null. After the block `at` if given, and now otherwise. */
async function lacks(account: Address, want: Want, at?: bigint) {
  const [deployed, usdc] = await Promise.all([hasCode(account, at), usdcOf(account, at)])
  const need = { deploy: want !== "usdc" && !deployed, usdc: want !== "account" && usdc < REGRANT_BELOW }
  return need.deploy || need.usdc ? need : null
}

/** Grants this instance sent, so that asking again about them does not read the store. */
const granted = new Map<Address, Grant>()

/** The request's time is over: its grant is out and the network is slow, or its turn never came. */
class Late extends Error {
  constructor() {
    super("the network has not confirmed the new account yet, ask again in a moment")
  }
}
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

interface Job {
  account: Address
  pk: Hex
  ip: string
  want: Want
  /** When its request answers. A grant after that might be cut off with the function, counted and never sent. */
  until: number
  done: (sent: Sent) => void
  fail: (err: unknown) => void
}
/** Grants in one group. Each is one or two broadcasts, one after another, and a request has 45 seconds. */
const GROUP = 20
let waiting: Job[] = []

/**
 * Asks for a grant. Grants and gifts of test ETH share the EOA's nonce, so they take turns in this instance. Whoever's turn it
 * is takes everyone who waits along, since a group reads the chain and the store as often as one grant does.
 */
const grant = (key: Hex, account: Address, pk: Hex, ip: string, want: Want, until: number): Promise<Sent> =>
  new Promise((done, fail) => {
    const job = { account, pk, ip, want, until, done, fail }
    waiting.push(job)
    void serially("onboard", async () => {
      if (!waiting.includes(job)) return
      // A second request for one account keeps its own turn, and finds there what became of the first.
      const group = waiting.filter((j, i) => waiting.findIndex((k) => k.account === j.account) === i).slice(0, GROUP)
      waiting = waiting.filter((j) => !group.includes(j))
      await grantAll(key, group).catch((err) => group.forEach((j) => j.fail(err)))
    })
  })

interface Need {
  job: Job
  /** The grant before this one, which is over. */
  last?: Grant
  kind: Booking["kind"]
  /** What is still to send, and the hash of the last of it. */
  calls: Call[]
  hash: Hex
  /** The deployment, once it is out. */
  deploy: Hex | null
}

/** The transactions that bring `job`'s account what it lacks, or why it gets nothing now. */
async function look(from: Address, { account, pk, ip, want }: Job, stored: () => ReturnType<typeof recentGrants>): Promise<Omit<Need, "job"> | Sent> {
  let need = await lacks(account, want)
  /**
   * Whether `g` is still on its way. One that landed is no reason for another, so what the account lacks is read again at a
   * block that has it. A node that is behind cannot tell, where its latest state would show an account without the grant.
   */
  const onItsWay = async (g?: Grant) => {
    if (!g || Date.now() - g.at >= RESEND_MS) return false
    const at = await blockOf(g.hash)
    if (at === null) return true
    const { number: tip } = await client.getBlock()
    const after = await lacks(account, want, tip > at ? tip : at).catch(() => undefined)
    if (after === undefined) return true
    need = after
    return false
  }
  if (!need) return "ready"
  let last = granted.get(account)
  if (await onItsWay(last)) return "pending"
  if (!need) return "ready"
  if (knownFull(ip, need.usdc ? "ips" : "deploys")) return "limit"
  if (!last && Date.now() < paused.until) return "paused"
  if (!last) {
    last = (await stored())[account.toLowerCase()]
    if (await onItsWay(last)) return "pending"
    if (!need) return "ready"
  }
  const mint = { to: chain.usdc, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, STARTER_USDC] }) }
  const calls = await Promise.all([
    ...(need.deploy ? [gasFor(from, { to: CREATE2_DEPLOYER, data: deployCalldataV3(pk) }, DEPLOY_GAS_FLOOR)] : []),
    ...(need.usdc ? [gasFor(from, mint, MINT_GAS_FLOOR)] : []),
  ])
  return { last, kind: need.usdc ? "ips" : "deploys", calls, hash: "0x", deploy: null }
}

/**
 * Broadcasts `t`. Without an answer the very same bytes go out once more, which can only land once. An error that is
 * `refused` means it is not out. After any other it may be.
 */
async function send(t: Signed): Promise<void> {
  try {
    return await broadcast(t.raw)
  } catch (lost) {
    if (refused(lost)) throw lost
    // By now it may have landed, and then the node calls its nonce too low.
    await broadcast(t.raw).catch(async (err) => {
      if (!refused(err) || !(await hasReceipt(t.hash).catch(() => false))) throw lost
    })
  }
}

/** Signs all that `todo` still needs as the EOA's next transactions. */
async function signAll(key: Hex, todo: Need[], state: Awaited<ReturnType<typeof chainFor>>): Promise<Signed[]> {
  const signed = await signNext(key, todo.flatMap((n) => n.calls), state)
  let end = 0
  for (const n of todo) n.hash = signed[(end += n.calls.length) - 1].hash
  return signed
}

/**
 * Sends the grants of `todo` in order, and answers each request whose grant is out or may be. Returns the ones that did not
 * go out, and why. `signed` holds their transactions, or nothing if they must be signed again.
 *
 * A transaction goes out only once the node took the one before it. So one that fails leaves no gap in the nonces, and the
 * rest are signed again without it.
 */
async function sendAll(key: Hex, todo: Need[], signed: Signed[]): Promise<Map<Need, unknown>> {
  const dropped = new Map<Need, unknown>()
  let failed = 0
  /** When the first of `todo` got its turn at the nonce. */
  let since = Date.now()
  try {
    while (todo.length) {
      if (Date.now() > todo[0].job.until - SPARE_MS) {
        const [need] = todo
        // An account that is out already stays counted, under that transaction. Asked again, it gets its test USDC.
        if (need.deploy) need.hash = need.deploy
        dropped.set(need, new Late())
        todo = todo.slice(1)
        since = Date.now()
        signed = []
        continue
      }
      if (!signed.length) {
        signed = await signAll(key, todo, await chainFor(privateKeyToAccount(key).address))
        // Reading the chain can take seconds, so the time is checked again.
        continue
      }
      const [need] = todo
      const [t] = signed
      try {
        await send(t)
      } catch (err) {
        signed = []
        if (nonceTaken(err) && Date.now() - since < NONCE_RACE_MS) {
          spendNonce(key, t.nonce)
          continue
        }
        if (nonceTaken(err)) throw err
        todo = todo.slice(1)
        since = Date.now()
        if (refused(err)) dropped.set(need, err)
        else need.job.fail(err)
        // One account's trouble is its own. Two in a row are the node's or the EOA's.
        if (++failed > 1 || !todo.length) throw err
        console.error(`A grant failed, and the others go on: ${reason(err)}`)
        continue
      }
      spendNonce(key, t.nonce)
      since = Date.now()
      signed = signed.slice(1)
      if (need.calls[0].to === CREATE2_DEPLOYER) need.deploy = t.hash
      need.calls = need.calls.slice(1)
      if (need.calls.length) continue
      need.job.done({ deploy: need.deploy })
      todo = todo.slice(1)
      failed = 0
      paused.ms = 0
    }
  } catch (err) {
    if (refused(err)) {
      console.error(`Onboarding is paused, the node refused a grant: ${reason(err)}`)
      pause()
    }
    for (const need of todo) dropped.set(need, err)
  }
  return dropped
}

/**
 * Grants what each account of the group still needs, unless a grant is on its way. All are counted before the first goes out,
 * and one the node refuses is taken off again. An account's two transactions go out together and usually share a block; the
 * mint is harmless if the deploy loses a race (open test token).
 */
async function grantAll(key: Hex, group: Job[]): Promise<void> {
  const from = privateKeyToAccount(key).address
  let reading: ReturnType<typeof recentGrants> | undefined
  const stored = () => (reading ??= counted(recentGrants()))
  const looked = await Promise.all(
    group.map(async (job) => {
      try {
        if (Date.now() > job.until - SPARE_MS) throw new Late()
        const need = await look(from, job, stored)
        if (typeof need === "object" && "calls" in need) return { job, ...need }
        job.done(need)
      } catch (err) {
        job.fail(err)
      }
    }),
  )
  const needs = looked.filter((n) => n !== undefined)
  if (!needs.length) return

  const [state, held] = await Promise.all([chainFor(from), client.getBalance({ address: from })])
  let left = held
  const todo: Need[] = []
  for (const need of needs) {
    const cost = need.calls.reduce((sum, c) => sum + c.gas, 0n) * eoaPrice(state.baseFee)
    if (cost > left) {
      need.job.done("paused")
      continue
    }
    left -= cost
    todo.push(need)
  }
  if (todo.length < needs.length) {
    console.error(`Onboarding is paused: ${from} is out of test ETH`)
    pause()
  }
  if (!todo.length) return

  const signed = await signAll(key, todo, state)
  const asked = todo.map((need) => ({ need, ip: need.job.ip, account: need.job.account, hash: need.hash, replaces: need.last?.hash, kind: need.kind }))
  const answers = await counted(bookGrants(asked))
  const booked = asked.filter(({ need }, i) => {
    const answer = answers[i]
    if (answer !== "booked") need.job.done(answer)
    return answer === "booked"
  })
  if (granted.size > 1_000) granted.clear()
  for (const { account, hash } of booked) granted.set(account, { at: Date.now(), hash })

  const dropped = await sendAll(key, booked.map((b) => b.need), booked.length === asked.length ? signed : [])
  const wrong = booked
    .filter((b) => dropped.has(b.need) || b.need.hash !== b.hash)
    .map((b) => ({ ...b, sent: dropped.has(b.need) && b.need.hash !== b.need.deploy ? undefined : b.need.hash }))
  for (const { account, sent } of wrong) {
    if (sent) granted.set(account, { at: Date.now(), hash: sent })
    else granted.delete(account)
  }
  if (wrong.length) {
    await settleGrants(wrong).catch((err) => console.error(`Grants that did not go out stay counted, the store does not answer: ${reason(err)}`))
  }
  for (const [{ job }, err] of dropped) {
    if (refused(err)) job.done("paused")
    else job.fail(err)
  }
}

/** Waits until the account lacks nothing it was asked for. `hash` is the deployment's, if this request sent one. */
async function landed(account: Address, want: Want, hash: Hex | null, until: number): Promise<void> {
  for (;;) {
    if (!(await lacks(account, want))) return
    if (hash && !(await hasCode(account))) {
      const receipt = await client.request({ method: "eth_getTransactionReceipt", params: [hash] })
      if (receipt?.status === "0x0" && !(await hasCode(account))) throw Error(`account deployment reverted (${hash})`)
    }
    if (Date.now() > until) throw new Late()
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
 * request waits 45 seconds at most, then answers 502. A grant that is out by then still lands, and any other is not counted.
 * Requests that wait together are granted as one group, for two store reads and one write, and without the store none goes
 * out (503). A network (IP address) may take ONBOARD_IP_LIMIT (default 5) grants a UTC day, to new accounts or old; the next one gets 429
 * `{ error, code: "onboard-limit" }`. When the key is out of test ETH or the node refuses, new grants pause and callers get 503
 * `{ error, code: "onboard-paused" }`, which the wallet does not repeat on its own.
 */
export async function POST(request: Request): Promise<Response> {
  const until = Date.now() + WAIT_MS
  if (fromElsewhere(request)) return moved()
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
  let want: Want
  try {
    const body = (await request.json()) as { pk?: unknown; deploy?: unknown } | null
    pk = body?.pk
    want = body?.deploy === false ? "usdc" : body?.deploy === true ? "account" : "both"
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  // Devnet-0's keys had 36 bytes, so this is a page or an extension from before the move.
  if (isHex(pk) && size(pk) === 36) return moved()
  if (!isHex(pk) || size(pk) !== PK_LEN) return json({ error: `pk must be ${PK_LEN} bytes of hex` }, 400)

  const { address: account } = identityV3(pk)
  try {
    if (!(await lacks(account, want))) return json({ account, created: false })
    // The wait for the chain is outside the queue.
    const sent = await grant(key, account, pk, clientIp(request), want, until)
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
