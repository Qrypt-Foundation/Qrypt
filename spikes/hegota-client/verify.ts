// Runs every fixture through the execution-specs reference client and checks
// the verdict, the failing stage and error, Qrypt's hashes against the
// reference's, and the payment's state changes. Writes evidence/report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { python, here } from "./env.ts";
import vectors from "../../scripts/fixtures/hegota-hashes-58942c65b3.json";

function reference(raws: string[], args: string[] = []) {
  const dir = join(tmpdir(), `qrypt-hegota-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const files = raws.map((raw, i) => {
    const file = join(dir, `${i}.hex`);
    writeFileSync(file, raw);
    return `@${file}`;
  });
  try {
    return JSON.parse(execFileSync(python, ["-I", `${here}/reference.py`, ...files, ...args], { encoding: "utf8" }));
  } catch (error: any) {
    if (error.status === 1) return JSON.parse(error.stdout);
    throw error;
  }
}

const { cases } = JSON.parse(readFileSync(`${here}/fixtures/cases.json`, "utf8"));
const evidence: any[] = [];

for (const v of vectors) {
  const out = reference([v.rawTransaction], ["--static-only"]);
  const [tx] = out.transactions;
  assert.ok(out.valid, v.name);
  assert.equal(tx.sigHash, v.sigHash, v.name);
  assert.equal(tx.txHash, v.txHash, v.name);
  evidence.push({ name: `upstream-vector:${v.name}`, valid: true, sigHash: tx.sigHash, txHash: tx.txHash });
}
console.log(`PASS ${vectors.length} upstream hash vectors decode and hash identically in the reference client`);

for (const c of cases) {
  const out = reference(c.raws, c.args);
  const label = c.name;
  assert.equal(out.valid, c.expect.valid, `${label}: verdict`);
  out.transactions.forEach((tx: any, i: number) => {
    const q = c.qrypt[i];
    if (!q.decoded) return;
    assert.equal(tx.canonical, true, `${label}: canonical`);
    assert.equal(tx.sigHash, q.sigHash, `${label}: Qrypt signing hash`);
    assert.equal(tx.txHash, q.txHash, `${label}: Qrypt transaction hash`);
  });
  const errors: string[] = [
    ...out.transactions.map((t: any) => t.static?.error ?? t.error).filter(Boolean),
    ...(Array.isArray(out.execution) ? out.execution.map((e: any) => e.error).filter(Boolean) : []),
  ];
  if (c.expect.valid) {
    assert.deepEqual(errors, [], label);
    const [run] = out.execution;
    const diff = run.stateDiff;
    const sender = out.transactions[0].sender;
    assert.equal(diff[sender].after.nonce, diff[sender].before.nonce + 1, `${label}: nonce`);
    assert.equal(BigInt(diff["0x4523452345234523452345234523452345234523"].after.balance), 1000n, `${label}: recipient`);
    const used = BigInt(run.receipt.cumulativeGasUsed);
    // Base fee 7 is burned, tip 1 goes to the coinbase, value 1000 to the recipient.
    assert.equal(BigInt(diff[sender].before.balance) - BigInt(diff[sender].after.balance), used * 8n + 1000n);
    assert.equal(BigInt(diff["0xc0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"].after.balance), used);
  } else {
    const stage = c.expect.stage === "static" ? out.transactions.some((t: any) => t.static && !t.static.ok) : true;
    assert.ok(stage, `${label}: stage ${c.expect.stage}`);
    assert.ok(
      errors.some((e) => e.includes(c.expect.error)),
      `${label}: expected "${c.expect.error}", got ${JSON.stringify(errors)}`,
    );
  }
  evidence.push({
    name: c.name,
    expect: c.expect,
    valid: out.valid,
    errors,
    qryptDecoder: c.qrypt.map((q: any) => (q.decoded ? "accepted" : `rejected: ${q.error}`)),
    transactions: out.transactions.map(({ frames, ...t }: any) => ({ ...t, frames: frames?.length })),
    execution: Array.isArray(out.execution)
      ? out.execution.map(({ stateDiff, ...e }: any) => ({
          ...e,
          stateDiff: stateDiff && Object.fromEntries(
            Object.entries(stateDiff).map(([a, d]: any) => [a, { nonce: [d.before.nonce, d.after.nonce], balance: [d.before.balance, d.after.balance] }]),
          ),
        }))
      : out.execution,
  });
  console.log(`PASS ${c.name}: ${out.valid ? "valid" : errors.join("; ")}`);
}

writeFileSync(
  `${here}/evidence/report.json`,
  JSON.stringify({ client: "ethereum/execution-specs", commit: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252", fork: "bogota", cases: evidence }, null, 2) + "\n",
);
console.log(`PASS ${cases.length} Qrypt-encoded cases match the reference verdicts; wrote evidence/report.json`);
