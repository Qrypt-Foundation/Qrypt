import { BaseError, RpcRequestError, createPublicClient, defineChain, erc20Abi, http, keccak256, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { deployment } from "../../packages/protocol/src/deployment.js"
import { TIP_WEI } from "../../packages/protocol/src/hegota-account/tx-v3.js"
import { network, networkLabel } from "../../packages/protocol/src/networks.js"

/** The active Hegotá network's deployment the API serves, and the node it talks to. */
export const chain = {
  chainId: network.chainId,
  rpc: process.env.QPAY_NODE_RPC ?? network.rpc,
  explorer: network.explorer,
  usdc: deployment.usdc as Address,
  /** The sponsor EOA's address. `SPONSOR_KEY` must be its key. */
  sponsor: deployment.sponsor as Address,
  /** The onboarding EOA's address. `ONBOARD_KEY` must be its key. */
  onboard: deployment.onboard as Address,
  /** USDC base units per 1 ETH. */
  usdcPerEth: BigInt(deployment.usdcPerEth),
  tokens: deployment.tokens as { address: Address; name: string; symbol: string; decimals: number }[],
}

/** Short timeouts: a node that does not answer must not hold a function open. */
const transport = http(chain.rpc, { timeout: 8_000, retryCount: 1 })

/** The API's only RPC client. */
export const client = createPublicClient({
  transport,
  chain: defineChain({
    id: Number(chain.chainId),
    name: networkLabel,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [chain.rpc] } },
  }),
})

/** Whether `account` has code yet. */
export const hasCode = async (account: Address, blockNumber?: bigint) => ((await client.getCode({ address: account, blockNumber })) ?? "0x") !== "0x"
/** Costs a transaction to bring about, unlike a key: the account exists, or holds test USDC before its first payment. */
export const stands = async (account: Address, deployed: boolean) => deployed || (await usdcOf(account)) > 0n
export const usdcOf = (account: Address, blockNumber?: bigint) => client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account], blockNumber })

export interface Call {
  to: Address
  value?: bigint
  data?: Hex
  gas: bigint
}
/** The most the EOA pays per gas: twice the base fee plus the tip. */
export const eoaPrice = (baseFee: bigint) => 2n * baseFee + TIP_WEI

export interface Signed {
  raw: Hex
  hash: Hex
  nonce: number
  /** The most its gas can cost, in wei. */
  gasWei: bigint
}

/**
 * The nonce after the last one this instance used per EOA, and when. The public RPC spreads calls over many nodes and caches
 * reads for seconds, so right after a send the pending count can still miss it. After a minute the node is right again.
 */
const used = new Map<Address, { next: number; at: number }>()
const NONCE_MS = 60_000
export const spendNonce = (key: Hex, nonce: number) => void used.set(privateKeyToAccount(key).address, { next: nonce + 1, at: Date.now() })

/**
 * Refuses to spend on a node of another network, such as one that QPAY_NODE_RPC still names after a switch, or a network that
 * was started over under its old chain ID. One read for each instance. A failed one is tried again the next time.
 */
let checked: Promise<void> | undefined
const onOurNetwork = () =>
  (checked ??= client.request({ method: "eth_getBlockByNumber", params: ["0x0", false] }).then((first) => {
    if (first?.hash !== network.genesisHash) throw Error(`the node is not on ${network.name}: its first block is ${first?.hash}`)
  })).catch((err) => {
    checked = undefined
    throw err
  })

/**
 * Signs `calls` as the EOA's next EIP-1559 transactions, without sending them, so their hashes can be recorded first.
 * `state` is what the caller already knows of the chain.
 */
export async function signNext(key: Hex, calls: Call[], state?: { baseFee: bigint; pending: number }): Promise<Signed[]> {
  const account = privateKeyToAccount(key)
  await onOurNetwork()
  const { baseFee, pending } = state ?? (await chainFor(account.address))
  const mine = used.get(account.address)
  const nonce = mine && Date.now() - mine.at < NONCE_MS ? Math.max(pending, mine.next) : pending
  const maxFeePerGas = eoaPrice(baseFee)
  return Promise.all(
    calls.map(async (call, i) => {
      const raw = await account.signTransaction({ ...call, type: "eip1559", chainId: Number(chain.chainId), nonce: nonce + i, maxFeePerGas, maxPriorityFeePerGas: TIP_WEI })
      return { raw, hash: keccak256(raw), nonce: nonce + i, gasWei: call.gas * maxFeePerGas }
    }),
  )
}

/** What `signNext` needs of the chain. */
export async function chainFor(address: Address) {
  const [block, pending] = await Promise.all([client.getBlock(), client.getTransactionCount({ address, blockTag: "pending" })])
  return { baseFee: block.baseFeePerGas ?? 0n, pending }
}

/** Broadcasts a signed transaction. A node that has it already is a success. */
export async function broadcast(raw: Hex): Promise<void> {
  try {
    await client.request({ method: "eth_sendRawTransaction", params: [raw] }, { retryCount: 0 })
  } catch (err) {
    if (!/already ?known|already imported|\bknown transaction/i.test((err as Error).message)) throw err
  }
}

/** The node answered and said no, so the transaction is not out. After a timeout or a broken connection it may be. */
export const refused = (err: unknown) => err instanceof BaseError && Boolean(err.walk((e) => e instanceof RpcRequestError))
/** An error in one line for the log, in the node's words when it has any. Never for a response. */
export const reason = (err: unknown) => ((err instanceof BaseError && err.details) || (err as Error).message).split("\n")[0]
/**
 * The nonce went to another instance's transaction first: note it with `spendNonce` and sign again. A busy node that finds the
 * tip too low says "underpriced" as well, and one that sees a gap talks of the nonce. Neither means that the nonce is used, and
 * stepping past it would leave a gap behind which nothing lands. So only the words that do mean it count. The public RPC fronts
 * nodes of several clients.
 */
export const nonceTaken = (err: unknown) => refused(err) && /nonce.*too.low|old ?nonce|replac/i.test(reason(err))
/** How long to go on with that. Another instance that grants a group of new wallets takes one nonce after another for seconds. */
export const NONCE_RACE_MS = 15_000

/** The block that holds a transaction, or null. */
export const blockOf = (hash: Hex): Promise<bigint | null> =>
  client.request({ method: "eth_getTransactionReceipt", params: [hash] }).then((r) => r && BigInt(r.blockNumber))
export const hasReceipt = (hash: Hex): Promise<boolean> => blockOf(hash).then((at) => at !== null)
