// Qrypt account v3 on Hegotá devnet-1 rules, judged by the execution-specs reference client (PR #4209 + eels.patch).
// Qrypt supplies the account bytes and calldata (packages/protocol/src/hegota-account/v3.ts); account_v3.py builds,
// signs and executes every transaction with the reference client's own code. Offline, public test seeds only.
// Writes spikes/hegota-client/evidence/account-v3-report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { concat, keccak256, pad, size, slice, toHex, type Hex } from "viem";
import {
  approvedSlot,
  approveHashCalldata,
  decodeSigner,
  deployCalldataV3,
  ERC1271_FAIL,
  ERC1271_MAGIC,
  EVENT_V3,
  identityV3,
  isValidSignatureCalldata,
  LEANSPHINCS_VERIFIER,
  rotateCalldata,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  storageWords,
} from "../../../packages/protocol/src/hegota-account/v3.ts";
import { here } from "../env.ts";

const cache = process.env.QRYPT_HEGOTA_DEVNET1_CACHE ?? join(homedir(), ".cache", "qrypt-hegota-devnet1");
const python = join(cache, "execution-specs", ".venv", "bin", "python");
const script = join(here, "devnet1", "account_v3.py");

interface FrameReceipt { status: number; executionGasUsed: number; stateGasUsed: number; logTopics: Hex[][] }
interface Call { success: boolean; error: string | null; returnData: Hex }
interface Step {
  name: string;
  kind: "call" | "type2" | "frame";
  included?: boolean;
  error?: string;
  succeeded?: boolean;
  gasUsed?: number;
  maxGas?: number;
  payer?: Hex;
  receiptFrames?: FrameReceipt[];
  proofChecks?: { referenceVerify: boolean; messageIsSigHash40: boolean }[];
  success?: boolean;
  returnData?: Hex;
  after: { account: { nonce: number; balance: string; code: Hex; storage: Record<Hex, Hex> }; signer: Call };
}
interface Report {
  steps: Step[];
  vector: Record<string, unknown>;
  deployerCodeHashMatches: boolean;
  gasConstants: Record<string, number>;
  addresses: Record<string, Hex>;
}

const py = (...args: string[]) => execFileSync(python, ["-I", script, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
const pks = JSON.parse(py("keys")) as Record<"A" | "B" | "C", Hex>;

const { address, runtime } = identityV3(pks.A);
const approved = keccak256(toHex("qrypt account v3 approved message"));
const other = keccak256(toHex("qrypt account v3 other message"));
const slot = (n: number) => toHex(n, { size: 32 });
const artifacts = {
  address,
  slots: [slot(0), slot(1), approvedSlot(approved)],
  calldata: {
    deploy: deployCalldataV3(pks.A),
    signer: SIGNER_CALLDATA,
    rotateToB: rotateCalldata(pks.B),
    rotateToC: rotateCalldata(pks.C),
    rotateToBDirtyVerifier: concat([slice(rotateCalldata(pks.B), 0, 4), "0x01", slice(rotateCalldata(pks.B), 5)]),
    approveHash: approveHashCalldata(approved),
    isValidSignatureApproved: isValidSignatureCalldata(approved, "0x1234"),
    isValidSignatureOther: isValidSignatureCalldata(other),
  },
};
const file = join(mkdtempSync(join(tmpdir(), "qrypt-v3-")), "artifacts.json");
writeFileSync(file, JSON.stringify(artifacts));
const report = JSON.parse(py("run", file)) as Report;

const steps = new Map(report.steps.map((s) => [s.name, s]));
const get = (name: string): Step => {
  const s = steps.get(name);
  assert.ok(s, name);
  return s;
};
const statuses = (s: Step) => s.receiptFrames?.map((f) => f.status);
const signerOf = (s: Step) => decodeSigner(s.after.signer.returnData);
const lower = (a: string) => a.toLowerCase();
const word4 = (selector: Hex) => pad(selector, { dir: "right", size: 32 });

assert.equal(report.deployerCodeHashMatches, true, "canonical deployer");
assert.throws(() => decodeSigner("0x"), "an undeployed account has no signer");
assert.equal(slice(rotateCalldata(pks.B), 100, 140), pks.B, "rotate reads the key at its canonical ABI offset");
for (const [k, v] of Object.entries(report.vector)) if (k !== "referenceParameters") assert.equal(v, true, `vector ${k}`);
for (const s of report.steps) for (const c of s.proofChecks ?? []) assert.equal(c.referenceVerify, true, `${s.name}: lean-sphincs reference verify`);

const verdicts: Record<string, string> = {};
const expect = (name: string, check: (s: Step) => void, verdict: string) => {
  check(get(name));
  verdicts[name] = verdict;
};
const rejected = (s: Step) => assert.equal(s.included, false, `${s.name} must be rejected`);
const allOk = (s: Step) => {
  assert.equal(s.included, true, `${s.name}: ${s.error}`);
  assert.ok(statuses(s)?.every((x) => x === 1), `${s.name}: ${JSON.stringify(statuses(s))}`);
};
const signerIs = (s: Step, pk: Hex) => assert.deepEqual(signerOf(s), { verifier: LEANSPHINCS_VERIFIER, key: pk });

expect("signer-before-deploy", (s) => {
  assert.equal(s.success, true);
  assert.equal(s.returnData, "0x");
  assert.equal(s.after.account.code, "0x");
}, "Counterfactual: no code, signer() returns nothing, the address already holds ETH.");
expect("deploy", (s) => {
  assert.equal(s.included, true);
  assert.equal(s.succeeded, true);
  assert.equal(s.after.account.code, runtime);
  assert.equal(s.after.account.nonce, 1);
  const [w0, w1] = storageWords(pks.A);
  assert.equal(s.after.account.storage[slot(0)], w0);
  assert.equal(s.after.account.storage[slot(1)], w1);
  signerIs(s, pks.A);
}, "Operator EIP-1559 tx to the Arachnid deployer, salt 0: code is RUNTIME_V3 at identityV3(A).address, signer() is (0x81a3, A).");
expect("verify-key-a", (s) => {
  allOk(s);
  assert.equal(lower(s.payer!), address);
}, "PROOF(A over sigHash40), VERIFY flags 3, payment: valid, the account pays.");
expect("wrong-key-c", rejected, "A valid proof by key C: VERIFY reverts, transaction invalid.");
expect("key-a-over-literal-message", rejected, "Key A signs a literal 40-byte message instead of the signing hash: invalid.");
expect("no-proof", rejected, "No proof frame: invalid.");
expect("rotate-without-new-key-proof", (s) => {
  assert.equal(s.included, true);
  assert.deepEqual(statuses(s), [1, 1, 0]);
  signerIs(s, pks.A);
}, "rotate(B) without B's proof: the rotate frame reverts, the key stays A.");
expect("outsider-rotate", (s) => {
  assert.equal(s.included, true);
  assert.deepEqual(statuses(s), [1, 1, 0, 1]);
  assert.equal(lower(s.payer!), lower(report.addresses.outsider));
  signerIs(s, pks.A);
}, "Another sender, carrying a valid proof by C, calls rotate(C) from a SENDER frame (reverts) and a DEFAULT frame (stops): key stays A.");
expect("outsider-rotate-call", (s) => assert.equal(s.success, false), "eth_call rotate from 0x…ca11 reverts.");
expect("outsider-approve-hash-call", (s) => assert.equal(s.success, false), "eth_call approveHash from 0x…ca11 reverts.");
expect("unknown-selector-call", (s) => assert.equal(s.success, false), "Unknown selector reverts.");
expect("rotate-dirty-verifier", (s) => {
  assert.equal(s.included, true);
  assert.deepEqual(statuses(s), [1, 1, 1, 0]);
  signerIs(s, pks.A);
}, "rotate(B) whose verifier word has an upper byte set, with both proofs present: HASCLAIM compares the whole word, so it reverts.");
expect("rotate-a-to-b", (s) => {
  allOk(s);
  const rotate = s.receiptFrames!.at(-1)!;
  assert.deepEqual(rotate.logTopics, [[EVENT_V3.SignerRotated, pad(LEANSPHINCS_VERIFIER), keccak256(pks.B)]]);
  const [w0, w1] = storageWords(pks.B);
  assert.equal(s.after.account.storage[slot(0)], w0);
  assert.equal(s.after.account.storage[slot(1)], w1);
  signerIs(s, pks.B);
}, "PROOF(A), PROOF(B), VERIFY, rotate(0x81a3, B): valid, SignerRotated logged, signer() is (0x81a3, B).");
expect("old-key-a-after-rotate", rejected, "Key A after the rotation: invalid.");
expect("new-key-b", allOk, "Key B after the rotation: valid.");
expect("sponsored-key-b", (s) => {
  allOk(s);
  assert.equal(lower(s.payer!), lower(report.addresses.payer));
  const before = BigInt(get("new-key-b").after.account.balance);
  assert.equal(BigInt(s.after.account.balance), before - 1000n);
}, "VERIFY flags 2 (execution only) and a separate payer VERIFY flags 1: the account approves only the scope its frame allows and pays only the value.");
expect("approve-hash", (s) => {
  allOk(s);
  assert.deepEqual(s.receiptFrames!.at(-1)!.logTopics, [[EVENT_V3.HashApproved, approved]]);
  assert.equal(s.after.account.storage[approvedSlot(approved)], slot(1));
}, "approveHash(h) from the account's own SENDER frame: approved[h] = 1, HashApproved logged.");
expect("is-valid-signature-approved", (s) => {
  assert.equal(s.success, true);
  assert.equal(s.returnData, word4(ERC1271_MAGIC));
}, "isValidSignature(h, any) returns 0x1626ba7e.");
expect("is-valid-signature-other", (s) => {
  assert.equal(s.success, true);
  assert.equal(s.returnData, word4(ERC1271_FAIL));
}, "isValidSignature(other) returns 0xffffffff.");
expect("receive-eth", (s) => {
  assert.equal(s.included, true);
  assert.equal(s.succeeded, true);
  assert.equal(BigInt(s.after.account.balance), BigInt(get("approve-hash").after.account.balance) + 5n);
}, "Plain ETH from an EIP-1559 tx: accepted.");
assert.equal(Object.keys(verdicts).length, report.steps.length, "every step judged");

const frameGas = (name: string, index: number) => get(name).receiptFrames![index];
const gas = {
  runtimeBytes: size(RUNTIME_V3),
  deployGasUsed: get("deploy").gasUsed,
  proofFrame: frameGas("verify-key-a", 0).executionGasUsed,
  verifyColdSlots: frameGas("verify-key-a", 1).executionGasUsed,
  verifySponsored: frameGas("sponsored-key-b", 1).executionGasUsed,
  rotateFrame: frameGas("rotate-a-to-b", 3),
  approveHashFrame: frameGas("approve-hash", 2),
  payment: { gasUsed: get("verify-key-a").gasUsed, maxGas: get("verify-key-a").maxGas },
  rotation: { gasUsed: get("rotate-a-to-b").gasUsed, maxGas: get("rotate-a-to-b").maxGas },
  approveHash: { gasUsed: get("approve-hash").gasUsed, maxGas: get("approve-hash").maxGas },
  sponsoredPayment: { gasUsed: get("sponsored-key-b").gasUsed, maxGas: get("sponsored-key-b").maxGas },
};

const out = join(here, "evidence", "account-v3-report.json");
writeFileSync(out, JSON.stringify({ runtime: RUNTIME_V3, runtimeKeccak: keccak256(RUNTIME_V3), keys: pks, address, artifacts, gas, verdicts, reference: report }, null, 2) + "\n");
console.log(JSON.stringify({ ok: true, cases: Object.keys(verdicts).length, gas }, null, 2));
console.log(`wrote ${out}`);
console.log(
  "note: the reference client is EELS #4209 plus Qrypt's eels.patch. The patch, not upstream code, makes a 40-byte zero message in a HASCLAIM claim stand for the signing hash, as the EIP-8141 master text reads; a pass here checks v3 against that reading.",
);
