import { createPublicClient, erc20Abi, http, isAddressEqual, type Address, type Hex } from "viem"
import { falconFromSeed } from "@qpay/falcon"
import {
  accountAddress,
  buildWalletTx,
  bytesToHex,
  defaultGas,
  encodeTx,
  erc20Transfer,
  explainRejection,
  frameTxHash,
  hexToBytes,
  RpcError,
  sendFrameTx,
  signFalcon,
  waitForReceipt,
  withSponsorSignature,
  type Call,
  type FrameLabel,
  type FrameTx,
} from "@qpay/frametx"
import type { UniswapDeployment } from "@/lib/uniswap-v4"
import { API_BASE, NODE_RPC } from "@/lib/site"
import { keyStore } from "@/lib/keystore"

export interface Deployment {
  chainId: number
  rpc: string
  explorer: string
  /** No Qrypt contract existed before this block, so log scans start here. */
  startBlock: number
  verifier: Address
  keyConverter: Address
  usdc: Address
  /** The gas sponsor's EOA: pays gas in ETH, repaid in USDC by each transaction (api/sponsor). */
  sponsor: Address
  /** QryptAccount initcode; an account's address follows from it, the verifier and the key (CREATE2). */
  accountCode: Hex
  accountCodeHash: Hex
  usdcPerEth: string
  tokens: { address: Address; symbol: string; name: string; decimals: number }[]
  /** Qrypt's Uniswap v4 deployment and pools (scripts/deploy-uniswap.ts). */
  uniswap?: UniswapDeployment
}

const deployments = import.meta.glob<Deployment>("../../../deployments/[0-9]*.json", { eager: true, import: "default" })

export const client = createPublicClient({ transport: http(NODE_RPC) })

export async function loadDeployment(): Promise<Deployment> {
  const chainId = await client.getChainId()
  const d = Object.values(deployments).find((x) => x.chainId === chainId)
  if (!d) throw new Error(`No deployment for chain ${chainId}. Run pnpm setup.`)
  return d
}

const accountKey = (d: Deployment) => `qpay.account.${d.chainId}.${d.accountCodeHash.slice(2, 10)}.${d.verifier.toLowerCase()}`

export const newSeed = (): Hex => bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
export const signerFromSeed = (seed: Hex) => falconFromSeed(hexToBytes(seed))

/** The seed in the active key store, creating one on first use. The private key never leaves the device. */
export async function ensureSeed(): Promise<Hex> {
  const existing = await keyStore().seed()
  if (existing) return existing
  const seed = newSeed()
  await keyStore().save(seed)
  return seed
}

export class WalletLockedError extends Error {
  constructor() {
    super("The wallet is locked. Unlock it to sign.")
  }
}

/** A Falcon signer for the active key store's seed; throws if the store is locked or empty. */
export async function signer() {
  const seed = await keyStore().seed()
  if (!seed) throw new WalletLockedError()
  return signerFromSeed(seed)
}

export const storedAccount = (d: Deployment) => localStorage.getItem(accountKey(d)) as Address | null
export const storeAccount = (d: Deployment, account: Address) => localStorage.setItem(accountKey(d), account)

/** The verifier's NTT-domain form of a Falcon key, computed by the converter contract in a free read call. */
export const nttKeyOf = (d: Deployment, seed: Hex): Promise<Hex> =>
  client.readContract({
    address: d.keyConverter,
    abi: converterAbi,
    functionName: "toNttKey",
    args: [bytesToHex(signerFromSeed(seed).publicKeyCoeffs)],
  })

export async function forgetAccount(d: Deployment) {
  localStorage.removeItem(accountKey(d))
  await keyStore().clear()
}

const converterAbi = [
  {
    type: "function",
    name: "toNttKey",
    stateMutability: "pure",
    inputs: [{ name: "coeffKey", type: "bytes" }],
    outputs: [{ name: "", type: "bytes" }],
  },
] as const

export type OnboardStage = "key" | "register" | "deploy"

/** Converts this browser's Falcon key to the verifier's NTT form (free eth_call) and asks the onboarding service to deploy its account. */
export async function createAccount(d: Deployment, onStage: (stage: OnboardStage) => void = () => {}): Promise<Address> {
  onStage("key")
  const seed = await ensureSeed()
  onStage("register")
  const pubkey = await nttKeyOf(d, seed)
  const expected = accountAddress(d.accountCode, d.verifier, pubkey)
  onStage("deploy")
  const res = await fetch(`${API_BASE}/api/onboard`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pubkey }),
  })
  const body = (await res.json().catch(() => ({}))) as { account?: Address; error?: string }
  if (!res.ok || !body.account) throw new Error(body.error ?? `onboarding failed (${res.status})`)
  if (!isAddressEqual(body.account, expected)) throw new Error(`onboarding returned ${body.account}, expected ${expected}`)
  localStorage.setItem(accountKey(d), expected)
  return expected
}

export interface Balances {
  eth: bigint
  usdc: bigint
  nonce: number
}

export async function readBalances(d: Deployment, who: Address): Promise<Balances> {
  const [eth, usdc, nonce] = await Promise.all([
    client.getBalance({ address: who }),
    client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [who] }),
    client.getTransactionCount({ address: who }),
  ])
  return { eth, usdc, nonce }
}

export const usdcBalance = (d: Deployment, who: Address) =>
  client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [who] })

export type { Call, FrameLabel }

export type Scenario = "send" | "tamper" | "underpay"

/** Built and Falcon-signed, not yet co-signed by the sponsor. */
export interface Prepared {
  tx: FrameTx
  fee: bigint
  signMs: number
  frames: FrameLabel[]
}

/**
 * Fee caps. Daisugi's base fee sits around 7 wei, so 0.02 gwei leaves plenty of headroom; the sponsor charges for the
 * maximum, so these also set the USDC fee.
 */
const FEE_CAPS = { maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1_000_000n }

export interface CallOptions {
  /** One EIP-8141 atomic batch: if any call reverts, they all do. */
  atomic?: boolean
}

/** The sponsor's quote depends only on the frames' gas limits and the fee caps, so nothing is signed. */
export const estimateFee = (d: Deployment, account: Address, calls: Call[], opts: CallOptions = {}): bigint =>
  buildWalletTx({ ...txBase(d, account, 0n), calls, atomic: opts.atomic }).fee

const txBase = (d: Deployment, account: Address, nonce: bigint) => ({
  chainId: BigInt(d.chainId),
  account,
  sponsor: d.sponsor,
  usdc: d.usdc,
  nonce,
  ...FEE_CAPS,
  usdcPerEth: BigInt(d.usdcPerEth),
})

export const usdcPayment = (d: Deployment, recipient: Address, amount: bigint): Call => ({
  to: d.usdc,
  data: erc20Transfer(recipient, amount),
  label: "Payment",
  gas: defaultGas.transfer,
})

/** Builds and Falcon-signs a transaction for `calls`. The stress-test scenarios break it in one specific way. */
export async function prepareCalls(
  d: Deployment,
  account: Address,
  calls: Call[],
  scenario: Scenario = "send",
  opts: CallOptions = {},
): Promise<Prepared> {
  const nonce = BigInt(await client.getTransactionCount({ address: account, blockTag: "pending" }))
  const base = { ...txBase(d, account, nonce), atomic: opts.atomic }
  const quoted = buildWalletTx({ ...base, calls })
  const { tx, fee, frames } = scenario === "underpay" ? buildWalletTx({ ...base, calls, feeOverride: quoted.fee / 10n }) : quoted
  const falcon = await signer()
  const started = performance.now()
  let signed = await signFalcon(tx, (digest) => falcon.sign(digest))
  const signMs = performance.now() - started
  if (scenario === "tamper") {
    const sig = hexToBytes(signed.signatures[0].signature)
    sig[100] ^= 0x01
    signed = { ...signed, signatures: signed.signatures.map((s, i) => (i === 0 ? { ...s, signature: bytesToHex(sig) } : s)) }
  }
  return { tx: signed, fee, signMs, frames }
}

/** A step that can refuse the transaction: the sponsor's co-signature, then the node's mempool. */
export type Gate = { ok: true } | { ok: false; reason: string }

/** Asks api/sponsor to co-sign. On success the transaction is complete and has its final hash. */
export async function sponsor(p: Prepared): Promise<{ gate: Gate; tx?: FrameTx; hash?: Hex }> {
  try {
    const res = await fetch(`${API_BASE}/api/sponsor`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx: encodeTx(p.tx) }),
    })
    const body = (await res.json().catch(() => ({}))) as { signature?: Hex; error?: string }
    if (!res.ok || !body.signature) return { gate: { ok: false, reason: body.error ?? `the sponsor answered ${res.status}` } }
    const tx = withSponsorSignature(p.tx, body.signature)
    return { gate: { ok: true }, tx, hash: frameTxHash(tx) }
  } catch (e) {
    return { gate: { ok: false, reason: `couldn't reach the sponsor: ${(e as Error).message}` } }
  }
}

/** Sends to Daisugi's public mempool, which runs both VERIFY frames before admitting it. */
export async function submit(tx: FrameTx): Promise<Gate> {
  try {
    await sendFrameTx(NODE_RPC, tx)
    return { ok: true }
  } catch (e) {
    const message = e instanceof RpcError ? e.message : String((e as Error)?.message ?? e)
    return { ok: false, reason: explainRejection(message) }
  }
}

export interface Inclusion {
  block: bigint
  frameGas: bigint[]
  /** Every frame succeeded. A failed SENDER frame (or an atomic batch it belongs to) still leaves the tx included. */
  ok: boolean
}

/** Waits for the receipt; resolves to null if the transaction is still not in a block after `timeoutMs`. */
export async function inclusion(hash: Hex, timeoutMs = 180_000): Promise<Inclusion | null> {
  const r = await waitForReceipt(NODE_RPC, hash, timeoutMs).catch(() => null)
  if (!r) return null
  const frames = r.frameReceipts ?? []
  return {
    block: BigInt(r.blockNumber),
    frameGas: frames.map((f) => BigInt(f.gasUsed)),
    ok: r.status === "0x1" && frames.every((f) => f.status === "0x1"),
  }
}
