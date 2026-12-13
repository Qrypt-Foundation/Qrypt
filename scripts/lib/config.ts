import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Address, Hex } from "viem";
import type { UniswapDeployment } from "../../app/src/lib/uniswap-v4.ts";

export const ROOT = resolve(import.meta.dirname, "../..");
export const STATE_DIR = resolve(ROOT, ".qpay");

/** Daisugi devnet (Nethermind, EIP-8141 + EIP-8250). The ethpandaops RPC returns the node's own rejection reasons. */
export const NODE_RPC = process.env.QPAY_NODE_RPC ?? "https://rpc.daisugi-devnet-0.ethpandaops.io";

export interface TokenInfo {
  address: Address;
  symbol: string;
  name: string;
  decimals: number;
}

export interface Deployment {
  chainId: number;
  rpc: string;
  explorer: string;
  /** No Qrypt contract existed before this block, so log scans start here. */
  startBlock: number;
  verifier: Address;
  keyConverter: Address;
  usdc: Address;
  /** EOA that pays gas in ETH, is repaid in USDC, and co-signs through /api/sponsor. */
  sponsor: Address;
  /** `QryptAccount.yul` initcode; accounts are CREATE2-deployed from it, so their address is known up front. */
  accountCode: Hex;
  /** keccak256 of the account runtime code, which the sponsor requires of every sender. */
  accountCodeHash: Hex;
  /** The CLI demo account for this machine's `.qpay/falcon-seed.hex`. */
  account: Address;
  usdcPerEth: string;
  /** Tokens the wallet lists by default, besides USDC and ETH. */
  tokens: TokenInfo[];
  /** Uniswap v4, from scripts/deploy-uniswap.ts. */
  uniswap?: UniswapDeployment;
}

export const deploymentPath = (chainId: number) => resolve(ROOT, "deployments", `${chainId}.json`);

export function loadDeployment(chainId: number): Deployment {
  const path = deploymentPath(chainId);
  if (!existsSync(path)) throw new Error(`no deployment at ${path}; run pnpm setup first`);
  return JSON.parse(readFileSync(path, "utf8"));
}
