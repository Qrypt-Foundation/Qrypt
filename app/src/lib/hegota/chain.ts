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
  RpcRequestError,
  slice,
  toHex,
  type Address,
  type Hex,
} from "viem"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import { checkNetwork } from "../../../../packages/protocol/src/profiles"
import {
  ERC1271_MAGIC,
  EVENT_V3,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  decodeSigner,
  isValidSignatureCalldata,
} from "../../../../packages/protocol/src/hegota-account"
import { endpoint, read } from "./rpc"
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
  const [chain, origin, tip, deployer] = await Promise.all([
    read<Hex>("eth_chainId"),
    block("0x0"),
    block("latest"),
    read<Hex>("eth_getCode", hegota.deployer, "latest"),
  ])
  checkNetwork(hegota, chain, origin.hash)
  if (
    !tip ||
    !Number.isFinite(Number(tip.timestamp)) ||
    Math.abs(Date.now() / 1000 - Number(tip.timestamp)) > 120
  )
    throw Error("Hegotá head is stale. Payments paused.")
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

export const isAccountCode = (code: Hex) =>
  code.toLowerCase() === RUNTIME_V3.toLowerCase()

/** The v3 account's current key: the raw 40-byte key `signer()` returns, which must be a leanSPHINCS key. */
export async function signerOf(address: Address, tag: Hex, answer = call(address, SIGNER_CALLDATA, tag)) {
  let current
  try {
    current = decodeSigner(await answer)
  } catch {
    throw Error("Could not read the account's signing key.")
  }
  if (current.verifier !== LEANSPHINCS_VERIFIER)
    throw Error("This account no longer uses a leanSPHINCS key.")
  return current.key
}

export async function isApproved(
  address: Address,
  digest: Hex,
  tag: Hex | "latest" = "latest"
) {
  const out = await call(address, isValidSignatureCalldata(digest), tag)
  return out.slice(0, 10) === ERC1271_MAGIC
}

/** One v3 account at one block. It has no code until its first payment; a deployed account must run exactly the v3 runtime. */
export async function accountState(address: Address, tip: Block) {
  const tag = tip.number
  // Asked for before it is known to have a key, so that everything travels in one request.
  const signer = call(address, SIGNER_CALLDATA, tag)
  signer.catch(() => undefined)
  const [code, funds, nonce, assets] = await Promise.all([
    read<Hex>("eth_getCode", address, tag),
    read<Hex>("eth_getBalance", address, tag),
    read<Hex>("eth_getTransactionCount", address, tag),
    holdings(address, tag),
  ])
  const active = isAccountCode(code)
  if (code !== "0x" && !active)
    throw Error("Unexpected code at this account. Signing disabled.")
  return {
    active,
    // Deployment leaves the nonce at 1, and the first transaction is built before it.
    nonce: active ? BigInt(nonce) : 1n,
    funds: BigInt(funds),
    signer: active ? await signerOf(address, tag, signer) : null,
    holdings: assets,
    base: BigInt(tip.baseFeePerGas),
    block: Number(tag),
  }
}
export type AccountState = Awaited<ReturnType<typeof accountState>>

const reverted = (e: Error) => /revert/i.test(e.message)

/**
 * viem reads (swap quotes) through the same relay as everything else. viem asks again after an error without a code, which
 * suits a lost request. A revert is the node's answer, so it gets the code that viem takes as final.
 */
export const client = createPublicClient({
  transport: custom({
    request: ({ method, params }) =>
      read(method, ...((params as unknown[]) ?? [])).catch((e: Error) => {
        if (!reverted(e)) throw e
        throw new RpcRequestError({ body: { method, params }, error: { code: 3, message: e.message }, url: endpoint })
      }),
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
  // The relay takes at most 1,000 blocks per eth_getLogs.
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

/**
 * How often an account has rotated its key, at least: its `SignerRotated` events, newest first, until `most` are found, the
 * chain ends, `ms` pass, or it has looked back about eleven days. Every read is a call to the relay. A read that fails ends
 * it too, since this only says where to look first.
 */
const MAX_BATCHES = 10
export async function rotations(address: Address, head: number, most: number, ms = 15_000) {
  const end = Date.now() + ms
  let found = 0
  const batch = 8 * LOG_WINDOW
  const oldest = Math.max(0, head - MAX_BATCHES * batch + 1)
  for (let to = head; to >= oldest && found < most && Date.now() < end; to -= batch) {
    const windows = Array.from({ length: 8 }, (_, i) => to - i * LOG_WINDOW).filter((n) => n >= 0)
    const logs = await Promise.all(
      windows.map((n) =>
        read<Log[]>("eth_getLogs", {
          address,
          topics: [EVENT_V3.SignerRotated],
          fromBlock: toHex(Math.max(0, n - LOG_WINDOW + 1)),
          toBlock: toHex(n),
        })
      )
    ).catch(() => null)
    if (!logs) break
    found += logs.flat().filter((l) => !l.removed).length
  }
  return found
}

/** execution-apis #907. Clients that predate it report only `status`. */
export type FrameOutcome = "succeeded" | "rolledBack" | "failed" | "skipped"
export type Receipt = {
  transactionHash: Hex
  blockHash: Hex
  blockNumber: Hex
  status: Hex
  payer?: Address
  frameReceipts?: { status: Hex; outcome?: FrameOutcome }[]
  gasUsed: Hex
  effectiveGasPrice?: Hex
}
/** A frame took effect: its `outcome` when the node reports one, else its status. */
export const frameSucceeded = (f: { status: Hex; outcome?: FrameOutcome }) =>
  f.outcome ? f.outcome === "succeeded" : Number(f.status) === 1
export const receipt = (hash: Hex) =>
  read<Receipt | null>("eth_getTransactionReceipt", hash)

/** Contracts whose balances are read, at most; the rest are named without one. */
const MAX_OTHERS = 12
/**
 * Tokens Qrypt does not list that sent a Transfer to `address` in the last 10,000 blocks and still leave a balance. They
 * are what a replaced recovery phrase leaves behind. One whose balance could not be read is named with a null balance. A
 * contract that answers, but not like an ERC-20, is skipped.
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
  const contracts = [...seen.values()]
  const unread = (contract: Address): Left => ({ address: contract, symbol: "token", decimals: 0, balance: null })
  let turn: Promise<unknown> = Promise.resolve()
  /**
   * What a contract answers: "0x" when it reverts, null when no answer came. Any other error is the node's, such as one that
   * lags, and taking it for the contract's would leave a token out unseen. One that hangs fails the request its read shares
   * with the others, so a read without an answer goes once more, alone.
   */
  const ask = async (contract: Address, data: Hex) => {
    const once = () => call(contract, data, toHex(head)).catch((e) => (reverted(e) ? "0x" : null))
    const answer = await once()
    if (answer !== null) return answer
    const again = turn.then(once)
    turn = again
    return again
  }
  const look = async (contract: Address, balance: Hex | null): Promise<Left | null> => {
    if (balance === null) return unread(contract)
    if (!/^0x[0-9a-f]{64}$/i.test(balance) || BigInt(balance) === 0n) return null
    const [name, places] = await Promise.all(
      (["symbol", "decimals"] as const).map((functionName) =>
        ask(contract, encodeFunctionData({ abi: erc20Abi, functionName }))
      )
    )
    // Without its decimals the balance would read as another amount.
    if (places === null) return unread(contract)
    let symbol = ""
    try {
      symbol = decodeAbiParameters([{ type: "string" }], name ?? "0x")[0]
    } catch {
      /* Not a string: it goes without a name. */
    }
    const decimals = Number(places)
    return {
      address: contract,
      symbol: symbol.slice(0, 12) || "token",
      decimals: Number.isSafeInteger(decimals) && decimals <= 36 ? decimals : 18,
      balance: BigInt(balance),
    }
  }
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] })
  // All of them before any name is asked for, or a balance read again would share its request with those.
  const balances = await Promise.all(contracts.slice(0, MAX_OTHERS).map((contract) => ask(contract, data)))
  const looked = await Promise.all(balances.map((balance, i) => look(contracts[i], balance)))
  return [...looked.filter((t) => t !== null), ...contracts.slice(MAX_OTHERS).map(unread)]
}
