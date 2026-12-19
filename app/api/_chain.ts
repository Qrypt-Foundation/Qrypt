import { deployment } from "../../packages/protocol/src/deployment.js"
import { network } from "../../packages/protocol/src/networks.js"
import { createPublicClient, http, type Address } from "viem"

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
