import "../../packages/protocol/src/deployment.js" // Refuses to load on another network's deployment.
import { decodeHegota } from "../../packages/protocol/src/hegota.js"
import { network } from "../../packages/protocol/src/networks.js"
import { fromElsewhere, MOVED_MESSAGE } from "./_network.js"

/**
 * The browser's only way to the active Hegotá network's RPC (the public endpoint sends no CORS headers). One fixed upstream, no
 * forwarded headers, no signing keys and no general-purpose RPC: a method allowlist with every parameter checked, and
 * `eth_sendRawTransaction` only for a well-formed type-6 frame transaction on this chain.
 */
const endpoint = process.env.QPAY_NODE_RPC ?? network.rpc

export const config = { maxDuration: 30 }

/** A frame transaction with two leanSPHINCS proofs (rotation) is about 11.4 kB and a swap adds calldata. */
export const MAX_TX_BYTES = 32 * 1024
/** Calls the wallet may put in one request. Vercel counts requests, and a refresh needs about ten reads. */
export const MAX_BATCH = 20
/** Most `eth_getLogs` will scan in one request. */
export const MAX_LOG_RANGE = 1_000n
const MAX_BODY_CHARS = 2 * MAX_TX_BYTES + 4096
const MAX_CALL_DATA_CHARS = 2 * 24 * 1024

const hash = /^0x[0-9a-f]{64}$/i
const address = /^0x[0-9a-f]{40}$/i
const quantity = /^0x[0-9a-f]{1,16}$/i
const tag = /^(?:latest|pending|0x[0-9a-f]{1,16})$/i
const bytes = /^0x(?:[0-9a-f]{2})*$/i

type Obj = Record<string, unknown>
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x)
const onlyKeys = (o: Obj, keys: string[]) => Object.keys(o).every((k) => keys.includes(k))
const str = (x: unknown, re: RegExp): x is string => typeof x === "string" && re.test(x)

/** A call object for `eth_call` / `eth_estimateGas`: `to` and optional `from`, `data`/`input`, `value`, `gas`. */
function callObject(x: unknown): x is Obj {
  if (!isObj(x) || !onlyKeys(x, ["from", "to", "data", "input", "value", "gas"]) || !str(x.to, address)) return false
  if (x.from !== undefined && !str(x.from, address)) return false
  if (x.value !== undefined && !str(x.value, quantity)) return false
  if (x.gas !== undefined && !str(x.gas, quantity)) return false
  for (const k of ["data", "input"]) {
    if (x[k] !== undefined && !(str(x[k], bytes) && (x[k] as string).length <= MAX_CALL_DATA_CHARS)) return false
  }
  return true
}

const inRange = (from: string, to: string) => BigInt(to) >= BigInt(from) && BigInt(to) - BigInt(from) < MAX_LOG_RANGE

/**
 * The filter of `eth_getLogs`: a numeric `fromBlock`, a numeric `toBlock` or "latest" (resolved against the head in `POST`),
 * a range under the cap, and an address or a topic to narrow it.
 */
function logFilter(x: unknown): x is Obj {
  if (!isObj(x) || !onlyKeys(x, ["fromBlock", "toBlock", "address", "topics"])) return false
  if (!str(x.fromBlock, quantity) || !(x.toBlock === "latest" || str(x.toBlock, quantity))) return false
  if (x.toBlock !== "latest" && !inRange(x.fromBlock, x.toBlock as string)) return false
  const addresses = x.address
  if (addresses !== undefined) {
    if (!(str(addresses, address) || (Array.isArray(addresses) && addresses.length <= 16 && addresses.every((a) => str(a, address))))) return false
  }
  const topics = x.topics
  if (topics !== undefined) {
    if (!Array.isArray(topics) || topics.length > 4) return false
    const ok = topics.every((t) => t === null || str(t, hash) || (Array.isArray(t) && t.length <= 16 && t.every((h) => str(h, hash))))
    if (!ok) return false
  }
  return addresses !== undefined || (Array.isArray(topics) && topics.some((t) => t !== null))
}

/** A canonical, in-bounds type-6 transaction for this chain. Anything else, such as a type-2 transaction, is not relayed. */
export function relayableTransaction(raw: unknown): raw is string {
  if (typeof raw !== "string" || !bytes.test(raw) || !raw.startsWith("0x06") || (raw.length - 2) / 2 > MAX_TX_BYTES) return false
  try {
    return decodeHegota(raw as `0x${string}`).chainId === network.chainId
  } catch {
    return false
  }
}

/** The request is one of the methods the wallet needs, with parameters of the right shape. Returns a clean copy to forward. */
export function allowed(method: unknown, params: unknown): unknown[] | null {
  if (typeof method !== "string" || !Array.isArray(params)) return null
  const p = params
  switch (method) {
    case "eth_chainId":
    case "eth_blockNumber":
    case "eth_gasPrice":
    case "eth_maxPriorityFeePerGas":
      return p.length === 0 ? [] : null
    case "eth_getBlockByNumber":
      return p.length === 2 && str(p[0], tag) && p[1] === false ? [p[0], false] : null
    case "eth_getTransactionCount":
    case "eth_getBalance":
    case "eth_getCode":
      return p.length === 2 && str(p[0], address) && str(p[1], tag) ? [p[0], p[1]] : null
    case "eth_getStorageAt":
      return p.length === 3 && str(p[0], address) && str(p[1], hash) && str(p[2], tag) ? [p[0], p[1], p[2]] : null
    case "eth_getTransactionByHash":
    case "eth_getTransactionReceipt":
      return p.length === 1 && str(p[0], hash) ? [p[0]] : null
    case "eth_call":
    case "eth_estimateGas":
      // No state overrides: a third parameter is refused. `eth_estimateGas` takes an optional block tag.
      return (p.length === 1 || p.length === 2) && callObject(p[0]) && (p.length === 1 || str(p[1], tag))
        ? [{ ...p[0] }, ...p.slice(1)]
        : null
    case "eth_getLogs":
      return p.length === 1 && logFilter(p[0]) ? [{ ...p[0] }] : null
    case "eth_sendRawTransaction":
      return p.length === 1 && relayableTransaction(p[0]) ? [p[0]] : null
    default:
      return null
  }
}

/** The calls of a batch, checked like single ones, or null. Sending and an open-ended log range go alone. */
function batchOf(body: unknown[]): { jsonrpc: "2.0"; id: number; method: string; params: unknown[] }[] | null {
  if (!body.length || body.length > MAX_BATCH) return null
  const ids = new Set<number>()
  const calls = body.map((c) => {
    if (!isObj(c) || c.jsonrpc !== "2.0" || !Number.isSafeInteger(c.id) || c.method === "eth_sendRawTransaction") return null
    const params = allowed(c.method, c.params)
    if (!params || (c.method === "eth_getLogs" && (params[0] as Obj).toBlock === "latest")) return null
    ids.add(c.id as number)
    return { jsonrpc: "2.0" as const, id: c.id as number, method: c.method as string, params }
  })
  return calls.every((c) => c !== null) && ids.size === calls.length ? calls : null
}

export async function POST(req: Request) {
  const fail = (message: string, status: number) =>
    Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status })
  if (fromElsewhere(req)) return fail(MOVED_MESSAGE, 409)
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail("JSON required", 415)
  const text = await req.text()
  if (text.length > MAX_BODY_CHARS) return fail("Request too large", 413)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return fail("Invalid JSON", 400)
  }
  const post = (payload: unknown) =>
    fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    })
  if (Array.isArray(body)) {
    const calls = batchOf(body)
    if (!calls) return fail("Unsupported Hegotá request", 400)
    try {
      const r = await post(calls)
      const answers = r.ok ? await r.json() : null
      if (!Array.isArray(answers)) throw Error()
      return Response.json(answers, { headers: { "cache-control": "no-store" } })
    } catch {
      return fail("Hegotá RPC unavailable", 502)
    }
  }
  const params = body?.jsonrpc === "2.0" && Number.isSafeInteger(body.id) ? allowed(body.method, body.params) : null
  if (!params) return fail("Unsupported Hegotá request", 400)
  const upstream = (id: number, method: string, p: unknown[]) => post({ jsonrpc: "2.0", id, method, params: p })
  try {
    const filter = body.method === "eth_getLogs" ? (params[0] as Obj) : null
    if (filter?.toBlock === "latest") {
      const head = (await (await upstream(0, "eth_blockNumber", [])).json()) as { result?: string }
      if (!str(head.result, quantity)) throw Error()
      if (BigInt(filter.fromBlock as string) > BigInt(head.result)) return Response.json({ jsonrpc: "2.0", id: body.id, result: [] })
      filter.toBlock = head.result
      if (!inRange(filter.fromBlock as string, head.result)) return fail("Log range too large", 400)
    }
    const r = await upstream(body.id, body.method, params)
    if (!r.ok) throw Error()
    const json = await r.json()
    return Response.json(json, { headers: { "cache-control": "no-store" } })
  } catch {
    return fail("Hegotá RPC unavailable", 502)
  }
}
