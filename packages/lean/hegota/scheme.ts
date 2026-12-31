/**
 * leanSPHINCS at its 160-bit parameter set, as ethereum/lean-sphincs specifies it at commit
 * 27c690a43fef4df2077002ab50bbbd0fd5c79f49 (formal/Scheme/Spec.lean), the commit EIP-8141's
 * LEANSPHINCS_VERIFIER (0x81a3) pins. It is a different parameter set from the Daisugi signer in
 * ../leansphincs.ts: 20-byte hashes, layers 5, 5, 20, FORS 17 x 2^10, WOTS+C w = 16, v = 40, T = 375,
 * secrets from SHAKE256, a 40-byte public key and message, and a 6,772-byte signature.
 *
 * Each function names the Spec.lean definition it transcribes. No constant-time guarantees, no
 * signature counting, no key storage. Runs in Node and in browsers or Web Workers: SHAKE256 comes from ./shake.ts and
 * Keccak-256 from viem, with no Node built-ins.
 */
import { concatBytes, equalBytes, keccak } from "../bytes.js";
import { shake256 } from "./shake.js";

// Parameters
export const N = 20;
const LAYERS = [5, 5, 20] as const;
const TOP = LAYERS[2];
const K = 17;
const A = 10;
const V = 40;
const W = 16;
const T = 375;
export const MSG_LEN = 40;
export const SEED_LEN = 32;
export const PK_LEN = 2 * N;
const WOTS_LEN = 4 + V * N;
const FORS_LEN = K * (A + 1) * N;
export const SIG_LEN = N + FORS_LEN + LAYERS.reduce((s, h) => s + WOTS_LEN + h * N, 0);
if (SIG_LEN !== 6772) throw Error("SIG_LEN");
const ATTEMPTS = 2 ** 32;

/**
 * Profile.b and Profile.limit: the signer keeps the first 2^b leaves of the top tree, and a key serves at most
 * `limit` signing requests, repeats and failed requests included. The profile is a keygen input: it changes the key.
 */
export const PROFILES = {
  standard: { b: 10, limit: 130_687 },
  automated: { b: 20, limit: 33_981_680 },
} as const;
export type Profile = keyof typeof PROFILES;
export const STANDARD_SIGNING_LIMIT = PROFILES.standard.limit;
export const AUTOMATED_SIGNING_LIMIT = PROFILES.automated.limit;

const utf8 = (s: string) => new TextEncoder().encode(s);
const TAG = utf8("leanSPHINCS");
const CONTEXT = utf8("leanSPHINCS:160-v1");
const FRAME = concatBytes(Uint8Array.of(0x00, CONTEXT.length), CONTEXT);

// Address types: 0 to 6 are FIPS 205's.
export const CHAIN = 0;
const WOTS_PK = 1, TREE = 2, FORS_TREE = 3, FORS_ROOTS = 4, WOTS_PRF = 5, FORS_PRF = 6;
const ENCODING = 7, SURROGATE = 8, KEYS = 9;

// Hashes
const be4 = (x: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, x);
  return b;
};

function put4(a: Uint8Array, at: number, x: number) {
  a[at] = x >>> 24;
  a[at + 1] = x >>> 16;
  a[at + 2] = x >>> 8;
  a[at + 3] = x;
}

/**
 * adrs: FIPS 205's 22-byte ADRSc. layer (1) | tree (8) | type (1) | keypair (4) | word2 (4) | word3 (4).
 * Tree indices stay below 2^25, so the tree's four high bytes are zero.
 */
export function adrs(layer: number, tree: number, typ: number, keypair = 0, word2 = 0, word3 = 0) {
  const a = new Uint8Array(22);
  a[0] = layer;
  a[9] = typ;
  put4(a, 5, tree);
  put4(a, 10, keypair);
  put4(a, 14, word2);
  put4(a, 18, word3);
  return a;
}

const chunks = (x: Uint8Array, size: number) =>
  Array.from({ length: x.length / size }, (_, i) => x.subarray(i * size, (i + 1) * size));

type Node = (z: number, i: number, x: Uint8Array) => Uint8Array;

/** merkle: the levels of a tree, leaves first. */
function merkle(node: Node, height: number, leaves: Uint8Array[]) {
  const levels = [leaves];
  for (let z = 1; z <= height; z++) {
    const low = levels[z - 1];
    levels.push(Array.from({ length: low.length / 2 }, (_, i) => node(z, i, concatBytes(low[2 * i], low[2 * i + 1]))));
  }
  return levels;
}

/** climb: the root from a leaf and its siblings. */
function climb(node: Node, value: Uint8Array, index: number, path: Uint8Array[]) {
  return path.reduce(
    (v, sibling, z) =>
      node(z + 1, Math.floor(index / 2 ** (z + 1)), Math.floor(index / 2 ** z) % 2 === 0 ? concatBytes(v, sibling) : concatBytes(sibling, v)),
    value,
  );
}

const pathOf = (levels: Uint8Array[][], leaf: number, height: number) =>
  Array.from({ length: height }, (_, z) => levels[z][Math.floor(leaf / 2 ** z) ^ 1]);

/** The hashes keyed by the public parameter P. ./wasm.ts replaces `hash`, `xof` and `chain` with faster ones for signing; `verify` never does. */
export class Hashes {
  readonly P: Uint8Array;
  constructor(P: Uint8Array) {
    this.P = P;
  }

  /** Keccak-256 of the concatenated parts. */
  hash(...parts: Uint8Array[]) {
    return keccak(concatBytes(...parts));
  }

  /** The first `length` bytes of SHAKE256 of the concatenated parts. */
  xof(length: number, ...parts: Uint8Array[]) {
    return shake256(concatBytes(...parts), length);
  }

  th(address: Uint8Array, x: Uint8Array) {
    return this.hash(this.P, address, x).subarray(0, N);
  }

  secrets(S: Uint8Array, count: number, address: Uint8Array) {
    return chunks(this.xof(count * N, this.P, address, S), N);
  }

  chain(layer: number, tree: number, leaf: number, i: number, value: Uint8Array, start: number, stop: number) {
    for (let j = start; j < stop; j++) value = this.th(adrs(layer, tree, CHAIN, leaf, i, j), value);
    return value;
  }

  /** digits: V nibbles of the encoding hash, most significant first. */
  digits(layer: number, tree: number, leaf: number, M: Uint8Array, counter: Uint8Array) {
    const h = this.hash(this.P, adrs(layer, tree, ENCODING, leaf), M, counter);
    const x: number[] = [];
    for (let i = 0; i < V / 2; i++) x.push(h[i] >> 4, h[i] & 15);
    return x;
  }

  wotsSecrets(S: Uint8Array, layer: number, tree: number, leaf: number) {
    return this.secrets(S, V, adrs(layer, tree, WOTS_PRF, leaf));
  }

  wotsPk(S: Uint8Array, layer: number, tree: number, leaf: number) {
    const ends = this.wotsSecrets(S, layer, tree, leaf).map((x, i) => this.chain(layer, tree, leaf, i, x, 0, W - 1));
    return this.th(adrs(layer, tree, WOTS_PK, leaf), concatBytes(...ends));
  }

  /** wotsCounter and wotsSign: the least counter whose digits sum to T. */
  wotsSign(S: Uint8Array, layer: number, tree: number, leaf: number, M: Uint8Array) {
    for (let c = 0; c < ATTEMPTS; c++) {
      const x = this.digits(layer, tree, leaf, M, be4(c));
      if (x.reduce((s, d) => s + d, 0) !== T) continue;
      const starts = this.wotsSecrets(S, layer, tree, leaf);
      return concatBytes(be4(c), ...starts.map((s, i) => this.chain(layer, tree, leaf, i, s, 0, x[i])));
    }
    throw Error("no WOTS+C counter");
  }

  wotsPkFromSig(layer: number, tree: number, leaf: number, M: Uint8Array, sig: Uint8Array) {
    const x = this.digits(layer, tree, leaf, M, sig.subarray(0, 4));
    if (x.reduce((s, d) => s + d, 0) !== T) return null;
    const ends = chunks(sig.subarray(4), N).map((v, i) => this.chain(layer, tree, leaf, i, v, x[i], W - 1));
    return this.th(adrs(layer, tree, WOTS_PK, leaf), concatBytes(...ends));
  }

  treeNode(layer: number, tree: number): Node {
    return (z, i, x) => this.th(adrs(layer, tree, TREE, 0, z, i), x);
  }

  forsNode(tree: number, leaf: number, c: number): Node {
    return (z, i, x) => this.th(adrs(0, tree, FORS_TREE, leaf, z, c * 2 ** (A - z) + i), x);
  }

  forsSign(S: Uint8Array, tree: number, leaf: number, indices: number[]) {
    const roots: Uint8Array[] = [];
    const sig: Uint8Array[] = [];
    indices.forEach((s, c) => {
      const node = this.forsNode(tree, leaf, c);
      const sk = this.secrets(S, 2 ** A, adrs(0, tree, FORS_PRF, leaf, 0, c * 2 ** A));
      const levels = merkle(node, A, sk.map((x, j) => node(0, j, x)));
      roots.push(levels[A][0]);
      sig.push(sk[s], ...pathOf(levels, s, A));
    });
    return { key: this.th(adrs(0, tree, FORS_ROOTS, leaf), concatBytes(...roots)), sig: concatBytes(...sig) };
  }

  forsPkFromSig(tree: number, leaf: number, indices: number[], sig: Uint8Array) {
    const roots = chunks(sig, (A + 1) * N).map((opening, c) => {
      const node = this.forsNode(tree, leaf, c);
      const s = indices[c];
      return climb(node, node(0, s, opening.subarray(0, N)), s, chunks(opening.subarray(N), N));
    });
    return this.th(adrs(0, tree, FORS_ROOTS, leaf), concatBytes(...roots));
  }
}

const toBig = (x: Uint8Array) => x.reduce((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

/** digest: FIPS 205's H_msg. The 30-bit hypertree index (bottom layer lowest) and the K FORS indices. */
function digest(h: Hashes, R: Uint8Array, root: Uint8Array, m: Uint8Array) {
  const d = h.hash(R, h.P, root, FRAME, m);
  const index = (new DataView(d.buffer, d.byteOffset).getUint32(22) % 2 ** 25) * 2 ** 5 + (d[26] % 2 ** 5);
  const bits = toBig(d.subarray(0, 22));
  const indices = Array.from({ length: K }, (_, c) => Number((bits >> BigInt(176 - A * (c + 1))) & BigInt(2 ** A - 1)));
  return { index, indices };
}

/** position: (tree, leaf) of the index at a layer. */
function position(index: number, layer: number) {
  const below = LAYERS.slice(0, layer).reduce((s, h) => s + h, 0);
  const e = Math.floor(index / 2 ** below);
  return { tree: Math.floor(e / 2 ** LAYERS[layer]), leaf: e % 2 ** LAYERS[layer] };
}

const beN = (x: bigint) => {
  const out = new Uint8Array(N);
  for (let i = N - 1; i >= 0; i--, x >>= 8n) out[i] = Number(x & 0xffn);
  return out;
};

export function checkLen(name: string, b: Uint8Array, n: number) {
  if (!(b instanceof Uint8Array) || b.length !== n) throw RangeError(`${name} must be ${n} bytes`);
}

/** keygen's first hash of the seed: the public parameter P, then the key that randomizes signatures. */
const expand = (S: Uint8Array, profile: Profile) =>
  shake256(concatBytes(TAG, new Uint8Array(8), Uint8Array.of(PROFILES[profile].b), adrs(0, 0, KEYS), S), N + 32);

/** The first 20 bytes of a seed's public key, for one hash where the whole key takes about 629,000. */
export function publicKeyPrefix(seed: Uint8Array, profile: Profile = "standard"): Uint8Array {
  checkLen("seed", seed, SEED_LEN);
  return expand(seed, profile).slice(0, N);
}

/** SecretKey and keygen: the key of seed S whose signer keeps the first 2^b leaves of the top tree. */
export class LeanSphincs {
  readonly publicKey: Uint8Array;
  readonly profile: Profile;
  readonly #S: Uint8Array;
  readonly #prf: Uint8Array;
  readonly #root: Uint8Array;
  readonly #b: number;
  readonly #kept: Uint8Array[][];
  readonly #surrogates: Uint8Array[];
  readonly #h: Hashes;

  constructor(seed: Uint8Array, profile: Profile = "standard", hashes = (P: Uint8Array) => new Hashes(P)) {
    checkLen("seed", seed, SEED_LEN);
    const b = PROFILES[profile].b;
    const S = new Uint8Array(seed);
    const o = expand(S, profile);
    const h = hashes(o.slice(0, N));
    const node = h.treeNode(2, 0);
    const kept = merkle(node, b, Array.from({ length: 2 ** b }, (_, j) => h.wotsPk(S, 2, 0, j)));
    const surrogates = b < TOP ? h.secrets(S, TOP - b, adrs(2, 0, SURROGATE)) : [];
    const root = surrogates.reduce((r, s, j) => node(b + j + 1, 0, concatBytes(r, s)), kept[b][0]);
    this.profile = profile;
    this.#S = S;
    this.#prf = o.slice(N);
    this.#root = root;
    this.#b = b;
    this.#kept = kept;
    this.#surrogates = surrogates;
    this.#h = h;
    this.publicKey = concatBytes(h.P, root);
  }

  /** sign: deterministic, over a 40-byte message. The caller must stay under PROFILES[profile].limit requests per key. */
  sign(m: Uint8Array): Uint8Array {
    checkLen("message", m, MSG_LEN);
    const h = this.#h;
    const o = keccak(concatBytes(this.#prf, h.P, FRAME, m));
    let R = toBig(o.subarray(0, N));
    let found: { R: Uint8Array; index: number; indices: number[] } | null = null;
    for (let i = 0; i < ATTEMPTS && !found; i++, R = (R + 1n) % (1n << BigInt(8 * N))) {
      const d = digest(h, beN(R), this.#root, m);
      if (position(d.index, 2).leaf < 2 ** this.#b) found = { R: beN(R), ...d };
    }
    if (!found) throw Error("no randomizer");
    const { tree, leaf } = position(found.index, 0);
    const fors = h.forsSign(this.#S, tree, leaf, found.indices);
    const parts = [found.R, fors.sig];
    let M = fors.key;
    for (let layer = 0; layer < 3; layer++) {
      const p = position(found.index, layer);
      parts.push(h.wotsSign(this.#S, layer, p.tree, p.leaf, M));
      if (layer < 2) {
        const height = LAYERS[layer];
        const leaves = Array.from({ length: 2 ** height }, (_, j) => h.wotsPk(this.#S, layer, p.tree, j));
        const levels = merkle(h.treeNode(layer, p.tree), height, leaves);
        parts.push(...pathOf(levels, p.leaf, height));
        M = levels[height][0];
      } else {
        parts.push(...pathOf(this.#kept, p.leaf, this.#b), ...this.#surrogates);
      }
    }
    const sig = concatBytes(...parts);
    checkLen("signature", sig, SIG_LEN);
    return sig;
  }
}

/** verify: every input of the right lengths is decoded; wrong lengths are false, never an exception. */
export function verify(pk: Uint8Array, m: Uint8Array, sig: Uint8Array): boolean {
  if (pk.length !== PK_LEN || m.length !== MSG_LEN || sig.length !== SIG_LEN) return false;
  const h = new Hashes(pk.subarray(0, N));
  const root = pk.subarray(N);
  const { index, indices } = digest(h, sig.subarray(0, N), root, m);
  const p0 = position(index, 0);
  let M: Uint8Array | null = h.forsPkFromSig(p0.tree, p0.leaf, indices, sig.subarray(N, N + FORS_LEN));
  let at = N + FORS_LEN;
  for (let layer = 0; layer < 3; layer++) {
    const { tree, leaf } = position(index, layer);
    M = h.wotsPkFromSig(layer, tree, leaf, M, sig.subarray(at, at + WOTS_LEN));
    if (!M) return false;
    at += WOTS_LEN;
    M = climb(h.treeNode(layer, tree), M, leaf, chunks(sig.subarray(at, at + LAYERS[layer] * N), N));
    at += LAYERS[layer] * N;
  }
  return equalBytes(M, root);
}

/** Byte offsets of the signature's fields, for targeted negative tests. */
export const SIG_LAYOUT = {
  randomizer: 0,
  fors: N,
  layers: [0, 1, 2].map((l) => N + FORS_LEN + LAYERS.slice(0, l).reduce((s, h) => s + WOTS_LEN + h * N, 0)),
} as const;
