import { hegota } from "../../../../packages/protocol/src/hegota-network"
import { forNetwork } from "../../../../packages/protocol/src/networks"
export class RpcRejection extends Error {}
export const endpoint =
  location.protocol === "chrome-extension:" ? hegota.rpc : "/api/hegota"

type Answer = { id?: number; result?: unknown; error?: { code: number; message: string } }
type Ask = {
  method: string
  params: unknown[]
  resolve: (result: never) => void
  reject: (e: Error) => void
}
/** The relay takes at most this many calls in one request (`MAX_BATCH` in app/api/hegota.ts). */
const MAX_BATCH = 20
let waiting: Ask[] = []
/** How far this device's clock is ahead of the server's, in ms. 0 while an answer's date fits the time it took. */
export let ahead = 0
function compare(date: string | null, sent: number) {
  const now = Date.now()
  const at = Date.parse(date ?? "")
  // The header drops the fraction of its second.
  if (!Number.isNaN(at)) ahead = at > sent - 1000 && at <= now ? 0 : now - at - 500
}

/**
 * One JSON-RPC call. Calls made at the same time travel in one request, because the site's host counts requests and a refresh
 * needs about ten. Sending goes alone.
 */
export function read<T>(method: string, ...params: unknown[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const ask = { method, params, resolve, reject }
    if (method === "eth_sendRawTransaction") return void post([ask])
    if (waiting.push(ask) === 1)
      queueMicrotask(() => {
        const asks = waiting
        waiting = []
        for (let i = 0; i < asks.length; i += MAX_BATCH) void post(asks.slice(i, i + MAX_BATCH))
      })
  })
}

async function post(asks: Ask[]) {
  const sent = Date.now()
  try {
    const calls = asks.map(({ method, params }, i) => ({ jsonrpc: "2.0", method, params, id: i + 1 }))
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...(endpoint === "/api/hegota" && forNetwork) },
      body: JSON.stringify(calls.length > 1 ? calls : calls[0]),
      signal: AbortSignal.timeout(15000),
    })
    compare(response.headers.get("date"), sent)
    const body = (await response.json()) as Answer | Answer[]
    const answers = new Map((Array.isArray(body) ? body : []).map((a) => [a.id, a]))
    asks.forEach((ask, i) => settle(ask, response.ok, Array.isArray(body) ? (answers.get(i + 1) ?? {}) : body))
  } catch (e) {
    for (const ask of asks) ask.reject(e as Error)
  }
}

function settle({ resolve, reject }: Ask, ok: boolean, body: Answer) {
  if (
    ok &&
    body.error &&
    [-32602, -32601, -32600, -32000].includes(body.error.code) &&
    !/already known|timeout|nonce too low/i.test(body.error.message)
  )
    reject(new RpcRejection(body.error.message))
  else if (!ok || body.error || !("result" in body)) reject(Error(body.error?.message ?? "Hegotá RPC unavailable"))
  else resolve(body.result as never)
}
