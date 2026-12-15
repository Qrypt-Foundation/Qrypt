// Qrypt account v2 on Hegotá devnet-0 rules, judged by execution-specs 58942c65b3.
// Qrypt builds (packages/protocol/src/hegota-account/v2.ts) and signs (packages/lean/hegota, viem for the sponsor);
// reference.py executes over an explicit prestate and answers eth_call-equivalent reads (--call).
// Offline. Public test seeds only. Writes evidence/account-v2-report.json.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { concat, encodeFunctionData, hexToBytes, keccak256, pad, parseAbi, stringToHex, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LeanSphincs, signDigest, signHegota, verifyHegota } from "../../packages/lean/hegota/protocol.ts";
import { FIXTURE_SEED } from "../../packages/lean/hegota/fixture.ts";
import { decodeHegota, encodeHegota, hegotaHashes, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { CREATE2_DEPLOYER, CREATE2_DEPLOYER_RUNTIME, hegotaDevnet0, LEANSPHINCS_VERIFIER, maxGas } from "../../packages/protocol/src/hegota-account/index.ts";
import {
  approvedSlot,
  approveHashCall,
  buildV2,
  ERC1271_MAGIC,
  erc20TransferCall,
  EVENT,
  fillSecp256k1Proof,
  fillSponsorProof,
  GAS_V2,
  identityV2,
  INIT_PREFIX_V2,
  maxCostV2,
  paymentCall,
  rotationCalls,
  RUNTIME_V2,
  SECP256K1_VERIFIER,
  secp256k1ProofFrame,
  SELECTOR,
  sponsorDigest,
  validationPrefix,
  type BuildV2Params,
  type CallV2,
} from "../../packages/protocol/src/hegota-account/v2.ts";
import { serverVerifySignature } from "../../packages/protocol/src/hegota-account/server.ts";
import mockUsdc from "./fixtures/mock-usdc.json" with { type: "json" };
import { here, python } from "./env.ts";

const CHAIN: bigint = hegotaDevnet0.chainId;
const ETH = 10n ** 18n;
const FEE_PER_GAS = 8n; // base fee 7 (reference.py DEFAULT_ENV) + tip 1
const COINBASE = "0x" + "c0".repeat(20);
const RECIPIENT = "0x4523452345234523452345234523452345234523" as Address;
const RECIPIENT2 = "0x4524452445244524452445244524452445244524" as Address;
const TOKEN = "0x00000000000000000000000000000000000c0de2" as Address;
const VALUE = 10n ** 15n;
const USDC = 10n ** 6n;

// Public test keys. Never fund these addresses on any network.
const lean = (label: string) => new LeanSphincs(hexToBytes(keccak256(stringToHex(`qrypt/hegota/account/public-test-key/${label}`))));
const alice = new LeanSphincs(hexToBytes(FIXTURE_SEED));
const bob = lean("bob");
const carol = lean("carol"); // alice's rotated key
const mallory = lean("mallory");
const sponsor = privateKeyToAccount(keccak256(stringToHex("qrypt/hegota/account/public-test-key/sponsor")));
const SPONSOR = sponsor.address.toLowerCase() as Address;
const secpOwner = privateKeyToAccount(keccak256(stringToHex("qrypt/hegota/account/public-test-key/secp-owner")));
const SECP_OWNER = secpOwner.address.toLowerCase() as Address;
const pk = (s: LeanSphincs) => toHex(s.publicKey);
const A = identityV2(pk(alice));
const B = identityV2(pk(bob));

const params = (signer: LeanSphincs, over: Partial<BuildV2Params> = {}): BuildV2Params => ({
  pk: pk(signer),
  chainId: CHAIN,
  nonce: 0n,
  active: false,
  calls: [paymentCall(RECIPIENT, VALUE)],
  maxFeePerGas: FEE_PER_GAS,
  priorityFeePerGas: 1n,
  ...over,
});
/** Build, then sign with `signers` (the first is the account's current key). */
const signed = (signers: LeanSphincs[], over: Partial<BuildV2Params> = {}) =>
  signers.reduce((tx, s) => signHegota(tx, s), buildV2(params(signers[0], over)));
const sponsored = async (tx: HegotaTx) => fillSponsorProof(tx, await sponsor.sign({ hash: sponsorDigest(tx) }));

// ---- prestate ----
type Account = { nonce?: number; balance?: bigint; code?: Hex; storage?: Record<Hex, Hex> };
const balanceSlot = (holder: Address) => keccak256(concat([pad(holder), pad("0x0")]));
function alloc(accounts: Record<string, Account>) {
  const out: Record<string, unknown> = {
    [CREATE2_DEPLOYER]: { nonce: "0x0", balance: "0x0", code: CREATE2_DEPLOYER_RUNTIME, storage: {} },
    [TOKEN]: { nonce: "0x1", balance: "0x0", code: mockUsdc.runtime, storage: { [balanceSlot(A.address)]: toHex(1000n * USDC), [balanceSlot(B.address)]: toHex(1000n * USDC) } },
  };
  for (const [a, v] of Object.entries(accounts))
    out[a.toLowerCase()] = { nonce: toHex(v.nonce ?? 0), balance: toHex(v.balance ?? 0n), code: v.code ?? "0x", storage: v.storage ?? {} };
  return out;
}
const funded = (extra: Record<string, Account> = {}) => alloc({ [A.address]: { balance: ETH }, [B.address]: { balance: ETH }, ...extra });

// ---- eth_call-equivalent reads (reference.py --call, from 0x…ca11, non-frame context) ----
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"]);
const read = {
  signer: (account: Address) => `${account}:${SELECTOR.signer}`,
  isValid: (account: Address, hash: Hex) => `${account}:${encodeFunctionData({ abi: parseAbi(["function isValidSignature(bytes32,bytes) view returns (bytes4)"]), args: [hash, "0x"] })}`,
  balanceOf: (holder: Address) => `${TOKEN}:${encodeFunctionData({ abi: erc20, functionName: "balanceOf", args: [holder] })}`,
  raw: (account: Address, data: Hex) => `${account}:${data}`,
};
const signerWord = (key: LeanSphincs) => concat([pad(LEANSPHINCS_VERIFIER), keccak256(key.publicKey)]);
const MAGIC_WORD = pad(ERC1271_MAGIC, { dir: "right" });
const INVALID_WORD = pad("0xffffffff", { dir: "right" });

// ---- runner ----
const dir = mkdtempSync(join(tmpdir(), "qrypt-hegota-account-v2-"));
function reference(txs: HegotaTx[], prestate: Record<string, unknown>, calls: string[], chainId = CHAIN) {
  const files = txs.map((tx, i) => {
    const file = join(dir, `${i}.hex`);
    writeFileSync(file, encodeHegota(tx));
    return `@${file}`;
  });
  writeFileSync(join(dir, "alloc.json"), JSON.stringify(prestate));
  const args = ["-I", `${here}/reference.py`, ...files, "--alloc", join(dir, "alloc.json"), "--chain-id", String(chainId), ...calls.flatMap((c) => ["--call", c])];
  try {
    return JSON.parse(execFileSync(python, args, { encoding: "utf8", maxBuffer: 1 << 26 }));
  } catch (error: any) {
    if (error.status === 1) return JSON.parse(error.stdout);
    throw error;
  }
}

const evidence: unknown[] = [];
interface Case {
  why: string;
  txs: HegotaTx[];
  prestate: Record<string, unknown>;
  /** null: every transaction valid, included, all frames succeed. Otherwise each string must appear among the errors. */
  expect: string[] | null;
  calls?: string[];
  check?: (out: any) => void;
  chainId?: bigint;
}
function run(name: string, c: Case) {
  const out = reference(c.txs, c.prestate, c.calls ?? [], c.chainId);
  out.transactions.forEach((t: any, i: number) => {
    const ours = hegotaHashes(decodeHegota(encodeHegota(c.txs[i])));
    assert.equal(t.canonical, true, `${name}: canonical`);
    assert.equal(t.sigHash, ours.sigHash, `${name}: signing hash`);
    assert.equal(t.txHash, ours.txHash, `${name}: tx hash`);
    assert.equal(BigInt(t.static.maxGas), maxGas(c.txs[i]), `${name}: maxGas`);
  });
  const errors: string[] = [
    ...out.transactions.map((t: any) => t.static?.error).filter(Boolean),
    ...(Array.isArray(out.execution) ? out.execution.map((e: any) => e.error).filter(Boolean) : [out.execution]),
  ];
  if (c.expect === null) assert.deepEqual(errors, [], `${name}: ${JSON.stringify(errors)}`);
  else for (const e of c.expect) assert.ok(errors.some((x) => x.includes(e)), `${name}: expected "${e}", got ${JSON.stringify(errors)}`);
  c.check?.(out);
  evidence.push({
    name,
    why: c.why,
    expect: c.expect ?? "valid",
    errors,
    execution: Array.isArray(out.execution)
      ? out.execution.map((e: any) => ({
          included: e.included,
          error: e.error,
          payer: e.receipt?.payer,
          gasUsed: e.receipt?.cumulativeGasUsed,
          frames: e.receipt?.frames.map((f: any) => [f.status, f.executionGasUsed, f.stateGasUsed]),
          stateDiff: e.stateDiff,
        }))
      : out.execution,
    calls: out.calls,
  });
  console.log(`PASS ${name}: ${c.expect === null ? "valid" : errors.join("; ")}`);
  return out;
}
const diffOf = (out: any, i: number, a: string) => out.execution[i].stateDiff[a.toLowerCase()];
const gasUsed = (out: any, i: number) => BigInt(out.execution[i].receipt.cumulativeGasUsed) - (i ? BigInt(out.execution[i - 1].receipt.cumulativeGasUsed) : 0n);
const callOut = (out: any, i: number) => out.calls[i];
const frameIndex = (tx: HegotaTx, call: number) => tx.frames.findIndex((f) => f.mode === 2) + call;

// ---- static checks ----
// The runtime is assembled from RUNTIME_V2_SOURCE; any edit to the listing must update this pin and the README listing.
assert.equal(keccak256(RUNTIME_V2), "0xf3175d76728637c91b71c986ffaca176c61a040f51b55ad18fcbee60f7513902", "runtime pin");
assert.equal((RUNTIME_V2.length - 2) / 2, 280);
assert.equal(A.address, "0x" + keccak256(`0xff${CREATE2_DEPLOYER.slice(2)}${"00".repeat(32)}${keccak256(A.initcode).slice(2)}`).slice(26), "CREATE2 address");
assert.equal(A.initcode, concat([INIT_PREFIX_V2, RUNTIME_V2, pad(LEANSPHINCS_VERIFIER), keccak256(alice.publicKey)]));
assert.notEqual(A.address, identityV2(pk(carol)).address);
assert.equal(approvedSlot("0x01"), keccak256(concat([pad("0x01"), pad("0x02")])));

// ---- shapes ----
const first = signed([alice]);
assert.deepEqual(verifyHegota(first), [true]);
const firstOut = run("v2-first-spend", {
  why: "Undeployed, funded account. DEFAULT frame deploys v2 (storing verifier and key hash), VERIFY (flags 3) approves on HASCLAIM(sload 0, sload 1, SIG_HASH), SENDER pays a fresh recipient.",
  txs: [first],
  prestate: funded(),
  expect: null,
  calls: [read.signer(A.address), read.raw(A.address, "0x"), read.raw(A.address, "0xdeadbeef")],
  check: (out) => {
    const d = diffOf(out, 0, A.address);
    assert.equal(d.before.codeBytes, 0);
    assert.equal(d.after.codeHash, keccak256(RUNTIME_V2), "deployed runtime");
    assert.deepEqual([d.before.nonce, d.after.nonce], [0, 2], "nonce 0 -> 2");
    assert.equal(BigInt(diffOf(out, 0, RECIPIENT).after.balance), VALUE);
    assert.equal(BigInt(d.before.balance) - BigInt(d.after.balance), gasUsed(out, 0) * FEE_PER_GAS + VALUE, "fee + value");
    assert.equal(BigInt(diffOf(out, 0, COINBASE).after.balance), gasUsed(out, 0));
    assert.equal(out.execution[0].receipt.payer, A.address);
    assert.equal(callOut(out, 0).returnData, signerWord(alice), "signer()");
    assert.equal(callOut(out, 1).success, true, "empty calldata from a stranger, non-frame context: STOP");
    assert.equal(callOut(out, 2).success, false, "unknown selector from a stranger: REVERT");
  },
});

const sponsoredFirst = await sponsored(
  signed([alice], { sponsor: SPONSOR, calls: [erc20TransferCall(TOKEN, SPONSOR, 2n * USDC)] }),
);
const sponsoredOut = run("v2-first-spend-sponsored-erc20", {
  why: "Account holds no ETH, only MockUSDC. A sponsor EOA's secp256k1 proof and VERIFY (flags 1) pay gas; the account's VERIFY uses flags 2; the SENDER frame repays the sponsor 2 USDC.",
  txs: [sponsoredFirst],
  prestate: alloc({ [SPONSOR]: { balance: ETH } }),
  expect: null,
  calls: [read.balanceOf(SPONSOR), read.balanceOf(A.address), read.signer(A.address)],
  check: (out) => {
    const d = diffOf(out, 0, A.address);
    assert.equal(out.execution[0].receipt.payer, SPONSOR);
    assert.equal(d.after.codeHash, keccak256(RUNTIME_V2));
    assert.deepEqual([d.before.nonce, d.after.nonce], [0, 2]);
    assert.equal(BigInt(d.after.balance), 0n, "the account pays no ETH");
    const s = diffOf(out, 0, SPONSOR);
    assert.equal(BigInt(s.before.balance) - BigInt(s.after.balance), gasUsed(out, 0) * FEE_PER_GAS, "the sponsor pays the fee");
    assert.deepEqual([s.before.nonce, s.after.nonce], [0, 0], "the sponsor's nonce is untouched");
    assert.equal(BigInt(callOut(out, 0).returnData), 2n * USDC);
    assert.equal(BigInt(callOut(out, 1).returnData), 998n * USDC);
    assert.equal(callOut(out, 2).returnData, signerWord(alice));
    assert.deepEqual(maxCostV2(sponsoredFirst), { account: 0n, sponsor: sponsoredFirst.maxFee });
  },
});

const repeat = signed([alice], { nonce: 2n, active: true });
const repeatOut = run("v2-repeat-payment", {
  why: "First spend, then a second payment from the deployed account at nonce 2 (PROOF, VERIFY, SENDER).",
  txs: [first, repeat],
  prestate: funded(),
  expect: null,
  check: (out) => {
    assert.deepEqual([diffOf(out, 1, A.address).before.nonce, diffOf(out, 1, A.address).after.nonce], [2, 3]);
    assert.equal(BigInt(diffOf(out, 1, RECIPIENT).after.balance), 2n * VALUE);
    assert.equal(repeat.frames.length, 3);
  },
});

const transfer = signed([alice], { nonce: 2n, active: true, calls: [erc20TransferCall(TOKEN, RECIPIENT, 5n * USDC)] });
const transferOut = run("v2-erc20-transfer", {
  why: "A deployed account's SENDER frame calls MockUSDC.transfer to a fresh holder.",
  txs: [first, transfer],
  prestate: funded(),
  expect: null,
  calls: [read.balanceOf(RECIPIENT)],
  check: (out) => assert.equal(BigInt(callOut(out, 0).returnData), 5n * USDC),
});

const H = keccak256(stringToHex("qrypt/hegota/v2/approved-message"));
const OTHER_H = keccak256(stringToHex("qrypt/hegota/v2/other-message"));
const batchCalls: CallV2[] = [paymentCall(RECIPIENT2, VALUE), approveHashCall(H), erc20TransferCall(TOKEN, RECIPIENT, 10_000n * USDC)];
const atomic = signed([alice], { nonce: 2n, active: true, atomic: true, calls: batchCalls });
assert.deepEqual(atomic.frames.filter((f) => f.mode === 2).map((f) => f.flags), [4, 4, 0]);
run("v2-atomic-batch-rollback", {
  why: "Atomic batch: pay a fresh address, approveHash, then an ERC-20 transfer above the balance that reverts. The first two are rolled back; the fee is charged and the nonce advances.",
  txs: [first, atomic],
  prestate: funded(),
  expect: [`frame ${frameIndex(atomic, 2)} status 0`],
  calls: [read.isValid(A.address, H)],
  check: (out) => {
    const frames = out.execution[1].receipt.frames;
    assert.deepEqual(frames.slice(-3).map((f: any) => f.status), [1, 1, 0], "executed, executed, failed");
    assert.deepEqual(frames.slice(-3).map((f: any) => f.stateGasUsed), [0, 0, 0], "unrolled frames keep no state gas");
    assert.equal(diffOf(out, 1, RECIPIENT2), undefined, "payment rolled back");
    assert.equal(callOut(out, 0).returnData, INVALID_WORD, "approveHash rolled back");
    const d = diffOf(out, 1, A.address);
    assert.deepEqual([d.before.nonce, d.after.nonce], [2, 3]);
    assert.equal(BigInt(d.before.balance) - BigInt(d.after.balance), gasUsed(out, 1) * FEE_PER_GAS, "only the fee leaves");
  },
});

run("v2-non-atomic-control", {
  why: "The same three calls without the atomic flag: the first two stay, the third fails alone.",
  txs: [first, signed([alice], { nonce: 2n, active: true, calls: batchCalls })],
  prestate: funded(),
  expect: [`frame ${frameIndex(atomic, 2)} status 0`],
  calls: [read.isValid(A.address, H)],
  check: (out) => {
    assert.equal(BigInt(diffOf(out, 1, RECIPIENT2).after.balance), VALUE);
    assert.equal(callOut(out, 0).returnData, MAGIC_WORD);
  },
});

const approve = signed([alice], { nonce: 2n, active: true, calls: [approveHashCall(H)] });
const approveOut = run("v2-approve-hash", {
  why: "approveHash(H) from the account's own SENDER frame. isValidSignature(H, 0x) then returns the ERC-1271 magic value to any caller; another hash returns 0xffffffff.",
  txs: [first, approve],
  prestate: funded(),
  expect: null,
  calls: [read.isValid(A.address, H), read.isValid(A.address, OTHER_H)],
  check: (out) => {
    assert.equal(callOut(out, 0).returnData, MAGIC_WORD);
    assert.equal(callOut(out, 1).returnData, INVALID_WORD);
    assert.deepEqual(out.execution[1].receipt.frames.at(-1).logTopics, [[EVENT.HashApproved, H]]);
  },
});

const rotation = signed([alice, carol], { nonce: 2n, active: true, ...rotationCalls(pk(carol)) });
assert.deepEqual(verifyHegota(rotation), [true, true]);
const rotationOut = run("v2-rotation", {
  why: "rotate(0x81a3, keccak(carol)) in a SENDER frame to self, with proofs by the current key (alice) and the new key (carol) over the signing hash.",
  txs: [first, rotation],
  prestate: funded(),
  expect: null,
  calls: [read.signer(A.address)],
  check: (out) => {
    assert.equal(callOut(out, 0).returnData, signerWord(carol));
    assert.deepEqual(out.execution[1].receipt.frames.at(-1).logTopics, [[EVENT.SignerRotated, pad(LEANSPHINCS_VERIFIER), keccak256(carol.publicKey)]]);
  },
});

const noProof = signed([alice], { nonce: 2n, active: true, calls: rotationCalls(pk(carol)).calls });
run("v2-rotation-without-new-key-proof", {
  why: "The same rotate call, but no proof by the new key. HASCLAIM fails, the rotate frame reverts, the key stays.",
  txs: [first, noProof],
  prestate: funded(),
  expect: [`frame ${frameIndex(noProof, 0)} status 0`],
  calls: [read.signer(A.address)],
  check: (out) => assert.equal(callOut(out, 0).returnData, signerWord(alice)),
});

const wrongProof = signed([alice, mallory], { nonce: 2n, active: true, calls: rotationCalls(pk(carol)).calls, extraProofs: [pk(mallory)] });
run("v2-rotation-wrong-new-key-proof", {
  why: "rotate to carol's key, with a valid proof by mallory instead of carol. The frame reverts.",
  txs: [first, wrongProof],
  prestate: funded(),
  expect: [`frame ${frameIndex(wrongProof, 0)} status 0`],
  calls: [read.signer(A.address)],
  check: (out) => assert.equal(callOut(out, 0).returnData, signerWord(alice)),
});

run("v2-old-key-after-rotation", {
  why: "After the rotation, a payment signed by alice's old key at the same address is rejected.",
  txs: [first, rotation, signed([alice], { nonce: 3n, active: true })],
  prestate: funded(),
  expect: ["VERIFY frame failed"],
  check: (out) => assert.deepEqual(out.execution.map((e: any) => e.included), [true, true, false]),
});

const afterRotation = signed([carol], { account: A.address, nonce: 3n, active: true, calls: [paymentCall(RECIPIENT2, VALUE)] });
assert.equal(afterRotation.sender, A.address);
run("v2-new-key-after-rotation", {
  why: "After the rotation, carol's key pays from the same address.",
  txs: [first, rotation, afterRotation],
  prestate: funded(),
  expect: null,
  check: (out) => {
    assert.equal(BigInt(diffOf(out, 2, RECIPIENT2).after.balance), VALUE);
    assert.deepEqual([diffOf(out, 2, A.address).before.nonce, diffOf(out, 2, A.address).after.nonce], [3, 4]);
  },
});

// Any verifier: rotate to the secp256k1 protocol verifier, key = an address. Then that key alone authorizes.
const withSecpProof = async (tx: HegotaTx, replaceLean: boolean) => {
  const frames = replaceLean ? [secp256k1ProofFrame(SECP_OWNER), ...tx.frames.slice(1)] : [tx.frames[0], secp256k1ProofFrame(SECP_OWNER), ...tx.frames.slice(1)];
  const unsigned = { ...tx, frames, maxFee: FEE_PER_GAS * maxGas({ ...tx, frames }) };
  const leanSigned = replaceLean ? unsigned : signHegota(unsigned, alice);
  return fillSecp256k1Proof(leanSigned, SECP_OWNER, await secpOwner.sign({ hash: hegotaHashes(leanSigned).sigHash }));
};
const toSecp = await withSecpProof(
  buildV2(params(alice, { nonce: 2n, active: true, calls: [{ to: null, value: 0n, data: concat([SELECTOR.rotate, pad(SECP256K1_VERIFIER), pad(SECP_OWNER)]), execution: GAS_V2.rotate, state: 0n }] })),
  false,
);
const secpPay = await withSecpProof(buildV2(params(alice, { nonce: 3n, active: true, calls: [paymentCall(RECIPIENT2, VALUE)] })), true);
const toSecpOut = run("v2-rotation-to-secp256k1", {
  why: "rotate(0x81a1, address) proven by that address's secp256k1 signature changes both slots. A later payment carries only a secp256k1 proof and VERIFY accepts it.",
  txs: [first, toSecp, secpPay],
  prestate: funded(),
  expect: null,
  calls: [read.signer(A.address)],
  check: (out) => {
    assert.equal(callOut(out, 0).returnData, concat([pad(SECP256K1_VERIFIER), pad(SECP_OWNER)]));
    assert.equal(BigInt(diffOf(out, 2, RECIPIENT2).after.balance), VALUE);
    assert.equal(secpPay.frames.filter((f) => f.mode === 3).length, 1);
  },
});

const strangerCalls: CallV2[] = [
  { ...rotationCalls(pk(mallory)).calls[0], to: A.address },
  { ...approveHashCall(H), to: A.address },
];
const stranger = signed([bob, mallory], { calls: strangerCalls, extraProofs: [pk(mallory)] });
run("v2-stranger-rotate-and-approve", {
  why: "Bob's account calls rotate (with a valid proof by the would-be key) and approveHash on Alice's account. Both revert (CALLER is not the account); a plain eth_call of each reverts too.",
  txs: [first, stranger],
  prestate: funded(),
  expect: [`frame ${frameIndex(stranger, 0)} status 0`, `frame ${frameIndex(stranger, 1)} status 0`],
  calls: [read.signer(A.address), read.isValid(A.address, H), read.raw(A.address, strangerCalls[0].data), read.raw(A.address, strangerCalls[1].data)],
  check: (out) => {
    assert.equal(out.execution[1].included, true);
    assert.equal(callOut(out, 0).returnData, signerWord(alice));
    assert.equal(callOut(out, 1).returnData, INVALID_WORD);
    assert.equal(callOut(out, 2).success, false);
    assert.equal(callOut(out, 3).success, false);
  },
});

run("v2-eth-in-from-another-account", {
  why: "Bob's first spend pays Alice's deployed v2 account. The runtime accepts value with empty calldata.",
  txs: [first, signed([bob], { calls: [paymentCall(A.address, VALUE)] })],
  prestate: funded(),
  expect: null,
  check: (out) => {
    const d = diffOf(out, 1, A.address);
    assert.equal(BigInt(d.after.balance) - BigInt(d.before.balance), VALUE);
  },
});

run("v2-sponsor-unsigned", {
  why: "Sponsored first spend whose secp256k1 proof is the zero placeholder.",
  txs: [signed([alice], { sponsor: SPONSOR, calls: [erc20TransferCall(TOKEN, SPONSOR, 2n * USDC)] })],
  prestate: alloc({ [SPONSOR]: { balance: ETH } }),
  expect: ["proof frame claim does not hold"],
});

run("v2-wrong-key", {
  why: "Alice's account and deploy frame, but the only lean proof is Bob's, over the same signing hash.",
  txs: [(() => {
    const tx = buildV2(params(alice));
    return signHegota({ ...tx, frames: [buildV2(params(bob)).frames[0], ...tx.frames.slice(1)] }, bob);
  })()],
  prestate: funded(),
  expect: ["VERIFY frame failed"],
});

run("v2-replay", {
  why: "The first spend twice in one block.",
  txs: [first, first],
  prestate: funded(),
  expect: ["NonceMismatchError"],
  check: (out) => assert.deepEqual(out.execution.map((e: any) => e.included), [true, false]),
});

run("v2-wrong-chain", {
  why: "Signed for chain ID + 1.",
  txs: [signed([alice], { chainId: CHAIN + 1n })],
  prestate: funded(),
  expect: ["WrongChainIdError"],
});

// ---- off-chain signature check ----
{
  const digest = keccak256(stringToHex("qrypt/hegota/v2/api-login"));
  const sigOf = (s: LeanSphincs, d = digest) => signDigest(s, d);
  const check = (s: LeanSphincs, keyHashOnChain: Hex | null, over: Partial<Parameters<typeof serverVerifySignature>[0]> = {}) =>
    serverVerifySignature({ account: A.address, pk: pk(s), digest, signature: sigOf(s), keyHashOnChain, ...over });
  assert.equal(check(alice, null), true, "undeployed: the address commits to alice");
  assert.equal(check(bob, null), false, "undeployed: bob's key is not this address's");
  assert.equal(check(alice, keccak256(alice.publicKey)), true, "deployed, current key");
  assert.equal(check(alice, keccak256(carol.publicKey)), false, "after rotation the old key is refused");
  assert.equal(check(carol, keccak256(carol.publicKey)), true, "after rotation the new key is accepted at the old address");
  assert.equal(check(carol, null), false, "undeployed: the rotated key is not the initial key");
  assert.equal(check(alice, null, { digest: OTHER_H }), false, "other digest");
  assert.equal(check(alice, null, { signature: "0x00" }), false, "malformed");
  console.log("PASS serverVerifySignature: 8 cases");
}

// ---- gas ----
interface Shape { tx: HegotaTx; out: any; index: number }
const shapes: Record<string, Shape> = {
  firstSpendSelfPaid: { tx: first, out: firstOut, index: 0 },
  firstSpendSponsoredErc20: { tx: sponsoredFirst, out: sponsoredOut, index: 0 },
  repeatPayment: { tx: repeat, out: repeatOut, index: 1 },
  erc20Transfer: { tx: transfer, out: transferOut, index: 1 },
  rotation: { tx: rotation, out: rotationOut, index: 1 },
  rotationChangingVerifier: { tx: toSecp, out: toSecpOut, index: 1 },
  approveHash: { tx: approve, out: approveOut, index: 1 },
};
const gas = Object.fromEntries(
  Object.entries(shapes).map(([name, { tx, out, index }]) => {
    const frames = out.execution[index].receipt.frames as any[];
    frames.forEach((f, i) => {
      assert.ok(BigInt(f.executionGasUsed) <= tx.frames[i].execution, `${name} frame ${i}: execution within budget`);
      assert.ok(BigInt(f.stateGasUsed) <= tx.frames[i].state, `${name} frame ${i}: state within budget`);
    });
    const prefix = validationPrefix(tx);
    assert.ok(prefix.proofAndVerify < 100_000n && prefix.throughLastVerify < 100_000n, `${name}: validation prefix under 100,000`);
    return [
      name,
      {
        gasUsed: gasUsed(out, index).toString(),
        maxGas: maxGas(tx).toString(),
        prefixProofAndVerify: prefix.proofAndVerify.toString(),
        prefixThroughLastVerify: prefix.throughLastVerify.toString(),
        frames: frames.map((f, i) => ({
          mode: ["DEFAULT", "VERIFY", "SENDER", "PROOF"][tx.frames[i].mode],
          execution: `${f.executionGasUsed}/${tx.frames[i].execution}`,
          state: `${f.stateGasUsed}/${tx.frames[i].state}`,
        })),
      },
    ];
  }),
);
console.log(JSON.stringify(gas, null, 1));

writeFileSync(
  `${here}/evidence/account-v2-report.json`,
  JSON.stringify(
    {
      client: "ethereum/execution-specs",
      commit: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252",
      fork: "bogota",
      chainId: CHAIN.toString(),
      runtime: { bytes: (RUNTIME_V2.length - 2) / 2, code: RUNTIME_V2, codeHash: keccak256(RUNTIME_V2) },
      initPrefix: INIT_PREFIX_V2,
      accounts: { alice: { publicKey: pk(alice), address: A.address }, bob: { publicKey: pk(bob), address: B.address }, carol: { publicKey: pk(carol) }, sponsor: SPONSOR },
      gasBudgets: GAS_V2,
      gas,
      cases: evidence,
    },
    (_, v) => (typeof v === "bigint" ? v.toString() : v),
    2,
  ) + "\n",
);
console.log(`PASS ${evidence.length} v2 account cases; wrote evidence/account-v2-report.json`);
