// The SSZ tree hashes of EIP-8141 frame transactions at b02c5f5f (EIP-8526 with SHAKE256/320): what devnet-2 signs,
// names and relays a transaction by. The wire format stays RLP. Nothing here checks whether a transaction is valid.
import { bytesToHex, hexToBytes, type Hex } from "viem";
import { shake256 } from "../../lean/hegota/shake.js";
import { decodeClaim } from "./hegota.js";

export interface TreeHashFrame {
  mode: number;
  flags: number;
  target: Hex;
  execution: bigint;
  state: bigint;
  value: bigint;
  /** As on the wire: a PROOF frame's is `claim ‖ proof`. */
  data: Hex;
}
export interface TreeHashTx {
  chainId: bigint;
  nonceKeys: bigint[];
  nonce: bigint;
  sender: Hex;
  frames: TreeHashFrame[];
  maxFee: bigint;
  priorityFee: bigint;
  blobs: Hex[];
}

const CHUNK = 40;
const PROOF = 3;
const SELECTOR = 0x01;
const SIGNING_PREFIX = 0x81;
const DOMAIN_FRAME_TX = [0x06, 0x00, 0x00, 0x08];
const ZERO = new Uint8Array(CHUNK);

function requireField(ok: boolean, field: string): asserts ok {
  if (!ok) throw Error("Invalid Hegotá " + field);
}
function bytes(value: Hex, field: string, length?: number) {
  requireField(typeof value === "string" && /^0x(?:[0-9a-fA-F]{2})*$/.test(value), field + ": bytes");
  const out = hexToBytes(value);
  requireField(length === undefined || out.length === length, `${field}: ${length} bytes`);
  return out;
}

/** The first chunk of `data`, zero-padded on the right. */
function pad(data: ArrayLike<number>) {
  const chunk = new Uint8Array(CHUNK);
  chunk.set(data);
  return chunk;
}
function hash(a: Uint8Array, b: Uint8Array) {
  const node = new Uint8Array(2 * CHUNK);
  node.set(a);
  node.set(b, CHUNK);
  return shake256(node, CHUNK);
}
function uint(value: bigint, size: number, field: string) {
  requireField(typeof value === "bigint" && value >= 0n && value >> BigInt(8 * size) === 0n, `${field}: uint${8 * size}`);
  const chunk = new Uint8Array(CHUNK);
  for (let i = 0, rest = value; rest; i++, rest >>= 8n) chunk[i] = Number(rest & 0xffn);
  return chunk;
}
function uint8(value: number, field: string) {
  requireField(Number.isInteger(value) && value >= 0 && value <= 0xff, field + ": uint8");
  return pad([value]);
}

/** The roots of all-zero binary trees by depth, so that padding costs one hash a level, once. */
const zeros: Uint8Array[] = [ZERO];
function zero(depth: number) {
  while (zeros.length <= depth) zeros.push(hash(zeros[zeros.length - 1], zeros[zeros.length - 1]));
  return zeros[depth];
}
/** A binary tree of `width` leaves, a power of two, with zero leaves past the chunks. */
function merkleize(chunks: Uint8Array[], width: number) {
  let level = chunks;
  for (let depth = 0; 1 << depth < width; depth++) {
    const parents: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) parents.push(hash(level[i], level[i + 1] ?? zero(depth)));
    level = parents;
  }
  return level[0];
}
/** EIP-7916: subtrees of 1, 4, 16, ... leaves. */
function progressive(chunks: Uint8Array[], width = 1): Uint8Array {
  if (!chunks.length) return ZERO;
  return hash(merkleize(chunks.slice(0, width), width), progressive(chunks.slice(width), 4 * width));
}
const list = (roots: Uint8Array[]) => hash(progressive(roots), uint(BigInt(roots.length), 32, "length"));
function byteList(data: Uint8Array) {
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < data.length; at += CHUNK) chunks.push(pad(data.subarray(at, at + CHUNK)));
  return hash(progressive(chunks), uint(BigInt(data.length), 32, "length"));
}
/** A progressive container whose fields are all active, at most 8 of them. */
const container = (fields: Uint8Array[]) => hash(progressive(fields), pad([(1 << fields.length) - 1]));
const union = (root: Uint8Array) => hash(root, pad([SELECTOR]));

/** `ssz_transaction`: the payload's root, and the proofs it holds only the lengths of. */
function split(tx: TreeHashTx) {
  const proofs: Uint8Array[] = [];
  const frames = tx.frames.map((f, i) => {
    const at = `frame ${i} `;
    let data = bytes(f.data, at + "data");
    if (f.mode === PROOF) {
      const { claim, proof } = decodeClaim(f.data);
      const witness = bytes(proof, at + "proof");
      proofs.push(witness);
      const elided = bytes(claim, at + "claim");
      data = new Uint8Array(elided.length + 4);
      data.set(elided);
      new DataView(data.buffer).setUint32(elided.length, witness.length);
    }
    return union(
      container([
        uint8(f.mode, at + "mode"),
        uint8(f.flags, at + "flags"),
        pad(bytes(f.target, at + "target", 20)),
        container([uint(f.execution, 8, at + "execution gas"), uint(f.state, 8, at + "state gas")]),
        uint(f.value, 32, at + "value"),
        byteList(data),
      ]),
    );
  });
  const payload = union(
    container([
      uint(tx.chainId, 32, "chain ID"),
      list(tx.nonceKeys.map((key) => uint(key, 32, "nonce key"))),
      uint(tx.nonce, 8, "nonce"),
      pad(bytes(tx.sender, "sender", 20)),
      list(frames),
      container([uint(tx.maxFee, 16, "max fee"), uint(tx.priorityFee, 16, "priority fee")]),
      list(tx.blobs.map((h) => pad(bytes(h, "blob hash", 32)))),
    ]),
  );
  return { payload, proofs };
}

function preimage(tx: TreeHashTx) {
  const out = new Uint8Array(1 + 2 * CHUNK);
  out[0] = SIGNING_PREFIX;
  out.set(split(tx).payload, 1);
  out.set(DOMAIN_FRAME_TX, 1 + CHUNK);
  return out;
}
function transaction(tx: TreeHashTx) {
  const { payload, proofs } = split(tx);
  return hash(payload, list(proofs.map(byteList)));
}

/** `hash_tree_root` of the payload, 40 bytes: every field, and of each proof only its length. */
export const payloadRoot = (tx: TreeHashTx): Hex => bytesToHex(split(tx).payload);
/** EIP-6493's signing data: `0x81 ‖ payloadRoot ‖ domain`. */
export const signingPreimage = (tx: TreeHashTx): Hex => bytesToHex(preimage(tx));
/** `compute_sig_hash_40`. */
export const sigHash40 = (tx: TreeHashTx): Hex => bytesToHex(shake256(preimage(tx), CHUNK));
/** The first 32 bytes of `sigHash40`. */
export const sigHash = (tx: TreeHashTx): Hex => bytesToHex(shake256(preimage(tx), 32));
/** The hash that names the transaction in JSON-RPC. Proofs of the same length share it. */
export const txHash = sigHash;
/** The root of one proof in `Transaction.proofs`. */
export const proofRoot = (proof: Hex): Hex => bytesToHex(byteList(bytes(proof, "proof")));
/** The root of `Transaction.proofs`, the PROOF frames' proofs in frame order. */
export const proofsRoot = (tx: TreeHashTx): Hex => bytesToHex(list(split(tx).proofs.map(byteList)));
/** `hash_tree_root(ssz_transaction(tx))`, 40 bytes. The transaction trie holds `0x06 ‖ txRoot`. */
export const txRoot = (tx: TreeHashTx): Hex => bytesToHex(transaction(tx));
/** The mempool's name for one variant, proofs included: the first 32 bytes of `txRoot`. */
export const payloadHash = (tx: TreeHashTx): Hex => bytesToHex(transaction(tx).subarray(0, 32));
