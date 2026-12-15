import deployment from "../../deployments/705632405.json" with { type: "json" }
import { createPublicClient, http, type Address } from "viem"

/** The Hegotá devnet-0 deployment the API serves, and the node it talks to. */
export const chain = {
  chainId: BigInt(deployment.chainId),
  rpc: process.env.QPAY_NODE_RPC ?? deployment.rpc,
  explorer: deployment.explorer,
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
