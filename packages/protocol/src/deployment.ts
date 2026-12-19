// The active network's contract addresses. `deployments/current.json` is written by scripts/deploy-hegota.ts and
// scripts/set-network.ts (a copy of the network's own deployment file), because Vite and Vercel need a static import.
import current from "../../../deployments/current.json" with { type: "json" };
import { network } from "./networks.js";

if (BigInt(current.chainId) !== network.chainId)
  throw Error(
    `deployments/current.json is for chain ${current.chainId} but the active network is ${network.name} (${network.chainId}). ` +
      `Run scripts/deploy-hegota.ts, or pnpm set-network ${network.name} if the deployment file exists.`,
  );

export const deployment = current;
