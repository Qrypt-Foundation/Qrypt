import deployment from "../../deployments/701563864.json" with { type: "json" }
import type { Address, Hex } from "viem"

/** The Daisugi deployment the API serves, and the node it talks to. */
export const chain = {
  chainId: BigInt(deployment.chainId),
  rpc: process.env.QPAY_NODE_RPC ?? deployment.rpc,
  verifier: deployment.verifier as Address,
  usdc: deployment.usdc as Address,
  sponsor: deployment.sponsor as Address,
  accountCode: deployment.accountCode as Hex,
  accountCodeHash: deployment.accountCodeHash as Hex,
  usdcPerEth: BigInt(deployment.usdcPerEth),
}
