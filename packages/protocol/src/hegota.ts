// EIP-8141 frame transactions, under the rules of the network they are for (`RULES`, named by `envelope` in networks.json).
// Offline only. No signer, RPC or admission policy.
import { bytesToHex, concat, fromRlp, hexToBytes, keccak256, pad, size, toHex, toRlp, type Address, type Hex } from "viem";
import { LEANSPHINCS_VERIFIER } from "../../lean/hegota/protocol.js";
import { shake256 } from "../../lean/hegota/shake.js";
import * as tree from "./hegota-tree-hash.js";
import { network } from "./networks.js";
import { hegotaFixture } from "./profiles.js";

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
  revision: Envelope;
  chainId: bigint;
  nonce: bigint;
  sender: Address;
  frames: ProofFrame[];
  maxFee: bigint;
  priorityFee: bigint;
  blobs: Hex[];
}

export const SECP256K1_VERIFIER: Address = "0x00000000000000000000000000000000000081a1";
export { LEANSPHINCS_VERIFIER };
export const SECP_CLAIM_PREFIX: Hex = "0x2020";
export const LEAN_CLAIM_PREFIX: Hex = toHex(new Uint8Array([hegotaFixture.publicKeyBytes, hegotaFixture.messageBytes]));

const WARM_ACCESS = 100n;
/** 23,500 for the native verifier, plus warm access to it. */
export const LEANSPHINCS_PROOF_GAS = 23_500n + WARM_ACCESS;
export const SECP256K1_PROOF_GAS = 3_000n + WARM_ACCESS;
export const FRAME_TX_PER_FRAME_COST = 475n;
export const TX_VALUE_COST = 6_000n;
export const FLOOR_GAS_PER_BYTE = 64n;
/** Proof bytes of the two protocol verifiers. */
export const PROOF_FLOOR_GAS_PER_BYTE = 48n;
export const TX_MAX_GAS_LIMIT = 16_777_216n;
export const TX_MAX_TOTAL_GAS_LIMIT = 4_294_967_295n;
/** Marks a proof frame whose proof is elided, in the preimage of the signature hash only. */
export const ELIDED_FLAG = 0x40;

/** What one version of EIP-8141 decides about a transaction that another decides differently. */
interface Rules {
  /** `FRAME_TX_INTRINSIC_COST`. */
  intrinsic: bigint;
  /** Every frame names its target. Where not, a frame may leave it out to mean the sender. */
  namesTarget: boolean;
  /** The bytes a frame counts for in the calldata floor, its proof included. */
  floorBytes(f: ProofFrame): number;
  /** `compute_sig_hash_40`. */
  sigHash40(tx: HegotaTx): Hex;
  /** The payload hash, over the proofs too. Peers request and relay by it; JSON-RPC does not use it. */
  payloadHash(tx: HegotaTx): Hex;
}
const RULES = {
  /** Devnet-1: the EIP at 19ca3abf, as execution-specs tests-hegota-devnet@v1.0.0 runs it. That charges 12,000, where the text says 9,000. */
  "8141-shake256-40-19ca3abf": {
    intrinsic: 12_000n,
    namesTarget: false,
    floorBytes: (f) => size(toRlp(frameItem(f, false))),
    sigHash40: (tx) => bytesToHex(shake256(hexToBytes(signingPreimage(tx)), 40)),
    payloadHash: (tx) => keccak256(encodeHegota(tx)),
  },
  /** The EIP at b02c5f5f, expected on devnet-2: SSZ tree hashes over the same RLP bytes. No network has published these rules yet. */
  "8141-tree-hash-b02c5f5f": {
    intrinsic: 9_000n,
    namesTarget: true,
    // 70 bytes stand for the types of a frame's other fields.
    floorBytes: (f) => 70 + size(f.data),
    sigHash40: (tx) => tree.sigHash40(treeHashed(tx)),
    payloadHash: (tx) => tree.payloadHash(treeHashed(tx)),
  },
} satisfies Record<string, Rules>;
export type Envelope = keyof typeof RULES;
export const ENVELOPES = Object.keys(RULES) as Envelope[];
const rulesOf = (tx: HegotaTx): Rules => RULES[tx.revision];
/** How a frame points at the account that sends it. */
export const senderTarget = (revision: Envelope, sender: Address) => (RULES[revision].namesTarget ? sender : null);
function treeHashed(tx: HegotaTx): tree.TreeHashTx {
  encodeHegota(tx);
  return { ...tx, nonceKeys: [], frames: tx.frames.map((f) => ({ ...f, target: f.target! })) };
}

function supported(envelope: string): Envelope {
  if (envelope in RULES) return envelope as Envelope;
  throw Error(`This version of Qrypt does not know the transaction rules ${envelope} of ${network.name}. Nothing can be signed for it.`);
}
/** The rules of the active network. */
export const ENVELOPE = supported(network.envelope);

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
const part = (data: Hex, start: number, end?: number) =>
  `0x${data.slice(2 + 2 * start, end === undefined ? undefined : 2 + 2 * end)}` as Hex;
const isZero = (data: Hex) => /^0x0*$/.test(data);
const same = (a: Address | null, b: Address) => a !== null && a.toLowerCase() === b.toLowerCase();

/** `claim_length`: the claim `k ‖ m ‖ key ‖ msg` leading a PROOF frame's data. Throws when there is none. */
export function claimLength(data: Hex) {
  bytes(data);
  const k = Number.parseInt(data.slice(2, 4), 16);
  const m = Number.parseInt(data.slice(4, 6), 16);
  requireField(size(data) >= 2 && k >= 32 && k <= 64 && m >= 32 && m <= 64, "proof claim lengths");
  requireField(size(data) >= 2 + k + m && !isZero(part(data, 2, 2 + k)), "proof claim");
  return 2 + k + m;
}

export interface Claim {
  key: Hex;
  msg: Hex;
}

export function encodeClaim({ key, msg }: Claim): Hex {
  const claim = concat([toHex(new Uint8Array([size(bytes(key)), size(bytes(msg))])), key, msg]).toLowerCase() as Hex;
  requireField(claimLength(claim) === size(claim), "proof claim");
  return claim;
}

/** Split PROOF frame data into its claim, as encoded, and its proof. */
export function decodeClaim(data: Hex): Claim & { claim: Hex; proof: Hex } {
  const end = claimLength(data);
  const keyEnd = 2 + Number.parseInt(data.slice(2, 4), 16);
  return { key: part(data, 2, keyEnd), msg: part(data, keyEnd, end), claim: part(data, 0, end), proof: part(data, end) };
}

/** A zero `msg` of 32 or 40 bytes stands for that many leading bytes of the 40-byte signature hash. */
const claimsSigHash = (msg: Hex) => (size(msg) === 32 || size(msg) === 40) && isZero(msg);

function frameItem(f: ProofFrame, signing: boolean): Item {
  let flags = f.flags;
  let data = bytes(f.data);
  if (signing && f.mode === 3) {
    const { claim, proof } = decodeClaim(data);
    flags |= ELIDED_FLAG;
    data = concat([claim, toHex(size(proof), { size: 4 })]);
  }
  return [
    integer(BigInt(f.mode)),
    integer(BigInt(flags)),
    f.target === null ? "0x" : bytes(f.target, 20),
    [integer(f.execution, 64), integer(f.state, 64)],
    integer(f.value),
    data,
  ];
}

function encode(tx: HegotaTx, signing: boolean) {
  requireField(tx.revision in RULES && !("signatures" in tx), "revision");
  requireField(tx.frames.length > 0 && tx.frames.length <= 64, "frame count");
  requireField(tx.nonce < (1n << 64n) - 1n, "nonce");
  const { namesTarget } = rulesOf(tx);
  const frames = tx.frames.map((f, i) => {
    requireField(!(f.flags & ELIDED_FLAG), "elided proof (flag 0x40): this is a signing preimage, not a transaction");
    requireField(
      [0, 1, 2, 3].includes(f.mode) && Number.isInteger(f.flags) && f.flags >= 0 && f.flags <= 7,
      "mode or flags",
    );
    requireField(f.mode === 2 || f.value === 0n, "value");
    requireField(!namesTarget || f.target !== null, "target: every frame names one");
    if (f.mode === 3) {
      requireField((!i || tx.frames[i - 1].mode === 3) && f.flags === 0 && f.state === 0n, "proof position or limits");
      claimLength(f.data);
    }
    return frameItem(f, signing);
  });
  const gas = gasLimits(tx);
  requireField(gas.execution <= TX_MAX_GAS_LIMIT, "execution gas: over 16,777,216");
  requireField(gas.execution + gas.state <= TX_MAX_TOTAL_GAS_LIMIT, "total gas: over 4,294,967,295");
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
      [integer(tx.maxFee, 128), integer(tx.priorityFee, 128)],
      blobs,
    ]),
  ]);
}

export const encodeHegota = (tx: HegotaTx) => encode(tx, false);

/** The bytes do not say which rules they are for. */
export function decodeHegota(raw: Hex, revision: Envelope = ENVELOPE): HegotaTx {
  requireField(bytes(raw).startsWith("0x06"), "type");
  const [chain, keys, nonce, sender, frames, fees, blobs] = list(fromRlp(part(raw, 1)) as Item, 7);
  list(keys, 0);
  const [max, tip] = list(fees, 2);
  const tx: HegotaTx = {
    revision,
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

/** Devnet-1's preimage: `0x06 ‖ rlp(tx)` with each proof frame's flags gaining 0x40 and its data `claim ‖ uint32be(len(proof))`, the claim as encoded. */
export const signingPreimage = (tx: HegotaTx) => encode(tx, true);
/** `compute_sig_hash_40`. */
export const sigHash40 = (tx: HegotaTx): Hex => rulesOf(tx).sigHash40(tx);
/** What a secp256k1 key signs: the first 32 bytes of `sigHash40`, not a Keccak hash. */
export const sigHash = (tx: HegotaTx): Hex => part(sigHash40(tx), 0, 32);
/** The hash that names the transaction in JSON-RPC. Proofs of the same length share it. */
export const txHash = sigHash;
export const fullHash = (tx: HegotaTx): Hex => rulesOf(tx).payloadHash(tx);

export interface ResolvedClaim {
  verifier: Address;
  key: Hex;
  /** The resolved `msg`: the signature hash of its length when the wire message is zero. */
  message: Hex;
  messageIsSigHash: boolean;
  proof: Hex;
  /** `k ‖ m ‖ key ‖ message`, which `HASCLAIM` compares. */
  claim: Hex;
  /** `claim ‖ proof`, the protocol verifier's input. */
  verifierInput: Hex;
}

export function hegotaHashes(tx: HegotaTx) {
  const wide = sigHash40(tx);
  const claims = tx.frames
    .filter((f) => f.mode === 3)
    .map((f): ResolvedClaim => {
      const { key, msg, claim, proof } = decodeClaim(f.data);
      const messageIsSigHash = claimsSigHash(msg);
      const message = messageIsSigHash ? part(wide, 0, size(msg)) : msg;
      const resolved = concat([part(claim, 0, 2), key, message]);
      return {
        verifier: (f.target ?? tx.sender).toLowerCase() as Address,
        key,
        message,
        messageIsSigHash,
        proof,
        claim: resolved,
        verifierInput: concat([resolved, proof]),
      };
    });
  const narrow = part(wide, 0, 32);
  return { sigHash40: wide, sigHash: narrow, txHash: narrow, fullHash: fullHash(tx), claims };
}

function tokens(data: Hex) {
  let n = 0n;
  for (let i = 2; i < data.length; i += 2) n += data.slice(i, i + 2) === "00" ? 1n : 4n;
  return n;
}

/** `calculate_frame_transaction_intrinsic_cost`. */
export function intrinsicGas(tx: HegotaTx): { execution: bigint; floor: bigint } {
  const { intrinsic, floorBytes } = rulesOf(tx);
  let execution = intrinsic + FRAME_TX_PER_FRAME_COST * BigInt(tx.frames.length);
  let floor = intrinsic;
  for (const f of tx.frames) {
    const frameBytes = BigInt(floorBytes(f));
    if (f.mode === 3) {
      const { claim, proof } = decodeClaim(f.data);
      const proofBytes = BigInt(size(proof));
      execution += 4n * (tokens(claim) + 4n * proofBytes);
      const priced = same(f.target, SECP256K1_VERIFIER) || same(f.target, LEANSPHINCS_VERIFIER) ? proofBytes : 0n;
      floor += FLOOR_GAS_PER_BYTE * (frameBytes - priced) + PROOF_FLOOR_GAS_PER_BYTE * priced;
    } else {
      execution += 4n * tokens(f.data);
      floor += FLOOR_GAS_PER_BYTE * frameBytes;
    }
    if (f.value > 0n && f.target !== null && !same(f.target, tx.sender)) execution += TX_VALUE_COST;
  }
  return { execution, floor };
}

/** The transaction's total gas limit in its two dimensions. The calldata floor counts against the execution one. */
function gasLimits(tx: HegotaTx) {
  const { execution, floor } = intrinsicGas(tx);
  const standard = tx.frames.reduce((s, f) => s + f.execution, execution);
  return { execution: standard > floor ? standard : floor, state: tx.frames.reduce((s, f) => s + f.state, 0n) };
}

/** `validate_frame_transaction(tx).max_gas`: the gas the max fee must cover at the base fee, and what a builder escrows. */
export function maxGas(tx: HegotaTx): bigint {
  const { execution, state } = gasLimits(tx);
  return execution + state;
}
/** The account builders' name for `maxGas`. */
export const feeGas = maxGas;

/**
 * A leanSPHINCS PROOF frame. With no `message`, the 40 zero bytes on the wire stand for the 40-byte signature hash,
 * which is what `signature` must sign.
 */
export function leanProofFrame(publicKey: Hex, signature: Hex, message?: Hex): ProofFrame {
  requireField(message === undefined || !isZero(bytes(message, hegotaFixture.messageBytes)), "explicit message");
  return {
    mode: 3,
    flags: 0,
    target: LEANSPHINCS_VERIFIER,
    execution: LEANSPHINCS_PROOF_GAS,
    state: 0n,
    value: 0n,
    data: concat([
      encodeClaim({ key: bytes(publicKey, hegotaFixture.publicKeyBytes), msg: message ?? toHex(new Uint8Array(hegotaFixture.messageBytes)) }),
      bytes(signature, hegotaFixture.signatureBytes),
    ]).toLowerCase() as Hex,
  };
}

const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** The 0x81a1 proof `v ‖ r ‖ s` from a 65-byte `r ‖ s ‖ v` signature (viem's `sign`), v 0, 1, 27 or 28, low s. */
export function secpProof(signature: Hex): Hex {
  bytes(signature, 65);
  const r = BigInt(part(signature, 0, 32));
  const s = BigInt(part(signature, 32, 64));
  const v = Number(BigInt(part(signature, 64, 65)));
  const parity = v >= 27 ? v - 27 : v;
  requireField(parity === 0 || parity === 1, "secp256k1 recovery id");
  requireField(r > 0n && r < SECP256K1_N && s > 0n && s <= SECP256K1_HALF_N, "secp256k1 signature");
  return concat([toHex(parity, { size: 1 }), part(signature, 0, 64)]);
}

/**
 * A secp256k1 PROOF frame for `signer` over the 32-byte signature hash: `0x2020 ‖ leftpad32(signer) ‖ zero32 ‖ v ‖ r ‖ s`.
 * Without `signature` the proof is a zero placeholder of the final length.
 */
export function secpProofFrame(signer: Address, signature?: Hex): ProofFrame {
  return {
    mode: 3,
    flags: 0,
    target: SECP256K1_VERIFIER,
    execution: SECP256K1_PROOF_GAS,
    state: 0n,
    value: 0n,
    data: concat([
      encodeClaim({ key: pad(bytes(signer, 20), { size: 32 }), msg: toHex(new Uint8Array(32)) }),
      signature === undefined ? toHex(new Uint8Array(65)) : secpProof(signature),
    ]).toLowerCase() as Hex,
  };
}

/** Replace the proof of every frame of `verifier` whose claim, as encoded, is `claim`. Budgets stay as built. */
function fillProof(tx: HegotaTx, verifier: Address, claim: Hex, proof: Hex): HegotaTx {
  let filled = 0;
  const frames = tx.frames.map((f) => {
    if (f.mode !== 3 || !same(f.target, verifier) || decodeClaim(f.data).claim.toLowerCase() !== claim) return f;
    requireField(size(decodeClaim(f.data).proof) === size(proof), "proof length");
    filled++;
    return { ...f, data: concat([claim, proof]).toLowerCase() as Hex };
  });
  if (!filled) throw Error("No proof frame for this claim");
  const out = { ...tx, frames };
  if (sigHash40(out) !== sigHash40(tx)) throw Error("Signing hash changed");
  return out;
}

export const fillLeanProof = (tx: HegotaTx, publicKey: Hex, signature: Hex) => {
  const { data } = leanProofFrame(publicKey, signature);
  const { claim, proof } = decodeClaim(data);
  return fillProof(tx, LEANSPHINCS_VERIFIER, claim, proof);
};

export const fillSecpProof = (tx: HegotaTx, signer: Address, signature: Hex) => {
  const { data } = secpProofFrame(signer, signature);
  const { claim, proof } = decodeClaim(data);
  return fillProof(tx, SECP256K1_VERIFIER, claim, proof);
};
