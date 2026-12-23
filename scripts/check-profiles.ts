import "./check-hegota-codec.ts";
import { decodeTx, encodeTx, sigHash } from "@qpay/frametx";
import assert from "node:assert/strict";
import { concat, fromRlp, keccak256, slice, toHex, toRlp, type Hex } from "viem";
import { daisugiLean as current, checkNetwork } from "../packages/protocol/src/profiles.ts";
import { identity, build } from "../app/src/lib/lean/account.ts";
import artifact from "../app/src/lib/lean/account.json";

// One definition per constant: the copies other modules re-export are the same values.
{
  const { getContractAddress, parseTransaction, recoverTransactionAddress } = await import("viem");
  const create2 = await import("../packages/protocol/src/create2.ts");
  const lean = await import("../packages/lean/hegota/protocol.ts");
  const codec = await import("../packages/protocol/src/hegota.ts");
  const v3 = await import("../packages/protocol/src/hegota-account/v3.ts");
  const accountIndex = await import("../packages/protocol/src/hegota-account/index.ts");
  const networks = await import("../packages/protocol/src/networks.ts");
  const { hegotaFixture } = await import("../packages/protocol/src/profiles.ts");
  const txv3 = await import("../packages/protocol/src/hegota-account/tx-v3.ts");
  assert.equal(keccak256(create2.CREATE2_DEPLOYER_RUNTIME), create2.CREATE2_DEPLOYER_CODE_HASH);
  assert.equal(accountIndex.CREATE2_DEPLOYER_RUNTIME, create2.CREATE2_DEPLOYER_RUNTIME);
  assert.equal(networks.hegota.deployerHash, create2.CREATE2_DEPLOYER_CODE_HASH);
  assert.equal(networks.CREATE2_DEPLOYER_ADDRESS, create2.CREATE2_DEPLOYER);
  assert.equal(v3.CREATE2_DEPLOYER, create2.CREATE2_DEPLOYER);
  assert.equal(v3.SALT, create2.ZERO_SALT);
  const signer = await recoverTransactionAddress({ serializedTransaction: create2.ARACHNID_DEPLOYMENT as Parameters<typeof recoverTransactionAddress>[0]["serializedTransaction"] });
  assert.equal(signer.toLowerCase(), create2.ARACHNID_SIGNER);
  assert.equal(getContractAddress({ from: signer, nonce: 0n }).toLowerCase(), create2.CREATE2_DEPLOYER);
  assert.ok(parseTransaction(create2.ARACHNID_DEPLOYMENT).data?.endsWith(create2.CREATE2_DEPLOYER_RUNTIME.slice(2)));
  assert.equal(codec.LEANSPHINCS_VERIFIER, lean.LEANSPHINCS_VERIFIER);
  assert.equal(v3.LEANSPHINCS_VERIFIER, lean.LEANSPHINCS_VERIFIER);
  assert.deepEqual([hegotaFixture.publicKeyBytes, hegotaFixture.messageBytes, hegotaFixture.signatureBytes], [lean.PK_LEN, lean.MSG_LEN, lean.SIG_LEN]);
  assert.deepEqual([v3.KEY_BYTES, v3.MSG_BYTES], [lean.PK_LEN, lean.MSG_LEN]);
  assert.equal(txv3.GAS_V3.erc20State, txv3.STORAGE_SET_GAS);
  console.log("PASS shared constants: CREATE2 deployer, its presigned deployment, salt, verifier address and key sizes have one definition");
}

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
