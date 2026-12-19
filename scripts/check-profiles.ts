import "./check-hegota-codec.ts";
import { decodeTx, encodeTx, sigHash } from "@qpay/frametx";
import assert from "node:assert/strict";
import { concat, fromRlp, keccak256, slice, toHex, toRlp, type Hex } from "viem";
import { daisugiLean as current, checkNetwork } from "../packages/protocol/src/profiles.ts";
import { identity, build } from "../app/src/lib/lean/account.ts";
import artifact from "../app/src/lib/lean/account.json";

// Regression pins for the Daisugi builder. Any change requires reviewing the envelope revision.
const id = identity(toHex(1, { size: 32 }));
assert.equal(id.address, "0xd1B2d45b91f5564321f46c6FE8e3191311bd520d");
const first = build(id, 0n, { kind: "send", to: "0x4523452345234523452345234523452345234523", value: 1n }, 7n);
assert.equal(sigHash(first), "0xd3d13bef02714f701585a1e0de4e3e592db95faae7dba6706615f5c57b969523");
assert.throws(() => current.publicKey(toHex(1, { size: 36 })));
assert.throws(() => current.proof(toHex(new Uint8Array(6772))));
assert.equal(keccak256(artifact.init as Hex), current.accountTemplate);
const { chainId, genesis } = current.network;
checkNetwork(current.network, toHex(chainId), genesis);
assert.throws(() => checkNetwork(current.network, toHex(chainId), "0x00"));
assert.throws(() => checkNetwork(current.network, "0x1", genesis));
console.log("PASS Daisugi identity");

// Reject ambiguous input before presenting a decoded transaction or its hash.
const raw = encodeTx(first);
assert.equal(encodeTx(decodeTx(raw)), raw);
const fields = fromRlp(slice(raw, 1));
assert(Array.isArray(fields));
const malformed = (index: number, field: (typeof fields)[number]) =>
  concat(["0x06", toRlp(fields.map((original, i) => (i === index ? field : original)))]);
assert.throws(() => decodeTx(malformed(2, "0x00"))); // zero nonce must be the empty byte string
assert.throws(() => decodeTx(malformed(6, ["0x", "0x", "0x"])));
assert.throws(() => decodeTx(malformed(7, [toHex(1, { size: 32 })])));
assert.throws(() => decodeTx(`${raw}0`));
assert.throws(() => decodeTx(`${raw}00`));
assert.throws(() => decodeTx(encodeTx({ ...first, frames: [{ ...first.frames[0], flags: 8 }] })));
console.log("PASS Daisugi canonical wire round trip and malformed input checks");
