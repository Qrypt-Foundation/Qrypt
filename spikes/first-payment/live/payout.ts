// Verify a plain ETH payout before activation. The faucet session itself is off-chain.
import assert from "node:assert/strict"
import { formatEther, toHex, type Address, type Hex } from "viem"
import { load } from "./local.ts"
import { head, block, rpc, state } from "./network.ts"

const hash = process.argv[2]
if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw Error("Provide a Daisugi payout transaction hash")
await head()
const w = await load("lean")
type Payout = { hash: Hex; to: Address; from: Address; value: Hex; blockNumber: Hex; blockHash: Hex }
const tx = await rpc<Payout>("eth_getTransactionByHash", hash)
assert(tx?.blockNumber, "Payout not mined")
assert.equal(tx.hash.toLowerCase(), hash.toLowerCase())
assert.equal(tx.to.toLowerCase(), w.address.toLowerCase())
const height = tx.blockNumber
const [receipt, canonical, before, after] = await Promise.all([
  rpc<{ status: Hex; blockHash: Hex }>("eth_getTransactionReceipt", hash),
  block(height),
  state(w, toHex(BigInt(height) - 1n)),
  state(w, height),
])
assert.equal(receipt.blockHash, canonical.hash)
assert.equal(tx.blockHash, canonical.hash)
assert.equal(Number(receipt.status), 1)
assert(BigInt(tx.value) > 0n)
assert.equal(before.nonce, 0n)
assert.equal(after.nonce, 0n)
assert.equal(after.funds - before.funds, BigInt(tx.value))
console.log({
  hash,
  block: Number(height),
  from: tx.from,
  to: w.address,
  received: formatEther(BigInt(tx.value)),
  codeBytes: after.codeBytes,
})
