// Offline only, execution-specs 58942c65b3. No signer, RPC or admission policy.
import { concat, fromRlp, keccak256, size, slice, toHex, toRlp, type Address, type Hex } from "viem";
import { hegotaFixture } from "./profiles.ts";

export interface ProofFrame {
  mode: 0 | 1 | 2 | 3;
  flags: number;
  target: Address | null;
  execution: bigint;
  state: bigint;
  value: bigint;
  data: Hex;
}
export interface HegotaTx {
  revision: typeof hegotaFixture.envelope;
  chainId: bigint;
  nonce: bigint;
  sender: Address;
  frames: ProofFrame[];
  maxFee: bigint;
  priorityFee: bigint;
  blobs: Hex[];
}

type Item = Hex | Item[];
function requireField(ok: boolean, field: string): asserts ok {
  if (!ok) throw Error("Invalid Hegotá " + field);
}
function list(item: Item, length?: number) {
  requireField(Array.isArray(item) && (length === undefined || item.length === length), "list");
  return item;
}
function bytes(item: Item, length?: number) {
  requireField(
    typeof item === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(item) && (length === undefined || size(item) === length),
    "bytes",
  );
  return item;
}
function uint(item: Item) {
  const value = bytes(item);
  requireField(size(value) <= 32 && !value.startsWith("0x00"), "integer");
  return value === "0x" ? 0n : BigInt(value);
}
function integer(n: bigint, bits = 256): Hex {
  requireField(n >= 0n && n < 1n << BigInt(bits), "integer range");
  return n === 0n ? "0x" : toHex(n);
}

function encode(tx: HegotaTx, signing: boolean) {
  requireField(tx.revision === hegotaFixture.envelope && !("signatures" in tx), "revision");
  requireField(tx.frames.length > 0 && tx.frames.length <= 64, "frame count");
  requireField(tx.nonce < (1n << 64n) - 1n, "nonce");
  let total = 0n;
  const frames = tx.frames.map((f, i) => {
    requireField(
      [0, 1, 2, 3].includes(f.mode) && Number.isInteger(f.flags) && f.flags >= 0 && f.flags <= 7,
      "mode or flags",
    );
    requireField(f.mode === 2 || f.value === 0n, "value");
    total += f.execution + f.state;
    requireField(total < 1n << 64n, "gas sum");
    const data = bytes(f.data);
    if (f.mode === 3) {
      requireField((!i || tx.frames[i - 1].mode === 3) && f.flags === 0 && f.state === 0n, "proof position or limits");
      requireField(size(data) >= 64 && BigInt(slice(data, 0, 32)) !== 0n, "proof claim");
    }
    return [
      integer(BigInt(f.mode)),
      integer(BigInt(f.flags)),
      f.target === null ? ("0x" as const) : bytes(f.target, 20),
      [integer(f.execution, 64), integer(f.state, 64)],
      integer(f.value),
      signing && f.mode === 3 ? [slice(data, 0, 64), integer(BigInt(size(data) - 64))] : data,
    ];
  });
  const blobs = tx.blobs.map((hash) => {
    requireField(bytes(hash, 32).startsWith("0x01"), "blob version");
    return hash;
  });
  return concat([
    "0x06",
    toRlp([
      integer(tx.chainId, 64),
      [],
      integer(tx.nonce),
      bytes(tx.sender, 20),
      frames,
      [integer(tx.maxFee), integer(tx.priorityFee)],
      blobs,
    ]),
  ]);
}

export const encodeHegota = (tx: HegotaTx) => encode(tx, false);

export function decodeHegota(raw: Hex): HegotaTx {
  requireField(bytes(raw).startsWith("0x06"), "type");
  const [chain, keys, nonce, sender, frames, fees, blobs] = list(fromRlp(slice(raw, 1)) as Item, 7);
  list(keys, 0);
  const [max, tip] = list(fees, 2);
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: uint(chain),
    nonce: uint(nonce),
    sender: bytes(sender, 20),
    frames: list(frames).map((item) => {
      const [mode, flags, to, limits, value, data] = list(item, 6);
      const [execution, state] = list(limits, 2);
      return {
        mode: Number(uint(mode)) as ProofFrame["mode"],
        flags: Number(uint(flags)),
        target: to === "0x" ? null : bytes(to, 20),
        execution: uint(execution),
        state: uint(state),
        value: uint(value),
        data: bytes(data),
      };
    }),
    maxFee: uint(max),
    priorityFee: uint(tip),
    blobs: list(blobs).map((h) => bytes(h, 32)),
  };
  requireField(encodeHegota(tx) === raw.toLowerCase(), "canonical RLP");
  return tx;
}

export function hegotaHashes(tx: HegotaTx) {
  const sigHash = keccak256(encode(tx, true));
  const claims = tx.frames
    .filter((f) => f.mode === 3)
    .map(({ data }) => {
      const message = slice(data, 32, 64);
      return {
        key: slice(data, 0, 32),
        message: BigInt(message) === 0n ? sigHash : message,
        proof: size(data) === 64 ? ("0x" as const) : slice(data, 64),
      };
    });
  const proofDigests = claims.map((c) => keccak256(c.proof));
  const witnessHash = keccak256(concat(proofDigests));
  const txHash = keccak256(concat(["0x06", toRlp([sigHash, witnessHash])]));
  return { sigHash, claims, proofDigests, witnessHash, txHash };
}

// The wire claim uses zero for the canonical signing digest. Explicit messages
// are distinct, and the verifier input always carries the resolved digest.
export function leanProofFrame(publicKey: Hex, message: Hex | null, signature: Hex): ProofFrame {
  requireField(message === null || BigInt(bytes(message, 32)) !== 0n, "explicit message");
  const { verifierInput } = hegotaFixture.proof(
    bytes(publicKey, 36),
    message ?? toHex(0, { size: 32 }),
    bytes(signature, 5646),
  );
  return {
    mode: 3,
    flags: 0,
    target: "0x00000000000000000000000000000000000081a3",
    // The pinned revision charges 100 for warm access before 21,200 for the verifier.
    execution: 21300n,
    state: 0n,
    value: 0n,
    data: verifierInput,
  };
}
