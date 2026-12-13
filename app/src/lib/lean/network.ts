import {
  quoteUsdc,
  encodeTx,
  withSponsorSignature,
  getReceipt,
  rpc,
  sendFrameTx,
  sigHash,
  txHash,
  CREATE2_DEPLOYER,
  RpcError,
} from "@qpay/frametx"
import {
  recoverAddress,
  slice,
  size,
  formatEther,
  encodeFunctionData,
  parseAbi,
  isAddressEqual,
  keccak256,
  type Hex,
  type Address,
  toHex,
} from "viem"
import { checkNetwork, daisugiLean as spec } from "../../../../packages/protocol/src/profiles"
import { API_BASE, NODE_RPC } from "@/lib/site"
import { appDigest, build, profile, verifier, type Intent } from "./account"
import { exclusive, type Keyring, type Account } from "./keys"

import type { Activity } from "../wallet/driver"
import { amount, holdings, usdc, sponsor, rate } from "./assets"

const call = <T = Hex>(method: string, ...params: unknown[]) => rpc<T>(NODE_RPC, method, params)
type Block = { number: Hex; timestamp: Hex; baseFeePerGas: Hex; hash: Hex }
async function head() {
  const [chain, origin, tip] = await Promise.all([
    call("eth_chainId"),
    call<Block>("eth_getBlockByNumber", "0x0", false),
    call<Block>("eth_getBlockByNumber", "latest", false),
  ])
  checkNetwork(spec.network, chain, origin?.hash)
  if (!tip || !Number.isFinite(Number(tip.timestamp)) || Math.abs(Date.now() / 1000 - Number(tip.timestamp)) > 120)
    throw Error("Daisugi is behind. Try again when blocks resume.")
  return tip
}
export async function inspect(account: Account) {
  const { address, runtime, original } = account
  const tip = await head()
  const tag = tip.number
  const [deployer, verifierCode, code, funds, count] = await Promise.all([
    call("eth_getCode", CREATE2_DEPLOYER, tag),
    call("eth_getCode", verifier, tag),
    call("eth_getCode", address, tag),
    call("eth_getBalance", address, tag),
    call("eth_getTransactionCount", address, tag),
  ])
  if (keccak256(deployer) !== spec.deployerHash || keccak256(verifierCode) !== spec.verifierHash)
    throw Error("Daisugi verifier or deployer mismatch.")
  const nonce = BigInt(count)
  if (code !== (nonce === 0n ? "0x" : runtime)) throw Error("Unexpected code at this address. Signing disabled.")
  // Daisugi's browser RPC exposes publicKey() via eth_call but disables raw storage reads.
  const pk = nonce === 0n ? original : await call("eth_call", { to: address, data: "0x63ffab31" }, tag)
  if (!/^0x[0-9a-fA-F]{64}$/.test(pk) || BigInt(pk) === 0n) throw Error("Invalid account public key.")
  return {
    nonce,
    holdings: await holdings(NODE_RPC, address, Number(tag)),
    funds: BigInt(funds),
    pk: pk.toLowerCase() as Hex,
    base: BigInt(tip.baseFeePerGas),
    block: Number(tag),
  }
}
export type Snapshot = Awaited<ReturnType<typeof inspect>>
const journal = (address: Address) => profile + ".tx." + address
type Attempt = Activity & { frames: number; nonce: string; payer?: Address; token?: Address; units?: string }
export function history(address: Address): Attempt[] {
  const raw = localStorage.getItem(journal(address))
  if (!raw) return []
  const entries = JSON.parse(raw)
  return Array.isArray(entries) ? entries : [entries]
}
function record(address: Address, attempt: Attempt) {
  const rest = history(address).filter((a) => a.hash !== attempt.hash)
  localStorage.setItem(journal(address), JSON.stringify([attempt, ...rest].slice(0, 50)))
}
function transferConfirmed(logs: unknown[], address: Address, attempt: Attempt) {
  return logs.some((raw) => {
    const log = raw as { address?: string; topics?: string[]; data?: string }
    return (
      log.address?.toLowerCase() === attempt.token?.toLowerCase() &&
      log.topics?.[0] === keccak256(toHex("Transfer(address,address,uint256)")) &&
      log.topics[1]?.slice(-40) === address.slice(2).toLowerCase() &&
      log.topics[2]?.slice(-40) === attempt.to?.slice(2).toLowerCase() &&
      log.data === toHex(BigInt(attempt.units!), { size: 32 })
    )
  })
}
export async function latest(address: Address, snapshot: Snapshot): Promise<Attempt | null> {
  const raw = localStorage.getItem(journal(address))
  if (!raw) return null
  const attempt = history(address)[0]
  if (!attempt) return null
  if (attempt.status !== "pending") return attempt
  const receipt = await getReceipt(NODE_RPC, attempt.hash)
  if (!receipt || Number(receipt.blockNumber) > snapshot.block) return attempt
  if (receipt.transactionHash !== attempt.hash || !receipt.payer || !isAddressEqual(receipt.payer, attempt.payer ?? address))
    throw Error("Unexpected transaction receipt.")
  const canonical = await call<Block>("eth_getBlockByNumber", receipt.blockNumber, false)
  if (!receipt.blockHash || canonical?.hash !== receipt.blockHash || snapshot.nonce <= BigInt(attempt.nonce))
    throw Error("Waiting for consistent receipt and account state.")
  const ok =
    Number(receipt.status) === 1 &&
    receipt.frameReceipts?.length === attempt.frames &&
    receipt.frameReceipts.every((f) => Number(f.status) === 1)
  attempt.block = Number(receipt.blockNumber)
  if (!attempt.payer && receipt.effectiveGasPrice && receipt.gasUsed)
    attempt.fee = formatEther(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice)) + " ETH"
  attempt.status = ok
    ? attempt.token &&
      !transferConfirmed([...(receipt.logs ?? []), ...(receipt.frameReceipts?.at(-1)?.logs ?? [])], address, attempt)
      ? "unconfirmed"
      : "included"
    : "failed"
  if (localStorage.getItem(journal(address)) === raw) record(address, attempt)
  return attempt
}
export function quote(account: Account, state: Snapshot, intent: Intent) {
  const tx = build(account, state.nonce, intent, state.base)
  if (account.pk !== state.pk) throw Error("Key changed. Refresh the wallet.")
  const sponsorFee = intent.kind === "send" && intent.sponsored ? quoteUsdc(tx.fees.maxFee, rate) : undefined
  const input = intent.kind === "send" ? intent.token : intent.kind === "swap" ? intent.input : undefined
  const value = intent.kind === "rotate" || intent.kind === "mint" ? 0n : intent.value
  if (intent.kind === "swap" && BigInt(Math.floor(Date.now() / 1000)) >= intent.deadline)
    throw Error("Quote expired. Review another swap.")
  for (const asset of state.holdings) {
    const required = (input?.address === asset.address ? value : 0n) + (asset.address === usdc.address ? (sponsorFee ?? 0n) : 0n)
    if (required && asset.balance === null) throw Error(asset.symbol + " balance unavailable.")
    if (required && asset.balance! < required) throw Error("Insufficient " + asset.symbol + " for the amount and fee.")
  }
  if (state.funds < (sponsorFee ? 0n : tx.fees.maxFee) + (input ? 0n : value))
    throw Error("Allow enough test ETH for the amount and maximum fee.")
  return { intent, tx, sponsorFee }
}
export type Review = ReturnType<typeof quote>
export async function submit(sign: Keyring["sign"], account: Account, review: Review, replacement?: Account) {
  return exclusive(async () => {
    const { tx, intent } = review
    const state = await inspect(account)
    if ((await latest(account.address, state))?.status === "pending") throw Error("A transaction is already pending.")
    const pending = BigInt(await call("eth_getTransactionCount", account.address, "pending"))
    const fresh = quote(account, state, intent)
    if (
      pending !== state.nonce ||
      tx.nonce !== pending ||
      tx.sender !== account.address ||
      fresh.tx.fees.maxFee > tx.fees.maxFee ||
      fresh.sponsorFee !== review.sponsorFee
    )
      throw Error("Nonce, account or fees changed. Review again.")
    if (intent.kind === "rotate") {
      if (
        !replacement ||
        replacement.address !== account.address ||
        replacement.pk !== intent.next ||
        replacement.pk === account.pk
      )
        throw Error("Replacement key changed.")
      // Verify local possession before the current key can authorize the update.
      await sign(replacement, keccak256(toHex([profile, "rotation", account.address, account.pk, intent.next].join("/"))), true)
    }
    const signature = await sign(account, sigHash(tx))
    let signed = { ...tx, signatures: [{ ...tx.signatures[0], signature }, ...tx.signatures.slice(1)] }
    if (review.sponsorFee) {
      const res = await fetch(API_BASE + "/api/sponsor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tx: encodeTx(signed) }),
      })
      const body = await res.json()
      if (!res.ok || !body.signature) throw Error(body.error ?? "Gas sponsor unavailable.")
      const sig: Hex = body.signature
      if (size(sig) !== 65 || BigInt(body.fee) !== review.sponsorFee) throw Error("Unexpected sponsor response.")
      const recovered = await recoverAddress({
        hash: sigHash(signed),
        signature: { yParity: Number(slice(sig, 0, 1)), r: slice(sig, 1, 33), s: slice(sig, 33) },
      })
      if (!isAddressEqual(recovered, sponsor)) throw Error("Invalid sponsor signature.")
      signed = withSponsorSignature(signed, sig)
    }
    const hash = txHash(signed)
    const attempt: Attempt = {
      hash,
      label:
        intent.kind === "mint"
          ? "Mint " + amount(intent.value, intent.token)
          : intent.kind === "rotate"
            ? "Signing key"
            : intent.kind === "send"
              ? amount(intent.value, intent.token)
              : amount(intent.value, intent.input) + " → " + (intent.output?.symbol ?? "ETH"),
      ...(intent.kind === "send" ? { to: intent.to, token: intent.token?.address, units: String(intent.value) } : {}),
      ...(review.sponsorFee ? { payer: sponsor, fee: amount(review.sponsorFee, usdc) } : {}),
      frames: tx.frames.length,
      nonce: String(tx.nonce),
      kind: intent.kind,
      status: "pending",
    }
    record(account.address, attempt)
    try {
      const returned = await sendFrameTx(NODE_RPC, signed)
      if (returned !== hash) throw Error("RPC returned a different hash.")
    } catch (e) {
      if (
        e instanceof RpcError &&
        /validation prefix frame reverted|insufficient funds|verify gas too high|validation prefix costs/i.test(e.message)
      ) {
        record(account.address, { ...attempt, status: "rejected" })
        throw Error("Node rejected the transaction. Check your balance and refresh before retrying.", { cause: e })
      }
      throw Error("Submission uncertain. Check the saved transaction hash before trying again.", { cause: e })
    }
    return attempt
  })
}

// Always wrap application digests for this chain and account.
export async function checkProof(
  sign: Keyring["sign"],
  account: Account,
  digest: Hex = keccak256(toHex("Qrypt Daisugi wallet self-check v1"))
) {
  return exclusive(async () => {
    const snapshot = await inspect(account)
    if (!snapshot.nonce || snapshot.pk !== account.pk) throw Error("An active account is required.")

    const proof = await sign(account, appDigest(account.address, digest))
    const data = encodeFunctionData({
      abi: parseAbi(["function isValidSignature(bytes32,bytes) returns (bytes4)"]),
      functionName: "isValidSignature",
      args: [digest, proof],
    })
    const result = await call("eth_call", { to: account.address, data }, toHex(snapshot.block))
    if (result !== "0x1626ba7e" + "00".repeat(28)) throw Error("The account did not accept the proof.")
    return proof
  })
}
