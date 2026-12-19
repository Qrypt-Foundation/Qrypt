// Hegotá devnet-1 codec against upstream vectors. Fixture sources are named in each file's `source` field.
import assert from "node:assert/strict";
import { decodeTx } from "@qpay/frametx";
import { concat, fromRlp, keccak256, recoverAddress, size, toHex, toRlp, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  claimLength,
  decodeClaim,
  decodeHegota,
  encodeClaim,
  feeGas,
  FLOOR_GAS_PER_BYTE,
  encodeHegota,
  fillLeanProof,
  fillSecpProof,
  hegotaHashes,
  intrinsicGas,
  LEAN_CLAIM_PREFIX,
  LEANSPHINCS_PROOF_GAS,
  LEANSPHINCS_VERIFIER,
  leanProofFrame,
  maxGas,
  PROOF_FLOOR_12973_LIVE,
  SECP_CLAIM_PREFIX,
  SECP256K1_PROOF_GAS,
  SECP256K1_VERIFIER,
  secpProof,
  secpProofFrame,
  sigHash,
  sigHash40,
  signingPreimage,
  TX_HASH_IS_SIG_HASH,
  txHash,
  type HegotaTx,
} from "../packages/protocol/src/hegota.ts";
import { hegota, rebuildHegota, type HegotaRpcTx } from "../packages/protocol/src/hegota-network.ts";
import { hegotaFixture } from "../packages/protocol/src/profiles.ts";
import hashVectors from "./fixtures/eip8141-hash-vectors-12974.json";
import mixedSignatures from "./fixtures/eip8141-mixed-signatures-12932.json";
import eels from "./fixtures/hegota-devnet1-eels.json";
import rpcClaims from "./fixtures/execution-apis-907-claims.json";

/** viem's `r ‖ s ‖ v` signature from a 0x81a1 proof `v ‖ r ‖ s`. */
const toRsv = (proof: Hex) => concat([`0x${proof.slice(4)}`, toHex(27 + Number(`0x${proof.slice(2, 4)}`), { size: 1 })]);

function checkHashes(tx: HegotaTx, v: { rawTransaction: string; sigHash: string; wideSigHash: string; signingPreimage?: string; resolvedClaims?: string[] }) {
  const h = hegotaHashes(tx);
  assert.equal(encodeHegota(tx), v.rawTransaction, "re-encodes");
  assert.equal(h.sigHash, v.sigHash);
  assert.equal(h.sigHash40, v.wideSigHash);
  assert.equal(sigHash(tx), v.sigHash);
  assert.equal(sigHash40(tx), v.wideSigHash);
  assert.equal(h.txHash, txHash(tx));
  assert.equal(h.fullHash, keccak256(v.rawTransaction as Hex));
  if (v.signingPreimage) assert.equal(signingPreimage(tx), v.signingPreimage);
  if (v.resolvedClaims) assert.deepEqual(h.claims.map((c) => c.claim), v.resolvedClaims);
  return h;
}

for (const v of hashVectors.vectors) {
  const tx = decodeHegota(v.rawTransaction as Hex);
  const h = checkHashes(tx, v);
  // #12974 names a transaction by its signature hash. TX_HASH_IS_SIG_HASH says whether the network does (reth devnet-1 does not).
  assert.equal(h.sigHash, v.txHash, `${v.name}: #12974's transaction hash is the signature hash`);
  assert.equal(h.fullHash, v.fullHash);
  assert.equal(h.txHash, TX_HASH_IS_SIG_HASH ? v.txHash : v.fullHash, `${v.name}: transaction hash under TX_HASH_IS_SIG_HASH`);
  assert.throws(() => decodeTx(v.rawTransaction as Hex), /unsupported Daisugi/);
}
const byName = (name: string) => decodeHegota(hashVectors.vectors.find((v) => v.name === name)!.rawTransaction as Hex);
assert.equal(hegotaHashes(byName("replace-sighash-proof")).sigHash, hegotaHashes(byName("mixed")).sigHash);
assert.notEqual(hegotaHashes(byName("replace-sighash-proof")).fullHash, hegotaHashes(byName("mixed")).fullHash);
console.log(
  "PASS",
  hashVectors.vectors.length,
  `EIP-8141 signature and full hash vectors (#12974); the transaction hash is the ${TX_HASH_IS_SIG_HASH ? "signature hash (#12974 on)" : "full hash keccak256(raw) (#12974 off, as reth devnet-1 runs)"}`,
);

// A real secp256k1 signature and a 160-bit leanSPHINCS proof frame, as the verifiers of #12932 take them.
const mixed = mixedSignatures.vector;
const mixedTx = decodeHegota(mixed.rawTransaction as Hex);
const mh = checkHashes(mixedTx, mixed);
const [secpClaim, leanClaim] = mh.claims;
assert.equal(secpClaim.verifier, SECP256K1_VERIFIER);
assert.equal(leanClaim.verifier, LEANSPHINCS_VERIFIER);
const signer = await recoverAddress({
  hash: mh.sigHash,
  signature: concat([`0x${secpClaim.proof.slice(4)}`, secpClaim.proof.startsWith("0x00") ? "0x1b" : "0x1c"]),
});
assert.equal(`0x${secpClaim.key.slice(26)}`, signer.toLowerCase());
const rsv = toRsv(secpClaim.proof);
assert.deepEqual(secpProofFrame(signer, rsv), mixedTx.frames[0]);
assert.deepEqual(leanProofFrame(leanClaim.key, leanClaim.proof), mixedTx.frames[1]);
assert.equal(size(leanClaim.verifierInput), 6854);
const placeholder: HegotaTx = {
  ...mixedTx,
  frames: [secpProofFrame(signer), leanProofFrame(leanClaim.key, toHex(new Uint8Array(6772))), ...mixedTx.frames.slice(2)],
};
assert.equal(sigHash40(placeholder), mh.sigHash40);
assert.equal(encodeHegota(fillLeanProof(fillSecpProof(placeholder, signer, rsv), leanClaim.key, leanClaim.proof)), mixed.rawTransaction);
assert.throws(() => fillSecpProof(placeholder, "0x0000000000000000000000000000000000000001", rsv), /No proof frame/);
console.log("PASS mixed-signatures vector: secp256k1 signer recovered, both proof frames rebuilt and filled (#12932)");

const sponsorKey = privateKeyToAccount(toHex(2, { size: 32 }));
assert.equal(sponsorKey.address.toLowerCase(), eels.sponsor);
for (const v of eels.vectors) {
  const tx = decodeHegota(v.rawTransaction as Hex);
  const h = checkHashes(tx, v);
  assert.equal(h.sigHash, v.txHash);
  assert.equal(h.fullHash, v.fullHash);
  assert.equal(h.txHash, TX_HASH_IS_SIG_HASH ? h.sigHash : h.fullHash);
  assert.deepEqual(intrinsicGas(tx), { execution: BigInt(v.intrinsicExecution), floor: BigInt(v.calldataFloor) }, v.name);
  assert.equal(maxGas(tx), BigInt(v.maxGas), v.name);
  // Upstream: EELS computes the 64 gas/byte floor and max_gas. Derived here: the 48 floor above (#12973).
  assert.equal(intrinsicGas(tx, FLOOR_GAS_PER_BYTE).floor, BigInt(v.calldataFloorAt64), `${v.name}: EELS calldata floor`);
  assert.equal(maxGas(tx, FLOOR_GAS_PER_BYTE), BigInt(v.maxGasAt64), `${v.name}: EELS max_gas`);
  assert.equal(feeGas(tx), PROOF_FLOOR_12973_LIVE ? maxGas(tx) : BigInt(v.maxGasAt64), `${v.name}: the builders' escrow`);
  const rebuilt = tx.frames.map((f) => {
    if (f.target === LEANSPHINCS_VERIFIER) {
      const c = decodeClaim(f.data);
      return leanProofFrame(c.key, c.proof, BigInt(c.msg) === 0n ? undefined : c.msg);
    }
    return f.target === SECP256K1_VERIFIER ? secpProofFrame(eels.sponsor as Address) : f;
  });
  assert.deepEqual(rebuilt.filter((f) => f.target !== SECP256K1_VERIFIER), tx.frames.filter((f) => f.target !== SECP256K1_VERIFIER));
  if (v.secp256k1VerifierAccepts.length) {
    const unsigned = { ...tx, frames: rebuilt };
    assert.equal(sigHash40(unsigned), h.sigHash40);
    const signed = fillSecpProof(unsigned, sponsorKey.address, await sponsorKey.sign({ hash: sigHash(unsigned) }));
    assert.equal(encodeHegota(signed), v.rawTransaction, `${v.name}: sponsor signature over the 32-byte prefix`);
  }
}
const onNetwork = { ...decodeHegota(eels.vectors[1].rawTransaction as Hex), chainId: hegota.chainId };
const q = (n: bigint) => toHex(n);
const rpc = {
  type: "0x6",
  hash: txHash(onNetwork),
  chainId: q(onNetwork.chainId),
  nonce: q(onNetwork.nonce),
  maxFee: q(onNetwork.maxFee),
  maxPriorityFeePerGas: q(onNetwork.priorityFee),
  nonceKeys: [],
  blobVersionedHashes: [],
  from: onNetwork.sender,
  frames: onNetwork.frames.map((f) => ({ mode: q(BigInt(f.mode)), flags: q(BigInt(f.flags)), ...(f.target ? { target: f.target } : {}), executionGas: q(f.execution), stateGas: q(f.state), value: q(f.value), data: f.data })),
} satisfies HegotaRpcTx;
assert.equal(rebuildHegota(rpc).raw, encodeHegota(onNetwork));
const { from, frames, ...rest } = rpc;
const devnet0Names = { ...rest, sender: from, frames: frames.map(({ executionGas, stateGas, ...f }) => ({ ...f, gasLimit: executionGas, stateGasLimit: stateGas })) };
assert.equal(rebuildHegota(devnet0Names).raw, encodeHegota(onNetwork));
const otherHash = TX_HASH_IS_SIG_HASH ? hegotaHashes(onNetwork).fullHash : hegotaHashes(onNetwork).sigHash;
assert.throws(() => rebuildHegota({ ...rpc, hash: otherHash }), /hash mismatch/);
assert.throws(() => rebuildHegota({ ...rpc, nonceKeys: ["0x1"] }), /Unsupported/);
console.log(
  "PASS",
  eels.vectors.length,
  "Qrypt-shaped vectors from execution-specs #4209: signing hashes, claims, intrinsic execution gas, 64 gas/byte floor and max_gas from EELS; the 48 gas/byte floor (#12973) and the #12974 hash are derived by the fixture script, pending upstream vectors",
);

// The proof frame data cases of execution-apis #907. Any verifier's data must hold a claim. A protocol verifier's data
// is its claim alone, or exactly what the builders make from its key and proof.
const holdsClaim = (data: Hex) => {
  try {
    claimLength(data);
    return true;
  } catch {
    return false;
  }
};
function protocolShape(target: Address, data: Hex) {
  try {
    const c = decodeClaim(data);
    const lean = target === LEANSPHINCS_VERIFIER;
    if (!c.claim.startsWith(lean ? LEAN_CLAIM_PREFIX : SECP_CLAIM_PREFIX) || (!lean && !/^0x0{24}/.test(c.key))) return false;
    if (size(c.proof) === 0) return true;
    const frame = lean ? leanProofFrame(c.key, c.proof) : secpProofFrame(`0x${c.key.slice(26)}`, toRsv(c.proof));
    return frame.data === data;
  } catch {
    return false;
  }
}
for (const c of rpcClaims.cases) {
  const data = c.data as Hex;
  const target = c.target as Address | null;
  if (target !== LEANSPHINCS_VERIFIER && target !== SECP256K1_VERIFIER) assert.equal(holdsClaim(data), c.valid, c.name);
  else if (c.name === "explicit message") assert(holdsClaim(data) && !protocolShape(target, data), c.name);
  else assert.equal(protocolShape(target, data), c.valid, c.name);
}
assert.equal(LEAN_CLAIM_PREFIX, "0x2828");
assert.equal(SECP_CLAIM_PREFIX, "0x2020");
console.log("PASS", rpcClaims.cases.length, "execution-apis #907 proof frame data cases");

// Boundaries of the builders and the encoder.
const pk = leanClaim.key;
const sig = leanClaim.proof;
const lean = leanProofFrame(pk, sig);
assert.equal(lean.execution, LEANSPHINCS_PROOF_GAS);
assert.equal(LEANSPHINCS_PROOF_GAS, 23_600n);
assert.equal(SECP256K1_PROOF_GAS, 3_100n);
assert.equal(lean.data, concat([LEAN_CLAIM_PREFIX, pk, toHex(new Uint8Array(40)), sig]));
assert.equal(encodeClaim({ key: pk, msg: toHex(new Uint8Array(40)) }), decodeClaim(lean.data).claim);
assert.throws(() => leanProofFrame(pk, sig, toHex(new Uint8Array(40))), /explicit message/);
assert.throws(() => leanProofFrame(pk, sig, toHex(1, { size: 32 })));
assert.throws(() => leanProofFrame(`0x${pk.slice(4)}`, sig));
assert.throws(() => leanProofFrame(pk, toHex(new Uint8Array(hegotaFixture.signatureBytes - 1))));
assert.throws(() => leanProofFrame(toHex(new Uint8Array(40)), sig), /proof claim/);
assert.throws(() => encodeClaim({ key: toHex(1, { size: 31 }), msg: toHex(new Uint8Array(32)) }));
assert.throws(() => encodeClaim({ key: toHex(1, { size: 32 }), msg: toHex(new Uint8Array(65)) }));
const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const r = toHex(1, { size: 32 });
assert.throws(() => secpProof(concat([r, toHex(n / 2n + 1n, { size: 32 }), "0x1b"])), /secp256k1 signature/);
assert.throws(() => secpProof(concat([r, toHex(1, { size: 32 }), "0x02"])), /recovery id/);
assert.equal(secpProof(concat([r, toHex(n / 2n, { size: 32 }), "0x1c"])), concat(["0x01", r, toHex(n / 2n, { size: 32 })]));
const [proofFrame] = mixedTx.frames;
for (const bad of [{ flags: 1 }, { state: 1n }, { value: 1n }, { data: "0x2020" as Hex }, { data: concat(["0x2020", toHex(new Uint8Array(64))]) }]) {
  assert.throws(() => encodeHegota({ ...mixedTx, frames: [{ ...proofFrame, ...bad }, ...mixedTx.frames.slice(1)] }));
}
assert.throws(() => encodeHegota({ ...mixedTx, frames: [mixedTx.frames[2], ...mixedTx.frames] }), /proof position/);
const longer = { ...mixedTx, frames: [{ ...proofFrame, data: `${proofFrame.data}00` as Hex }, ...mixedTx.frames.slice(1)] };
assert.notEqual(sigHash40(longer), mh.sigHash40);
const resigned = { ...mixedTx, frames: [{ ...proofFrame, data: `${proofFrame.data.slice(0, -2)}00` as Hex }, ...mixedTx.frames.slice(1)] };
assert.equal(sigHash40(resigned), mh.sigHash40);
assert.notEqual(hegotaHashes(resigned).fullHash, mh.fullHash);
const fields = fromRlp(`0x${mixed.rawTransaction.slice(4)}`);
assert(Array.isArray(fields));
assert.throws(() => decodeHegota(concat(["0x06", toRlp(fields.map((f, i) => (i === 1 ? ["0x01"] : f)))])), /list/);
assert.throws(() => decodeHegota(`${mixed.rawTransaction}00` as Hex));
console.log("PASS Hegotá devnet-1 builder, claim and encoder boundaries");
