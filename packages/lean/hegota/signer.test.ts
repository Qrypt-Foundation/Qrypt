/**
 * The WebAssembly hashes against scheme.ts's, and what the signer does when they are missing, broken or wrong.
 * node_modules/.bin/tsx --test packages/lean/hegota/signer.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sha256 } from "viem";
import { EMBEDDED_PATH, buildModule, embedded } from "./keccak.gen.ts";
import { Hashes, LeanSphincs as Reference, PROFILES } from "./scheme.ts";
import { LeanSphincs, MSG_LEN, SIG_LAYOUT, SIG_LEN, verify } from "./protocol.ts";
import { WasmHashes } from "./wasm.ts";

type Exports = { mem: WebAssembly.Memory; f(state: number): void; chain(block: number, start: number, stop: number): void };
const random = (n: number) => new Uint8Array(randomBytes(n));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const DATA = 192; // Below it the page holds the round constants.

/** Runs `fn` with every new WebAssembly instance's exports passed through `change`; returns the pages they used. */
function tamper(change: (real: Exports) => Partial<Exports>, fn: () => void) {
  const Real = WebAssembly.Instance;
  const pages: Uint8Array[] = [];
  WebAssembly.Instance = function (module: WebAssembly.Module) {
    const real = new Real(module).exports as unknown as Exports;
    pages.push(new Uint8Array(real.mem.buffer));
    return { exports: { ...real, ...change(real) } };
  } as unknown as typeof WebAssembly.Instance;
  try {
    fn();
  } finally {
    WebAssembly.Instance = Real;
  }
  return pages;
}
/** Runs `fn` and returns how often the signer said it left WebAssembly. */
function fallbacks(fn: () => void) {
  const { warn } = console;
  let n = 0;
  console.warn = () => void n++;
  try {
    fn();
  } finally {
    console.warn = warn;
  }
  return n;
}
/** Runs `fn` with a profile's top tree cut to 2^b leaves, the profile's only parameter: the reference needs 2.4 s for 2^10. */
function depth(profile: keyof typeof PROFILES, b: number, fn: () => void) {
  const p = PROFILES[profile] as { b: number };
  const real = p.b;
  p.b = b;
  try {
    fn();
  } finally {
    p.b = real;
  }
}
const small = (fn: () => void) => () => depth("standard", 6, fn);
const clean = (page: Uint8Array) => page.subarray(DATA).every((b) => b === 0) && page.subarray(0, DATA).some((b) => b !== 0);

const SEED = new Uint8Array(32);
const MSG = Uint8Array.from({ length: MSG_LEN }, (_, i) => i);
/** The reference's key and signature for SEED and MSG with the small tree. */
let PK: string, SIG: string;
small(() => {
  const key = new Reference(SEED);
  [PK, SIG] = [hex(key.publicKey), hex(key.sign(MSG))];
})();

test("scheme.ts's own hashes still give lean-sphincs evm/sphincs.py's key and signature for seed 0^32", () => {
  const key = new Reference(SEED);
  assert.equal(hex(key.publicKey), "7738fcd7f59fb18e3bbc9fd651c118d08f24fa60061fe4e5792cf79cf3fd4b17397b1206a7a180c2");
  assert.equal(sha256(key.sign(MSG)), "0x0f35114609e87795cbfaa6cdf7571200bd3e92fa9894ec1cbf7de69c0f3549f7");
});

test("the embedded module is what keccak.gen.ts builds, and it imports nothing", () => {
  assert.equal(readFileSync(EMBEDDED_PATH, "utf8"), embedded());
  const module = new WebAssembly.Module(buildModule());
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.deepEqual(WebAssembly.Module.exports(module).map((e) => e.name), ["mem", "f", "chain"]);
});

test("Keccak-256, SHAKE256 and the hash chain match scheme.ts's around the 136-byte rate", () => {
  const P = random(20);
  const [wasm, plain] = [new WasmHashes(P), new Hashes(P)];
  for (const n of [0, 1, 7, 8, 74, 120, 127, 128, 134, 135, 136, 137, 143, 144, 271, 272, 273, 407, 408, 409, 842]) {
    const data = random(n);
    const cut = Math.floor(n / 3);
    const parts = [data.subarray(0, cut), data.subarray(cut)];
    assert.equal(hex(wasm.hash(...parts)), hex(plain.hash(data)), `keccak256 of ${hex(data)}`);
    for (const length of [0, 1, 52, 135, 136, 137, 272, 800, 20 * 1024]) {
      const expected = createHash("shake256", { outputLength: length }).update(data).digest("hex");
      assert.equal(hex(wasm.xof(length, ...parts)), expected, `shake256 of ${hex(data)} to ${length}`);
    }
  }
  for (let start = 0; start < 16; start++)
    for (let stop = start; stop < 16; stop++) {
      const at = [2, 2 ** 25 - 1, 2 ** 20 - 1, 39] as const;
      const value = random(20);
      assert.equal(hex(wasm.chain(...at, value, start, stop)), hex(plain.chain(...at, value, start, stop)), `${hex(value)} ${start}-${stop}`);
    }
});

/** Both signers on a random key and random messages, which the failure messages name. */
function same(profile: keyof typeof PROFILES, messages: number) {
  const seed = random(32);
  const [fast, slow] = [new LeanSphincs(seed, profile), new Reference(seed, profile)];
  assert.equal(fast.profile, profile);
  assert.equal(hex(fast.publicKey), hex(slow.publicKey), `seed ${hex(seed)}`);
  for (let i = 0; i < messages; i++) {
    const m = random(MSG_LEN);
    const sig = fast.sign(m);
    assert.equal(hex(sig), hex(slow.sign(m)), `seed ${hex(seed)} message ${hex(m)}`);
    assert(verify(slow.publicKey, m, sig));
    for (const at of [0, SIG_LAYOUT.fors, ...SIG_LAYOUT.layers, SIG_LEN - 1, ...random(8).map((b) => (b * 26) % SIG_LEN)]) {
      const bad = sig.slice();
      bad[at] ^= 1 << (i % 8);
      assert(!verify(slow.publicKey, m, bad), `byte ${at}`);
    }
  }
}
test("random keys and messages give the reference's bytes, and a changed signature is refused", () => {
  same("standard", 3);
  for (let k = 0; k < 3; k++) depth("standard", 5 + k, () => same("standard", 2));
});
// The real 2^20 leaves take the reference about 40 minutes.
test("the automated profile gives the reference's bytes too, over a small tree", () => depth("automated", 8, () => same("automated", 2)));

test("the signer keeps its own copy of the seed, also of a Node Buffer", small(() => {
  for (const Signer of [LeanSphincs, Reference]) {
    const seed = Buffer.from(new Uint8Array(32).fill(7));
    const signer = new Signer(seed);
    const m = new Uint8Array(MSG_LEN).fill(1);
    seed.fill(0);
    assert(verify(signer.publicKey, m, signer.sign(m)));
  }
}));

test("an input that does not fit the page with its padding is refused", () => {
  const wasm = new WasmHashes(new Uint8Array(20));
  const slow = new Hashes(new Uint8Array(20));
  const most = new Uint8Array(65_143).fill(5);
  assert.deepEqual(wasm.hash(most), slow.hash(most));
  for (const more of [1, 136, 400]) assert.throws(() => wasm.hash(new Uint8Array(65_143 + more)), RangeError);
});

test("wrong lengths throw at once, without a fallback", () => {
  const key = new LeanSphincs(SEED);
  assert.equal(
    fallbacks(() => {
      assert.throws(() => new LeanSphincs(SEED.subarray(1)), RangeError);
      assert.throws(() => new LeanSphincs(new Uint8Array(33)), RangeError);
      assert.throws(() => key.sign(MSG.subarray(1)), RangeError);
      assert.throws(() => key.sign(new Uint8Array(41)), RangeError);
    }),
    0,
  );
});

test("the page is wiped after key generation and after each signature", small(() => {
  let key: LeanSphincs;
  let used = 0;
  const [page] = tamper(
    ({ chain }) => ({ chain: (...a) => (used++, chain(...a)) }),
    () => (key = new LeanSphincs(SEED)),
  );
  assert(used > 0 && clean(page), "after key generation");
  used = 0;
  assert.equal(hex(key!.sign(MSG)), SIG);
  assert(used > 0 && clean(page), "after a signature");
}));

test("without WebAssembly, or with it blocked, the key and the signature are the same", small(() => {
  const Real = WebAssembly;
  const blocked = { ...Real, Module: function () { throw new Real.CompileError("violates the Content Security Policy"); } };
  for (const value of [undefined, blocked]) {
    Object.defineProperty(globalThis, "WebAssembly", { value, configurable: true, writable: true });
    try {
      let key: LeanSphincs;
      assert.equal(fallbacks(() => (key = new LeanSphincs(SEED))), 1);
      assert.equal(hex(key!.publicKey), PK);
      assert.equal(fallbacks(() => assert.equal(hex(key.sign(MSG)), SIG)), 0);
    } finally {
      Object.defineProperty(globalThis, "WebAssembly", { value: Real, configurable: true, writable: true });
    }
  }
}));

test("a key generation that goes wrong is caught, wiped and done again by scheme.ts", small(() => {
  const flip = (page: Uint8Array, block: number) => void (page[block + 42] ^= 1);
  // From the first chain; from the middle on; from the last leaf's check on; and a trap with secrets in the page.
  for (const [from, trap] of [[0, false], [1000, false], [40 + 2 * 64 * 40, false], [1000, true]] as const) {
    let calls = 0;
    let key: LeanSphincs;
    const n = fallbacks(() => {
      const [page] = tamper(
        ({ mem, chain }) => ({
          chain(block, start, stop) {
            chain(block, start, stop);
            if (calls++ < from) return;
            if (trap) throw new WebAssembly.RuntimeError("unreachable");
            flip(new Uint8Array(mem.buffer), block);
          },
        }),
        () => (key = new LeanSphincs(SEED)),
      );
      assert(calls > from && clean(page));
    });
    assert.equal(n, 1);
    assert.equal(hex(key!.publicKey), PK);
    assert.equal(hex(key!.sign(MSG)), SIG);
  }
}));

test("a wrong or failed signature never leaves the signer: scheme.ts signs instead, and from then on", small(() => {
  for (const trap of [false, true]) {
    let broken = false;
    let calls = 0;
    let key: LeanSphincs;
    const [page] = tamper(
      ({ mem, chain }) => ({
        chain(block, start, stop) {
          chain(block, start, stop);
          calls++;
          if (broken && trap) throw new WebAssembly.RuntimeError("unreachable");
          if (broken) new Uint8Array(mem.buffer)[block + 42] ^= 1;
        },
      }),
      () => (key = new LeanSphincs(SEED)),
    );
    assert.equal(hex(key!.sign(MSG)), SIG);
    broken = true;
    assert.equal(fallbacks(() => assert.equal(hex(key.sign(MSG)), SIG)), 1);
    assert(clean(page));
    calls = 0;
    assert.equal(fallbacks(() => assert.equal(hex(key.sign(MSG)), SIG)), 0);
    assert.equal(calls, 0);
  }
}));

/** Flips one bit after hash chain number `at` of what runs once `count` is 0, and never again. */
function once(at: number) {
  const fault = { count: -Infinity };
  const change = ({ mem, chain }: Exports): Partial<Exports> => ({
    chain(block, start, stop) {
      chain(block, start, stop);
      if (fault.count++ === at) new Uint8Array(mem.buffer)[block + 42] ^= 1;
    },
  });
  return { fault, change };
}

test("a single fault in any leaf of a new key is caught, not only in the two leaves computed both ways", small(() => {
  // 40 chains a leaf, after the 40 of the first check.
  for (const leaf of [1, 31, 62]) {
    const { fault, change } = once(40 + 40 * leaf + 7);
    fault.count = 0;
    let key: LeanSphincs;
    assert.equal(fallbacks(() => void tamper(change, () => (key = new LeanSphincs(SEED)))), 1, `leaf ${leaf}`);
    assert.equal(hex(key!.publicKey), PK, `leaf ${leaf}`);
  }
}));

test("a single fault that leaves the signature valid is caught too: it would make a one-time key sign twice", small(() => {
  // Chains in leaves of the bottom and the middle tree that this signature does not open, so only its path shows them.
  for (const at of [47, 700, 1500, 2200]) {
    const { fault, change } = once(at);
    let unchecked: Reference, key: LeanSphincs;
    tamper(change, () => {
      unchecked = new Reference(SEED, "standard", (P) => new WasmHashes(P));
      key = new LeanSphincs(SEED);
    });
    fault.count = 0;
    const sig = unchecked!.sign(MSG);
    assert.notEqual(hex(sig), SIG);
    assert(verify(unchecked!.publicKey, MSG, sig), `chain ${at}: verify alone lets it through`);
    fault.count = 0;
    assert.equal(fallbacks(() => assert.equal(hex(key.sign(MSG)), SIG, `chain ${at}`)), 1);
  }
}));

test("every input length up to four blocks gives the reference's Keccak-256 and SHAKE256", () => {
  const P = random(20);
  const [wasm, plain] = [new WasmHashes(P), new Hashes(P)];
  // Longest first, then shortest first, so that whatever a longer input left in the page would show.
  for (const order of [(i: number) => 545 - i, (i: number) => i])
    for (let i = 0; i <= 545; i++) {
      const data = random(order(i));
      assert.equal(hex(wasm.hash(data)), hex(plain.hash(data)), `keccak256 of ${hex(data)}`);
      const length = 1 + (i % 409);
      const expected = createHash("shake256", { outputLength: length }).update(data).digest("hex");
      assert.equal(hex(wasm.xof(length, data)), expected, `shake256 of ${hex(data)} to ${length}`);
    }
});

/** SIGNER_SECONDS=600 looks for longer. */
const SECONDS = Number(process.env.SIGNER_SECONDS ?? 40);
test(`${SECONDS} seconds of random keys and messages give the reference's bytes`, (t) => {
  const counters = new Set<number>();
  let signatures = 0;
  const end = Date.now() + SECONDS * 1000;
  // Below 2^7 leaves the search for a randomizer takes longer than the signature.
  for (let k = 0; Date.now() < end; k++)
    depth("standard", 7 + (k % 3), () => {
      const seed = random(32);
      const [fast, slow] = [new LeanSphincs(seed), new Reference(seed)];
      assert.equal(hex(fast.publicKey), hex(slow.publicKey), `seed ${hex(seed)} depth ${7 + (k % 3)}`);
      const near = random(MSG_LEN);
      const next = near.slice();
      next[MSG_LEN - 1] ^= 1;
      for (const m of [new Uint8Array(MSG_LEN), new Uint8Array(MSG_LEN).fill(255), near, next, random(MSG_LEN), random(MSG_LEN)]) {
        const sig = fast.sign(m);
        assert.equal(hex(sig), hex(slow.sign(m)), `seed ${hex(seed)} depth ${7 + (k % 3)} message ${hex(m)}`);
        for (const at of SIG_LAYOUT.layers) counters.add(new DataView(sig.buffer, sig.byteOffset).getUint32(at));
        signatures++;
      }
    });
  t.diagnostic(`${signatures} signatures, ${counters.size} different WOTS+C counters, up to ${Math.max(...counters)}`);
});
