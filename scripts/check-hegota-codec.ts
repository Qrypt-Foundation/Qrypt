// The Hegotá codec against vectors nobody at Qrypt computed: the EIP's own files at the commit devnet-1 pins, and
// Qrypt-shaped transactions built, signed and hashed by execution-specs tests-hegota-devnet@v1.0.0.
import assert from "node:assert/strict";
import { decodeTx } from "@qpay/frametx";
import { concat, fromRlp, hexToBytes, keccak256, recoverAddress, size, toHex, toRlp, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LeanSphincs } from "../packages/lean/hegota/protocol.ts";
import {
  claimLength,
  decodeClaim,
  decodeHegota,
  ELIDED_FLAG,
  ENVELOPE,
  ENVELOPES,
  encodeClaim,
  encodeHegota,
  feeGas,
  fillLeanProof,
  fillSecpProof,
  hegotaHashes,
  intrinsicGas,
  LEAN_CLAIM_PREFIX,
  LEANSPHINCS_PROOF_GAS,
  LEANSPHINCS_VERIFIER,
  leanProofFrame,
  maxGas,
  SECP_CLAIM_PREFIX,
  SECP256K1_PROOF_GAS,
  SECP256K1_VERIFIER,
  secpProof,
  secpProofFrame,
  sigHash,
  sigHash40,
  signingPreimage,
  txHash,
  type Envelope,
  type HegotaTx,
} from "../packages/protocol/src/hegota.ts";
import { signHegota } from "../packages/protocol/src/hegota-sign.ts";
import { hegota, rebuildHegota, type HegotaRpcTx } from "../packages/protocol/src/hegota-network.ts";
import { hegotaFixture } from "../packages/protocol/src/profiles.ts";
import inspectorVectors from "../app/src/lib/inspect/vectors.json";
import hashVectors from "./fixtures/eip-8141-19ca3abf/transaction-hash-vectors.json";
import mixed from "./fixtures/eip-8141-19ca3abf/mixed-signatures.json";
import treeVectors from "./fixtures/eip-8141-b02c5f5f-tree-hash.json";
import { buildV3, paymentCall } from "../packages/protocol/src/hegota-account/index.ts";
import eels from "./fixtures/hegota-devnet1-eels.json";
import rpcClaims from "./fixtures/execution-apis-907-claims.json";

// @ts-expect-error A build script without types.
const { ENVELOPE: RELEASED } = (await import("../app/scripts/check-release.mjs")) as { ENVELOPE: string };
const DEVNET_1 = "8141-shake256-40-19ca3abf";

/** viem's `r ‖ s ‖ v` signature from a 0x81a1 proof `v ‖ r ‖ s`. */
const toRsv = (proof: Hex) => concat([`0x${proof.slice(4)}`, toHex(27 + Number(`0x${proof.slice(2, 4)}`), { size: 1 })]);

interface HashVector {
  name: string;
  rawTransaction: string;
  signingPreimage?: string;
  sigHash: string;
  wideSigHash: string;
  txHash: string;
  payloadHash: string;
  resolvedClaims?: string[];
}
function checkHashes(tx: HegotaTx, v: HashVector) {
  const h = hegotaHashes(tx);
  assert.equal(encodeHegota(tx), v.rawTransaction, `${v.name}: re-encodes`);
  if (v.signingPreimage) assert.equal(signingPreimage(tx), v.signingPreimage, `${v.name}: signing preimage`);
  assert.equal(h.sigHash40, v.wideSigHash, `${v.name}: 40-byte signature hash`);
  assert.equal(sigHash40(tx), v.wideSigHash);
  assert.equal(h.sigHash, v.sigHash);
  assert.equal(sigHash(tx), v.sigHash);
  assert.equal(h.txHash, v.txHash, `${v.name}: transaction hash`);
  assert.equal(txHash(tx), v.txHash);
  assert.equal(h.fullHash, v.payloadHash, `${v.name}: payload hash`);
  if (v.resolvedClaims) assert.deepEqual(h.claims.map((c) => c.claim), v.resolvedClaims);
  return h;
}

const invalid = new Set<string>();
for (const v of hashVectors) {
  if ("validTransaction" in v) {
    const raw = ("rawTransaction" in v ? v.rawTransaction : undefined) as Hex;
    assert.equal(v.validTransaction, false);
    assert.throws(() => decodeHegota(raw), /elided proof/, `${v.name} is refused`);
    invalid.add(v.name);
    continue;
  }
  const tx = decodeHegota(v.rawTransaction as Hex);
  checkHashes(tx, v as HashVector);
  assert.throws(() => decodeTx(v.rawTransaction as Hex), /unsupported Daisugi/);
  if (v.proofs?.length) assert.throws(() => decodeHegota(signingPreimage(tx)), /elided proof/, `${v.name}: its preimage is not a transaction`);
}
assert.deepEqual([...invalid], ["mixed-stripped", "elided-flag-set"]);
console.log("PASS", hashVectors.length - invalid.size, "EIP-8141 hash vectors at 19ca3abf, and its", invalid.size, "invalid transactions refused");

// A real secp256k1 signature and a 160-bit leanSPHINCS proof frame.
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
console.log("PASS EIP-8141 mixed-signatures vector: secp256k1 signer recovered, both proof frames rebuilt and filled");

// From unsigned frames to the bytes the reference code built and its two verifiers accepted.
const sponsorKey = privateKeyToAccount(toHex(2, { size: 32 }));
assert.equal(sponsorKey.address.toLowerCase(), eels.sponsor);
const leanKeys = [0x11, 0x22].map((b) => new LeanSphincs(hexToBytes(toHex(new Uint8Array(32).fill(b)))));
for (const v of eels.vectors) {
  const tx = decodeHegota(v.rawTransaction as Hex);
  checkHashes(tx, v);
  assert.deepEqual(intrinsicGas(tx), { execution: BigInt(v.intrinsicExecution), floor: BigInt(v.calldataFloor) }, v.name);
  assert.equal(maxGas(tx), BigInt(v.maxGas), `${v.name}: max_gas`);
  assert.equal(feeGas(tx), maxGas(tx));
  let signed: HegotaTx = {
    ...tx,
    frames: tx.frames.map((f) => {
      if (f.target === SECP256K1_VERIFIER) return secpProofFrame(eels.sponsor as Address);
      if (f.target !== LEANSPHINCS_VERIFIER) return f;
      const c = decodeClaim(f.data);
      const explicit = BigInt(c.msg) !== 0n;
      return leanProofFrame(c.key, explicit ? c.proof : toHex(new Uint8Array(hegotaFixture.signatureBytes)), explicit ? c.msg : undefined);
    }),
  };
  for (const key of leanKeys) if (tx.frames.some((f) => f.data.startsWith(concat([LEAN_CLAIM_PREFIX, toHex(key.publicKey)])))) signed = signHegota(signed, key);
  if (tx.frames.some((f) => f.target === SECP256K1_VERIFIER)) signed = fillSecpProof(signed, sponsorKey.address, await sponsorKey.sign({ hash: sigHash(signed) }));
  assert.equal(encodeHegota(signed), v.rawTransaction, `${v.name}: Qrypt's signers make the same bytes`);
}
console.log("PASS", eels.vectors.length, "Qrypt-shaped transactions of", eels.source.split(",")[0] + ": hashes, claims, gas and signed bytes");

for (const b of eels.bounds) {
  if (b.error) assert.throws(() => decodeHegota(b.rawTransaction as Hex), /Invalid Hegotá (integer range|nonce|execution gas|total gas)/, b.name);
  else assert.equal(encodeHegota(decodeHegota(b.rawTransaction as Hex)), b.rawTransaction, b.name);
}
console.log("PASS", eels.bounds.length, "fee, nonce and gas bounds, accepted and refused as the reference code does");

const pinned = new Map([...eels.vectors, ...hashVectors].map((v) => [("rawTransaction" in v ? v.rawTransaction : undefined) as string, v as HashVector]));
for (const v of inspectorVectors) {
  if (v.revision !== "hegota") continue;
  const source = pinned.get(v.raw);
  assert(source, `${v.id}: the inspector's bundled bytes are one of the vectors above`);
  assert.deepEqual(v.expected, { txHash: source.txHash, sigHash40: source.wideSigHash, payloadHash: source.payloadHash }, v.id);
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
  from: onNetwork.sender,
  frames: onNetwork.frames.map((f) => ({ mode: q(BigInt(f.mode)), flags: q(BigInt(f.flags)), ...(f.target ? { target: f.target } : {}), executionGas: q(f.execution), stateGas: q(f.state), value: q(f.value), data: f.data })),
} satisfies HegotaRpcTx;
assert.deepEqual(rebuildHegota(rpc), { tx: onNetwork, raw: encodeHegota(onNetwork) });
assert.throws(() => rebuildHegota({ ...rpc, nonceKeys: ["0x1"] }), /Unsupported/);
console.log("PASS a node's JSON rebuilds to the same bytes");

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
assert.throws(() => encodeHegota({ ...mixedTx, frames: [{ ...proofFrame, flags: ELIDED_FLAG }, ...mixedTx.frames.slice(1)] }), /elided proof/);
for (const bad of [{ flags: 1 }, { flags: 8 }, { state: 1n }, { value: 1n }, { data: "0x2020" as Hex }, { data: concat(["0x2020", toHex(new Uint8Array(64))]) }]) {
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

// The rules expected on devnet-2, over the same bytes.
const NEXT = "8141-tree-hash-b02c5f5f";
for (const v of [...treeVectors.vectors, treeVectors.mixedSignatures]) {
  const tx = decodeHegota(v.rawTransaction as Hex, NEXT);
  const h = hegotaHashes(tx);
  assert.equal(encodeHegota(tx), v.rawTransaction);
  assert.deepEqual([h.sigHash40, h.sigHash, h.txHash, h.fullHash], [v.wideSigHash, v.sigHash, v.txHash, v.payloadHash], v.name);
  // EIP-8141 at b02c5f5f: 9,000, and for each frame 64 for each of 70 + len(data) bytes, but 48 for a protocol verifier's proof.
  const floor = tx.frames.reduce((sum, f) => {
    const proof = f.mode === 3 && [SECP256K1_VERIFIER, LEANSPHINCS_VERIFIER].includes(f.target!) ? size(decodeClaim(f.data).proof) : 0;
    return sum + 64 * (70 + size(f.data) - proof) + 48 * proof;
  }, 9_000);
  assert.equal(intrinsicGas(tx).floor, BigInt(floor), v.name);
  assert.equal(intrinsicGas(tx).execution, intrinsicGas(decodeHegota(v.rawTransaction as Hex, DEVNET_1)).execution - 3_000n, `${v.name}: only the base cost moved`);
}
const plainSend = { chainId: 1n, account: "0x00000000000000000000000000000000000a11ce" as Address, publicKey: pk, nonce: 1n, calls: [paymentCall("0x000000000000000000000000000000000000beef", 10n ** 15n)], fees: { maxFeePerGas: 1n }, payment: { kind: "self" as const } };
const next = buildV3({ ...plainSend, envelope: NEXT }).tx;
// The figure EIPs#13088 gives for a simple transfer with a leanSPHINCS proof.
assert.equal(intrinsicGas(next).floor, 352_744n);
assert(next.frames.every((f) => f.target !== null));
assert.throws(() => encodeHegota({ ...next, frames: next.frames.map((f) => (f.mode === 1 ? { ...f, target: null } : f)) }), /every frame names one/);
const unnamed = encodeHegota(buildV3({ ...plainSend, envelope: DEVNET_1 }).tx);
assert.throws(() => decodeHegota(unnamed, NEXT), /every frame names one/, "devnet-1's payment is not one on the next network");
assert.notEqual(sigHash40(next), sigHash40({ ...next, revision: DEVNET_1 }), "nor does a signature carry over");
/** What pins each set of rules to hashes that others computed. A new set does not compile until it has some. */
const known: Record<Envelope, { raw: string; txHash: string }> = {
  [DEVNET_1]: { raw: mixed.rawTransaction, txHash: mixed.txHash },
  [NEXT]: { raw: treeVectors.mixedSignatures.rawTransaction, txHash: treeVectors.mixedSignatures.txHash },
};
for (const envelope of ENVELOPES) assert.equal(txHash(decodeHegota(known[envelope].raw as Hex, envelope)), known[envelope].txHash, envelope);
assert(ENVELOPES.includes(ENVELOPE) && (ENVELOPES as string[]).includes(RELEASED), "the release check names rules the codec knows");
console.log("PASS", treeVectors.vectors.length + 1, "EIP-8141 hash vectors at b02c5f5f, its calldata floor and its named targets");
