// Offline tests for the v3 transaction builder, the sponsor policy and the API auth check. pnpm test:hegota:account
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { concat, encodeFunctionResult, keccak256, toHex, type Address, type Hex } from "viem";
import { LeanSphincs, signDigest } from "../../../lean/hegota/protocol.js";
import { FLOOR_GAS_PER_BYTE, maxGas, sigHash, type HegotaTx, type ProofFrame } from "../hegota.js";
import { signHegota } from "../hegota-sign.js";
import { authMessage40, authorizeAccount } from "./server.js";
import { checkSponsoredV3, type SponsorPolicyV3 } from "./sponsor.js";
import {
  GAS_V3,
  MAX_VERIFY_GAS,
  buildSweepV3,
  buildV3,
  erc20ApproveCall,
  erc20TransferCall,
  erc20TransferData,
  paymentCall,
  prefixExecution,
  repayUsdc,
  rotationCallsV3,
  type BuildV3Params,
  type PaymentV3,
} from "./tx-v3.js";
import { ACCOUNT_V3_ABI, LEANSPHINCS_VERIFIER, RUNTIME_V3, identityV3 } from "./v3.js";

const SPONSOR: Address = "0x0ec79739d89762e4a07843805580dbd5c28a1651";
const USDC: Address = "0x6892e6c72ac3f56655631ba2e50fd42325f0808b";
const TEUR: Address = "0x7be2b4b4b1dea01f7543a65ab01795e1c0824931";
const TO: Address = "0x000000000000000000000000000000000000beef";
const terms = { sponsor: SPONSOR, usdc: USDC, usdcPerEth: 3_000_000_000n };
const sponsored: PaymentV3 = { kind: "sponsor", ...terms };

let A: LeanSphincs;
let B: LeanSphincs;
let pkA: Hex;
let account: Address;
const signerReturn = (pk: Hex) => encodeFunctionResult({ abi: ACCOUNT_V3_ABI, functionName: "signer", result: [LEANSPHINCS_VERIFIER, pk] });
const policy = (over: Partial<SponsorPolicyV3> = {}): SponsorPolicyV3 => ({
  ...terms,
  chainId: 1337n,
  maxFeeWei: 10n ** 16n,
  maxTipWei: 10n ** 9n,
  code: RUNTIME_V3,
  signer: signerReturn(pkA),
  ...over,
});
const params = (over: Partial<BuildV3Params> = {}): BuildV3Params => ({
  chainId: 1337n,
  account,
  publicKey: pkA,
  nonce: 1n,
  calls: [paymentCall(TO, 1000n)],
  fees: { maxFeePerGas: 50_000_000n, priorityFeePerGas: 1n },
  payment: sponsored,
  ...over,
});
const withFrames = (tx: HegotaTx, frames: ProofFrame[]): HegotaTx => ({ ...tx, frames });
const refuses = (tx: HegotaTx, reason: RegExp, over?: Partial<SponsorPolicyV3>) => assert.throws(() => checkSponsoredV3(tx, policy(over)), reason);

let signedPayment: HegotaTx;
before(() => {
  A = new LeanSphincs(new Uint8Array(32).fill(0x11));
  B = new LeanSphincs(new Uint8Array(32).fill(0x22));
  pkA = toHex(A.publicKey);
  account = identityV3(pkA).address;
  signedPayment = signHegota(buildV3(params()).tx, A);
});

describe("buildV3", () => {
  it("lays out the sponsored shape with no batch flag in the prefix", () => {
    const { tx, repay } = buildV3(params({ calls: [erc20ApproveCall(USDC, TO, 1n), erc20TransferCall(TEUR, TO, 2n)], atomic: true }));
    assert.deepEqual(tx.frames.map((f) => [f.mode, f.flags]), [[3, 0], [3, 0], [1, 2], [1, 1], [2, 0], [2, 4], [2, 0]]);
    assert.equal(tx.frames[3].target, SPONSOR);
    assert.equal(tx.frames[4].data, erc20TransferData(SPONSOR, repay));
    assert.ok(repay >= repayUsdc(tx.maxFee, terms.usdcPerEth));
    assert.equal(prefixExecution(tx), GAS_V3.proof + GAS_V3.secpProof + GAS_V3.verify + GAS_V3.pay);
  });
  it("escrows max_gas at the 64 gas/byte proof floor until #12973 is live, which covers the 48 floor too", () => {
    const { tx } = buildV3(params());
    assert.equal(tx.maxFee, 50_000_000n * maxGas(tx, FLOOR_GAS_PER_BYTE));
    assert.ok(maxGas(tx, FLOOR_GAS_PER_BYTE) > maxGas(tx));
  });
  it("lays out the station and self shapes", () => {
    const station = buildV3(params({ payment: { kind: "station", ...terms } }));
    assert.deepEqual(station.tx.frames.map((f) => [f.mode, f.flags]), [[3, 0], [1, 3], [2, 0], [2, 0]]);
    assert.equal(station.tx.frames[2].data, erc20TransferData(SPONSOR, station.repay));
    const self = buildV3(params({ payment: { kind: "self" } }));
    assert.deepEqual(self.tx.frames.map((f) => [f.mode, f.flags]), [[3, 0], [1, 3], [2, 0]]);
    assert.equal(self.repay, 0n);
  });
  it("keeps a rotation under MAX_VERIFY_GAS and refuses more proofs than fit", () => {
    const rotation = rotationCallsV3(toHex(B.publicKey));
    assert.ok(prefixExecution(buildV3(params(rotation)).tx) <= MAX_VERIFY_GAS);
    const many = Array.from({ length: 4 }, () => toHex(B.publicKey));
    assert.throws(() => buildV3(params({ extraProofs: many })), /public mempool/);
  });
  it("sweeps everything, the repay out of the USDC and, self-paid, the fee out of the ETH", () => {
    const held = { eth: 10n ** 15n, tokens: [{ token: USDC, amount: 5_000_000n }, { token: TEUR, amount: 7n }] };
    const s = buildSweepV3(params(), TO, held);
    assert.equal(s.moved.eth, held.eth);
    assert.equal(s.moved.tokens[0].amount + s.repay, 5_000_000n);
    const station = buildSweepV3(params({ payment: { kind: "station", ...terms } }), TO, held);
    assert.ok(station.moved.eth + station.tx.maxFee <= held.eth);
    assert.equal(station.moved.tokens[0].amount + station.repay, 5_000_000n);
  });
  it("merges a token listed twice, so the repay comes off once", () => {
    const s = buildSweepV3(params(), TO, { eth: 0n, tokens: [{ token: USDC, amount: 3_000_000n }, { token: USDC.toUpperCase().replace("0X", "0x") as Address, amount: 2_000_000n }, { token: TEUR, amount: 0n }] });
    assert.deepEqual(s.moved.tokens, [{ token: USDC, amount: 5_000_000n - s.repay }]);
    assert.equal(s.tx.frames.filter((f) => f.mode === 2).length, 2, "the repay and one transfer");
  });
  it("refuses a sweep that cannot pay its fee or would move nothing", () => {
    assert.throws(() => buildSweepV3(params(), TO, { eth: 10n ** 15n, tokens: [] }), /Not enough/);
    assert.throws(() => buildSweepV3(params(), TO, { eth: 0n, tokens: [{ token: USDC, amount: 1_000n }] }), /Not enough/);
    const { repay } = buildSweepV3(params(), TO, { eth: 0n, tokens: [{ token: USDC, amount: 10_000_000n }] });
    assert.throws(() => buildSweepV3(params(), TO, { eth: 0n, tokens: [{ token: USDC, amount: repay }] }), /Nothing would be left/);
    assert.throws(() => buildSweepV3(params({ payment: { kind: "self" } }), TO, { eth: 1000n, tokens: [] }), /Not enough/);
    assert.throws(() => buildSweepV3(params(), TO, { eth: 1n, tokens: [{ token: USDC, amount: -1n }] }), /zero or more/);
  });
  it("self-paid, moves the ETH left after the maximum fee", () => {
    const held = { eth: 10n ** 15n, tokens: [] };
    const s = buildSweepV3(params({ payment: { kind: "self" } }), TO, held);
    assert.ok(s.moved.eth > 0n && s.moved.eth + s.tx.maxFee <= held.eth);
    assert.equal(s.repay, 0n);
  });
});

describe("checkSponsoredV3", () => {
  it("accepts a sponsored payment and returns the 32-byte SHAKE prefix as the digest", () => {
    const ok = checkSponsoredV3(signedPayment, policy());
    assert.equal(ok.digest, sigHash(signedPayment));
    assert.equal(ok.account, account);
  });
  it("accepts a rotation, an atomic batch and a sweep", () => {
    const rotation = rotationCallsV3(toHex(B.publicKey));
    checkSponsoredV3(signHegota(signHegota(buildV3(params(rotation)).tx, A), B), policy());
    const batch = buildV3(params({ calls: [erc20ApproveCall(USDC, TO, 1n), erc20TransferCall(TEUR, TO, 2n)], atomic: true })).tx;
    checkSponsoredV3(signHegota(batch, A), policy());
    const sweep = buildSweepV3(params(), TO, { eth: 5n, tokens: [{ token: USDC, amount: 9_000_000n }] }).tx;
    checkSponsoredV3(signHegota(sweep, A), policy());
  });
  it("rejects a repay below the maximum fee or to someone else", () => {
    const f = signedPayment.frames.slice();
    const amount = repayUsdc(signedPayment.maxFee, terms.usdcPerEth) - 1n;
    f[4] = { ...f[4], data: erc20TransferData(SPONSOR, amount) };
    refuses(withFrames(signedPayment, f), /repay below/);
    f[4] = { ...f[4], data: erc20TransferData(TO, 10n ** 9n) };
    refuses(withFrames(signedPayment, f), /repay USDC to the sponsor/);
  });
  it("rejects a repay frame starved of execution or state gas", () => {
    const f = signedPayment.frames;
    const starve = (repay: Partial<ProofFrame>) => signHegota(withFrames(buildV3(params()).tx, [...f.slice(0, 4), { ...f[4], ...repay }, f[5]]), A);
    refuses(starve({ execution: 1n, state: 0n }), /less gas/);
    refuses(starve({ execution: GAS_V3.erc20 - 1n }), /less gas/);
    refuses(starve({ state: GAS_V3.erc20State - 1n }), /less gas/);
    checkSponsoredV3(starve({ execution: GAS_V3.erc20 + 1n }), policy());
  });
  it("rejects a call before the repay and a batch flag on the pay frame", () => {
    const f = signedPayment.frames;
    refuses(signHegota(withFrames(buildV3(params()).tx, [...f.slice(0, 4), f[5], f[4]]), A), /first call must repay/);
    refuses(signHegota(withFrames(buildV3(params()).tx, [f[0], f[1], f[2], { ...f[3], flags: 5 }, f[4], f[5]]), A), /pay frame/);
  });
  it("rejects the wrong order", () => {
    const f = signedPayment.frames;
    refuses(withFrames(signedPayment, [f[0], f[1], f[3], f[2], f[4], f[5]]), /approve execution only/);
    refuses(withFrames(signedPayment, [f[0], f[1], f[2], f[3], f[5], f[4]]), /first call must repay/);
    refuses(withFrames(signedPayment, [f[1], f[0], f[2], f[3], f[4], f[5]]), /leanSPHINCS proof|claim/);
  });
  it("rejects an extra VERIFY", () => {
    const f = signedPayment.frames;
    refuses(withFrames(signedPayment, [...f, f[2]]), /own calls/);
    refuses(withFrames(signedPayment, [f[0], f[1], f[2], f[2], f[3], f[4], f[5]]), /pay frame/);
  });
  it("rejects the batch flag in the prefix and on the repay", () => {
    const f = signedPayment.frames.slice();
    refuses(withFrames(signedPayment, [f[0], f[1], { ...f[2], flags: 6 }, ...f.slice(3)]), /approve execution only/);
    refuses(withFrames(signedPayment, [...f.slice(0, 4), { ...f[4], flags: 4 }, f[5]]), /repay USDC/);
  });
  it("rejects an account that does not run v3 or holds another key", () => {
    refuses(signedPayment, /not a Qrypt v3 account/, { code: concat([RUNTIME_V3, "0x00"]) });
    refuses(signedPayment, /not a Qrypt v3 account/, { code: "0x" });
    refuses(signedPayment, /current key/, { signer: signerReturn(toHex(B.publicKey)) });
    refuses(signedPayment, /read the account's key/, { signer: "0x" });
  });
  it("rejects self-paid and station shapes, inflated proof budgets and unsigned proofs", () => {
    refuses(signHegota(buildV3(params({ payment: { kind: "station", ...terms } })).tx, A), /proof/);
    const f = signedPayment.frames;
    refuses(withFrames(signedPayment, [{ ...f[0], execution: f[0].execution + 1n }, ...f.slice(1)]), /leanSPHINCS proof/);
    refuses(buildV3(params()).tx, /does not verify/);
    refuses({ ...signedPayment, nonce: 2n }, /does not verify/);
  });
  it("rejects fees over the caps and a call to the sponsor", () => {
    refuses(signedPayment, /maximum fee/, { maxFeeWei: signedPayment.maxFee - 1n });
    refuses(signedPayment, /tip/, { maxTipWei: 0n });
    refuses(withFrames(signedPayment, [...signedPayment.frames.slice(0, 5), { ...signedPayment.frames[5], target: SPONSOR }]), /sponsor/);
  });
});

describe("authorizeAccount", () => {
  const message = "Qrypt recovery v1\nexample";
  it("signs SHAKE256-40 of the EIP-191 preimage", () => {
    assert.equal(authMessage40(message).length, 2 + 80);
    assert.notEqual(authMessage40(message), authMessage40(message + "!"));
    assert.notEqual(authMessage40(message).slice(0, 66), keccak256(toHex(message)));
  });
  it("accepts the current key and refuses any other", () => {
    const signature = signDigest(A, authMessage40(message));
    const deployed = { account, code: RUNTIME_V3, signer: signerReturn(pkA), pk: pkA, message: authMessage40(message), signature };
    assert.deepEqual(authorizeAccount(deployed), { ok: true, kind: "v3" });
    assert.deepEqual(authorizeAccount({ ...deployed, code: "0x", signer: null }), { ok: true, kind: "v3-undeployed" });
    assert.equal(authorizeAccount({ ...deployed, signer: signerReturn(toHex(B.publicKey)) }).ok, false);
    assert.equal(authorizeAccount({ ...deployed, message: authMessage40(message + "!") }).ok, false);
    const otherKey = { ...deployed, pk: toHex(B.publicKey), signature: signDigest(B, authMessage40(message)) };
    assert.equal(authorizeAccount(otherKey).ok, false, "B is not the current key");
    assert.equal(authorizeAccount({ ...otherKey, code: "0x", signer: null }).ok, false, "B's address is not this account");
  });
});
