/**
 * leanSPHINCS as ethereum/EthLib specifies it at commit f0e41b61ed6349f7ae35e8a4528c7da847bf27a8
 * (EthLib/Cryptography/Sphincs/*.lean, CC0-1.0). Profile tested against the NiceTry verifier contract on Daisugi
 * devnet-0: SLH-DSA layout on Keccak-256 truncated to 16 bytes, WOTS+C (w = 4, v = 64, target sum 128,
 * BE32 counter), FORS 24 x 2^10 with T_k over the roots, hypertree layers 8, 8, 10 from the bottom.
 * Public key PK.seed | PK.root (32 B), signature 7740 B.
 *
 * Each function names the Lean definition it transcribes. Written from the specification, not ported from
 * another implementation. TEST SIGNER: no constant-time guarantees, no signature counting, no key storage.
 */
import { concatBytes, equalBytes, keccak } from "./bytes.ts";

// Constants.lean
export const N = 16;
export const MESSAGE_LEN = 32;
export const SEED_LEN = 32;
export const PUB_KEY_SIZE = 2 * N;
const SEED_TAG = new TextEncoder().encode("leanSPHINCS");
const V = 64;
const TARGET_SUM = 128;
const TOP_HEIGHT = 10;
const LOWER_HEIGHT = 8;
const FORS_TREES = 24;
const FORS_HEIGHT = 10;
const MD_BYTES = 30;
const DIGEST_BYTES = 34;
const COUNTER_LEN = 4;
const layerSigSize = (h: number) => COUNTER_LEN + V * N + h * N;
const TREE_OPENING_SIZE = N + FORS_HEIGHT * N;
export const SIG_SIZE = N + FORS_TREES * TREE_OPENING_SIZE + 2 * layerSigSize(LOWER_HEIGHT) + layerSigSize(TOP_HEIGHT);
if (SIG_SIZE !== 7740) throw new Error("SIG_SIZE");
export const SIGNATURE_LIMIT = 2 ** 30;

// Address.lean: AdrsType.code
const WOTS_HASH = 0, WOTS_PK = 1, TREE = 2, FORS_TREE = 3, FORS_ROOTS = 4, WOTS_PRF = 5, FORS_PRF = 6, WOTS_ENC = 7;

// Types.lean: layers counted from the bottom.
type Layer = 0 | 1 | 2;
const BOTTOM: Layer = 0, MIDDLE: Layer = 1, TOP: Layer = 2;
const HEIGHT_OF = [LOWER_HEIGHT, LOWER_HEIGHT, TOP_HEIGHT] as const;
const BELOW_OF = [0, LOWER_HEIGHT, 2 * LOWER_HEIGHT] as const;

interface OtsKey { layer: Layer; tree: number; leaf: number }
/** OtsKey.ofIndex */
const ofIndex = (layer: Layer, idx: number): OtsKey => ({
  layer,
  tree: Math.floor(idx / 2 ** (BELOW_OF[layer] + HEIGHT_OF[layer])),
  leaf: Math.floor(idx / 2 ** BELOW_OF[layer]) % 2 ** HEIGHT_OF[layer],
});

/** encodeAdrs: layer(4) | tree(12) | type(4) | keyPair(4) | word2(4) | word3(4), big-endian. */
function adrs(type: number, layer: number, tree: number, keyPair: number, word2: number, word3: number): Uint8Array {
  const a = new Uint8Array(32);
  const dv = new DataView(a.buffer);
  dv.setUint32(0, layer);
  dv.setBigUint64(8, BigInt(tree));
  dv.setUint32(16, type);
  dv.setUint32(20, keyPair);
  dv.setUint32(24, word2);
  dv.setUint32(28, word3);
  return a;
}
const keyAdrs = (type: number, k: OtsKey, w2: number, w3: number) => adrs(type, k.layer, k.tree, k.leaf, w2, w3);

const be32 = (v: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v);
  return b;
};

/** One key's hash context: `Th`, `PRF`, and everything built from them. */
class Ctx {
  readonly pkSeed: Uint8Array;
  readonly skSeed: Uint8Array | null;
  constructor(pkSeed: Uint8Array, skSeed: Uint8Array | null) {
    this.pkSeed = pkSeed;
    this.skSeed = skSeed;
  }

  /** TweakableHash.th: Trunc_16(Keccak256(PK.seed | ADRS | payload)). */
  th(a: Uint8Array, ...payload: Uint8Array[]): Uint8Array {
    return keccak(concatBytes(this.pkSeed, a, ...payload)).subarray(0, N);
  }

  /** TweakableHash.prf: Th(PK.seed, ADRS, SK.seed). */
  prf(a: Uint8Array): Uint8Array {
    if (!this.skSeed) throw new Error("no secret key");
    return this.th(a, this.skSeed);
  }

  // Ots.lean
  chain(k: OtsKey, i: number, start: number, steps: number, value: Uint8Array): Uint8Array {
    let v = value;
    for (let s = 0; s < steps; s++) v = this.th(keyAdrs(WOTS_HASH, k, i, start + s), v);
    return v;
  }
  otsLeafHash(k: OtsKey, ends: Uint8Array[]) {
    return this.th(keyAdrs(WOTS_PK, k, 0, 0), ...ends);
  }
  otsPublicLeaf(k: OtsKey) {
    const ends = [];
    for (let i = 0; i < V; i++) ends.push(this.chain(k, i, 0, 3, this.prf(keyAdrs(WOTS_PRF, k, i, 0))));
    return this.otsLeafHash(k, ends);
  }
  /** Ots.encode: the codeword of Th(PK.seed, ADRS_enc(K), M | BE32(c)), if its digits sum to 128. */
  encode(k: OtsKey, msg: Uint8Array, counter: number): number[] | null {
    const d = this.th(keyAdrs(WOTS_ENC, k, 0, 0), msg, be32(counter));
    const x: number[] = [];
    let sum = 0;
    for (let i = 0; i < V; i++) {
      const digit = (d[i >> 2] >> (6 - 2 * (i % 4))) & 3;
      x.push(digit);
      sum += digit;
    }
    return sum === TARGET_SUM ? x : null;
  }
  /** Ots.otsSign: the least counter whose encoding is a codeword, then chain i revealed at x_i. */
  otsSign(k: OtsKey, msg: Uint8Array): { counter: number; values: Uint8Array[] } {
    for (let c = 0; c < 2 ** 32; c++) {
      const x = this.encode(k, msg, c);
      if (!x) continue;
      const values = x.map((xi, i) => this.chain(k, i, 0, xi, this.prf(keyAdrs(WOTS_PRF, k, i, 0))));
      return { counter: c, values };
    }
    throw new Error("no codeword");
  }
  /** Ots.otsLeaf */
  otsLeaf(k: OtsKey, msg: Uint8Array, counter: number, y: Uint8Array[]): Uint8Array | null {
    const x = this.encode(k, msg, counter);
    if (!x) return null;
    return this.otsLeafHash(k, x.map((xi, i) => this.chain(k, i, xi, 3 - xi, y[i])));
  }

  // Tree.lean
  nodeHash(layer: Layer, tree: number, z: number, j: number, l: Uint8Array, r: Uint8Array) {
    return this.th(adrs(TREE, layer, tree, 0, z, j), l, r);
  }
  /** Tree.buildTree: every level, leaves first. levels[z][j] is X_{z,j}. */
  buildTree(layer: Layer, tree: number): Uint8Array[][] {
    const h = HEIGHT_OF[layer];
    const levels: Uint8Array[][] = [[]];
    for (let e = 0; e < 2 ** h; e++) levels[0].push(this.otsPublicLeaf({ layer, tree, leaf: e }));
    for (let z = 1; z <= h; z++) {
      const below = levels[z - 1];
      const level = [];
      for (let j = 0; j < below.length / 2; j++) level.push(this.nodeHash(layer, tree, z, j, below[2 * j], below[2 * j + 1]));
      levels.push(level);
    }
    return levels;
  }
  /** Tree.fold, via Merkle.climb from position (0, e). */
  fold(layer: Layer, tree: number, e: number, leaf: Uint8Array, path: Uint8Array[]) {
    let cur = leaf;
    let index = e;
    path.forEach((sib, level) => {
      const [l, r] = index % 2 === 0 ? [cur, sib] : [sib, cur];
      index >>= 1;
      cur = this.nodeHash(layer, tree, level + 1, index, l, r);
    });
    return cur;
  }

  // Fors.lean
  forsAdrs(idx: number, type: number, z: number, j: number) {
    return keyAdrs(type, ofIndex(BOTTOM, idx), z, j);
  }
  forsLeafHash(idx: number, kappa: number, s: number, secret: Uint8Array) {
    return this.th(this.forsAdrs(idx, FORS_TREE, 0, kappa * 2 ** FORS_HEIGHT + s), secret);
  }
  forsNodeHash(idx: number, kappa: number, z: number, j: number, l: Uint8Array, r: Uint8Array) {
    return this.th(this.forsAdrs(idx, FORS_TREE, z, kappa * 2 ** (FORS_HEIGHT - z) + j), l, r);
  }
  forsSecret(idx: number, kappa: number, s: number) {
    return this.prf(this.forsAdrs(idx, FORS_PRF, 0, kappa * 2 ** FORS_HEIGHT + s));
  }
  forsPkFromRoots(idx: number, roots: Uint8Array[]) {
    return this.th(this.forsAdrs(idx, FORS_ROOTS, 0, 0), ...roots);
  }
  /** Fors.forsSign: openings and the FORS public key. */
  forsSign(idx: number, leaves: number[]) {
    const openings: { secret: Uint8Array; path: Uint8Array[] }[] = [];
    const roots: Uint8Array[] = [];
    for (let kappa = 0; kappa < FORS_TREES; kappa++) {
      let level: Uint8Array[] = [];
      for (let s = 0; s < 2 ** FORS_HEIGHT; s++) level.push(this.forsLeafHash(idx, kappa, s, this.forsSecret(idx, kappa, s)));
      const path: Uint8Array[] = [];
      for (let z = 1; z <= FORS_HEIGHT; z++) {
        path.push(level[(leaves[kappa] >> (z - 1)) ^ 1]);
        const next = [];
        for (let j = 0; j < level.length / 2; j++) next.push(this.forsNodeHash(idx, kappa, z, j, level[2 * j], level[2 * j + 1]));
        level = next;
      }
      openings.push({ secret: this.forsSecret(idx, kappa, leaves[kappa]), path });
      roots.push(level[0]);
    }
    return { openings, pk: this.forsPkFromRoots(idx, roots) };
  }
  /** Fors.forsRecover */
  forsRecover(idx: number, leaves: number[], openings: { secret: Uint8Array; path: Uint8Array[] }[]) {
    const roots = openings.map((o, kappa) => {
      let cur = this.forsLeafHash(idx, kappa, leaves[kappa], o.secret);
      let index = leaves[kappa];
      o.path.forEach((sib, level) => {
        const [l, r] = index % 2 === 0 ? [cur, sib] : [sib, cur];
        index >>= 1;
        cur = this.forsNodeHash(idx, kappa, level + 1, index, l, r);
      });
      return cur;
    });
    return this.forsPkFromRoots(idx, roots);
  }
}

// Digest.lean
/** H_msg: the first 34 bytes of Keccak(Z | BE32(0)) | Keccak(Z | BE32(1)), Z = R | PK.seed | PK.root | M. */
function hMsg(r: Uint8Array, pkSeed: Uint8Array, pkRoot: Uint8Array, msg: Uint8Array) {
  const z = concatBytes(r, pkSeed, pkRoot, msg);
  return concatBytes(keccak(concatBytes(z, be32(0))), keccak(concatBytes(z, be32(1)))).subarray(0, DIGEST_BYTES);
}
/** msbField: `width` bits from bit `offset`, most significant first. */
function msbField(d: Uint8Array, offset: number, width: number) {
  let v = 0;
  for (let j = 0; j < width; j++) {
    const p = offset + j;
    v = 2 * v + ((d[p >> 3] >> (7 - (p % 8))) & 1);
  }
  return v;
}
/** digestIndex and digestLeaves. */
function digestFields(d: Uint8Array) {
  const tree = ((d[MD_BYTES] << 16) | (d[MD_BYTES + 1] << 8) | d[MD_BYTES + 2]) % 2 ** (TOP_HEIGHT + LOWER_HEIGHT);
  const leaf = d[MD_BYTES + 3] % 2 ** LOWER_HEIGHT;
  const leaves = Array.from({ length: FORS_TREES }, (_, kappa) => msbField(d, FORS_HEIGHT * kappa, FORS_HEIGHT));
  return { idx: tree * 2 ** LOWER_HEIGHT + leaf, leaves };
}
/** prfMsg: R = Trunc_16(Keccak(SK.prf | PK.seed | 0x00 | 0x0b | "leanSPHINCS" | M)). */
const prfMsg = (skPrf: Uint8Array, optRand: Uint8Array, msg: Uint8Array) =>
  keccak(concatBytes(skPrf, optRand, Uint8Array.of(0, SEED_TAG.length), SEED_TAG, msg)).subarray(0, N);

// KeyGen.lean
/** expandKey: PK.seed = Trunc_16(Keccak("leanSPHINCS" | SK.seed | 0)), SK.prf = Keccak("leanSPHINCS" | SK.seed | 1). */
function expandKey(seed: Uint8Array) {
  return {
    pkSeed: keccak(concatBytes(SEED_TAG, seed, Uint8Array.of(0))).subarray(0, N),
    skPrf: keccak(concatBytes(SEED_TAG, seed, Uint8Array.of(1))),
  };
}

function checkLen(name: string, b: Uint8Array, n: number) {
  if (b.length !== n) throw new RangeError(`${name} must be ${n} bytes, got ${b.length}`);
}

/** A key with its top tree built once. Every output equals the stateless `sign(seed, msg)` of the spec. */
export class LeanSphincsSigner {
  readonly publicKey: Uint8Array;
  readonly #ctx: Ctx;
  readonly #skPrf: Uint8Array;
  readonly #top: Uint8Array[][];

  constructor(seed: Uint8Array) {
    checkLen("seed", seed, SEED_LEN);
    const { pkSeed, skPrf } = expandKey(seed);
    this.#ctx = new Ctx(pkSeed, seed.slice());
    this.#skPrf = skPrf;
    this.#top = this.#ctx.buildTree(TOP, 0);
    this.publicKey = concatBytes(pkSeed, this.#top[TOP_HEIGHT][0]);
  }

  /** Sign.signWith. Deterministic. The caller must keep the key under 2^30 signatures. */
  sign(msg: Uint8Array): Uint8Array {
    checkLen("message", msg, MESSAGE_LEN);
    const ctx = this.#ctx;
    const root = this.#top[TOP_HEIGHT][0];
    const r = prfMsg(this.#skPrf, ctx.pkSeed, msg);
    const { idx, leaves } = digestFields(hMsg(r, ctx.pkSeed, root, msg));
    const fors = ctx.forsSign(idx, leaves);
    const parts: Uint8Array[] = [r];
    for (const o of fors.openings) parts.push(o.secret, ...o.path);
    let signed = fors.pk;
    for (const layer of [BOTTOM, MIDDLE, TOP] as const) {
      const k = ofIndex(layer, idx);
      const levels = layer === TOP ? this.#top : ctx.buildTree(layer, k.tree);
      const { counter, values } = ctx.otsSign(k, signed);
      const path = Array.from({ length: HEIGHT_OF[layer] }, (_, z) => levels[z][(k.leaf >> z) ^ 1]);
      parts.push(be32(counter), ...values, ...path);
      signed = levels[HEIGHT_OF[layer]][0];
    }
    const sig = concatBytes(...parts);
    checkLen("signature", sig, SIG_SIZE);
    return sig;
  }
}

/** KeyGen.keyGen: the 32-byte public key PK.seed | PK.root of a 32-byte seed. */
export const keyGen = (seed: Uint8Array) => new LeanSphincsSigner(seed).publicKey;

/** Sign.sign: stateless; rebuilds the top tree on every call. */
export const sign = (seed: Uint8Array, msg: Uint8Array) => new LeanSphincsSigner(seed).sign(msg);

/**
 * Verify.verify, with Serialization's length checks: `null` when an input has the wrong length
 * (the EthLib vectors' "rejected"), otherwise whether the signature verifies.
 */
export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean | null {
  if (pk.length !== PUB_KEY_SIZE || msg.length !== MESSAGE_LEN || sig.length !== SIG_SIZE) return null;
  const pkSeed = pk.subarray(0, N);
  const pkRoot = pk.subarray(N, 2 * N);
  const ctx = new Ctx(pkSeed, null);
  const at = (o: number) => sig.subarray(o, o + N);
  const { idx, leaves } = digestFields(hMsg(at(0), pkSeed, pkRoot, msg));
  const openings = Array.from({ length: FORS_TREES }, (_, kappa) => {
    const base = N + kappa * TREE_OPENING_SIZE;
    return { secret: at(base), path: Array.from({ length: FORS_HEIGHT }, (_, l) => at(base + N + l * N)) };
  });
  let msgOfLayer = ctx.forsRecover(idx, leaves, openings);
  let offset = N + FORS_TREES * TREE_OPENING_SIZE;
  for (const layer of [BOTTOM, MIDDLE, TOP] as const) {
    const h = HEIGHT_OF[layer];
    const k = ofIndex(layer, idx);
    const counter = new DataView(sig.buffer, sig.byteOffset + offset, 4).getUint32(0);
    const y = Array.from({ length: V }, (_, i) => at(offset + COUNTER_LEN + i * N));
    const path = Array.from({ length: h }, (_, l) => at(offset + COUNTER_LEN + V * N + l * N));
    const leaf = ctx.otsLeaf(k, msgOfLayer, counter, y);
    if (!leaf) return false;
    msgOfLayer = ctx.fold(layer, k.tree, k.leaf, leaf, path);
    offset += layerSigSize(h);
  }
  return equalBytes(msgOfLayer, pkRoot);
}

/** Byte offsets of each field, for building targeted invalid fixtures. */
export const SIG_LAYOUT = {
  randomizer: 0,
  fors: N,
  bottom: N + FORS_TREES * TREE_OPENING_SIZE,
  middle: N + FORS_TREES * TREE_OPENING_SIZE + layerSigSize(LOWER_HEIGHT),
  top: N + FORS_TREES * TREE_OPENING_SIZE + 2 * layerSigSize(LOWER_HEIGHT),
  layerChainValues: COUNTER_LEN,
  layerPath: COUNTER_LEN + V * N,
} as const;
