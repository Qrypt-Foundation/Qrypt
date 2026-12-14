// Builds Hegotá fixtures with Qrypt's own codec (packages/protocol/src/hegota.ts)
// and signs them with the execution-specs reference signer (sign.py). Offline.
import { LeanSphincs, placeholderFrame, signHegota, verifyHegota } from "../../packages/lean/hegota/protocol.ts";
import { FIXTURE_SEED } from "../../packages/lean/hegota/fixture.ts";
import { hexToBytes, keccak256 } from "viem";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fromRlp, toHex, toRlp, concat, slice, type Hex } from "viem";
import {
  decodeHegota,
  encodeHegota,
  hegotaHashes,
  leanProofFrame,
  type HegotaTx,
  type ProofFrame,
} from "../../packages/protocol/src/hegota.ts";
import { hegotaFixture } from "../../packages/protocol/src/profiles.ts";
import vector from "../../scripts/fixtures/hegota-58942c65b3.json";
import { python, here } from "./env.ts";

// Upstream test seeds (proof_helpers.LEANSPHINCS_KEY uses 0x11 * 32). Public, not keys anyone holds.
const SEED = toHex(new Uint8Array(32).fill(0x11));
const OTHER_SEED = toHex(new Uint8Array(32).fill(0x22));
const CHAIN_ID = 0x8141n;
const SENDER = "0x0000000000000000000000000000000000c0ffee" as const;
const RECIPIENT = "0x4523452345234523452345234523452345234523" as const;
const VALUE = 1000n;
// verify_claim charges WARM_ACCESS (100) before PROTOCOL_VERIFIER_LEANSPHINCS (21200).
const REFERENCE_PROOF_GAS = 21300n;
// StateGasCosts.NEW_ACCOUNT: 120 state bytes at 1530 gas each, for a recipient that does not exist yet.
const NEW_ACCOUNT_STATE_GAS = 183600n;

interface Signed {
  publicKey: Hex;
  key: Hex;
  signature: Hex;
}
function sign(seed: Hex, digest: Hex): Signed {
  const out = execFileSync(python, ["-I", `${here}/sign.py`, seed, digest], { encoding: "utf8" });
  return JSON.parse(out);
}
const placeholder = toHex(new Uint8Array(5646));
const { publicKey, key } = sign(SEED, toHex(new Uint8Array(32).fill(1)));

function payment(overrides: Partial<HegotaTx> = {}, proofGas?: bigint): HegotaTx {
  const proof = { ...leanProofFrame(publicKey, null, placeholder), ...(proofGas !== undefined ? { execution: proofGas } : {}) };
  return {
    revision: hegotaFixture.envelope,
    chainId: CHAIN_ID,
    nonce: 0n,
    sender: SENDER,
    frames: [
      proof,
      { mode: 1, flags: 3, target: null, execution: 30000n, state: 0n, value: 0n, data: "0x" },
      { mode: 2, flags: 0, target: RECIPIENT, execution: 30000n, state: NEW_ACCOUNT_STATE_GAS, value: VALUE, data: "0x" },
    ],
    maxFee: 10n ** 15n,
    priorityFee: 1n,
    blobs: [],
    ...overrides,
  };
}

// Fill every sighash-bound proof frame (zero msg) with a signature over the
// Qrypt-computed signing hash. The claim key is signed, so the placeholder
// carries the signer's public key first; the proof bytes are only length-bound.
function signTx(tx: HegotaTx, seed = SEED): HegotaTx {
  const pk = seed === SEED ? publicKey : sign(seed, toHex(new Uint8Array(32).fill(1))).publicKey;
  const fill = (signature: Hex) => ({
    ...tx,
    frames: tx.frames.map((f) =>
      f.mode !== 3 || BigInt(slice(f.data, 32, 64)) !== 0n
        ? f
        : { ...leanProofFrame(pk, null, signature), execution: f.execution },
    ),
  });
  const { sigHash } = hegotaHashes(fill(placeholder));
  const signed = fill(sign(seed, sigHash).signature);
  if (hegotaHashes(signed).sigHash !== sigHash) throw Error("signing hash moved after filling the proof");
  return signed;
}

function withSignature(tx: HegotaTx, edit: (sig: Uint8Array) => void): HegotaTx {
  const frames = tx.frames.map((f, i): ProofFrame => {
    if (i !== 0) return f;
    const sig = Buffer.from(slice(f.data, 100).slice(2), "hex");
    edit(sig);
    return { ...leanProofFrame(publicKey, null, toHex(sig)), execution: f.execution };
  });
  return { ...tx, frames };
}

// Re-encode a valid Qrypt tx with a structural change Qrypt's encoder refuses.
function mutateRlp(raw: Hex, edit: (fields: any[]) => void): Hex {
  const fields = fromRlp(slice(raw, 1)) as any[];
  edit(fields);
  return concat(["0x06", toRlp(fields)]);
}

interface Case {
  name: string;
  why: string;
  expect: { valid: boolean; stage: "static" | "execution" | "frame" | null; error?: string };
  raws: Hex[];
  args?: string[];
  qrypt: Array<{ decoded: true; sigHash: Hex; txHash: Hex } | { decoded: false; error: string }>;
}
function qrypt(raw: Hex): Case["qrypt"][number] {
  try {
    const { sigHash, txHash } = hegotaHashes(decodeHegota(raw));
    return { decoded: true, sigHash, txHash };
  } catch (error) {
    return { decoded: false, error: (error as Error).message };
  }
}
const cases: Case[] = [];
function add(c: Omit<Case, "qrypt">) {
  cases.push({ ...c, qrypt: c.raws.map(qrypt) });
}

// Drive the reference VM with our actual signer and a key-bound harness account.
const signer = new LeanSphincs(hexToBytes(FIXTURE_SEED));
const unsigned = payment();
unsigned.frames[0] = placeholderFrame(signer);
const signed = signHegota(unsigned, signer);
assert.deepEqual(verifyHegota(signed), [true]);
const bound = ["--account-key", keccak256(signer.publicKey)];
add({
  name: "qrypt-signed-payment",
  why: "Qrypt signer and default proof gas, with the harness account pinned to this key.",
  expect: { valid: true, stage: null },
  raws: [encodeHegota(signed)],
  args: bound,
});
const changed = structuredClone(signed);
changed.frames[2].value++;
assert.deepEqual(verifyHegota(changed), [false]);
add({
  name: "qrypt-altered-value",
  why: "The value changes after the Qrypt signature was attached.",
  expect: { valid: false, stage: "execution", error: "proof frame claim does not hold" },
  raws: [encodeHegota(changed)],
  args: bound,
});

const valid = signTx(payment());
const validRaw = encodeHegota(valid);
add({
  name: "valid-payment",
  why: "leanSPHINCS proof over the signing hash, VERIFY approves execution and payment, SENDER pays 1000 wei.",
  expect: { valid: true, stage: null },
  raws: [validRaw],
});

const twoProofs = signTx({
  ...payment(),
  frames: [
    payment().frames[0],
    {
      ...leanProofFrame(vector.publicKey as Hex, slice(vector.message as Hex, 0, 32), vector.signature as Hex),
      execution: REFERENCE_PROOF_GAS,
    },
    ...payment().frames.slice(1),
  ],
});
add({
  name: "valid-with-explicit-vector-proof",
  why: "Adds a second proof frame carrying the pinned upstream leanSPHINCS vector over its explicit message.",
  expect: { valid: true, stage: null },
  raws: [encodeHegota(twoProofs)],
});

add({
  name: "verifier-only-gas",
  why: "The original budget of 21200 omits the 100 gas warm access verify_claim charges first.",
  expect: { valid: false, stage: "execution", error: "proof frame claim does not hold" },
  raws: [encodeHegota(signTx(payment({}, 21200n)))],
});

add({
  name: "proof-gas-one-short",
  why: "21299 gas: one below the reference cost.",
  expect: { valid: false, stage: "execution", error: "proof frame claim does not hold" },
  raws: [encodeHegota(signTx(payment({}, REFERENCE_PROOF_GAS - 1n)))],
});

add({
  name: "fresh-recipient-without-state-gas",
  why: "Valid proof and approval, but the SENDER frame has no state gas to create the recipient. Included, payment frame fails, fees charged.",
  expect: { valid: false, stage: "frame", error: "frame 2 status 0" },
  raws: [
    encodeHegota(
      signTx({ ...payment(), frames: payment().frames.map((f) => (f.mode === 2 ? { ...f, state: 0n } : f)) }),
    ),
  ],
});

add({
  name: "tampered-signature",
  why: "One bit flipped in the signature. Signing hash unchanged, transaction hash changed.",
  expect: { valid: false, stage: "execution", error: "proof frame claim does not hold" },
  raws: [encodeHegota(withSignature(valid, (s) => (s[100] ^= 1)))],
});

add({
  name: "placeholder-signature",
  why: "Zero signature of the right length, as a wallet would hold before signing.",
  expect: { valid: false, stage: "execution", error: "proof frame claim does not hold" },
  raws: [encodeHegota(withSignature(valid, (s) => s.fill(0)))],
});

add({
  name: "wrong-key",
  why: "Valid proof by a different leanSPHINCS key. The account only accepts the 0x11 key's claim.",
  expect: { valid: false, stage: "execution", error: "VERIFY frame failed" },
  raws: [encodeHegota(signTx(payment(), OTHER_SEED))],
  args: ["--account-key", key],
});

add({
  name: "explicit-message-only",
  why: "Only the upstream vector proof over an explicit message. The claim holds but nothing proves the signing hash.",
  expect: { valid: false, stage: "execution", error: "VERIFY frame failed" },
  raws: [encodeHegota({ ...twoProofs, frames: twoProofs.frames.slice(1) })],
  args: ["--account-key", key],
});

add({
  name: "replay",
  why: "The valid payment twice in one block. The second has a stale nonce.",
  expect: { valid: false, stage: "execution", error: "NonceMismatchError" },
  raws: [validRaw, validRaw],
});

add({
  name: "stale-nonce",
  why: "Signed for nonce 0 while the account is at nonce 1.",
  expect: { valid: false, stage: "execution", error: "NonceMismatchError" },
  raws: [validRaw],
  args: ["--account-nonce", "1"],
});

add({
  name: "wrong-chain",
  why: "Signed for chain 0x8142, executed on 0x8141.",
  expect: { valid: false, stage: "execution", error: "WrongChainIdError" },
  raws: [encodeHegota(signTx(payment({ chainId: CHAIN_ID + 1n })))],
  args: ["--chain-id", String(CHAIN_ID)],
});

add({
  name: "insufficient-max-fee",
  why: "Total fee budget of 1000 wei is below max_gas times the base fee.",
  expect: { valid: false, stage: "execution", error: "InsufficientMaxFeeError" },
  raws: [encodeHegota(signTx(payment({ maxFee: 1000n })))],
});

add({
  name: "proof-not-leading",
  why: "Proof frame moved after VERIFY. Qrypt's encoder refuses this, so it is re-encoded by hand.",
  expect: { valid: false, stage: "static", error: "proof frames must lead the frame list" },
  raws: [mutateRlp(validRaw, (f) => (f[4] = [f[4][1], f[4][0], f[4][2]]))],
});

add({
  name: "proof-with-flags",
  why: "Proof frame with flag 1. Qrypt's encoder refuses this, so it is re-encoded by hand.",
  expect: { valid: false, stage: "static", error: "invalid flags for a proof frame" },
  raws: [mutateRlp(validRaw, (f) => (f[4][0][1] = "0x01"))],
});

add({
  name: "nonce-key-present",
  why: "Non-empty nonce keys, reserved in this revision.",
  expect: { valid: false, stage: "static", error: "nonce keys must be empty" },
  raws: [mutateRlp(validRaw, (f) => (f[1] = ["0x01"]))],
});

writeFileSync(`${here}/fixtures/cases.json`, JSON.stringify({ publicKey, key, seed: SEED, cases }, null, 2) + "\n");
console.log(`wrote ${cases.length} cases to fixtures/cases.json`);
