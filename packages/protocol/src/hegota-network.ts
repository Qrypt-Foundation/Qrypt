import { type Hex, type Address } from "viem";
import { encodeHegota, type HegotaTx } from "./hegota";
import { hegotaFixture } from "./profiles";
import { hegota } from "./networks";

export { hegota };

// Field names from execution-apis #907. A client may leave out a null target, empty nonce keys and empty blob hashes.
export type HegotaRpcTx = {
  type: Hex;
  hash: Hex;
  chainId: Hex;
  nonce: Hex;
  from: Address;
  maxFee: Hex;
  maxPriorityFeePerGas: Hex;
  nonceKeys?: unknown[];
  blobVersionedHashes?: Hex[];
  frames: { mode: Hex; flags: Hex; target?: Address | null; executionGas: Hex; stateGas: Hex; value: Hex; data: Hex }[];
};
/** The transaction a node's JSON describes. It says nothing about `hash`: compare it with `hegotaHashes(tx)`. */
export function rebuildHegota(t: HegotaRpcTx) {
  if (BigInt(t.type) !== 6n || BigInt(t.chainId) !== hegota.chainId || t.nonceKeys?.length || !Array.isArray(t.frames))
    throw Error("Unsupported Hegotá transaction");
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: hegota.chainId,
    sender: t.from,
    nonce: BigInt(t.nonce),
    maxFee: BigInt(t.maxFee),
    priorityFee: BigInt(t.maxPriorityFeePerGas),
    blobs: t.blobVersionedHashes ?? [],
    frames: t.frames.map((f) => ({
      mode: Number(f.mode) as 0 | 1 | 2 | 3,
      flags: Number(f.flags),
      target: f.target ?? null,
      execution: BigInt(f.executionGas),
      state: BigInt(f.stateGas),
      value: BigInt(f.value),
      data: f.data,
    })),
  };
  return { tx, raw: encodeHegota(tx) };
}
