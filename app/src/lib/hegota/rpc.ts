import { hegota } from "../../../../packages/protocol/src/hegota-network"
export class RpcRejection extends Error {}
export const endpoint =
  location.protocol === "chrome-extension:" ? hegota.rpc : "/api/hegota"
export async function read<T>(
  method: string,
  ...params: unknown[]
): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
    signal: AbortSignal.timeout(15000),
  })
  const body = await response.json()
  if (
    response.ok &&
    body.error &&
    [-32602, -32601, -32600, -32000].includes(body.error.code) &&
    !/already known|timeout|nonce too low/i.test(body.error.message)
  )
    throw new RpcRejection(body.error.message)
  if (!response.ok || body.error || !("result" in body))
    throw Error(body.error?.message ?? "Hegotá RPC unavailable")
  return body.result
}
