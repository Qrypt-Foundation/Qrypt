import { type Hex, type Address } from "viem";
import { encodeHegota, txHash, type HegotaTx } from "./hegota";
import { hegotaFixture } from "./profiles";
import { hegota } from "./networks";

export { hegota };

// execution-apis #907 names; the devnet-0 clients' `sender`, `gasLimit` and `stateGasLimit` are read as a fallback.
type RpcFrame = { mode: Hex; flags: Hex; target?: Address | null; value: Hex; data: Hex } & (
  | { executionGas: Hex; stateGas: Hex }
  | { gasLimit: Hex; stateGasLimit: Hex }
);
export type HegotaRpcTx = {
  type: Hex;
  hash: Hex;
  chainId: Hex;
  nonce: Hex;
  maxFee: Hex;
  maxPriorityFeePerGas: Hex;
  nonceKeys?: unknown[];
  blobVersionedHashes?: Hex[];
  frames: RpcFrame[];
} & ({ from: Address } | { sender: Address });
export function rebuildHegota(t: HegotaRpcTx) {
  if (BigInt(t.type) !== 6n || BigInt(t.chainId) !== hegota.chainId || t.nonceKeys?.length || t.frames.length > 64)
    throw Error("Unsupported Hegotá transaction");
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: hegota.chainId,
    sender: "from" in t ? t.from : t.sender,
    nonce: BigInt(t.nonce),
    maxFee: BigInt(t.maxFee),
    priorityFee: BigInt(t.maxPriorityFeePerGas),
    blobs: t.blobVersionedHashes ?? [],
    frames: t.frames.map((f) => ({
      mode: Number(f.mode) as 0 | 1 | 2 | 3,
      flags: Number(f.flags),
      target: f.target ?? null,
      execution: BigInt("executionGas" in f ? f.executionGas : f.gasLimit),
      state: BigInt("stateGas" in f ? f.stateGas : f.stateGasLimit),
      value: BigInt(f.value),
      data: f.data,
    })),
  };
  const raw = encodeHegota(tx);
  if (txHash(tx) !== t.hash.toLowerCase()) throw Error("Hegotá transaction hash mismatch");
  return { tx, raw };
}
