// Local pure-EVM checks of a generate.ts case on a throwaway anvil (chain 31337). No network or live RPC.
// Covers CREATE2 deployment, the runtime hash, ERC-1271 and self-only rotation, and gas headroom.
// The VERIFY path uses frame opcodes, so only the Nethermind harness exercises it.
// Usage: tsx custom/check.ts custom.json
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createTestClient, decodeEventLog, encodeAbiParameters, encodeFunctionData, http, keccak256, parseAbi, publicActions, walletActions, type Address, type Hex } from "viem"
import { foundry } from "viem/chains"
import { CREATE2_DEPLOYER, decodeTx } from "@qpay/frametx"

const data = JSON.parse(readFileSync(process.argv[2], "utf8"))
const port = 20000 + Math.floor(Math.random() * 20000)
const anvil = spawn("anvil", ["--port", String(port), "--silent", "--hardfork", "cancun"], { stdio: "ignore" })
const client = createTestClient({ mode: "anvil", chain: foundry, transport: http(`http://127.0.0.1:${port}`) }).extend(publicActions).extend(walletActions)
const abi = parseAbi([
  "function rotateKey(bytes32)", "function publicKey() view returns (bytes32)", "function verifier() view returns (address)",
  "function isValidSignature(bytes32,bytes) view returns (bytes4)", "event KeyRotated(bytes32 indexed previous, bytes32 indexed next)",
])
try {
  for (let i = 0; ; i++) {
    try { await client.getChainId(); break } catch { if (i > 50) throw Error("anvil did not start"); await new Promise(r => setTimeout(r, 100)) }
  }
  assert.equal(await client.getChainId(), 31337)
  assert.equal(anvil.exitCode, null)
  const [caller] = await client.getAddresses()
  for (const [address, code] of Object.entries(data.contracts as Record<string, Hex>))
    if (address.toLowerCase() !== CREATE2_DEPLOYER.toLowerCase()) await client.setCode({ address: address as Address, bytecode: code })
  assert.equal(keccak256((await client.getCode({ address: CREATE2_DEPLOYER }))!), keccak256(data.contracts[CREATE2_DEPLOYER]))
  const owner = data.sender as Address
  const first = decodeTx(data.steps.find((s: { expect: string }) => s.expect === "first").raw)
  const create = first.frames[0]
  const deploy = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ account: caller, chain: foundry, to: create.target!, data: create.data, gas: create.limits.execution + 21_000n + 50_000n }) })
  assert.equal(deploy.status, "success")
  const code = (await client.getCode({ address: owner }))!
  assert.equal(keccak256(code), data.runtimeHash)
  const intrinsic = (calldata: Hex) => 21_000n + BigInt([...Buffer.from(calldata.slice(2), "hex")].reduce((s, b) => s + (b ? 16 : 4), 0))
  const createUsed = deploy.gasUsed - intrinsic(create.data)
  console.log(`create frame: used≈${createUsed} limit=${create.limits.execution} code=${(code.length - 2) / 2}`)
  assert(createUsed + 5_000n <= create.limits.execution)

  const read = <T>(functionName: "publicKey" | "verifier") => client.readContract({ address: owner, abi, functionName }) as Promise<T>
  assert.equal(await read<Hex>("publicKey"), data.account.oldKey)
  assert.equal((await read<Address>("verifier")).toLowerCase(), "0x6965c62ad830067492f1b5528aaef376a4ac4f76")
  const probe = async (calldata: Hex) => {
    const { data: out } = await client.call({ to: owner, data: calldata })
    return out!.slice(0, 10)
  }
  assert.equal(await probe(data.oldProof), "0x1626ba7e")
  assert.equal(await probe(data.newProof), "0xffffffff")
  // Same code, same embedded key, different account. Only the address in the domain changes.
  const other = "0x239401c0118d6ab8c64e969f0818d19d735cc523"
  assert.notEqual(owner.toLowerCase(), other)
  await client.setCode({ address: other, bytecode: code })
  assert.equal(await client.readContract({address: other, abi, functionName: "publicKey"}), data.account.oldKey)
  const crossAccount = await client.call({to: other, data: data.oldProof})
  assert.equal(crossAccount.data?.slice(0,10), "0xffffffff")
  console.log("same-key cross-account proof rejected")
  // A verifier that runs out of gas reads as an invalid signature, so estimateGas would find the failing path.
  let [low, high] = [intrinsic(data.oldProof), 1_000_000n]
  while (high - low > 100n) {
    const mid = (low + high) / 2n
    const { data: out } = await client.call({ account: caller, to: owner, data: data.oldProof, gas: mid })
    if (out!.startsWith("0x1626ba7e")) high = mid; else low = mid
  }
  console.log(`isValidSignature execution gas: about ${high - intrinsic(data.oldProof)}`)
  // Malformed input answers 0xffffffff rather than reverting.
  assert.equal(await probe(data.oldProof.slice(0, -10) as Hex), "0xffffffff")
  const app = keccak256(Buffer.from("other message"))
  assert.equal(await probe(encodeFunctionData({ abi, functionName: "isValidSignature", args: [app, `0x${data.oldProof.slice(2 + 8 + 64 * 3, 2 + 8 + 64 * 3 + 2 * 7740)}`] })), "0xffffffff")

  for (const step of data.steps) {
    const tx = decodeTx(step.raw)
    for (const s of tx.signatures) assert.equal(s.scheme, 0)
  }
  // Pure-EVM model of the VERIFY frame: the same verifier call over the sig hash, measured from outside.
  const verifyCall = (pk: Hex, digest: Hex, signature: Hex) => `0xde12c640${encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }], [pk, digest, signature]).slice(2)}` as Hex
  const { sigHash } = await import("@qpay/frametx")
  const input = verifyCall(data.account.oldKey, sigHash(first), first.signatures[0].signature)
  const verifierGas = await client.estimateGas({ account: caller, to: "0x6965c62ad830067492f1b5528aaef376a4ac4f76", data: input }) - intrinsic(input)
  console.log(`verifier execution for the first spend: ${verifierGas}; VERIFY limit=${first.frames[1].limits.execution}`)
  assert(verifierGas + 15_000n <= first.frames[1].limits.execution)

  const rotate = encodeFunctionData({ abi, functionName: "rotateKey", args: [data.account.newKey] })
  await assert.rejects(client.call({ account: caller, to: owner, data: rotate }))
  await client.setBalance({ address: owner, value: 10n ** 18n })
  await client.impersonateAccount({ address: owner })
  await assert.rejects(client.call({ account: owner, to: owner, data: rotate, value: 1n }))
  await assert.rejects(client.call({ account: owner, to: owner, data: encodeFunctionData({ abi, functionName: "rotateKey", args: [`0x${"00".repeat(32)}`] }) }))
  const rotated = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ account: owner, chain: foundry, to: owner, data: rotate }) })
  assert.equal(rotated.status, "success")
  const event = decodeEventLog({ abi, ...rotated.logs[0] })
  assert.deepEqual(event.args, { previous: data.account.oldKey, next: data.account.newKey })
  console.log(`rotateKey tx gas: ${rotated.gasUsed}`)
  assert.equal(await read<Hex>("publicKey"), data.account.newKey)
  assert.equal(keccak256((await client.getCode({ address: owner }))!), data.runtimeHash)
  assert.equal(await probe(data.oldProof), "0xffffffff")
  assert.equal(await probe(data.newProof), "0x1626ba7e")
  // Plain value transfers are accepted.
  const paid = await client.waitForTransactionReceipt({ hash: await client.sendTransaction({ account: caller, chain: foundry, to: owner, value: 1n }) })
  assert.equal(paid.status, "success")
  console.log("custom account local checks passed")
} finally {
  anvil.kill()
}
