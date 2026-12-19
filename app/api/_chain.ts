import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from "viem"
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

/** Read-only RPC client for the routes. */
export const client = createPublicClient({ transport: http(chain.rpc) })

const devnet = defineChain({
  id: Number(chain.chainId),
  name: networkLabel,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [chain.rpc] } },
})

/** A wallet client for one of the API's EOAs (sponsor, onboarding). */
export const walletFor = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain: devnet, transport: http(chain.rpc) })

/** EIP-1559 fees for the API's own transactions: twice the base fee plus `TIP_WEI`. */
export async function eoaFees() {
  const block = await client.getBlock()
  return { maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + TIP_WEI, maxPriorityFeePerGas: TIP_WEI, type: "eip1559" as const }
}

/** A nonce another instance took first: read the pending nonce again and resend. */
export const nonceRace = (err: unknown) => /nonce|already known|underpriced/i.test((err as Error).message)
