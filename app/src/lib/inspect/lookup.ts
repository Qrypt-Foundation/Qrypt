import { endpoint } from "../hegota/rpc"
import { hegotaHashes } from "../../../../packages/protocol/src/hegota"
import { hegota, rebuildHegota, type HegotaRpcTx } from "../../../../packages/protocol/src/hegota-network"
import { network } from "../../../../packages/protocol/src/networks"
import { decodeHegotaTx, decodeDaisugi, describeError, REVISIONS } from "./decode"
// Read-only lookup. Four public JSON-RPC reads; nothing is signed or sent.
import { keccak256, isAddressEqual, type Address, type Hex } from "viem"
import { checkNetwork, daisugi } from "../../../../packages/protocol/src/profiles"
import { NODE_RPC } from "@/lib/site"
import { addressLabel, fromDaisugi, LIMITS, type Finding, type Inspected } from "./decode"
import { rebuild, type RpcFrameTx } from "./rpc-tx"

export const READ_METHODS = [
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getTransactionByHash",
  "eth_getTransactionReceipt",
] as const
type Method = (typeof READ_METHODS)[number]

/** The Daisugi hashes come from scripts/verify-lean-execution.ts and the offline archive; those on devnet-1 from spikes/hegota-live/p8-v3-shapes.ts. */
const ALL_EXAMPLES = [
  {
    hash: "0x330421a75a3c85adf457ae196f5f0e967029509b807190e85a1995728bc28cab" as Hex,
    network: "hegota",
    devnet: "devnet-1",
    label: "Payment with no ETH",
    description: "The gas station covered the fee and was repaid in test USDC. Block 8265.",
  },
  {
    hash: "0xc0cf5401cccd0211a3f28f06724cad5b1ee6602a929109b24ce51b94c4f8d40a" as Hex,
    network: "hegota",
    devnet: "devnet-1",
    label: "Key rotation",
    description: "The account moves to a new key and keeps its address. Block 8273.",
  },
  {
    hash: "0x418d3208675ca6dec56011bf4c0a9ba2d702c2ad57e969c0a1fd0ebf4d36edd3" as Hex,
    network: "hegota",
    devnet: "devnet-0",
    label: "Qrypt first payment",
    description: "Deploys the account and pays from it in one transaction. Block 3124.",
  },
  {
    hash: "0x4188cdb635b23552cb5921013a273adb0d5c7f061dcebe49e310e491f3a3e7a8" as Hex,
    network: "hegota",
    devnet: "devnet-0",
    label: "Hegotá payment",
    description: "Native leanSPHINCS proof in block 3000. Public network example.",
  },
  {
    hash: "0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050" as Hex,
    network: "daisugi",
    label: "Atomic rollback (Daisugi)",
    description: "Expired swap reverts its approve and authorize frames. Only fee and nonce spent.",
  },
  {
    hash: "0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16" as Hex,
    network: "daisugi",
    label: "Sponsored payment (Daisugi)",
    description: "Sponsor EOA pays gas and is repaid in USDC within the same transaction.",
  },
] as const

/** A Hegotá example is a transaction of one devnet, so it is offered only while that devnet is the active network. */
export const EXAMPLES = ALL_EXAMPLES.filter((e) => !("devnet" in e) || e.devnet === network.name)

const TIMEOUT_MS = 15_000
const MAX_RESPONSE_CHARS = 512 * 1024

async function read<T>(method: Method, params: unknown[], signal?: AbortSignal, url = NODE_RPC): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
  })
  const text = await res.text()
  if (text.length > MAX_RESPONSE_CHARS) throw Error(`${method} response is larger than the page accepts.`)
  let body: { result?: T; error?: { message?: string } }
  try {
    body = JSON.parse(text)
  } catch {
    throw Error(`${method}: node answered HTTP ${res.status} without JSON.`)
  }
  if (body.error) throw Error(`${method}: ${body.error.message ?? "node error"}`)
  return body.result as T
}

interface RpcReceipt {
  transactionHash: Hex
  blockNumber: Hex
  blockHash: Hex
  status: Hex
  gasUsed: Hex
  effectiveGasPrice?: Hex
  payer?: Address
  frameReceipts?: {
    status: Hex
    outcome?: FrameResult
    gasUsed: Hex | Hex[]
    executionGasUsed?: Hex
    stateGasUsed?: Hex
    logs: unknown[]
  }[]
  logs: unknown[]
}
interface RpcBlock {
  hash: Hex
  number: Hex
  timestamp: Hex
  baseFeePerGas?: Hex
}

/** execution-apis #907. Older clients report only a status. */
export type FrameResult = "succeeded" | "rolledBack" | "failed" | "skipped"
const RESULTS: FrameResult[] = ["succeeded", "rolledBack", "failed", "skipped"]

export interface FrameOutcome {
  /** 1 when the frame took effect: `outcome` is "succeeded" when the node reports one. */
  status: 0 | 1
  outcome?: FrameResult
  gasUsed: bigint
  executionGasUsed?: bigint
  stateGasUsed?: bigint
  logs: number
}

export interface Receipt {
  status: 0 | 1
  gasUsed: bigint
  effectiveGasPrice?: bigint
  fee?: bigint
  payer?: Address
  frames: FrameOutcome[]
  logs: number
  block: { number: number; hash: Hex; timestamp: bigint; baseFee?: bigint }
}

export interface Live {
  archived?: boolean
  hash: Hex
  tx: Inspected
  /** The rebuilt envelope hashes to the requested hash, so the decoded fields are the ones it names. */
  rebuiltMatches: boolean
  raw: Hex
  receipt?: Receipt
}

/** Shared across lookups, so it ignores any one lookup's abort signal. */
let genesisChecked: Promise<void> | undefined
function checkChain() {
  genesisChecked ??= Promise.all([
    read<Hex>("eth_chainId", []),
    read<RpcBlock>("eth_getBlockByNumber", ["0x0", false]),
  ]).then(([chain, genesis]) => checkNetwork(daisugi, chain, genesis?.hash))
  return genesisChecked.catch((e) => {
    genesisChecked = undefined
    throw e instanceof Error && /Wrong network/.test(e.message)
      ? Error("The RPC is not Daisugi devnet-0 (chain ID or genesis mismatch).")
      : e
  })
}

const bit = (h: Hex) => (BigInt(h) === 1n ? 1 : 0)

/** A node on devnet-1's rules names a frame transaction by its signature hash. One that uses the payload hash still decodes. */
function inspectHegota(json: HegotaRpcTx, hash: Hex) {
  let rebuilt: ReturnType<typeof rebuildHegota>
  try {
    rebuilt = rebuildHegota(json)
  } catch (e) {
    throw Error(`The node returned a transaction that ${REVISIONS.hegota.envelope} does not accept. ${describeError(e)}.`, { cause: e })
  }
  const { txHash, fullHash } = hegotaHashes(rebuilt.tx)
  const inspected = decodeHegotaTx(rebuilt.raw)
  const names = { [txHash]: "transaction", [fullHash]: "payload" } as Record<Hex, "transaction" | "payload" | undefined>
  const named = names[json.hash.toLowerCase() as Hex]
  if (named !== "transaction")
    inspected.findings.unshift({
      title: named ? "This node names the transaction by its payload hash" : "This node names the transaction by another hash",
      detail: named
        ? `EIP-8141 names a frame transaction by its signature hash, ${txHash}. This node uses ${fullHash}, the hash of the exact bytes with their proofs, so a node on the final rules does not find it under that name.`
        : `Its fields give the transaction hash ${txHash}, but the node reports ${json.hash}. The node may run other Hegotá rules, or its JSON may differ from what was signed.`,
      source: "derived",
      tone: named ? "warn" : "bad",
    })
  return { raw: rebuilt.raw, inspected, matches: names[hash] !== undefined }
}

export async function lookup(hash: Hex, signal: AbortSignal, native = false): Promise<Live> {
  if (!native) {
    const { default: archive } = await import("../../../../docs/research/daisugi-archive/archive.json")
    signal.throwIfAborted()
    const record = archive.transactions.find((t) => t.hash === hash.toLowerCase())
    if (record?.raw.startsWith("0x06")) {
      const raw = record.raw as Hex
      const r = record.receipt
      const b = archive.blocks[String(Number(r.blockNumber)) as keyof typeof archive.blocks]
      if (!b || r.blockHash !== b.hash || keccak256(raw) !== record.hash || !b.transactions.includes(record.hash))
        throw Error("Archive integrity mismatch.")
      const gasUsed = BigInt(r.gasUsed),
        effectiveGasPrice = BigInt(r.effectiveGasPrice)
      const live: Live = {
        archived: true,
        hash,
        tx: decodeDaisugi(raw),
        raw,
        rebuiltMatches: true,
        receipt: {
          status: bit(r.status as Hex),
          gasUsed,
          effectiveGasPrice,
          fee: gasUsed * effectiveGasPrice,
          payer: r.payer as Address,
          logs: r.logs.length,
          frames: (r.frameReceipts ?? []).map((f) => ({
            status: bit(f.status as Hex),
            gasUsed: BigInt(f.gasUsed),
            executionGasUsed: BigInt(f.executionGasUsed),
            stateGasUsed: BigInt(f.stateGasUsed),
            logs: f.logIndexes.length,
          })),
          block: {
            number: Number(b.number),
            hash: b.hash as Hex,
            timestamp: BigInt(b.timestamp),
            baseFee: BigInt(b.baseFeePerGas),
          },
        },
      }
      live.tx.findings = [...liveFindings(live), ...live.tx.findings]
      return live
    }
  }
  const query = <T>(method: Method, params: unknown[], s: AbortSignal) =>
    read<T>(method, params, s, native ? endpoint : NODE_RPC)
  if (native) {
    const [chain, g] = await Promise.all([
      query<Hex>("eth_chainId", [], signal),
      query<RpcBlock>("eth_getBlockByNumber", ["0x0", false], signal),
    ])
    checkNetwork(hegota, chain, g.hash)
  } else await checkChain()
  signal.throwIfAborted()
  const [json, rpcReceipt] = await Promise.all([
    query<RpcFrameTx | null>("eth_getTransactionByHash", [hash], signal),
    query<RpcReceipt | null>("eth_getTransactionReceipt", [hash], signal),
  ])
  if (!json)
    throw Error(
      "This network has no transaction with this hash. It may be on another network or dropped from the mempool." +
        (native ? " Hegotá names a transaction by its signature hash, not by the Keccak hash of its bytes." : "")
    )
  if (BigInt(json.type) !== 6n)
    throw Error(`This is a type ${BigInt(json.type)} transaction, not an EIP-8141 frame transaction.`)
  const requested = hash.toLowerCase() as Hex
  const { raw, matches, inspected } = (() => {
    if (native) return inspectHegota(json as unknown as HegotaRpcTx, requested)
    const { tx, raw, matches } = rebuild(json, LIMITS.frames)
    return { raw, matches, inspected: fromDaisugi(tx, raw) }
  })()
  if (json.hash.toLowerCase() !== requested && !(native && matches))
    throw Error("Node returned a different transaction than requested.")
  if (!native)
    inspected.hashes[0] = {
      label: "Transaction hash",
      value: requested,
      source: "node",
      note: matches
        ? "Requested hash. The rebuilt envelope hashes to it."
        : "Requested hash. The rebuilt envelope does not hash to it.",
    }
  const live: Live = { hash, tx: inspected, rebuiltMatches: matches, raw }
  if (rpcReceipt) {
    if (
      rpcReceipt.transactionHash?.toLowerCase() !== json.hash.toLowerCase() ||
      json.blockHash !== rpcReceipt.blockHash ||
      json.blockNumber !== rpcReceipt.blockNumber
    )
      throw Error("Transaction and receipt disagree. Refresh to check for a chain reorganization.")
    const block = await query<RpcBlock>("eth_getBlockByNumber", [rpcReceipt.blockNumber, false], signal)
    if (!block || block.hash !== rpcReceipt.blockHash) throw Error("The receipt's block is no longer canonical. Try again.")
    const gasUsed = BigInt(rpcReceipt.gasUsed)
    const price = rpcReceipt.effectiveGasPrice ? BigInt(rpcReceipt.effectiveGasPrice) : undefined
    const frames: FrameOutcome[] = (rpcReceipt.frameReceipts ?? []).map((f) => {
      // EIP-8141 status 2 is a frame that never ran, because an earlier frame of its atomic batch failed.
      const outcome = RESULTS.includes(f.outcome as FrameResult) ? f.outcome : BigInt(f.status) === 2n ? "skipped" : undefined
      return {
        status: outcome ? (outcome === "succeeded" ? 1 : 0) : bit(f.status),
        outcome,
        gasUsed: Array.isArray(f.gasUsed) ? f.gasUsed.reduce((n, x) => n + BigInt(x), 0n) : BigInt(f.gasUsed),
        executionGasUsed: Array.isArray(f.gasUsed)
          ? BigInt(f.gasUsed[0])
          : f.executionGasUsed
            ? BigInt(f.executionGasUsed)
            : undefined,
        stateGasUsed: Array.isArray(f.gasUsed) ? BigInt(f.gasUsed[1]) : f.stateGasUsed ? BigInt(f.stateGasUsed) : undefined,
        logs: f.logs?.length ?? 0,
      }
    })
    live.receipt = {
      // Frame receipts carry no transaction-level status (EIP-8141); the RPC's is unreliable, so judge by the frames.
      status: frames.length ? (frames.every((f) => f.status === 1) ? 1 : 0) : bit(rpcReceipt.status),
      gasUsed,
      effectiveGasPrice: price,
      fee: price === undefined ? undefined : gasUsed * price,
      payer: rpcReceipt.payer,
      frames,
      logs: rpcReceipt.logs?.length ?? 0,
      block: {
        number: Number(block.number),
        hash: block.hash,
        timestamp: BigInt(block.timestamp),
        baseFee: block.baseFeePerGas ? BigInt(block.baseFeePerGas) : undefined,
      },
    }
  }
  live.tx.findings = [...liveFindings(live), ...live.tx.findings]
  return live
}

function liveFindings({ tx, receipt, rebuiltMatches }: Live): Finding[] {
  const out: Finding[] = []
  if (!rebuiltMatches && tx.revision === "daisugi")
    out.push({
      title: "Rebuilt envelope does not match the hash",
      detail: "The node's JSON re-encodes to different bytes, so some decoded fields may differ from what was signed.",
      source: "derived",
      tone: "bad",
    })
  if (!receipt) {
    out.push({
      title: "No receipt yet",
      detail:
        "The node knows this transaction but has not included it in a block. Statuses and fees appear after inclusion.",
      source: "node",
      tone: "warn",
    })
    return out
  }
  const { frames, payer, status } = receipt
  if (frames.length !== tx.frames.length)
    out.push({
      title: "Frame receipt count differs",
      detail: `${tx.frames.length} frames but ${frames.length} frame receipts.`,
      source: "node",
      tone: "warn",
    })
  if (payer) {
    const sponsored = !isAddressEqual(payer, tx.sender)
    out.push({
      title: sponsored ? "Sponsored by another account" : "Sender paid the fee",
      detail: `The receipt names ${payer}${addressLabel(payer) ? ` (${addressLabel(payer)})` : ""} as payer.`,
      source: "node",
      tone: "neutral",
    })
    if (sponsored) {
      const repay = tx.frames.find(
        (f) => f.mode === 2 && f.call?.raw.name === "transfer" && isAddressEqual(f.call.raw.args[0] as Address, payer)
      )
      if (
        repay &&
        frames[repay.index]?.status === 1 &&
        !tx.batches.some((batch) => batch.includes(repay.index) && batch.some((i) => frames[i]?.status !== 1))
      )
        out.push({
          title: `Frame ${repay.index} appears to repay the sponsor`,
          detail: `A successful SENDER frame calls transfer for ${repay.call!.args[1].value} of ${addressLabel(repay.resolvedTarget) ?? repay.resolvedTarget} to the payer. Check token balances to confirm settlement.`,
          source: "inferred",
          tone: "good",
        })
    }
  }
  for (const batch of tx.batches) {
    if (batch.some((i) => frames[i]?.outcome === "rolledBack")) {
      const failed = batch.filter((i) => frames[i]?.outcome === "failed")
      out.push({
        title: `Atomic batch rolled back: frames ${batch.join(", ")}`,
        detail: `The node reports the batch rolled back${failed.length ? ` after frame ${failed.join(", ")} failed` : ""}, so none of its state changes persist.`,
        source: "node",
        tone: "bad",
      })
      continue
    }
    const failed = batch.filter((i) => frames[i]?.status === 0 && frames[i].outcome !== "skipped")
    const succeeded = batch.filter((i) => frames[i]?.status === 1)
    if (failed.length && succeeded.length)
      out.push({
        title: `Atomic batch rolled back: frames ${batch.join(", ")}`,
        detail: `${failed.length === 1 ? "Frame" : "Frames"} ${failed.join(", ")} reverted. ${succeeded.length === 1 ? `Frame ${succeeded[0]} reports` : `Frames ${succeeded.join(", ")} report`} success in ${succeeded.length === 1 ? "its own receipt" : "their own receipts"}, but EIP-8141 reverts the whole batch, so none of its state changes persist.`,
        source: "inferred",
        tone: "bad",
      })
  }
  for (const f of tx.frames) {
    const deadline = f.call?.raw.name === "execute" ? f.call.raw.args[2] : undefined
    const outcome = frames[f.index]
    if (typeof deadline === "bigint" && outcome?.status === 0 && outcome.outcome !== "skipped" && receipt.block.timestamp > deadline)
      out.push({
        title: `Frame ${f.index} likely failed on its deadline`,
        detail: `The block timestamp ${receipt.block.timestamp} is ${receipt.block.timestamp - deadline}s past the router deadline ${deadline}.`,
        source: "inferred",
        tone: "bad",
      })
  }
  if (status === 0 && receipt.fee !== undefined)
    out.push({
      title: "Included but reverted",
      detail:
        "VERIFY frames passed, so the transaction was included and the payer was charged. Check individual frames and atomic batches for effects that persisted.",
      source: "inferred",
      tone: "warn",
    })
  return out
}
