import { concat, keccak256, type Address, type Hex } from "viem"
import { CREATE2_DEPLOYER } from "@qpay/frametx"
import { chainId, factory, impl, genesis, type Wallet } from "./profile.ts"

export const url = "https://rpc.daisugi-devnet-0.ethpandaops.io"
export async function rpc<T = Hex>(method: string, ...params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  })
  if (!response.ok) throw Error(method + " HTTP " + response.status)
  const body = await response.json()
  if (body.error || !("result" in body)) throw Error(method + " " + body.error?.message)
  return body.result
}
const dependencies = {
  [factory]: "0x050b17d558cb17c8805f3eebc068840d94c1746e0c2cd6ca5f8b8a9a82ce2abf",
  [impl]: "0xaca3c691581a916734842ae67d497f26e7f2f11e450c4632224ca98f1086ab64",
  "0x6965c62ad830067492f1b5528aaef376a4ac4f76":
    "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9",
  [CREATE2_DEPLOYER]: "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989",
  "0x1a6b5134731c8412c47ac88eff29a9937a9c269a":
    "0x82466807fbbe2e036f1410eca05694861975933322fb30a0150a17071a6afcf0",
}
type Block = { hash: Hex; number: Hex; timestamp: Hex; baseFeePerGas: Hex }
export const block = (tag: string) => rpc<Block>("eth_getBlockByNumber", tag, false)
export async function head() {
  const [chain, initial, tip] = await Promise.all([rpc("eth_chainId"), block("0x0"), block("latest")])
  if (
    BigInt(chain) !== chainId ||
    initial.hash !== genesis ||
    Math.abs(Date.now() / 1000 - Number(tip.timestamp)) > 120
  )
    throw Error("Wrong or stale chain")
  await Promise.all(
    Object.entries(dependencies).map(async ([address, hash]) => {
      if (keccak256(await rpc("eth_getCode", address, tip.number)) !== hash)
        throw Error("Code drift at " + address)
    }),
  )
  return tip
}
export const balance = async (address: Address, tag: Hex) => BigInt(await rpc("eth_getBalance", address, tag))
export async function state(w: Wallet, tag: Hex) {
  const [funds, code, count] = await Promise.all([
    balance(w.address, tag),
    rpc("eth_getCode", w.address, tag),
    rpc("eth_getTransactionCount", w.address, tag),
  ])
  const nonce = BigInt(count)
  if (code !== (nonce === 0n ? "0x" : w.runtime)) throw Error("Unexpected account state")
  if (w.profile === "lean") {
    const predicted = await rpc("eth_call", { to: factory, data: concat(["0xd3a39686", w.pk, w.salt]) }, tag)
    if (BigInt(predicted) !== BigInt(w.address)) throw Error("Factory disagreement")
  } else if (nonce && BigInt(await rpc("eth_getStorageAt", w.address, "0x0", tag)) !== 0n)
    throw Error("Key changed")
  return { address: w.address, nonce, funds, codeBytes: (code.length - 2) / 2 }
}
