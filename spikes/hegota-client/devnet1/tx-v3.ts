// Qrypt's own devnet-1 transactions in the reference client: packages/protocol builds them (buildV3, buildSweepV3,
// deployCalldataV3), packages/lean signs them, the sponsor policy (checkSponsoredV3) judges them against the reference
// chain's own reads, and frames_v3.py executes them in the execution-specs client (PR #4209 + eels.patch). Offline,
// public test keys only. Writes spikes/hegota-client/evidence/tx-v3-report.json.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  keccak256,
  pad,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { LeanSphincs } from "../../../packages/lean/hegota/protocol.ts";
import { FLOOR_GAS_PER_BYTE, encodeHegota, feeGas, fillSecpProof, hegotaHashes, intrinsicGas, maxGas, sigHash, type HegotaTx } from "../../../packages/protocol/src/hegota.ts";
import { signHegota } from "../../../packages/protocol/src/hegota-sign.ts";
import { checkSponsoredV3 } from "../../../packages/protocol/src/hegota-account/sponsor.ts";
import {
  buildSweepV3,
  buildV3,
  erc20ApproveCall,
  erc20TransferCall,
  paymentCall,
  prefixExecution,
  rotationCallsV3,
  type BuildV3Params,
  type CallV3,
  type PaymentV3,
} from "../../../packages/protocol/src/hegota-account/tx-v3.ts";
import {
  CREATE2_DEPLOYER,
  EVENT_V3,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SIGNER_CALLDATA,
  decodeSigner,
  deployCalldataV3,
  identityV3,
} from "../../../packages/protocol/src/hegota-account/v3.ts";
import mockUsdc from "../fixtures/mock-usdc.json" with { type: "json" };
import { here } from "../env.ts";

const cache = process.env.QRYPT_HEGOTA_DEVNET1_CACHE ?? join(homedir(), ".cache", "qrypt-hegota-devnet1");
const python = join(cache, "execution-specs", ".venv", "bin", "python");

const CHAIN_ID = 1337n;
const ETH = 10n ** 18n;
const USDC = 10n ** 6n;
/**
 * The wallet's price (0.05 gwei) over the harness block's base fee of 7. The harness does not apply EIPs #12973 (48 gas
 * per proof byte in the floor) as `maxGas` does, so its `max_gas` is higher. `feeGas`, what `buildV3` escrows, prices
 * proof bytes at 64 until #12973 is live, so it must equal the harness's `max_gas`.
 */
const FEES = { maxFeePerGas: 50_000_000n, priorityFeePerGas: 1n };
const RATE = 3_000n * USDC;

const operator = privateKeyToAccount("0x45a915e4d060149eb4365960e6a7a45f334393093061116b197e3240065ff2d8");
const sponsor = privateKeyToAccount(keccak256(toHex("qrypt tx-v3 harness sponsor")));
const TOKEN: Address = "0x000000000000000000000000000000000000c0de";
const TEUR: Address = "0x000000000000000000000000000000000000e0e0";
const ROUTER: Address = "0x0000000000000000000000000000000000000a0a";
const RECIPIENT: Address = "0x000000000000000000000000000000000000beef";

const seed = (b: number) => new Uint8Array(32).fill(b);
console.log("deriving three leanSPHINCS keys...");
const [A, B, C] = [0x11, 0x22, 0x33].map((b) => new LeanSphincs(seed(b)));
const pk = (k: LeanSphincs) => toHex(k.publicKey);
const account = identityV3(pk(A)).address;
const newAccount = identityV3(pk(C)).address;

const balanceSlot = (holder: Address) => keccak256(concat([pad(holder), pad("0x0")]));
const alloc = {
  [CREATE2_DEPLOYER]: { nonce: "0x1", balance: "0x0", code: "0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3", storage: {} },
  [operator.address]: { nonce: "0x0", balance: toHex(10n * ETH), code: "0x", storage: {} },
  [sponsor.address]: { nonce: "0x0", balance: toHex(ETH), code: "0x", storage: {} },
  [account]: { nonce: "0x0", balance: toHex(5000n), code: "0x", storage: {} },
  [RECIPIENT]: { nonce: "0x0", balance: "0x1", code: "0x", storage: {} },
  [TOKEN]: { nonce: "0x1", balance: "0x0", code: mockUsdc.runtime, storage: {} },
  [TEUR]: { nonce: "0x1", balance: "0x0", code: mockUsdc.runtime, storage: { [balanceSlot(account)]: toHex(50n * USDC) } },
};

// ---- The reference chain, one JSON line each way ------------------------------------------------------------------------
const child = spawn(python, ["-I", "-B", join(here, "devnet1", "frames_v3.py")], { stdio: ["pipe", "pipe", "inherit"] });
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
async function ask(request: Json): Promise<Json> {
  child.stdin.write(JSON.stringify(request) + "\n");
  const { value, done } = await lines.next();
  assert.ok(!done, "the reference chain exited");
  const answer = JSON.parse(value as string);
  assert.ok(!answer.fault, `${request.op}: ${answer.fault}`);
  return answer;
}
const call = async (to: Address, data: Hex) => (await ask({ op: "call", to, data })) as { success: boolean; returnData: Hex };
const state = async (a: Address) => (await ask({ op: "account", address: a })) as { nonce: number; balance: string; code: Hex };
const eth = async (a: Address) => BigInt((await state(a)).balance);
const nonceOf = async (a: Address) => BigInt((await state(a)).nonce);
const tokenBalance = async (token: Address, holder: Address) =>
  BigInt((await call(token, encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [holder] }))).returnData);
const allowance = async (owner: Address, spender: Address) =>
  BigInt((await call(TOKEN, encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner, spender] }))).returnData);
const signerOf = async () => decodeSigner((await call(account, SIGNER_CALLDATA)).returnData);

interface FrameReceipt { status: number; executionGasUsed: number; stateGasUsed: number; logTopics: Hex[][] }
interface Sent {
  included: boolean;
  error?: string;
  rawIsCanonical: boolean;
  succeeded?: boolean;
  gasUsed?: number;
  payer?: Hex;
  sigHash40?: Hex;
  maxGas?: number;
  intrinsicExecution?: number;
  receiptFrames?: FrameReceipt[];
}
const send = async (raw: Hex) => (await ask({ op: "send", raw })) as Sent;

async function type2(from: typeof operator, to: Address, data: Hex, value: bigint, gas: bigint) {
  const raw = await from.signTransaction({ chainId: Number(CHAIN_ID), type: "eip1559", nonce: Number(await nonceOf(from.address)), to, data, value, gas, maxFeePerGas: 8n, maxPriorityFeePerGas: 1n });
  const out = await send(raw);
  assert.equal(out.included, true, out.error ?? "");
  assert.equal(out.succeeded, true);
  return out;
}

// ---- Qrypt's side: build, check like /api/sponsor, sign like the wallet --------------------------------------------------
const terms = { sponsor: sponsor.address.toLowerCase() as Address, usdc: TOKEN, usdcPerEth: RATE };
const pays = {
  sponsor: { kind: "sponsor", ...terms } as PaymentV3,
  station: { kind: "station", ...terms } as PaymentV3,
  self: { kind: "self" } as PaymentV3,
};
const params = async (signer: LeanSphincs, payment: PaymentV3, calls: CallV3[], extra: Partial<BuildV3Params> = {}): Promise<BuildV3Params> => ({
  chainId: CHAIN_ID,
  account,
  publicKey: pk(signer),
  nonce: await nonceOf(account),
  calls,
  fees: FEES,
  payment,
  ...extra,
});

async function finish(tx: HegotaTx, signers: LeanSphincs[]) {
  let signed = tx;
  for (const s of signers) signed = signHegota(signed, s);
  let policy: Error | undefined;
  if (tx.frames.some((f) => f.mode === 1 && f.flags === 1)) {
    const code = (await state(account)).code;
    const signerReturn = (await call(account, SIGNER_CALLDATA)).returnData;
    try {
      const ok = checkSponsoredV3(signed, { ...terms, chainId: CHAIN_ID, maxFeeWei: ETH / 100n, maxTipWei: 10n ** 9n, code, signer: signerReturn });
      assert.equal(ok.digest, sigHash(signed));
    } catch (err) {
      policy = err as Error;
    }
    signed = fillSecpProof(signed, sponsor.address, await sponsor.sign({ hash: sigHash(signed) }));
  }
  return { signed, policy };
}

interface Shape {
  name: string;
  why: string;
  statuses?: number[];
  payer?: Hex;
  gasUsed?: number;
  tsMaxGas: string;
  tsFeeGas?: string;
  referenceMaxGas?: number;
  maxFee: string;
  prefixExecution: string;
  frameExecutionGas?: number[];
  repay?: string;
}
const shapes: Shape[] = [];

async function run(name: string, why: string, tx: HegotaTx, signers: LeanSphincs[], repay?: bigint) {
  const { signed, policy } = await finish(tx, signers);
  const out = await send(encodeHegota(signed));
  assert.equal(out.rawIsCanonical, true, `${name}: canonical encoding`);
  assert.equal(out.sigHash40, hegotaHashes(signed).sigHash40, `${name}: the reference signing hash equals sigHash40`);
  assert.equal(BigInt(out.intrinsicExecution!), intrinsicGas(signed).execution, `${name}: intrinsic execution gas`);
  if (out.maxGas !== undefined) {
    assert.equal(BigInt(out.maxGas), maxGas(signed, FLOOR_GAS_PER_BYTE), `${name}: max_gas without #12973`);
    assert.ok(feeGas(signed) >= BigInt(out.maxGas), `${name}: the escrow covers the network without #12973`);
  }
  shapes.push({
    name,
    why,
    statuses: out.receiptFrames?.map((f) => f.status),
    payer: out.payer,
    gasUsed: out.gasUsed,
    tsMaxGas: maxGas(signed).toString(),
    tsFeeGas: feeGas(signed).toString(),
    referenceMaxGas: out.maxGas,
    maxFee: signed.maxFee.toString(),
    prefixExecution: prefixExecution(signed).toString(),
    frameExecutionGas: out.receiptFrames?.map((f) => f.executionGasUsed),
    repay: repay?.toString(),
  });
  return { out, policy };
}
const statuses = (out: Sent) => out.receiptFrames?.map((f) => f.status);
const lower = (a: string) => a.toLowerCase();

// ---- Onboarding ----------------------------------------------------------------------------------------------------------
await ask({ op: "init", alloc });
await type2(operator, CREATE2_DEPLOYER, deployCalldataV3(pk(A)), 0n, 3_000_000n);
assert.equal((await state(account)).code, RUNTIME_V3, "onboarding deployed RUNTIME_V3 at identityV3(A)");
assert.deepEqual(await signerOf(), { verifier: LEANSPHINCS_VERIFIER, key: pk(A) });
await type2(operator, TOKEN, encodeFunctionData({ abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [account, 100n * USDC] }), 0n, 300_000n);
assert.equal(await tokenBalance(TOKEN, account), 100n * USDC, "100 test USDC minted");

// ---- Sponsored ETH payment -----------------------------------------------------------------------------------------------
{
  const before = { eth: await eth(account), usdc: await tokenBalance(TOKEN, account), sponsorEth: await eth(sponsor.address) };
  const { tx, repay } = buildV3(await params(A, pays.sponsor, [paymentCall(RECIPIENT, 1000n)]));
  const { out, policy } = await run("sponsored-payment", "[lean, secp, only_verify, pay, repay, ETH payment]: the sponsor pays gas, the account pays 1,000 wei and the repay.", tx, [A], repay);
  assert.equal(policy, undefined, policy?.message ?? "");
  assert.equal(out.included, true, out.error ?? "");
  assert.deepEqual(statuses(out), [1, 1, 1, 1, 1, 1]);
  assert.equal(lower(out.payer!), lower(sponsor.address));
  assert.equal(await eth(account), before.eth - 1000n);
  assert.equal(await tokenBalance(TOKEN, account), before.usdc - repay);
  assert.equal(await tokenBalance(TOKEN, sponsor.address), repay);
  assert.ok(before.sponsorEth - (await eth(sponsor.address)) <= tx.maxFee, "the sponsor paid at most the maximum fee");
}

// ---- Sponsored USDC transfer ---------------------------------------------------------------------------------------------
{
  const { tx, repay } = buildV3(await params(A, pays.sponsor, [erc20TransferCall(TOKEN, RECIPIENT, 5n * USDC)]));
  const sponsorUsdc = await tokenBalance(TOKEN, sponsor.address);
  const { out, policy } = await run("sponsored-usdc-transfer", "Sponsored, the call is MockUSDC.transfer(recipient, 5 USDC).", tx, [A], repay);
  assert.equal(policy, undefined, policy?.message ?? "");
  assert.deepEqual(statuses(out), [1, 1, 1, 1, 1, 1]);
  assert.equal(await tokenBalance(TOKEN, RECIPIENT), 5n * USDC);
  assert.equal(await tokenBalance(TOKEN, sponsor.address), sponsorUsdc + repay);
}

// ---- Atomic batch whose last call fails ------------------------------------------------------------------------------------
{
  const calls = [erc20ApproveCall(TOKEN, ROUTER, 10n * USDC), erc20TransferCall(TEUR, RECIPIENT, 10n ** 30n)];
  const { tx, repay } = buildV3({ ...(await params(A, pays.sponsor, calls)), atomic: true });
  const sponsorUsdc = await tokenBalance(TOKEN, sponsor.address);
  const { out, policy } = await run(
    "sponsored-atomic-revert",
    "Swap-like batch: approve(router) with ATOMIC_BATCH, then a tEUR transfer that reverts. The batch unrolls the approval; the repay sits outside it and stays paid.",
    tx,
    [A],
    repay,
  );
  assert.equal(policy, undefined, policy?.message ?? "");
  assert.equal(out.included, true, out.error ?? "");
  assert.equal(tx.frames.at(-2)!.flags, 4, "the approval carries ATOMIC_BATCH");
  assert.deepEqual(statuses(out)!.slice(0, 5), [1, 1, 1, 1, 1], "proofs, VERIFYs and the repay succeed");
  assert.equal(statuses(out)!.at(-1), 0, "the last call reverts");
  assert.equal(await allowance(account, ROUTER), 0n, "the approval was rolled back");
  assert.equal(await tokenBalance(TOKEN, sponsor.address), sponsorUsdc + repay, "the repay persists");
}

// ---- Sponsored rotation A -> B ---------------------------------------------------------------------------------------------
{
  const rotation = rotationCallsV3(pk(B));
  const { tx, repay } = buildV3(await params(A, pays.sponsor, rotation.calls, { extraProofs: rotation.extraProofs }));
  const { out, policy } = await run("sponsored-rotation", "[lean A, lean B, secp, only_verify, pay, repay, rotate(B)]: both keys sign the same signing hash.", tx, [A, B], repay);
  assert.equal(policy, undefined, policy?.message ?? "");
  assert.deepEqual(statuses(out), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(out.receiptFrames!.at(-1)!.logTopics, [[EVENT_V3.SignerRotated, pad(LEANSPHINCS_VERIFIER), keccak256(pk(B))]]);
  assert.deepEqual(await signerOf(), { verifier: LEANSPHINCS_VERIFIER, key: pk(B) });
}

// ---- The old key after rotation ------------------------------------------------------------------------------------------
{
  const { tx } = buildV3(await params(A, pays.sponsor, [paymentCall(RECIPIENT, 1n)]));
  const { signed, policy } = await finish(tx, [A]);
  assert.match(policy?.message ?? "", /not by the account's current key/, "the sponsor policy refuses the old key");
  const out = await send(encodeHegota(signed));
  assert.equal(out.included, false, "the old key's transaction is invalid");
  shapes.push({ name: "old-key-after-rotation", why: "Key A after the rotation: the policy refuses it and the reference client rejects it (VERIFY reverts).", tsMaxGas: maxGas(tx).toString(), maxFee: tx.maxFee.toString(), prefixExecution: prefixExecution(tx).toString() });
}

// ---- Gas station: top-up, then a self-paid transaction that repays in USDC -----------------------------------------------------
{
  const topUp = 10n ** 15n;
  await type2(sponsor, account, "0x", topUp, 60_000n);
  const before = { eth: await eth(account), sponsorUsdc: await tokenBalance(TOKEN, sponsor.address) };
  const { tx, repay } = buildV3(await params(B, pays.station, [erc20TransferCall(TOKEN, RECIPIENT, 1n * USDC)]));
  const { out } = await run("station", "Top-up of 0.001 test ETH from the sponsor, then [lean B, self_verify (3), repay, USDC transfer]: the account pays its gas in ETH and repays the sponsor in USDC.", tx, [B], repay);
  assert.deepEqual(statuses(out), [1, 1, 1, 1]);
  assert.equal(lower(out.payer!), account);
  const spent = before.eth - (await eth(account));
  assert.ok(spent > 0n && spent <= tx.maxFee, "the account paid its own gas");
  assert.equal(await tokenBalance(TOKEN, sponsor.address), before.sponsorUsdc + repay);
}

// ---- Self-paid ---------------------------------------------------------------------------------------------------------------
{
  const { tx } = buildV3(await params(B, pays.self, [paymentCall(RECIPIENT, 777n)]));
  const { out } = await run("self", "[lean B, self_verify (3), ETH payment]: the account pays gas and value in ETH.", tx, [B]);
  assert.deepEqual(statuses(out), [1, 1, 1]);
  assert.equal(lower(out.payer!), account);
}

// ---- Replace recovery phrase: sweep to the new phrase's account ------------------------------------------------------------
{
  const held = { eth: await eth(account), tokens: [{ token: TOKEN, amount: await tokenBalance(TOKEN, account) }, { token: TEUR, amount: await tokenBalance(TEUR, account) }] };
  const { tx, repay, moved } = buildSweepV3({ chainId: CHAIN_ID, account, publicKey: pk(B), nonce: await nonceOf(account), fees: FEES, payment: pays.sponsor }, newAccount, held);
  const { out, policy } = await run("sponsored-sweep", "[lean B, secp, only_verify, pay, repay, USDC (batch), tEUR (batch), ETH]: everything Qrypt knows to the new account, atomically.", tx, [B], repay);
  assert.equal(policy, undefined, policy?.message ?? "");
  assert.deepEqual(statuses(out), [1, 1, 1, 1, 1, 1, 1, 1]);
  assert.equal(await eth(account), 0n, "no ETH left");
  assert.equal(await tokenBalance(TOKEN, account), 0n, "no USDC left");
  assert.equal(await tokenBalance(TEUR, account), 0n, "no tEUR left");
  assert.equal(await eth(newAccount), moved.eth);
  assert.equal(await tokenBalance(TOKEN, newAccount), moved.tokens[0].amount);
  assert.equal(await tokenBalance(TEUR, newAccount), 50n * USDC);
}

child.stdin.end();
const out = join(here, "evidence", "tx-v3-report.json");
writeFileSync(out, JSON.stringify({ account, newAccount, sponsor: sponsor.address, fees: FEES.maxFeePerGas.toString(), baseFee: 7, shapes }, null, 2) + "\n");
for (const s of shapes) console.log(`${s.name.padEnd(26)} statuses ${JSON.stringify(s.statuses ?? "rejected").padEnd(18)} gasUsed ${String(s.gasUsed ?? "-").padStart(9)} maxGas ts ${s.tsMaxGas.padStart(9)} ref ${String(s.referenceMaxGas ?? "-").padStart(9)} prefix ${s.prefixExecution}`);
console.log(`ok: ${shapes.length} TypeScript-built shapes; wrote ${out}`);
console.log(
  "note: the reference client is EELS #4209 plus Qrypt's eels.patch. The patch, not upstream code, makes a 40-byte zero message in a HASCLAIM claim stand for the signing hash, as the EIP-8141 master text reads; a pass here checks v3 against that reading.",
);
