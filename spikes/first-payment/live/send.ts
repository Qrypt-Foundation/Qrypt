// Exactly one test payment in each direction. Never auto-retry an ambiguous submission.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { setTimeout as pause } from "node:timers/promises"
import { encodeTx, sigHash, txHash, type FrameTxReceipt } from "@qpay/frametx"
import { formatEther, toHex, type Hex } from "viem"
import { load, path, write } from "./local.ts"
import { offline } from "./offline.ts"
import { identity } from "./profile.ts"
import { payment, paymentAmount } from "./payment.ts"
import { block, head, rpc, state } from "./network.ts"

const [profile, action] = process.argv.slice(2)
if ((profile !== "lean" && profile !== "falcon") || !["review", "send", "receipt"].includes(action)) {
  throw Error("Usage: send.ts lean|falcon review|send|receipt")
}
const w = await load(profile)
const other = await load(profile === "lean" ? "falcon" : "lean")
const amount = paymentAmount[profile]
const journal = profile + ".attempt.json"

async function confirm(hash: Hex) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const receipt = await rpc<FrameTxReceipt | null>("eth_getTransactionReceipt", hash)
    if (!receipt) {
      await pause(4000)
      continue
    }
    assert.equal(receipt.transactionHash, hash)
    const height = receipt.blockNumber
    const before = toHex(BigInt(height) - 1n)
    const [a, b, c, d, canonical] = await Promise.all([
      state(w, before),
      state(other, before),
      state(w, height),
      state(other, height),
      block(height),
    ])
    assert.equal(canonical.hash, receipt.blockHash)
    const fee = BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice!)
    const frames = receipt.frameReceipts?.map((f) => Number(f.status))
    console.log({
      hash,
      block: Number(height),
      payer: receipt.payer,
      frames,
      feeWei: fee,
      nonce: c.nonce,
      codeBytes: c.codeBytes,
      recipientDelta: d.funds - b.funds,
    })
    assert.equal(receipt.payer?.toLowerCase(), w.address.toLowerCase())
    assert.equal(Number(receipt.status), 1)
    assert.deepEqual(frames, a.nonce === 0n ? [1, 1, 1] : [1, 1])
    assert.equal(c.nonce, a.nonce === 0n ? 2n : a.nonce + 1n)
    assert.equal(d.funds - b.funds, amount)
    assert.equal(a.funds - c.funds, amount + fee)
    return
  }
  throw Error("Pending or dropped. Keep journal and check receipt before any new authorization.")
}
const tip = await head()
if (action === "receipt") {
  await confirm(JSON.parse(readFileSync(path(journal), "utf8")).hash)
} else {
  if (existsSync(path(journal))) throw Error("Attempt exists. Use receipt.")
  const from = await state(w, tip.number)
  const to = await state(other, tip.number)
  if (from.nonce > 1n) throw Error("First payment already attempted")
  const base = BigInt(tip.baseFeePerGas)
  const priority = 1_000_000n
  const tx = payment(w, other.address, from.nonce, base, priority)
  console.log({
    from: w.address,
    to: other.address,
    block: Number(tip.number),
    activate: from.nonce === 0n,
    balance: formatEther(from.funds),
    testETH: formatEther(amount),
    maxFee: formatEther(tx.fees.maxFee),
  })
  if (action === "send") {
    if (from.funds < amount + tx.fees.maxFee) throw Error("Awaiting test ETH")
    if (profile === "falcon") {
      if (!to.codeBytes) throw Error("First leg missing")
      const previous = JSON.parse(readFileSync(path("lean.attempt.json"), "utf8"))
      const result = await rpc<FrameTxReceipt | null>("eth_getTransactionReceipt", previous.hash)
      if (!result || Number(result.status) !== 1) throw Error("First leg not confirmed")
    }
    const signed = await offline(profile, from.nonce, base, priority)
    assert.deepEqual(signed.from, identity(w))
    assert.deepEqual(signed.to, identity(other))
    assert.equal(signed.digest, sigHash(tx))
    assert.equal(signed.signature.length, tx.signatures[0].signature.length)
    tx.signatures[0].signature = signed.signature
    const latest = await head()
    const fresh = await state(w, latest.number)
    await state(other, latest.number)
    assert.equal(fresh.nonce, from.nonce)
    assert.equal(BigInt(await rpc("eth_getTransactionCount", w.address, "pending")), from.nonce)
    if (fresh.funds < amount + tx.fees.maxFee || BigInt(latest.baseFeePerGas) > base * 2n + 19_000_000n)
      throw Error("Review changed balance or fees")
    const hash = txHash(tx)
    write(
      journal,
      JSON.stringify({ hash, block: latest.number, from: w.address, to: other.address, amount: String(amount) }),
    )
    console.log("Attempt", hash)
    assert.equal(await rpc("eth_sendRawTransaction", encodeTx(tx)), hash)
    await confirm(hash)
  }
}
