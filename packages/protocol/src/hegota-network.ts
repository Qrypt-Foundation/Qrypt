import { type Hex, type Address } from "viem";
import { encodeHegota, hegotaHashes, type HegotaTx } from "./hegota";
import { hegotaFixture } from "./profiles";

export const hegota = {
  id: "hegota-devnet-0",
  label: "Hegotá devnet-0",
  chainId: 705632405n,
  genesis: "0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758",
  rpc: "https://rpc.hegota-devnet-0.ethpandaops.io",
  faucet: "https://faucet.hegota-devnet-0.ethpandaops.io/",
  explorer: "https://dora.hegota-devnet-0.ethpandaops.io",
  deployer: "0x4e59b44847b379578588920ca78fbf26c0b4956c",
  deployerHash: "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989",
} as const;

export type HegotaRpcTx = {
  type: Hex;
  hash: Hex;
  chainId: Hex;
  sender: Address;
  nonce: Hex;
  maxFee: Hex;
  maxPriorityFeePerGas: Hex;
  nonceKeys?: unknown[];
  blobVersionedHashes?: Hex[];
  frames: { mode: Hex; flags: Hex; target: Address | null; gasLimit: Hex; stateGasLimit: Hex; value: Hex; data: Hex }[];
};
export function rebuildHegota(t: HegotaRpcTx) {
  if (BigInt(t.type) !== 6n || BigInt(t.chainId) !== hegota.chainId || t.nonceKeys?.length || t.frames.length > 64)
    throw Error("Unsupported Hegotá transaction");
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: hegota.chainId,
    sender: t.sender,
    nonce: BigInt(t.nonce),
    maxFee: BigInt(t.maxFee),
    priorityFee: BigInt(t.maxPriorityFeePerGas),
    blobs: t.blobVersionedHashes ?? [],
    frames: t.frames.map((f) => ({
      mode: Number(f.mode) as 0 | 1 | 2 | 3,
      flags: Number(f.flags),
      target: f.target ?? null,
      execution: BigInt(f.gasLimit),
      state: BigInt(f.stateGasLimit),
      value: BigInt(f.value),
      data: f.data,
    })),
  };
  const raw = encodeHegota(tx);
  if (hegotaHashes(tx).txHash !== t.hash.toLowerCase()) throw Error("Hegotá transaction hash mismatch");
  return { tx, raw };
}
