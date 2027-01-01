// The Hegotá network Qrypt runs on, as one record. `scripts/set-network.ts` flips `active` in networks.json and fills
// `chainId` and `genesisHash` from the live RPC; everything else (app, API, extension, scripts) reads it from here.
// Relative imports carry `.js` because the Vercel functions import this file under Node ESM.
import { toHex, type Hex } from "viem";
import { CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE_HASH } from "./create2.js";
import raw from "./networks.json" with { type: "json" };

export type NetworkName = keyof typeof raw.networks;

/** A record as stored: `chainId` and `genesisHash` stay null until the network's first block can be read. */
export interface StoredNetwork {
  /** The chain id its operators announced before launch. The first fill checks it (`pnpm set-network`); nothing else reads it. */
  plannedChainId?: number;
  chainId: number | null;
  genesisHash: Hex | null;
  rpc: string;
  explorer: string;
  faucet: string;
  /** The operators' published network config (genesis.json and the genesis block hash), or "" for a local network. */
  published: string;
  /** The Qrypt account version this network's rules can run. The app's build refuses production unless it is the one in the source. */
  account: "v2" | "v3";
  /** The transaction rules the network runs: how it is encoded, hashed and priced. The build checks it like `account`, against `hegotaFixture`. */
  envelope: string;
  /** Where `scripts/deploy-hegota.ts` writes this network's addresses. `deployments/current.json` mirrors the active one. */
  deploymentFile: string;
}

export interface NetworkRecord extends Omit<StoredNetwork, "chainId" | "genesisHash"> {
  name: NetworkName;
  chainId: bigint;
  genesisHash: Hex;
}

export const stored: Record<NetworkName, StoredNetwork> = raw.networks as Record<NetworkName, StoredNetwork>;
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
/** The network as the app names it to Qrypt's own service: a relaunch under the same chain ID is another one. */
export const networkId = `${network.chainId}-${network.genesisHash.slice(2, 18)}`;
export const NETWORK_HEADER = "x-qrypt-network";
/** What a request to Qrypt's service carries. */
export const forNetwork = { [NETWORK_HEADER]: networkId };
/** "Hegotá devnet-0" */
export const networkLabel = `Hegotá ${network.name}`;

/** Arachnid's deterministic CREATE2 deployer (create2.ts), the same on every Hegotá devnet that carries it. */
export const CREATE2_DEPLOYER_ADDRESS = CREATE2_DEPLOYER;
export { CREATE2_DEPLOYER_CODE_HASH };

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
