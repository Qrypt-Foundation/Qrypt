// The active network's contract addresses. `deployments/current.json` is written by scripts/deploy-hegota.ts and
// scripts/set-network.ts (a copy of the network's own deployment file), because Vite and Vercel need a static import.
import current from "../../../deployments/current.json" with { type: "json" };
import { network } from "./networks.js";

if (BigInt(current.chainId) !== network.chainId || current.genesisHash !== network.genesisHash)
  throw Error(
    `deployments/current.json is for chain ${current.chainId} genesis ${current.genesisHash}, but the active network is ${network.name} ` +
      `(${network.chainId}, genesis ${network.genesisHash}). Run pnpm deploy:hegota, or pnpm set-network ${network.name} if it is already deployed.`,
  );

export const deployment = current;
