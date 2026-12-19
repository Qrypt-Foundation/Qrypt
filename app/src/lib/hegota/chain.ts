import {
  createPublicClient,
  custom,
  decodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  getAddress,
  keccak256,
  pad,
  parseAbi,
  slice,
  toHex,
  type Address,
  type Hex,
} from "viem"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import { checkNetwork } from "../../../../packages/protocol/src/profiles"
import { LEANSPHINCS_VERIFIER } from "../../../../packages/protocol/src/hegota-account"
import {
  RUNTIME_V2,
  SELECTOR,
  ERC1271_MAGIC,
} from "../../../../packages/protocol/src/hegota-account/v2"
import { read } from "./rpc"
import { ETH_LOGGER, amount, token, tokens } from "./assets"
import type { Left } from "../wallet/intents"

export type Block = {
  number: Hex
  hash: Hex
  timestamp: Hex
  baseFeePerGas: Hex
}
export const block = (tag: string) =>
  read<Block>("eth_getBlockByNumber", tag, false)

/** Chain ID, genesis, head freshness and the CREATE2 deployer, checked before every build and again before signing. */
export async function head() {
  const [chain, origin, tip] = await Promise.all([
    read<Hex>("eth_chainId"),
    block("0x0"),
    block("latest"),
  ])
  checkNetwork(hegota, chain, origin.hash)
  if (
    !tip ||
    !Number.isFinite(Number(tip.timestamp)) ||
    Math.abs(Date.now() / 1000 - Number(tip.timestamp)) > 120
  )
    throw Error("Hegotá head is stale. Payments paused.")
  const deployer = await read<Hex>("eth_getCode", hegota.deployer, tip.number)
  if (keccak256(deployer) !== hegota.deployerHash)
    throw Error("Hegotá deployer mismatch.")
  return tip
}

export const call = (to: Address, data: Hex, tag: Hex | "latest" = "latest") =>
  read<Hex>("eth_call", { to, data }, tag)

/** Every supported token's balance; null where the read failed, so ETH still works. */
export function holdings(address: Address, tag: Hex) {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [address],
  })
  return Promise.all(
    tokens.map(async (asset) => {
      try {
        const result = await call(asset.address, data, tag)
        if (/^0x[0-9a-f]{64}$/i.test(result))
          return { ...asset, balance: BigInt(result) }
      } catch {
        /* Keep ETH payments available when a token read fails. */
      }
      return { ...asset, balance: null }
    })
  )
}

/** The v2 account's current signer, `signer() returns (address verifier, bytes32 keyHash)`. */
export async function signerOf(address: Address, tag: Hex) {
  const out = await call(address, SELECTOR.signer, tag)
  if (!/^0x[0-9a-f]{128}$/i.test(out))
    throw Error("Could not read the account's signing key.")
  const verifier = getAddress(slice(out, 12, 32))
  if (verifier.toLowerCase() !== LEANSPHINCS_VERIFIER)
    throw Error("This account no longer uses a leanSPHINCS key.")
  return slice(out, 32, 64).toLowerCase() as Hex
}

export async function isApproved(
  address: Address,
  digest: Hex,
  tag: Hex | "latest" = "latest"
) {
  const data = encodeFunctionData({
    abi: parseAbi([
      "function isValidSignature(bytes32,bytes) view returns (bytes4)",
    ]),
    functionName: "isValidSignature",
    args: [digest, "0x"],
  })
  return (await call(address, data, tag)).slice(0, 10) === ERC1271_MAGIC
}

/** One v2 account at one block. A deployed account must run the v2 runtime. */
export async function accountState(address: Address, tip: Block) {
  const tag = tip.number
  const [code, funds, nonce, assets] = await Promise.all([
    read<Hex>("eth_getCode", address, tag),
    read<Hex>("eth_getBalance", address, tag),
    read<Hex>("eth_getTransactionCount", address, tag),
    holdings(address, tag),
  ])
  const active = code === RUNTIME_V2
  if (code !== "0x" && !active)
    throw Error("Unexpected code at this account. Signing disabled.")
  return {
    active,
    nonce: BigInt(nonce),
    funds: BigInt(funds),
    keyHash: active ? await signerOf(address, tag) : null,
    holdings: assets,
    base: BigInt(tip.baseFeePerGas),
    block: Number(tag),
  }
}
export type AccountState = Awaited<ReturnType<typeof accountState>>

/** A v1 account (the first Hegotá release): ETH only, its key inlined in the code. */
export async function legacyState(address: Address, runtime: Hex, tip: Block) {
  const tag = tip.number
  const [code, funds, nonce] = await Promise.all([
    read<Hex>("eth_getCode", address, tag),
    read<Hex>("eth_getBalance", address, tag),
    read<Hex>("eth_getTransactionCount", address, tag),
  ])
  const active = code !== "0x"
  if (
    (active && code.toLowerCase() !== runtime.toLowerCase()) ||
    active !== BigInt(nonce) > 0n
  )
    throw Error("Unexpected code or nonce at your earlier account.")
  return {
    active,
    nonce: BigInt(nonce),
    funds: BigInt(funds),
    base: BigInt(tip.baseFeePerGas),
    block: Number(tag),
  }
}

/** viem reads (swap quotes) through the same relay as everything else. */
export const client = createPublicClient({
  transport: custom({
    request: ({ method, params }) =>
      read(method, ...((params as unknown[]) ?? [])),
  }),
})

type Log = {
  address: Address
  topics: Hex[]
  data: Hex
  blockNumber: Hex
  transactionHash: Hex
  logIndex: Hex
  removed?: boolean
}
/** ETH (EIP-7708) and token transfers in and out over the last 10,000 blocks, newest first. */
const LOG_WINDOW = 1000
const LOG_DEPTH = 10_000

export async function recentTransfers(address: Address, head: number) {
  const event = keccak256(toHex("Transfer(address,address,uint256)"))
  const owner = pad(address).toLowerCase()
  const sources = [ETH_LOGGER, ...tokens.map((t) => t.address)]
  // The devnet RPC scans at most 1,000 blocks per eth_getLogs.
  const windows: { fromBlock: Hex; toBlock: Hex }[] = []
  for (let to = head; to >= 0 && to > head - LOG_DEPTH; to -= LOG_WINDOW)
    windows.push({
      fromBlock: toHex(Math.max(0, to - LOG_WINDOW + 1)),
      toBlock: toHex(to),
    })
  const pairs = await Promise.all(
    windows.flatMap((range) =>
      [
        [event, owner],
        [event, null, owner],
      ].map((topics) =>
        read<Log[]>("eth_getLogs", { address: sources, topics, ...range })
      )
    )
  )
  const seen = new Set<string>()
  return pairs
    .flat()
    .sort(
      (a, b) =>
        Number(b.blockNumber) - Number(a.blockNumber) ||
        Number(b.logIndex) - Number(a.logIndex)
    )
    .flatMap((log) => {
      const id = log.transactionHash + "." + log.logIndex
      if (
        seen.has(id) ||
        log.removed ||
        log.topics.length !== 3 ||
        log.topics[0] !== event
      )
        return []
      if (!log.topics.slice(1).some((t) => t.toLowerCase() === owner)) return []
      seen.add(id)
      const outgoing = log.topics[1].toLowerCase() === owner
      const eth = log.address.toLowerCase() === ETH_LOGGER
      return [
        {
          id,
          hash: log.transactionHash,
          block: Number(log.blockNumber),
          other: getAddress(slice(log.topics[outgoing ? 2 : 1], 12)),
          outgoing,
          label: amount(BigInt(log.data), eth ? undefined : token(log.address)),
        },
      ]
    })
    .slice(0, 50)
}

export type Receipt = {
  transactionHash: Hex
  blockHash: Hex
  blockNumber: Hex
  status: Hex
  payer?: Address
  frameReceipts?: { status: Hex }[]
  gasUsed: Hex
  effectiveGasPrice?: Hex
}
export const receipt = (hash: Hex) =>
  read<Receipt | null>("eth_getTransactionReceipt", hash)

/**
 * Tokens Qrypt does not list that sent a Transfer to `address` in the last 10,000 blocks and still leave a balance. They
 * are what a replaced recovery phrase leaves behind. Anything that does not answer like an ERC-20 is skipped.
 */
export async function otherHoldings(address: Address, head: number) {
  const event = keccak256(toHex("Transfer(address,address,uint256)"))
  const owner = pad(address).toLowerCase()
  const windows: { fromBlock: Hex; toBlock: Hex }[] = []
  for (let to = head; to >= 0 && to > head - LOG_DEPTH; to -= LOG_WINDOW)
    windows.push({
      fromBlock: toHex(Math.max(0, to - LOG_WINDOW + 1)),
      toBlock: toHex(to),
    })
  const logs = (
    await Promise.all(
      windows.map((range) =>
        read<Log[]>("eth_getLogs", { topics: [event, null, owner], ...range })
      )
    )
  ).flat()
  const known = [ETH_LOGGER, ...tokens.map((t) => t.address)]
  const seen = new Map<string, Address>()
  for (const log of logs)
    if (
      !log.removed &&
      log.topics.length === 3 &&
      !known.some((k) => isAddressEqual(k, log.address))
    )
      seen.set(log.address.toLowerCase(), getAddress(log.address))
  const found: Left[] = []
  for (const contract of [...seen.values()].slice(0, 12)) {
    try {
      const balance = BigInt(
        await call(
          contract,
          encodeFunctionData({
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [address],
          })
        )
      )
      if (balance === 0n) continue
      const text = async (name: "symbol" | "decimals") =>
        call(contract, encodeFunctionData({ abi: erc20Abi, functionName: name }))
      const symbol = await text("symbol")
        .then((r) => decodeAbiParameters([{ type: "string" }], r)[0])
        .catch(() => "")
      const decimals = await text("decimals")
        .then((r) => Number(BigInt(r)))
        .catch(() => 18)
      found.push({
        address: contract,
        symbol: symbol.slice(0, 12) || "token",
        decimals: Number.isSafeInteger(decimals) && decimals <= 36 ? decimals : 18,
        balance,
      })
    } catch {
      /* Not an ERC-20 that answers. */
    }
  }
  return found
}
