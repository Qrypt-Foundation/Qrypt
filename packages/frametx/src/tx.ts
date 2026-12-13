import { concat, fromRlp, getAddress, keccak256, numberToHex, toRlp, type Address, type Hex } from "viem";

/**
 * EIP-8141 frame transactions as the Daisugi devnet's Nethermind (`feature/eip8288-lean` at `af50ed1917`) encodes them:
 *
 *   0x06 || rlp([chainId, nonceKeys, nonce, sender, frames, signatures, [maxFee, maxPriorityFeePerGas], blobHashes])
 *   frame     = [mode, flags, target, [execution, state], value, data]
 *   signature = [scheme, signer, msg, signature]
 *
 * `maxFee` is the total wei the payer can be charged, not a per-gas price. `nonceKeys` must be present: the empty list
 * selects the sender's account nonce (EIP-8250), and omitting it is refused as a legacy nonce.
 */
export const FRAME_TX_TYPE = "0x06";

export const Mode = { DEFAULT: 0, VERIFY: 1, SENDER: 2 } as const;
export type Mode = (typeof Mode)[keyof typeof Mode];

/** The approval scope a frame may grant, plus atomic-batch membership. */
export const Flag = { PAYMENT: 0x1, EXECUTION: 0x2, EXECUTION_AND_PAYMENT: 0x3, ATOMIC_BATCH: 0x4 } as const;

export const Scheme = { ARBITRARY: 0, SECP256K1: 1, P256: 2 } as const;
export type Scheme = (typeof Scheme)[keyof typeof Scheme];

export interface Frame {
  mode: Mode;
  flags: number;
  /** `null` resolves to the transaction sender. */
  target: Address | null;
  limits: { execution: bigint; state: bigint };
  value: bigint;
  data: Hex;
}

export interface FrameSignature {
  scheme: Scheme;
  /** `null` resolves to the transaction sender. ARBITRARY entries must leave it null. */
  signer: Address | null;
  /** `null` signs the canonical signature hash, and the entry's bytes are then elided from that hash. */
  msg: Hex | null;
  signature: Hex;
}

export interface FrameTx {
  chainId: bigint;
  nonceKeys: bigint[];
  nonce: bigint;
  sender: Address;
  frames: Frame[];
  signatures: FrameSignature[];
  /** Total wei the payer may be charged, and the per-gas tip. */
  fees: { maxFee: bigint; maxPriorityFeePerGas: bigint };
}

const int = (v: bigint | number): Hex => (BigInt(v) === 0n ? "0x" : numberToHex(BigInt(v)));
const byteLength = (h: Hex) => (h.length - 2) / 2;

const frameRlp = (f: Frame) => [int(f.mode), int(f.flags), f.target ?? "0x", [int(f.limits.execution), int(f.limits.state)], int(f.value), f.data];

const signatureRlp = (s: FrameSignature, elide: boolean) => [
  int(s.scheme),
  s.signer ?? "0x",
  s.msg ?? "0x",
  elide && s.msg === null ? int(byteLength(s.signature)) : s.signature,
];

const payload = (tx: FrameTx, elide: boolean) =>
  toRlp([
    int(tx.chainId),
    tx.nonceKeys.map(int),
    int(tx.nonce),
    tx.sender,
    tx.frames.map(frameRlp),
    tx.signatures.map((s) => signatureRlp(s, elide)),
    [int(tx.fees.maxFee), int(tx.fees.maxPriorityFeePerGas)],
    [],
  ]);

/** The digest every canonical-hash signature entry signs: each such entry's bytes are replaced by their length. */
export const sigHash = (tx: FrameTx): Hex => keccak256(concat([FRAME_TX_TYPE, payload(tx, true)]));

export const encodeTx = (tx: FrameTx): Hex => concat([FRAME_TX_TYPE, payload(tx, false)]);

type Rlp = Hex | Rlp[];
const asHex = (v: Rlp | undefined): Hex => {
  if (typeof v !== "string") throw new Error("malformed frame transaction");
  return v;
};
const asList = (v: Rlp | undefined): Rlp[] => {
  if (!Array.isArray(v)) throw new Error("malformed frame transaction");
  return v;
};
const toInt = (v: Rlp | undefined) => (asHex(v) === "0x" ? 0n : BigInt(asHex(v)));
const toAddress = (v: Rlp | undefined): Address | null => (asHex(v) === "0x" ? null : getAddress(asHex(v)));

/** Inverse of `encodeTx`. Throws on anything that is not a well-formed frame transaction. */
export function decodeTx(raw: Hex): FrameTx {
  if (!/^0x06(?:[0-9a-fA-F]{2})+$/.test(raw)) throw new Error("not a frame transaction");
  const fields = asList(fromRlp(`0x${raw.slice(4)}`) as Rlp);
  // Both revisions use type 0x06. Daisugi has a separate signature list and no blobs here.
  if (fields.length !== 8 || asList(fields[7]).length !== 0) throw Error("unsupported Daisugi envelope");
  const [chainId, nonceKeys, nonce, sender, frames, signatures, fees] = fields;
  const [maxFee, maxPriorityFeePerGas] = asList(fees);
  const from = toAddress(sender);
  if (!from) throw new Error("frame transaction has no sender");
  const tx: FrameTx = {
    chainId: toInt(chainId),
    nonceKeys: asList(nonceKeys).map(toInt),
    nonce: toInt(nonce),
    sender: from,
    frames: asList(frames).map((f) => {
      const [mode, flags, target, limits, value, data] = asList(f);
      const [execution, state] = asList(limits);
      if (toInt(mode) > 2n || toInt(flags) > 7n) throw new Error("unsupported Daisugi mode or flags");
      return { mode: Number(toInt(mode)) as Mode, flags: Number(toInt(flags)), target: toAddress(target), limits: { execution: toInt(execution), state: toInt(state) }, value: toInt(value), data: asHex(data) };
    }),
    signatures: asList(signatures).map((s) => {
      const [scheme, signer, msg, signature] = asList(s);
      if (toInt(scheme) > 2n) throw new Error("unsupported Daisugi signature scheme");
      return { scheme: Number(toInt(scheme)) as Scheme, signer: toAddress(signer), msg: asHex(msg) === "0x" ? null : asHex(msg), signature: asHex(signature) };
    }),
    fees: { maxFee: toInt(maxFee), maxPriorityFeePerGas: toInt(maxPriorityFeePerGas) },
  };
  // Never display or co-sign a normalized version of a different wire payload.
  if (encodeTx(tx) !== raw.toLowerCase()) throw new Error("non-canonical Daisugi encoding");
  return tx;
}

/** The identifying hash the node returns from `eth_sendRawTransaction`. */
export const txHash = (tx: FrameTx): Hex => keccak256(encodeTx(tx));

export const totalFrameGas = (frames: Frame[]) => frames.reduce((sum, f) => sum + f.limits.execution + f.limits.state, 0n);

export function frame(mode: Mode, p: { target: Address | null; execution: bigint; state?: bigint; flags?: number; value?: bigint; data?: Hex }): Frame {
  return { mode, flags: p.flags ?? 0, target: p.target, limits: { execution: p.execution, state: p.state ?? 0n }, value: p.value ?? 0n, data: p.data ?? "0x" };
}

/**
 * Upper bound on intrinsic gas: the base and per-frame charges, every byte of frame data and signatures priced as
 * non-zero calldata under the EIP-7623 floor, and each signature's verification cost.
 */
export function intrinsicGasBound(tx: FrameTx): bigint {
  const dataBytes =
    tx.frames.reduce((n, f) => n + BigInt(byteLength(f.data)), 0n) + tx.signatures.reduce((n, s) => n + BigInt(byteLength(s.signature)) + 64n, 0n);
  const sigGas = tx.signatures.reduce((n, s) => n + (s.scheme === Scheme.ARBITRARY ? 100n : s.scheme === Scheme.SECP256K1 ? 2_800n : 6_700n), 0n);
  return 12_000n + 475n * BigInt(tx.frames.length) + 40n * dataBytes + sigGas + 21_000n;
}

/** Sets `maxFee` to cover the frames' limits plus intrinsic gas at `maxFeePerGas`. */
export const withMaxFee = (tx: FrameTx, maxFeePerGas: bigint): FrameTx => ({
  ...tx,
  fees: { ...tx.fees, maxFee: (totalFrameGas(tx.frames) + intrinsicGasBound(tx)) * maxFeePerGas },
});

export function hexToBytes(hex: Hex): Uint8Array {
  const clean = hex.slice(2);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const bytesToHex = (bytes: Uint8Array): Hex => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
