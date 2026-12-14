import { decodeHegota, encodeHegota, hegotaHashes, leanProofFrame } from "../packages/protocol/src/hegota.ts";
import { decodeTx, encodeTx, sigHash } from "@qpay/frametx";
import vectors from "./fixtures/hegota-hashes-58942c65b3.json";
import assert from "node:assert/strict";
import { concat, fromRlp, keccak256, size, slice, toHex, toRlp, type Hex } from "viem";
import { daisugiLean as current, hegotaFixture as next, checkNetwork } from "../packages/protocol/src/profiles.ts";
import { identity, build } from "../app/src/lib/lean/account.ts";
import vector from "./fixtures/hegota-58942c65b3.json";
import artifact from "../app/src/lib/lean/account.json";

// Regression pins for the Daisugi builder. Any change requires reviewing the envelope revision.
const id = identity(toHex(1, { size: 32 }));
assert.equal(id.address, "0xd1B2d45b91f5564321f46c6FE8e3191311bd520d");
const first = build(id, 0n, { kind: "send", to: "0x4523452345234523452345234523452345234523", value: 1n }, 7n);
assert.equal(sigHash(first), "0xd3d13bef02714f701585a1e0de4e3e592db95faae7dba6706615f5c57b969523");
const pk = vector.publicKey as Hex;
const digest = slice(vector.message as Hex, 0, 32);
const sig = vector.signature as Hex;
const { key, proof, verifierInput } = next.proof(pk, digest, sig);
assert.equal(next.message(digest), vector.message);
assert.equal(key, keccak256(pk));
assert.equal(size(proof), 5682);
assert.equal(size(verifierInput), 5746);
assert.equal(slice(verifierInput, 32, 64), digest);
assert.equal(slice(verifierInput, 64, 100), pk);
assert.equal(slice(verifierInput, 100), sig);
assert.throws(() => next.proof(pk, digest, slice(sig, 1)));
assert.throws(() => next.message(vector.message as Hex));
assert.throws(() => current.publicKey(pk));
assert.throws(() => current.proof(sig));
assert.throws(() => next.proof(pk, digest, current.proof(toHex(new Uint8Array(7740)))));
assert.equal(keccak256(artifact.init as Hex), current.accountTemplate);
const { chainId, genesis } = current.network;
checkNetwork(current.network, toHex(chainId), genesis);
assert.throws(() => checkNetwork(current.network, toHex(chainId), "0x00"));
assert.throws(() => checkNetwork(current.network, "0x1", genesis));
console.log("PASS Daisugi identity and Hegotá v0.1.0 proof encoding boundaries");

for (const vector of vectors) {
  const raw = vector.rawTransaction as Hex;
  const tx = decodeHegota(raw);
  assert.equal(encodeHegota(tx), raw);
  const { claims, ...hashes } = hegotaHashes(tx);
  assert.deepEqual(hashes, {
    sigHash: vector.sigHash,
    proofDigests: vector.proofDigests,
    witnessHash: vector.witnessHash,
    txHash: vector.txHash,
  });
  assert.throws(() => decodeTx(raw), /unsupported Daisugi/);
  if (claims.length) assert.equal(claims[0].message, hashes.sigHash);
}
assert.throws(() => decodeHegota(encodeTx(first)));
const mixed = decodeHegota(vectors.find((v) => v.name === "mixed")!.rawTransaction as Hex);
const original = hegotaHashes(mixed);
assert.equal(BigInt(original.claims[1].message), 3n);
const withLean = (msg: Hex | null, signature: Hex) => ({
  ...mixed,
  frames: [leanProofFrame(pk, msg, signature), ...mixed.frames.slice(2)],
});
const explicit = decodeHegota(encodeHegota(withLean(digest, sig)));
assert.equal(explicit.frames[0].data, verifierInput);
assert.equal(explicit.frames[0].execution, 21300n);
assert.deepEqual(hegotaHashes(explicit).claims, [{ key, message: digest, proof }]);
const placeholder = hegotaHashes(withLean(null, toHex(new Uint8Array(5646))));
const filled = hegotaHashes(withLean(null, sig));
assert.equal(filled.claims[0].message, placeholder.sigHash);
assert.equal(filled.sigHash, placeholder.sigHash);
assert.notEqual(filled.txHash, placeholder.txHash);
assert.throws(() => leanProofFrame(pk, toHex(0, { size: 32 }), sig));
assert.throws(() => leanProofFrame(pk, null, toHex(new Uint8Array(current.signatureBytes))));
const proofFrame = mixed.frames[0];
for (const bad of [{ flags: 1 }, { state: 1n }, { data: "0x12" as Hex }, { data: toHex(new Uint8Array(64)) }]) {
  assert.throws(() => encodeHegota({ ...mixed, frames: [{ ...proofFrame, ...bad }] }));
}
assert.throws(() => encodeHegota({ ...mixed, frames: [mixed.frames.at(-1)!, proofFrame] }));
proofFrame.data = `${proofFrame.data}00`;
assert.notEqual(hegotaHashes(mixed).sigHash, original.sigHash);
console.log("PASS", vectors.length, "Hegotá envelope and hash vectors, cross-revision rejection and proof boundaries");

// Reject ambiguous input before presenting a decoded transaction or its hash.
const raw = encodeTx(first);
assert.equal(encodeTx(decodeTx(raw)), raw);
const fields = fromRlp(slice(raw, 1));
assert(Array.isArray(fields));
const malformed = (index: number, field: (typeof fields)[number]) =>
  concat(["0x06", toRlp(fields.map((original, i) => (i === index ? field : original)))]);
assert.throws(() => decodeTx(malformed(2, "0x00"))); // zero nonce must be the empty byte string
assert.throws(() => decodeTx(malformed(6, ["0x", "0x", "0x"])));
assert.throws(() => decodeTx(malformed(7, [digest])));
assert.throws(() => decodeTx(`${raw}0`));
assert.throws(() => decodeTx(`${raw}00`));
assert.throws(() => decodeTx(encodeTx({ ...first, frames: [{ ...first.frames[0], flags: 8 }] })));
console.log("PASS Daisugi canonical wire round trip and malformed input checks");
