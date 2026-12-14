// The public eRPC endpoint does not authorize cross-origin browser reads.
// Fixed upstream, no forwarded headers, no signing keys and no general-purpose RPC.
const endpoint = "https://rpc.hegota-devnet-0.ethpandaops.io"
const hash = /^0x[0-9a-f]{64}$/i
const address = /^0x[0-9a-f]{40}$/i
const tag = /^(latest|0x[0-9a-f]{1,16})$/i
export function allowed(method: string, p: unknown[]) {
  if (!Array.isArray(p) || p.length > 2 || !p.every((x) => typeof x === "string" || x === false)) return false
  const [a, b] = p as string[]
  switch (method) {
    case "eth_chainId":
      return p.length === 0
    case "eth_getBlockByNumber":
      return p.length === 2 && tag.test(a) && p[1] === false
    case "eth_getTransactionCount":
    case "eth_getBalance":
    case "eth_getCode":
      return p.length === 2 && address.test(a) && tag.test(b)
    case "eth_getTransactionByHash":
    case "eth_getTransactionReceipt":
      return p.length === 1 && hash.test(a)
    case "eth_sendRawTransaction":
      // EIP-8141 with a canonical four-byte chain ID as first RLP field.
      return p.length === 1 && /^0x06f9[0-9a-f]{4}842a0f1895(?:[0-9a-f]{2}){5700,9000}$/i.test(a)
    default:
      return false
  }
}
export async function POST(req: Request) {
  const fail = (message: string, status: number) =>
    Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message } }, { status })
  if (!req.headers.get("content-type")?.startsWith("application/json")) return fail("JSON required", 415)
  const text = await req.text()
  if (text.length > 20000) return fail("Request too large", 413)
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return fail("Invalid JSON", 400)
  }
  if (body?.jsonrpc !== "2.0" || !Number.isSafeInteger(body.id) || !allowed(body.method, body.params))
    return fail("Unsupported Hegotá request", 400)
  try {
    const r = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: body.id, method: body.method, params: body.params }),
      signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) throw Error()
    const json = await r.json()
    return Response.json(json, { headers: { "cache-control": "no-store" } })
  } catch {
    return fail("Hegotá RPC unavailable", 502)
  }
}
