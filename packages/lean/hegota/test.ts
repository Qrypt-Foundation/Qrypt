/** node_modules/.bin/tsx --test packages/lean/hegota/test.ts */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bytesToHex, concat, hexToBytes, keccak256, sha256, toHex, type Hex } from "viem";
import { decodeHegota, encodeHegota, hegotaHashes, leanProofFrame } from "../../protocol/src/hegota.ts";
import { hegotaFixture } from "../../protocol/src/profiles.ts";
import { buildFixture, FIXTURE_PATH } from "./fixture.ts";
import {
  LEANSPHINCS_VERIFIER,
  LeanSphincs,
  MSG_LEN,
  PK_LEN,
  SIG_LAYOUT,
  SIG_LEN,
  leansphincsVerifier,
  paddedMessage,
  placeholderFrame,
  signDigest,
  signHegota,
  verify,
  verifyHegota,
} from "./protocol.ts";
import { shake256 } from "./shake.ts";

const vectors: { name: string; publicKey: Hex; message: Hex; signature: Hex; valid: boolean }[] = JSON.parse(
  readFileSync(new URL("./fixtures/leansphincs-vectors-58942c65b3.json", import.meta.url), "utf8"),
);
const stored = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
const built = buildFixture();
const { signer, tx } = built;
const flip = (b: Uint8Array, at: number, bit = 1) => {
  const c = b.slice();
  c[at] ^= bit;
  return c;
};
const sig = hexToBytes(stored.signature);
const pk = hexToBytes(stored.publicKey);
const msg = hexToBytes(stored.paddedMessage);
const input = (key: Hex, message: Hex, publicKey: Uint8Array, signature: Uint8Array) =>
  concat([key, message, bytesToHex(publicKey), bytesToHex(signature)]);

test("local vectors are the execution-specs 58942c65b3 file", () => {
  const raw = readFileSync(new URL("./fixtures/leansphincs-vectors-58942c65b3.json", import.meta.url));
  assert.equal(sha256(raw), "0x867e66f94e83f9dbf0413ddc56688cdb88271f8aa4b9f6db19064f0b1edb62a9");
  assert.equal(vectors.length, 6);
});

test("scheme sizes match execution-specs lean_sphincs.py", () => {
  assert.deepEqual([PK_LEN, MSG_LEN, SIG_LEN], [36, 36, 5646]);
});

for (const v of vectors) {
  test(`execution-specs vector ${v.name}: ${v.valid ? "accepted" : "rejected"}`, () => {
    const [p, m, s] = [v.publicKey, v.message, v.signature].map((h) => hexToBytes(h));
    assert.equal(verify(p, m, s), v.valid);
    // The same vector through the protocol verifier: the claim names keccak256(pk) and the first 32 bytes.
    assert.equal(leansphincsVerifier(input(keccak256(p), bytesToHex(m.subarray(0, 32)), p, s)), v.valid);
  });
}

test("fixture regenerates byte for byte from the published seed", () => {
  assert.deepEqual(built.json, stored);
  assert.equal(stored.seed, keccak256(new TextEncoder().encode(stored.seedLabel)));
  assert.equal(sha256(stored.signature), stored.signatureSha256);
});

test("signer is deterministic and matches lean-sphincs evm/sphincs.py for seed 0^32", () => {
  // The upstream reference script's own case: keygen(bytes(32), STANDARD), m = bytes(range(36)).
  const zero = new LeanSphincs(new Uint8Array(32));
  assert.equal(
    bytesToHex(zero.publicKey),
    "0xbfa620a555fbb192a36d609f2004d659b720b63e4d20df2634c6115701c4ffffa4897b29",
  );
  const m = Uint8Array.from({ length: 36 }, (_, i) => i);
  const s = zero.sign(m);
  assert.equal(sha256(s), "0xa61a5f1fdda4fc69f35813d147cda0ea1932b590c9fdbb6f4351c53e0d4da87b");
  assert.deepEqual(zero.sign(m), s);
  assert.ok(verify(zero.publicKey, m, s));
});

test("signs Qrypt's canonical digest: the signing hash, padded with four zero bytes", () => {
  const { sigHash, claims } = hegotaHashes(tx);
  assert.equal(stored.sigHash, sigHash);
  assert.equal(hegotaHashes(built.unsigned).sigHash, sigHash, "filling the proof keeps the signing hash");
  assert.notEqual(hegotaHashes(built.unsigned).txHash, hegotaHashes(tx).txHash, "but changes the identifier");
  assert.equal(bytesToHex(paddedMessage(sigHash)), concat([sigHash, "0x00000000"]));
  assert.equal(bytesToHex(paddedMessage(sigHash)), hegotaFixture.message(sigHash));
  assert.equal(claims[0].message, sigHash, "the zero wire message resolves to the signing hash");
  assert.equal(tx.frames[0].data.slice(66, 130), "0".repeat(64), "the wire claim carries zero");
  assert.equal(signDigest(signer, sigHash), stored.signature);
});

test("signed fixture verifies end to end", () => {
  const decoded = decodeHegota(stored.rawTransaction);
  assert.equal(encodeHegota(decoded), stored.rawTransaction);
  assert.deepEqual(verifyHegota(decoded), [true]);
  assert.equal(tx.frames[0].target, LEANSPHINCS_VERIFIER);
  assert.equal(hegotaHashes(decoded).txHash, stored.txHash);
  assert.ok(verify(pk, msg, sig));
  assert.ok(leansphincsVerifier(input(stored.key, stored.sigHash, pk, sig)));
});

test("unsigned placeholder fails verification", () => {
  assert.deepEqual(verifyHegota(built.unsigned), [false]);
});

test("signature does not carry over to another transaction", () => {
  const other = { ...tx, nonce: tx.nonce + 1n };
  assert.notEqual(hegotaHashes(other).sigHash, hegotaHashes(tx).sigHash);
  assert.deepEqual(verifyHegota(other), [false]);
  assert.deepEqual(verifyHegota(signHegota({ ...built.unsigned, nonce: tx.nonce + 1n }, signer)), [true]);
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
  for (let at = 0; at < 36; at += 5) assert.equal(verify(pk, flip(msg, at), sig), false, `message byte ${at}`);
  assert.equal(verify(flip(pk, 0), msg, sig), false, "public parameter");
  assert.equal(verify(flip(pk, PK_LEN - 1), msg, sig), false, "root");
});

test("wrong lengths are rejected without throwing", () => {
  assert.equal(verify(pk.subarray(1), msg, sig), false);
  assert.equal(verify(pk, msg.subarray(0, 32), sig), false);
  assert.equal(verify(pk, msg, sig.subarray(1)), false);
  assert.equal(verify(pk, msg, new Uint8Array(7740)), false, "a Daisugi-length signature");
  const good = input(stored.key, stored.sigHash, pk, sig);
  assert.equal(leansphincsVerifier(good.slice(0, -2) as Hex), false, "short proof");
  assert.equal(leansphincsVerifier(`${good}00`), false, "long proof");
  assert.throws(() => signer.sign(msg.subarray(0, 32)), RangeError, "the signer only takes padded messages");
});

test("protocol verifier: key must be keccak256(pk)", () => {
  const other = new LeanSphincs(new Uint8Array(32).fill(7));
  assert.equal(leansphincsVerifier(input(keccak256(other.publicKey), stored.sigHash, pk, sig)), false);
  assert.equal(leansphincsVerifier(input(toHex(0n, { size: 32 }), stored.sigHash, pk, sig)), false);
  // The other key's valid signature in this key's claim.
  const theirs = hexToBytes(signDigest(other, stored.sigHash));
  assert.equal(leansphincsVerifier(input(stored.key, stored.sigHash, pk, theirs)), false);
  assert.equal(leansphincsVerifier(input(keccak256(other.publicKey), stored.sigHash, other.publicKey, theirs)), true);
});

test("protocol verifier pads with zeros: a signature over a nonzero pad is refused", () => {
  const nonzero = hexToBytes(concat([stored.sigHash as Hex, "0x00000001"]));
  const s = signer.sign(nonzero);
  assert.ok(verify(pk, nonzero, s), "valid for the scheme");
  assert.equal(leansphincsVerifier(input(stored.key, stored.sigHash, pk, s)), false, "not for the verifier");
  assert.equal(verify(pk, hexToBytes(stored.sigHash).slice(), sig), false, "unpadded 32 bytes are refused");
});

test("explicit claim message is signed as given, not as the signing hash", () => {
  const message = keccak256("0x51727970");
  const frame = leanProofFrame(stored.publicKey, message, signDigest(signer, message));
  const explicit = { ...tx, frames: [frame, ...tx.frames.slice(1)] };
  assert.deepEqual(verifyHegota(explicit), [true]);
  const swapped = leanProofFrame(stored.publicKey, message, stored.signature);
  assert.deepEqual(verifyHegota({ ...tx, frames: [swapped, ...tx.frames.slice(1)] }), [false]);
});

test("signHegota refuses a transaction without this key's canonical frame", () => {
  const other = new LeanSphincs(new Uint8Array(32).fill(9));
  assert.throws(() => signHegota(built.unsigned, other), /No canonical/);
  assert.equal(placeholderFrame(signer).data, built.unsigned.frames[0].data);
});

test("wrong verifier, malformed encoding and short proof are refused", () => {
  const [frame, ...rest] = built.unsigned.frames;
  const other = { ...built.unsigned, frames: [{ ...frame, target: null }, ...rest] };
  assert.throws(() => signHegota(other, signer), /No canonical/);
  assert.deepEqual(verifyHegota(other), [false]);
  const short = { ...frame, data: frame.data.slice(0,-2) as Hex };
  assert.throws(() => signHegota({ ...other, frames: [short, ...rest] }, signer), /proof length/);
  assert.equal(leansphincsVerifier(frame.data.slice(0,-1) as Hex), false);
  assert.equal(leansphincsVerifier(`${frame.data.slice(0,-2)}zz` as Hex), false);
});

test("signing preserves the requested verifier gas budget", () => {
  const [frame, ...rest] = built.unsigned.frames;
  const unsigned = { ...built.unsigned, frames: [{ ...frame, execution: 30_000n }, ...rest] };
  const signed = signHegota(unsigned, signer);
  assert.equal(signed.frames[0].execution, 30_000n);
  assert.equal(hegotaHashes(signed).sigHash, hegotaHashes(unsigned).sigHash);
  assert.deepEqual(verifyHegota(signed), [true]);
});

test("shake256 matches FIPS 202 and node:crypto across block boundaries", () => {
  assert.equal(bytesToHex(shake256(new Uint8Array(0), 32)), "0x46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f");
  const node = (data: Uint8Array, length: number) => createHash("shake256", { outputLength: length }).update(data).digest("hex");
  // Rate 136: inputs and outputs on either side of one, two and three blocks, and the scheme's own lengths.
  const inputs = [0, 1, 54, 135, 136, 137, 271, 272, 273, 408, 409];
  const outputs = [0, 1, 18, 50, 135, 136, 137, 272, 324, 648, 18 * 1024];
  for (const n of inputs) {
    const data = Uint8Array.from({ length: n }, (_, i) => (i * 167 + n) & 255);
    for (const length of outputs) assert.equal(bytesToHex(shake256(data, length)).slice(2), node(data, length), `${n} -> ${length}`);
  }
});

test("signer and verifier import graph uses no Node built-ins", () => {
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
});

test("signs and verifies with Buffer and require removed, byte for byte", () => {
  const out = execFileSync(process.execPath, ["--import", "tsx", new URL("./browser-check.ts", import.meta.url).pathname], {
    cwd: new URL("../../../", import.meta.url),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(out), {
    bufferGone: true,
    shakeEmpty: "0x46b9dd2b0ba88d13233b3feb743eeb243fcd52ea62b81b82b50c27646ed5762f",
    zeroPk: "0xbfa620a555fbb192a36d609f2004d659b720b63e4d20df2634c6115701c4ffffa4897b29",
    zeroSig: "0xa61a5f1fdda4fc69f35813d147cda0ea1932b590c9fdbb6f4351c53e0d4da87b",
    zeroVerifies: true,
    fixturePk: stored.publicKey,
    fixtureSig: stored.signature,
    storedVerifies: true,
    protocolVerifies: true,
  });
});
