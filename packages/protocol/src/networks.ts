// The Hegotá network Qrypt runs on, as one record. `scripts/set-network.ts` flips `active` in networks.json and fills
// `chainId` and `genesisHash` from the live RPC; everything else (app, API, extension, scripts) reads it from here.
// Relative imports carry `.js` because the Vercel functions import this file under Node ESM.
import { toHex, type Address, type Hex } from "viem";
import raw from "./networks.json" with { type: "json" };

export type NetworkName = keyof typeof raw.networks;

/** A record as stored: `chainId` and `genesisHash` stay null until the network's first block can be read. */
export interface StoredNetwork {
  chainId: number | null;
  genesisHash: Hex | null;
  rpc: string;
  explorer: string;
  faucet: string;
  /** Where `scripts/deploy-hegota.ts` writes this network's addresses. `deployments/current.json` mirrors the active one. */
  deploymentFile: string;
}

export interface NetworkRecord extends Omit<StoredNetwork, "chainId" | "genesisHash"> {
  name: NetworkName;
  chainId: bigint;
  genesisHash: Hex;
}

export const stored: Record<NetworkName, StoredNetwork> = raw.networks as Record<NetworkName, StoredNetwork>;
export const networkNames = Object.keys(stored) as NetworkName[];
export const activeNetworkName: NetworkName = raw.active as NetworkName;

export function resolveNetwork(name: NetworkName): NetworkRecord {
  const { chainId, genesisHash, ...rest } = stored[name];
  if (chainId === null || genesisHash === null)
    throw Error(`Network ${name} has no ${chainId === null ? "chain id" : "genesis hash"} yet. Run: pnpm set-network ${name}`);
  return { name, chainId: BigInt(chainId), genesisHash, ...rest };
}

/** The active network. */
export const network: NetworkRecord = resolveNetwork(activeNetworkName);
export const chainIdHex: Hex = toHex(network.chainId);
/** "Hegotá devnet-0" */
export const networkLabel = `Hegotá ${network.name}`;

/** Arachnid's deterministic CREATE2 deployer, the same on every Hegotá devnet that carries it. */
export const CREATE2_DEPLOYER_ADDRESS: Address = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
export const CREATE2_DEPLOYER_CODE_HASH: Hex = "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";

/** The shape the wallet, relay and scripts have always read; `genesis` is `genesisHash`. */
export const hegota = {
  id: `hegota-${network.name}`,
  label: networkLabel,
  chainId: network.chainId,
  genesis: network.genesisHash,
  rpc: network.rpc,
  faucet: network.faucet,
  explorer: network.explorer,
  deployer: CREATE2_DEPLOYER_ADDRESS,
  deployerHash: CREATE2_DEPLOYER_CODE_HASH,
} as const;
