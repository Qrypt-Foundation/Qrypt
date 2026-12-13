// No wallet files or RPC credentials needed. Historical Daisugi state is required.
import assert from "node:assert/strict"
import { formatEther, toHex, type Hex } from "viem"
import { block, rpc } from "./network.ts"
import { chainId, genesis } from "./profile.ts"

const lean = "0x7faa0913c6204fe952912bf4a40925d08bdad60e"
const falcon = "0x5681ea06c146f7e26b56c34c2099a330d8e23a03"
const payout = "0x0a5417d58e57db7bc6f8e3057b597c7cf5a8dedbfea910de7d10f5e53030969b"
const payments = [
  {
    hash: "0x5a5c0a8311d1f48fec37621ae02a6b9d52cf19979ebd3e0a4b05408022e1f5ad",
    from: lean,
    to: falcon,
    amount: 10n ** 16n,
    bytes: 77,
    height: 179093,
  },
  {
    hash: "0x1c83da3282ace1b54dc81da0b51a4b1c0c4fa4047fb003000131ab17074f622e",
    from: falcon,
    to: lean,
    amount: 10n ** 15n,
    bytes: 562,
    height: 179095,
  },
]
type Tx = {
  hash: Hex
  blockHash: Hex
  blockNumber: Hex
  from: string
  to: string
  type: Hex
  value: Hex
  nonce: Hex
  chainId: Hex
  frames: { target: string; value: Hex }[]
}
type Receipt = {
  transactionHash: Hex
  blockHash: Hex
  status: Hex
  payer: string
  gasUsed: Hex
  effectiveGasPrice: Hex
  frameReceipts: { status: Hex; gasUsed: Hex }[]
}
async function evidence(hash: string, height: number) {
  const [tx, r, b] = await Promise.all([
    rpc<Tx>("eth_getTransactionByHash", hash),
    rpc<Receipt>("eth_getTransactionReceipt", hash),
    block(toHex(height)),
  ])
  assert.equal(tx.hash, hash)
  assert.equal(r.transactionHash, hash)
  assert.equal(tx.blockHash, b.hash)
  assert.equal(r.blockHash, b.hash)
  assert.equal(Number(tx.blockNumber), height)
  assert.equal(Number(r.status), 1)
  return { tx, r }
}
async function snapshot(address: string, height: number) {
  const [balance, code, nonce] = await Promise.all(
    ["eth_getBalance", "eth_getCode", "eth_getTransactionCount"].map((m) => rpc(m, address, toHex(height))),
  )
  return { balance: BigInt(balance), bytes: (code.length - 2) / 2, nonce: Number(nonce) }
}
assert.equal(BigInt(await rpc("eth_chainId")), chainId)
assert.equal((await block("0x0")).hash, genesis)
const { tx: funding } = await evidence(payout, 179088)
assert.equal(funding.to.toLowerCase(), lean)
assert.equal(BigInt(funding.value), 3n * 10n ** 18n)
assert.deepEqual(await snapshot(lean, 179087), { balance: 0n, nonce: 0, bytes: 0 })
assert.deepEqual(await snapshot(lean, 179088), { balance: BigInt(funding.value), nonce: 0, bytes: 0 })
console.log("Payout", formatEther(BigInt(funding.value)), funding.from)
for (const { hash, height, from, to, amount, bytes } of payments) {
  const { tx, r } = await evidence(hash, height)
  assert.equal(BigInt(tx.chainId), chainId)
  assert.equal(Number(tx.type), 6)
  assert.equal(Number(tx.nonce), 0)
  assert.equal(tx.from.toLowerCase(), from)
  assert.equal(r.payer.toLowerCase(), from)
  assert.equal(tx.frames.length, 3)
  assert.equal(tx.frames[2].target.toLowerCase(), to)
  assert.equal(BigInt(tx.frames[2].value), amount)
  assert.deepEqual(
    r.frameReceipts.map((f) => Number(f.status)),
    [1, 1, 1],
  )
  const [a, b, c, d] = await Promise.all([
    snapshot(from, height - 1),
    snapshot(from, height),
    snapshot(to, height - 1),
    snapshot(to, height),
  ])
  assert.deepEqual([a.bytes, a.nonce, b.bytes, b.nonce], [0, 0, bytes, 2])
  const fee = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice)
  assert.equal(a.balance - b.balance, amount + fee)
  assert.equal(d.balance - c.balance, amount)
  console.log({
    height,
    amount: formatEther(amount),
    fee,
    gas: Number(r.gasUsed),
    frames: r.frameReceipts.map((f) => Number(f.gasUsed)),
  })
}
