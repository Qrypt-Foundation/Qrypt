/** node_modules/.bin/tsx --test packages/lean/hegota/test.ts */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bytesToHex, concat, fromRlp, hexToBytes, sha256, size, slice, type Hex } from "viem";
import mixed from "../../../scripts/fixtures/eip-8141-19ca3abf/mixed-signatures.json" with { type: "json" };
import { buildFixture, FIXTURE_PATH } from "./fixture.ts";
import {
  AUTOMATED_SIGNING_LIMIT,
  LEANSPHINCS_VERIFIER,
  LeanSphincs,
  MSG_LEN,
  PK_LEN,
  PROFILES,
  SIG_LAYOUT,
  SIG_LEN,
  STANDARD_SIGNING_LIMIT,
  VERIFIER_INPUT_LEN,
  leansphincsVerifier,
  publicKeyPrefix,
  signDigest,
  verify,
} from "./protocol.ts";
import { shake256 } from "./shake.ts";

const VECTORS_URL = new URL("./fixtures/leansphincs-vectors-27c690a43.json", import.meta.url);
const vectors: { name: string; publicKey: Hex; message: Hex; signature: Hex; valid: boolean }[] = JSON.parse(
  readFileSync(VECTORS_URL, "utf8"),
);
const vector = (name: string) => vectors.find((v) => v.name === name)!;
const stored = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
const built = buildFixture();
const { signer } = built;
const flip = (b: Uint8Array, at: number, bit = 1) => {
  const c = b.slice();
  c[at] ^= bit;
  return c;
};
const sig = hexToBytes(stored.signature);
const pk = hexToBytes(stored.publicKey);
const msg = hexToBytes(stored.message);
const input = (publicKey: Hex | Uint8Array, message: Hex | Uint8Array, signature: Hex | Uint8Array, lengths: Hex = "0x2828") =>
  concat([lengths, ...[publicKey, message, signature].map((x) => (typeof x === "string" ? x : bytesToHex(x)))]);
const zero = new LeanSphincs(new Uint8Array(32));

test("local vectors are the lean-sphincs 27c690a43 evm/test/LeanSphincs.t.sol cases", () => {
  assert.equal(sha256(readFileSync(VECTORS_URL)), "0x31cb451b015fad30476ed90122687a77b7f60d9ad4fc2a532b2ae05869968bb5");
  assert.deepEqual(
    [vectors.length, vectors.filter((v) => v.valid).length],
    [19, 10],
  );
});

test("sizes and signing limits match Spec.lean and EIP-8141 at 19ca3abf", () => {
  assert.deepEqual([PK_LEN, MSG_LEN, SIG_LEN, VERIFIER_INPUT_LEN], [40, 40, 6772, 6854]);
  assert.deepEqual([STANDARD_SIGNING_LIMIT, AUTOMATED_SIGNING_LIMIT], [130_687, 33_981_680]);
  assert.deepEqual([PROFILES.standard.b, PROFILES.automated.b], [10, 20]);
});

for (const v of vectors) {
  test(`lean-sphincs vector ${v.name}: ${v.valid ? "accepted" : "rejected"}`, () => {
    const [p, m, s] = [v.publicKey, v.message, v.signature].map((h) => hexToBytes(h));
    assert.equal(verify(p, m, s), v.valid);
    assert.equal(leansphincsVerifier(input(p, m, s)), v.valid);
  });
}

test("keygen and signing match the lean-sphincs vectors byte for byte", () => {
  // gen.py: python_key0_* are the standard key of seed 0x09^32, python_key1_* of seed 0x07^32.
  const nine = new LeanSphincs(new Uint8Array(32).fill(9));
  assert.equal(bytesToHex(nine.publicKey), vector("python_key0_0").publicKey);
  for (const name of ["python_key0_0", "python_key0_1"]) {
    assert.equal(signDigest(nine, vector(name).message), vector(name).signature, name);
  }
  const seven = new LeanSphincs(new Uint8Array(32).fill(7));
  assert.equal(bytesToHex(seven.publicKey), vector("python_key1_2").publicKey);
  assert.equal(signDigest(seven, vector("python_key1_2").message), vector("python_key1_2").signature);
});

test("keygen matches the lean-sphincs #117 key-derivation vector", () => {
  const seed = hexToBytes("0xad9076460962590fbd4e39a37898910797be2eec6f54bbb63e0e3ade003e9b31");
  assert.equal(
    bytesToHex(new LeanSphincs(seed, "standard").publicKey),
    "0x356e036346283a7a775fce6000660fae57caa28a0eb83c7389e31ed651ff0bd4dd4e9227bbd63004",
  );
});

test("the prefix of a public key is its first 20 bytes, and depends on the profile", () => {
  for (const [byte, name] of [[9, "python_key0_0"], [7, "python_key1_2"]] as const)
    assert.equal(bytesToHex(publicKeyPrefix(new Uint8Array(32).fill(byte))), slice(vector(name).publicKey, 0, 20));
  assert.deepEqual(publicKeyPrefix(new Uint8Array(32)), zero.publicKey.subarray(0, 20));
  assert.notDeepEqual(publicKeyPrefix(new Uint8Array(32), "automated"), publicKeyPrefix(new Uint8Array(32)));
  assert.throws(() => publicKeyPrefix(new Uint8Array(31)), RangeError);
});

test("signer is deterministic and matches lean-sphincs evm/sphincs.py for seed 0^32", () => {
  // The reference script's own case: keygen(bytes(32), STANDARD), m = bytes(range(40)).
  assert.equal(bytesToHex(zero.publicKey), "0x7738fcd7f59fb18e3bbc9fd651c118d08f24fa60061fe4e5792cf79cf3fd4b17397b1206a7a180c2");
  const m = Uint8Array.from({ length: 40 }, (_, i) => i);
  const s = zero.sign(m);
  assert.equal(sha256(s), "0x0f35114609e87795cbfaa6cdf7571200bd3e92fa9894ec1cbf7de69c0f3549f7");
  assert.deepEqual(zero.sign(m), s);
  assert.ok(verify(zero.publicKey, m, s));
});

test("EIP-8141 mixed-signature vector: the seed-0^32 key signs wideSigHash to the same proof", () => {
  const [, , , , frames] = fromRlp(slice(mixed.rawTransaction as Hex, 1)) as Hex[][];
  const frame = (frames as unknown as Hex[][]).find((f) => f[2] === LEANSPHINCS_VERIFIER)!;
  const data = frame[5];
  const claimLen = 2 + PK_LEN + MSG_LEN;
  assert.equal(size(data), VERIFIER_INPUT_LEN);
  assert.equal(slice(data, 0, claimLen), input(zero.publicKey, new Uint8Array(MSG_LEN), "0x"), "40 zero bytes on the wire");
  const proof = slice(data, claimLen);
  const resolved = concat([slice(data, 0, 2 + PK_LEN), mixed.wideSigHash as Hex]);
  assert.equal(resolved, mixed.resolvedClaims[1]);
  assert.ok(leansphincsVerifier(concat([resolved, proof])));
  assert.equal(leansphincsVerifier(data), false, "the unresolved claim is not what was signed");
  assert.equal(signDigest(zero, mixed.wideSigHash as Hex), proof);
});

test("fixture regenerates byte for byte from the published seed", () => {
  assert.deepEqual(built.json, stored);
  assert.equal(sha256(stored.signature), stored.signatureSha256);
  assert.ok(leansphincsVerifier(stored.verifierInput));
});

test("every signature field is checked", () => {
  const fields = {
    randomizer: SIG_LAYOUT.randomizer,
    fors: SIG_LAYOUT.fors + 100,
    "bottom counter": SIG_LAYOUT.layers[0],
    "bottom chain": SIG_LAYOUT.layers[0] + 10,
    "middle chain": SIG_LAYOUT.layers[1] + 300,
    "top counter": SIG_LAYOUT.layers[2] + 3,
    "top path": SIG_LEN - 1,
  };
  for (const [name, at] of Object.entries(fields)) assert.equal(verify(pk, msg, flip(sig, at)), false, name);
  for (let at = 0; at < MSG_LEN; at += 5) assert.equal(verify(pk, flip(msg, at), sig), false, `message byte ${at}`);
  assert.equal(verify(pk, flip(msg, MSG_LEN - 1), sig), false, "last message byte");
  assert.equal(verify(flip(pk, 0), msg, sig), false, "public parameter");
  assert.equal(verify(flip(pk, PK_LEN - 1), msg, sig), false, "root");
});

test("wrong lengths are rejected without throwing", () => {
  assert.equal(verify(pk.subarray(1), msg, sig), false);
  assert.equal(verify(pk, msg.subarray(0, 36), sig), false, "a devnet-0 message length");
  assert.equal(verify(pk, msg, sig.subarray(1)), false);
  assert.equal(verify(pk, msg, new Uint8Array(5646)), false, "a devnet-0 signature length");
  const good = input(pk, msg, sig);
  assert.ok(leansphincsVerifier(good));
  assert.equal(leansphincsVerifier(good.slice(0, -2) as Hex), false, "short proof");
  assert.equal(leansphincsVerifier(`${good}00`), false, "long proof");
  assert.equal(leansphincsVerifier(input(pk, msg, sig, "0x2428")), false, "key length byte");
  assert.equal(leansphincsVerifier(input(pk, msg, sig, "0x2820")), false, "message length byte");
  assert.equal(leansphincsVerifier(`${good.slice(0, -2)}zz` as Hex), false, "not hex");
  assert.throws(() => signer.sign(msg.subarray(0, 32)), RangeError, "the signer takes 40-byte messages only");
  assert.throws(() => signDigest(signer, bytesToHex(msg.subarray(0, 36))), RangeError);
});

test("protocol verifier binds the key and the full 40-byte message", () => {
  const theirs = signDigest(zero, stored.message);
  assert.equal(leansphincsVerifier(input(pk, msg, theirs)), false, "another key's signature in this key's claim");
  assert.ok(leansphincsVerifier(input(zero.publicKey, msg, theirs)));
  const padded = concat([slice(stored.message as Hex, 0, 32), "0x0000000000000000"]);
  assert.equal(leansphincsVerifier(input(pk, padded, sig)), false, "the 32-byte prefix with zero padding");
  assert.equal(leansphincsVerifier(input(pk, msg, signDigest(signer, padded))), false, "a signature of the padded prefix");
});

test("shake256 matches FIPS 202 and node:crypto across block boundaries", () => {
  assert.equal(bytesToHex(shake256(new Uint8Array(0), 32)), "0x46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f");
  const node = (data: Uint8Array, length: number) => createHash("shake256", { outputLength: length }).update(data).digest("hex");
  // Rate 136: inputs and outputs on either side of one, two and three blocks, and the scheme's own lengths.
  const inputs = [0, 1, 54, 135, 136, 137, 271, 272, 273, 408, 409];
  const outputs = [0, 1, 20, 52, 135, 136, 137, 272, 400, 800, 20 * 1024];
  for (const n of inputs) {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 167 + n) & 255);
    for (const length of outputs) assert.equal(bytesToHex(shake256(data, length)).slice(2), node(data, length), `${n} -> ${length}`);
  }
});

test("signer and verifier import graph uses no Node built-ins and no transaction code", () => {
  // Every module a Web Worker would load through protocol.ts: relative imports and viem only.
  const seen = new Set<string>();
  const visit = (url: URL) => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    const code = readFileSync(url, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\b(Buffer|require|process|__dirname)\b/, url.pathname);
    for (const [, spec] of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g)) {
      if (!spec.startsWith(".")) {
        assert.equal(spec, "viem", `${url.pathname} imports ${spec}`);
        continue;
      }
      const next = new URL(spec, url);
      visit(next.pathname.endsWith(".ts") ? next : new URL(next.pathname.endsWith(".js") ? spec.replace(/\.js$/, ".ts") : `${spec}.ts`, url));
    }
  };
  visit(new URL("./protocol.ts", import.meta.url));
  assert.ok([...seen].some((href) => href.endsWith("/hegota/shake.ts")));
  assert.ok([...seen].some((href) => href.endsWith("/lean/bytes.ts")));
  assert.ok(![...seen].some((href) => href.includes("/protocol/src/")));
});

test("signs and verifies with Buffer and require removed, byte for byte", () => {
  const out = execFileSync(process.execPath, ["--import", "tsx", new URL("./browser-check.ts", import.meta.url).pathname], {
    cwd: new URL("../../../", import.meta.url),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(out), {
    bufferGone: true,
    shakeEmpty: "0x46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f",
    zeroPk: "0x7738fcd7f59fb18e3bbc9fd651c118d08f24fa60061fe4e5792cf79cf3fd4b17397b1206a7a180c2",
    zeroSig: "0x0f35114609e87795cbfaa6cdf7571200bd3e92fa9894ec1cbf7de69c0f3549f7",
    zeroVerifies: true,
    fixturePk: stored.publicKey,
    fixtureSig: stored.signature,
    storedVerifies: true,
    protocolVerifies: true,
  });
});
