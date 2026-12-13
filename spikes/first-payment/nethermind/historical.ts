// Reconstruct one public, already-included transaction. Only read-only RPC methods are exposed.
import assert from "node:assert/strict"
import { keccak256, toHex, type Address, type Hex } from "viem"
import { encodeTx, txHash, type FrameTx, type Mode } from "@qpay/frametx"

const hash = "0xbfc34ad89222f2a1865c0b4d09acbede14080e823f57640f205dc2600d7b9a7b"
const endpoint = "https://rpc.daisugi-devnet-0.ethpandaops.io"
const height = 157946
const before = toHex(height - 1)
const after = toHex(height)
const factory = "0x605c0b9e96313679805def28e5cbdf11bc6d7579"
const impl = "0x80983a0815bd01709e14515bd02c58db48af184d"
const verifier = "0x6965c62ad830067492f1b5528aaef376a4ac4f76"
const expected = {
  [factory]: "0x050b17d558cb17c8805f3eebc068840d94c1746e0c2cd6ca5f8b8a9a82ce2abf",
  [impl]: "0xaca3c691581a916734842ae67d497f26e7f2f11e450c4632224ca98f1086ab64",
  [verifier]: "0xcb1899cf8beccc7a966a04de3bdff0f24a4b32d6368fcfbb8c4d139b10b17aa9",
}
type Method = "eth_getCode" | "eth_getBalance" | "eth_getTransactionCount" | "eth_getTransactionByHash" | "eth_getTransactionReceipt"
async function rpc<T = Hex>(method: Method, ...params: string[]): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST", signal: AbortSignal.timeout(20000), headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`)
  const body = await response.json() as { result?: T, error?: { message: string } }
  if (body.result == null) throw new Error(body.error?.message ?? "Archive data unavailable")
  return body.result
}

type Observed = {
  from: Address, chainId: Hex, nonce: Hex, nonceKeys: Hex[], maxFee: Hex, maxPriorityFeePerGas: Hex,
  frames: { mode: Hex, flags: Hex, target: Address, executionGas: Hex, stateGas: Hex, value: Hex, data: Hex }[],
  signatures: { scheme: Hex, msg: Hex, signature: Hex }[],
}
const t = await rpc<Observed>("eth_getTransactionByHash", hash)
const receipt = await rpc<{ gasUsed: Hex, blockNumber: Hex, effectiveGasPrice: Hex, frameReceipts: {gasUsed: Hex}[] }>("eth_getTransactionReceipt", hash)
assert.equal(Number(receipt.blockNumber), height)
assert.equal(t.signatures.length, 1)
assert.equal(t.signatures[0].msg, "0x")
assert.equal(Number(t.signatures[0].scheme), 0)
const tx: FrameTx = {
  sender: t.from, chainId: BigInt(t.chainId), nonce: BigInt(t.nonce), nonceKeys: t.nonceKeys.map(BigInt),
  fees: { maxFee: BigInt(t.maxFee), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas) },
  signatures: [{ scheme: 0, msg: null, signer: null, signature: t.signatures[0].signature }],
  frames: t.frames.map(f => ({
    mode: Number(f.mode) as Mode, flags: Number(f.flags), target: f.target, data: f.data, value: BigInt(f.value),
    limits: { execution: BigInt(f.executionGas), state: BigInt(f.stateGas) },
  })),
}
assert.equal(txHash(tx), hash)
const sender = t.from
const recipient = t.frames[2].target
const amount = tx.frames[2].value
const balance = async (a: Address, b: string) => BigInt(await rpc("eth_getBalance", a, b))
const funding = await balance(sender, before)
assert.equal(await rpc("eth_getCode", sender, before), "0x")
assert.equal(await rpc("eth_getCode", recipient, before), "0x")
assert.equal(await balance(recipient, before), 0n)
assert.equal(await balance(recipient, after), amount)
assert.equal(funding - await balance(sender, after), amount + BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice))
assert.equal(Number(await rpc("eth_getTransactionCount", sender, before)), 0)
assert.equal(Number(await rpc("eth_getTransactionCount", sender, after)), 2)
const contracts: Record<string, Hex> = {}
for (const [address, digest] of Object.entries(expected)) {
  const code = await rpc("eth_getCode", address, before)
  assert.equal(keccak256(code), digest)
  contracts[address] = code
}
const runtimeHash = keccak256(await rpc("eth_getCode", sender, after))
console.log(JSON.stringify({
  chain: Number(t.chainId), sender, recipient, funding: funding.toString(), contracts, runtimeHash,
  steps: [{ name: "historical-lean", expect: "first", raw: encodeTx(tx), amount: amount.toString(),
    gas: Number(receipt.gasUsed), frameGas: receipt.frameReceipts.map(f => Number(f.gasUsed)) }],
}))
