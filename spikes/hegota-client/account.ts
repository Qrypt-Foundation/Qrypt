// First-spend leanSPHINCS account on Hegotá devnet-0, judged by execution-specs 58942c65b3.
// Qrypt builds (packages/protocol/src/hegota-account) and signs (packages/lean/hegota); reference.py executes
// over an explicit prestate: the CREATE2 deployer, a funded account without code, a fresh recipient.
// Offline. Public test seeds only. Writes evidence/account-report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hexToBytes, keccak256, stringToHex, type Address, type Hex } from "viem";
import { LeanSphincs, placeholderFrame, signHegota, verifyHegota } from "../../packages/lean/hegota/protocol.ts";
import { FIXTURE_SEED } from "../../packages/lean/hegota/fixture.ts";
import { decodeHegota, encodeHegota, hegotaHashes, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import {
  build,
  CREATE2_DEPLOYER,
  CREATE2_DEPLOYER_RUNTIME,
  hegotaDevnet0,
  identity,
  maxCost,
  maxGas,
  type BuildParams,
} from "../../packages/protocol/src/hegota-account/index.ts";
import { here, python } from "./env.ts";

const CHAIN: bigint = hegotaDevnet0.chainId;
const ETH = 10n ** 18n;
const BASE_FEE = 7n; // reference.py DEFAULT_ENV, and the live devnet's base fee on 15 December 2026
const COINBASE = "0x" + "c0".repeat(20);
const RECIPIENT = "0x4523452345234523452345234523452345234523" as Address;
const VALUE = 10n ** 15n;

// Public test keys. Never fund these addresses on any network.
const alice = new LeanSphincs(hexToBytes(FIXTURE_SEED));
const bob = new LeanSphincs(hexToBytes(keccak256(stringToHex("qrypt/hegota/account/public-test-key/bob"))));
const pk = (s: LeanSphincs) => `0x${Buffer.from(s.publicKey).toString("hex")}` as Hex;
const A = identity(pk(alice));
const B = identity(pk(bob));

function params(signer: LeanSphincs, over: Partial<BuildParams> = {}): BuildParams {
  return { pk: pk(signer), chainId: CHAIN, nonce: 0n, active: false, to: RECIPIENT, value: VALUE, maxFeePerGas: 8n, priorityFeePerGas: 1n, ...over };
}
const signed = (signer: LeanSphincs, over: Partial<BuildParams> = {}) => signHegota(build(params(signer, over)), signer);

type Account = { nonce?: number; balance?: bigint; code?: Hex };
function alloc(accounts: Record<string, Account>, deployer = true) {
  const out: Record<string, unknown> = {};
  if (deployer) out[CREATE2_DEPLOYER] = { nonce: "0x0", balance: "0x0", code: CREATE2_DEPLOYER_RUNTIME, storage: {} };
  for (const [a, v] of Object.entries(accounts))
    out[a.toLowerCase()] = { nonce: "0x" + (v.nonce ?? 0).toString(16), balance: "0x" + (v.balance ?? 0n).toString(16), code: v.code ?? "0x", storage: {} };
  return out;
}

const dir = mkdtempSync(join(tmpdir(), "qrypt-hegota-account-"));
function reference(txs: HegotaTx[], prestate: Record<string, unknown>, chainId = CHAIN) {
  const files = txs.map((tx, i) => {
    const file = join(dir, `${i}.hex`);
    writeFileSync(file, encodeHegota(tx));
    return `@${file}`;
  });
  writeFileSync(join(dir, "alloc.json"), JSON.stringify(prestate));
  const args = ["-I", `${here}/reference.py`, ...files, "--alloc", join(dir, "alloc.json"), "--chain-id", String(chainId)];
  try {
    return JSON.parse(execFileSync(python, args, { encoding: "utf8", maxBuffer: 1 << 26 }));
  } catch (error: any) {
    if (error.status === 1) return JSON.parse(error.stdout);
    throw error;
  }
}

const evidence: unknown[] = [];
function run(name: string, why: string, txs: HegotaTx[], prestate: Record<string, unknown>, expect: string | null, check?: (out: any) => void, chainId?: bigint) {
  const out = reference(txs, prestate, chainId);
  out.transactions.forEach((t: any, i: number) => {
    const ours = hegotaHashes(decodeHegota(encodeHegota(txs[i])));
    assert.equal(t.canonical, true, `${name}: canonical`);
    assert.equal(t.sigHash, ours.sigHash, `${name}: signing hash`);
    assert.equal(t.txHash, ours.txHash, `${name}: tx hash`);
    assert.equal(BigInt(t.static.maxGas), maxGas(txs[i]), `${name}: maxGas`);
  });
  const errors: string[] = [
    ...out.transactions.map((t: any) => t.static?.error).filter(Boolean),
    ...(Array.isArray(out.execution) ? out.execution.map((e: any) => e.error).filter(Boolean) : [out.execution]),
  ];
  if (expect === null) assert.deepEqual(errors, [], `${name}: ${JSON.stringify(errors)}`);
  else assert.ok(errors.some((e) => e.includes(expect)), `${name}: expected "${expect}", got ${JSON.stringify(errors)}`);
  check?.(out);
  const execution = Array.isArray(out.execution)
    ? out.execution.map((e: any) => ({
        included: e.included,
        error: e.error,
        gasUsed: e.receipt?.cumulativeGasUsed,
        frames: e.receipt?.frames.map((f: any) => [f.status, f.executionGasUsed, f.stateGasUsed]),
        stateDiff: e.stateDiff,
      }))
    : out.execution;
  evidence.push({ name, why, expect: expect ?? "valid", valid: out.valid, errors, transactions: out.transactions.map(({ frames, proofs, ...t }: any) => ({ ...t, frames: frames?.length })), execution });
  console.log(`PASS ${name}: ${expect === null ? "valid" : errors.join("; ")}`);
  return out;
}

const funded = (extra: Record<string, Account> = {}) => alloc({ [A.address]: { balance: ETH }, ...extra });
const diffOf = (out: any, i: number, a: string) => out.execution[i].stateDiff[a.toLowerCase()];
const gasUsed = (out: any, i: number) => BigInt(out.execution[i].receipt.cumulativeGasUsed) - (i ? BigInt(out.execution[i - 1].receipt.cumulativeGasUsed) : 0n);

// Identity is deterministic and independent of the chain.
assert.equal(A.address.toLowerCase(), "0x" + keccak256(`0xff${CREATE2_DEPLOYER.slice(2)}${"00".repeat(32)}${keccak256(`0x600b380380600b5f395ff3${A.runtime.slice(2)}`).slice(2)}`).slice(26), "CREATE2 address");
assert.equal((A.runtime.length - 2) / 2, 79);
const first = signed(alice);
assert.deepEqual(verifyHegota(first), [true]);
assert.deepEqual(build(params(alice)).frames[0], placeholderFrame(alice), "placeholder is what signHegota fills");

const firstOut = run(
  "first-spend",
  "Undeployed, funded account. DEFAULT frame deploys the runtime through the CREATE2 deployer, VERIFY approves on the leanSPHINCS claim, SENDER pays a fresh recipient.",
  [first],
  funded(),
  null,
  (out) => {
    const d = diffOf(out, 0, A.address);
    assert.equal(d.before.codeBytes, 0);
    assert.equal(d.after.codeHash, keccak256(A.runtime), "deployed runtime");
    assert.deepEqual([d.before.nonce, d.after.nonce], [0, 2], "nonce 0 -> 2");
    assert.equal(BigInt(diffOf(out, 0, RECIPIENT).after.balance), VALUE);
    const used = gasUsed(out, 0);
    assert.equal(BigInt(d.before.balance) - BigInt(d.after.balance), used * (BASE_FEE + 1n) + VALUE, "fee + value");
    assert.equal(BigInt(diffOf(out, 0, COINBASE).after.balance), used);
    assert.ok(out.execution[0].receipt.frames.every((f: any) => f.status === 1));
  },
);

const repeat = signed(alice, { nonce: 2n, active: true });
const repeatOut = run(
  "first-spend-then-repeat",
  "The first spend, then a second payment to the same recipient from the deployed account at nonce 2, in one block.",
  [first, repeat],
  funded(),
  null,
  (out) => {
    assert.deepEqual([diffOf(out, 1, A.address).before.nonce, diffOf(out, 1, A.address).after.nonce], [2, 3]);
    assert.equal(BigInt(diffOf(out, 1, RECIPIENT).after.balance), 2n * VALUE);
    assert.equal(repeat.frames.length, 3);
    assert.ok(gasUsed(out, 1) < gasUsed(out, 0));
    assert.equal(BigInt(diffOf(out, 1, A.address).before.balance) - BigInt(diffOf(out, 1, A.address).after.balance), gasUsed(out, 1) * 8n + VALUE);
  },
);

run(
  "live-fees",
  "First spend at the live devnet's quoted fees: 2 gwei tip, max fee per gas 2 gwei + 7, tip defaulting to the max fee per gas.",
  [signHegota(build({ ...params(alice), maxFeePerGas: 2_000_000_007n, priorityFeePerGas: undefined }), alice)],
  funded(),
  null,
);

run(
  "account-to-account",
  "Alice's first spend, then Bob's first spend paying Alice's deployed account. Alice's runtime STOPs for a non-entry-point caller and keeps the value.",
  [first, signed(bob, { to: A.address })],
  alloc({ [A.address]: { balance: ETH }, [B.address]: { balance: ETH } }),
  null,
  (out) => {
    const d = diffOf(out, 1, A.address);
    assert.equal(BigInt(d.after.balance) - BigInt(d.before.balance), VALUE);
    assert.equal(diffOf(out, 1, B.address).after.codeHash, keccak256(B.runtime));
  },
);

run(
  "predeployed-stale-first-spend",
  "A third party deployed the runtime first (nonce 1). The pending nonce-0 first spend is rejected; nothing is charged.",
  [first],
  funded({ [A.address]: { balance: ETH, nonce: 1, code: A.runtime } }),
  "NonceMismatchError",
);

run(
  "predeployed-rebuilt-active",
  "Same prestate, rebuilt from fresh reads: active, nonce 1, no deploy frame.",
  [signed(alice, { nonce: 1n, active: true })],
  funded({ [A.address]: { balance: ETH, nonce: 1, code: A.runtime } }),
  null,
);

run(
  "active-but-undeployed",
  "Built as active while the address has no code. VERIFY falls to the protocol default code, which only accepts secp256k1.",
  [signed(alice, { active: true })],
  funded(),
  "VERIFY frame failed",
);

{
  const tx = build(params(alice));
  tx.frames[0] = { ...placeholderFrame(bob), execution: 21300n };
  run(
    "wrong-key",
    "Alice's account and deploy frame, but the proof is Bob's valid leanSPHINCS signature over the same signing hash.",
    [signHegota(tx, bob)],
    funded(),
    "VERIFY frame failed",
  );
}

{
  const tx = structuredClone(first);
  tx.frames[3].value++;
  run("altered-value", "One wei more after signing.", [tx], funded(), "proof frame claim does not hold");
}

run("unsigned-placeholder", "The builder's output, never signed.", [build(params(alice))], funded(), "proof frame claim does not hold");

run("replay", "The first spend twice in one block.", [first, first], funded(), "NonceMismatchError", (out) => {
  assert.equal(out.execution[0].included, true);
  assert.equal(out.execution[1].included, false);
});

run("wrong-chain", "Signed for chain ID + 1.", [signed(alice, { chainId: CHAIN + 1n })], funded(), "WrongChainIdError");

run(
  "fee-underfunded",
  "Balance one wei below the fee escrow. APPROVE refuses payment and VERIFY reverts.",
  [first],
  alloc({ [A.address]: { balance: first.maxFee - 1n } }),
  "VERIFY frame failed",
);

run(
  "value-underfunded",
  "Balance covers the fee escrow but not the value. Included; the SENDER frame fails and the fee is charged.",
  [first],
  alloc({ [A.address]: { balance: maxCost(first) - 1n } }),
  "frame 3 status 0",
);

run(
  "no-deployer",
  "Prestate without the CREATE2 deployer. The DEFAULT frame calls an empty account, nothing is deployed, VERIFY fails.",
  [first],
  alloc({ [A.address]: { balance: ETH } }, false),
  "VERIFY frame failed",
);

const measured = {
  firstSpend: firstOut.execution[0].receipt.frames,
  repeat: repeatOut.execution[1].receipt.frames,
  firstSpendGas: gasUsed(firstOut, 0).toString(),
  repeatGas: gasUsed(repeatOut, 1).toString(),
  firstSpendMaxGas: maxGas(first).toString(),
  repeatMaxGas: maxGas(repeat).toString(),
};
console.log(JSON.stringify(measured));
writeFileSync(
  `${here}/evidence/account-report.json`,
  JSON.stringify(
    {
      client: "ethereum/execution-specs",
      commit: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252",
      fork: "bogota",
      chainId: CHAIN.toString(),
      accounts: { alice: { publicKey: pk(alice), ...A }, bob: { publicKey: pk(bob), ...B } },
      firstSpend: { raw: encodeHegota(first), ...hegotaHashes(first), claims: undefined, proofDigests: undefined },
      measured,
      cases: evidence,
    },
    (_, v) => (typeof v === "bigint" ? v.toString() : v),
    2,
  ) + "\n",
);
console.log(`PASS ${evidence.length} account cases; wrote evidence/account-report.json`);
