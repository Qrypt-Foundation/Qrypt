// Qrypt's API routes in this process, against a stub node and a stub Blob store: no network, no keys, no real store.
// `pnpm check:api` runs it first. On its own:
//
//   npx tsx --import ./scripts/lib/api-stub/register.mjs scripts/check-api-offline.ts
//
// Covers the relay's allowlist, the gas station's and the co-signing sponsor's refusals, the abuse limits under the attacks
// of the devnet-1 review (findings S1 to S7), onboarding, who may write recovery and push records, and what each of these
// costs of the Blob plan's monthly operations.
import { createHash, randomBytes } from "node:crypto";
import { encodeFunctionResult, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { encodeHegota, maxGas, txHash, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { signHegota } from "../packages/protocol/src/hegota-sign.ts";
import {
  ACCOUNT_V3_ABI,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SPONSOR_MAX_FEE_WEI,
  STORAGE_SET_GAS,
  TIP_WEI,
  buildSweepV3,
  buildV3,
  erc20ApproveCall,
  erc20TransferCall,
  erc20TransferData,
  identityV3,
  paymentCall,
  repayUsdc,
  rotationCallsV3,
  type BuildV3Params,
} from "../packages/protocol/src/hegota-account/index.ts";
import { authMessage40, authorizeAccount } from "../packages/protocol/src/hegota-account/server.ts";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { NETWORK_HEADER, network, networkId } from "../packages/protocol/src/networks.ts";
import { fromElsewhere } from "../app/api/_network.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { findRoute, swapCalls } from "../app/src/lib/swap.ts";
import { pushMessage, type PushRecord } from "../app/src/lib/push-format.ts";
import type { Subscriptions } from "../app/api/_push.ts";
import { stub as blob } from "./lib/api-stub/blob.mjs";
import { startNode } from "./lib/api-stub/rpc.ts";
import { call, checks } from "./lib/check.ts";

const { check, failed } = checks();
const env = (vars: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
};
/** Moves this process's clock forward. */
let skew = 0;
const realNow = Date.now;
Date.now = () => realNow() + skew;
const wait = (ms: number) => void (skew += ms);
/** Waits for real, up to ten seconds. */
async function until(done: () => boolean) {
  for (let i = 0; i < 1_000 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
}
const node = await startNode(network.chainId, deployment.usdc as Address);
const sponsorKey = generatePrivateKey();
const onboardKey = generatePrivateKey();
for (const name of Object.keys(process.env)) if (/^(SPONSOR|STATION|ONBOARD|RECORDS|BLOB|VERCEL|LIMITS)_/.test(name)) delete process.env[name];
env({ QPAY_NODE_RPC: node.url, BLOB_READ_WRITE_TOKEN: "stub", SPONSOR_KEY: sponsorKey, ONBOARD_KEY: onboardKey });

const sponsor = await import("../app/api/sponsor.ts");
const station = await import("../app/api/station.ts");
const onboard = await import("../app/api/onboard.ts");
const faucet = await import("../app/api/faucet.ts");
const relay = await import("../app/api/hegota.ts");
const recovery = await import("../app/api/recovery.ts");
const push = await import("../app/api/push.ts");
const { MAX_SUBSCRIPTIONS, PUSH_PATH } = await import("../app/api/_push.ts");
const limits = await import("../app/api/_limits.ts");
const budget = await import("../app/api/_budget.ts");
const { chain } = await import("../app/api/_chain.ts");
chain.sponsor = privateKeyToAccount(sponsorKey).address;
chain.onboard = privateKeyToAccount(onboardKey).address;
const { allowed } = relay;
const SPONSOR = chain.sponsor.toLowerCase();

const { spentToday } = budget;
const booked = (account: Address) => budget.waitingFor(account).length;
/** What a job costs the store: `advanced` operations (2,000 a month on Hobby) and `simple` ones (10,000). */
const costOf = async <T>(job: () => Promise<T>) => {
  const was = { ...blob.ops };
  const result = await job();
  return { result, advanced: blob.ops.put + blob.ops.list - was.put - was.list, simple: blob.ops.get - was.get };
};
const key = () => {
  const signer = new LeanSphincs(randomBytes(SEED_LEN));
  const pk = toHex(signer.publicKey);
  return { signer, pk, address: identityV3(pk).address };
};
type Key = ReturnType<typeof key>;
const alice = key();
const bob = key();
const DEAD: Address = "0x000000000000000000000000000000000000dead";
const USDC = chain.usdc;
/** Accounts that all report one key, so a test can use many without a keygen each. */
const acct = (n: number): Address => `0x${(0xacc0000000 + n).toString(16).padStart(40, "0")}`;
/** A fresh day: nothing counted, nothing in flight, the sponsor funded, and `account` deployed with 100 USDC and `eth`. */
function reset(account: Address = alice.address, eth = 0n) {
  node.mine();
  blob.blobs.clear();
  budget.forget();
  limits.forgetCounts();
  onboard.resume();
  Object.assign(node, { auto: true, pool: [], accepted: [], next: null, before: null, latencyMs: 0, showsPending: false, lagging: "", frames: [], takesFrames: false });
  node.eth.set(SPONSOR, 10n ** 18n);
  node.eth.set(chain.onboard.toLowerCase(), 10n ** 18n);
  fresh(account, eth);
}
function fresh(account: Address, eth = 0n, pk = alice.pk) {
  node.deploy(account, pk);
  node.usdc.set(account, 100_000_000n);
  node.eth.set(account, eth);
}

const terms = await call(sponsor.GET, "GET").then((r) => r.body);
const stationTerms = (balance: bigint) => ({ kind: "station" as const, sponsor: chain.sponsor, usdc: USDC, usdcPerEth: BigInt(terms.usdcPerEth), balance, topUpFeeWei: BigInt(terms.topUpFeeWei) });
const price = 2n * 7n + TIP_WEI;
const params = (over: Partial<BuildV3Params> = {}): BuildV3Params => ({
  chainId: chain.chainId,
  account: alice.address,
  publicKey: alice.pk,
  nonce: 1n,
  calls: [erc20TransferCall(USDC, DEAD, 1_000_000n)],
  fees: { maxFeePerGas: price, priorityFeePerGas: TIP_WEI },
  payment: stationTerms(0n),
  ...over,
});
/** Calls worth more than a payment, for a request over a small limit. */
const swap3 = () => Array.from({ length: 6 }, () => erc20TransferCall(USDC, DEAD, 1n));
const sign = (tx: HegotaTx, ...signers: Key[]) => (signers.length ? signers : [alice]).reduce((t, k) => signHegota(t, k.signer), tx);
let turn = 0;
/** A network of its own per request unless a test names one, so that only the limit under test applies. */
const askStation = (tx: HegotaTx, ip = `203.0.113.${++turn % 250}`, held?: unknown) => call(station.POST, "POST", { tx: encodeHegota(tx), held }, { ip });
const askSponsor = (tx: HegotaTx, ip = `198.51.100.${++turn % 250}`) => call(sponsor.POST, "POST", { tx: encodeHegota(tx) }, { ip });
const is = (r: { status: number; body: Record<string, unknown> }, status: number, code?: string) => r.status === status && r.body.code === code;
const told = (r: { status: number; body: Record<string, unknown> }) => `${r.status}${r.body.code ? " " + r.body.code : ""}: ${r.body.error ?? JSON.stringify(r.body)}`;

// ---- Auth and the relay -------------------------------------------------------------------------------------------------
{
  const signerReturn = (pk: Hex) => encodeFunctionResult({ abi: ACCOUNT_V3_ABI, functionName: "signer", result: [LEANSPHINCS_VERIFIER, pk] });
  const message = authMessage40("hello");
  const signatures = { [alice.pk]: signDigest(alice.signer, message), [bob.pk]: signDigest(bob.signer, message) };
  const decide = (by: Key, code: Hex, signer: Hex | null) => authorizeAccount({ account: alice.address, code, signer, pk: by.pk, message, signature: signatures[by.pk] }).ok;
  check(decide(alice, RUNTIME_V3, signerReturn(alice.pk)), "auth: v3 account, key matches signer()");
  check(!decide(alice, RUNTIME_V3, signerReturn(bob.pk)), "auth: a v3 account rotated to another key refuses the old key");
  check(!decide(bob, RUNTIME_V3, signerReturn(alice.pk)), "auth: another key cannot sign for the account");
  check(decide(alice, "0x", null) && !decide(bob, "0x", null), "auth: an undeployed account takes its first key only");
  check(!decide(alice, "0x6001600055", null), "auth: unknown account code is refused");

  const batch = (calls: unknown[]) => call(relay.POST, "POST", calls);
  const ask = (id: number, method: string, params: unknown[] = []) => ({ jsonrpc: "2.0", id, method, params });
  const mixed = await batch([ask(1, "eth_chainId"), ask(2, "eth_getBalance", [alice.address, "latest"]), ask(3, "eth_getBlockByNumber", ["latest", false])]);
  const answers = mixed.body as unknown as { id: number; result: unknown }[];
  check(mixed.status === 200 && answers.length === 3 && [1, 2, 3].every((id) => answers.some((a) => a.id === id && a.result)), "relay answers three calls in one request");
  const bad = [[], Array.from({ length: 21 }, (_, i) => ask(i, "eth_chainId")), [ask(1, "eth_chainId"), ask(1, "eth_chainId")], [ask(1, "eth_chainId"), ask(2, "eth_sendTransaction", [{}])], [ask(1, "eth_sendRawTransaction", ["0x06"])], [ask(1, "eth_getLogs", [{ fromBlock: "0x1", toBlock: "latest", address: USDC }])], [null]];
  check((await Promise.all(bad.map(batch))).every((r) => r.status === 400), "and refuses an empty or a long batch, a repeated id, a forbidden call, a send and an open log range in one");
  check(allowed("eth_sendTransaction", [{}]) === null, "relay refuses eth_sendTransaction");
  check(allowed("eth_sendRawTransaction", ["0x02f8"]) === null, "relay refuses a type-2 raw transaction");
  check(allowed("eth_getBlockByNumber", ["latest", true]) === null, "relay refuses full-transaction blocks");
  check(allowed("eth_getLogs", [{ fromBlock: "0x1", toBlock: "0x1000", address: USDC }]) === null, "relay caps the eth_getLogs block range");
  check(allowed("eth_getLogs", [{ fromBlock: "0x1", toBlock: "0x10" }]) === null, "relay refuses an unfiltered eth_getLogs");
  check(allowed("eth_call", [{ to: USDC, data: "0x" }, "latest", {}]) === null, "relay refuses eth_call state overrides");
  const { tx } = buildV3(params());
  check(allowed("eth_sendRawTransaction", [encodeHegota(tx)]) !== null, `relay forwards a station transaction (${encodeHegota(tx).length / 2 - 1} bytes)`);
  check(allowed("eth_sendRawTransaction", [encodeHegota({ ...tx, chainId: chain.chainId + 1n })]) === null, "relay refuses another chain");
}

// ---- Terms and modes ----------------------------------------------------------------------------------------------------
{
  check(terms.mode === "station" && terms.sponsor === chain.sponsor && terms.usdc === USDC && terms.maxFeeWei === SPONSOR_MAX_FEE_WEI.toString() && /^\d+$/.test(terms.topUpFeeWei) && !("station" in terms), `GET /api/sponsor: ${JSON.stringify(terms)}`);
  const rotation = buildV3(params(rotationCallsV3(bob.pk))).tx;
  const sweep = buildSweepV3(params({ payment: stationTerms(10n ** 15n) }), DEAD, { eth: 10n ** 15n, tokens: [{ token: USDC, amount: 50_000_000n }, { token: DEAD, amount: 1n }] }).tx;
  check(rotation.maxFee * 3n < SPONSOR_MAX_FEE_WEI && sweep.maxFee * 3n < SPONSOR_MAX_FEE_WEI, `the per-transaction cap (${SPONSOR_MAX_FEE_WEI} wei) is over 3x a rotation (${rotation.maxFee}) and a sweep (${sweep.maxFee})`);
  reset();
  const tx = sign(buildV3(params()).tx);
  const paid = sign(buildV3(params({ payment: { ...stationTerms(0n), kind: "sponsor" } })).tx);
  check(is(await askSponsor(paid), 503, "sponsor-off"), "SPONSOR_MODE unset: /api/sponsor does not co-sign");
  env({ SPONSOR_MODE: "pay" });
  check(is(await askStation(tx), 503, "sponsor-off") && (await askSponsor(paid)).status === 200, "SPONSOR_MODE=pay: /api/sponsor co-signs and the station is off");
  for (const mode of ["off", "nonsense"]) {
    env({ SPONSOR_MODE: mode });
    check(is(await askStation(tx), 503, "sponsor-off") && is(await askSponsor(paid), 503, "sponsor-off") && (await call(sponsor.GET, "GET")).body.mode === "off", `SPONSOR_MODE=${mode}: both are off`);
  }
  env({ SPONSOR_MODE: undefined });
}

// ---- The gas station ----------------------------------------------------------------------------------------------------
{
  const ETH = 10n ** 13n;
  const calls = { batch: [erc20ApproveCall(USDC, DEAD, 1n), erc20TransferCall(USDC, DEAD, 2n)], dapp: [{ to: DEAD, value: 9n, data: "0xdeadbeef" as Hex }] };
  const shapes: [string, bigint, ReturnType<typeof buildV3>, Key[]][] = [
    ["a payment from an account without ETH", 0n, buildV3(params()), [alice]],
    ["a payment of all of its ETH", ETH, buildV3(params({ calls: [paymentCall(DEAD, ETH)], payment: stationTerms(ETH) })), [alice]],
    ["a rotation", ETH, buildV3(params({ ...rotationCallsV3(bob.pk), payment: stationTerms(ETH) })), [alice, bob]],
    ["an atomic batch", 1n, buildV3(params({ calls: calls.batch, atomic: true, payment: stationTerms(1n) })), [alice]],
    ["a dapp call", ETH, buildV3(params({ calls: calls.dapp, payment: stationTerms(ETH) })), [alice]],
    ["a sweep", ETH, buildSweepV3(params({ payment: stationTerms(ETH) }), DEAD, { eth: ETH, tokens: [{ token: USDC, amount: 100_000_000n }] }), [alice]],
  ];
  for (const [what, eth, built, signers] of shapes) {
    reset(alice.address, eth);
    const tx = sign(built.tx, ...signers);
    const r = await askStation(tx);
    const value = built.tx.frames.reduce((s, f) => s + f.value, 0n);
    const exact = r.body.topUp?.amount === built.topUp.toString() && node.eth.get(alice.address) === built.tx.maxFee + value;
    check(r.status === 200 && r.body.account === alice.address && r.body.hash === txHash(tx) && r.body.topUp.hash === node.accepted[0]?.hash && exact, `station funds ${what} with exactly what it lacks (${r.body.topUp?.amount ?? told(r)} wei)`);
    const again = await askStation(tx);
    check(again.status === 200 && again.body.topUp.sent === false && node.accepted.length === 1, "  and nothing more once it can pay");
  }
}
{
  reset();
  const tx = sign(buildV3(params()).tx);
  for (const eth of [1n, tx.maxFee + 1n]) {
    node.eth.set(alice.address, eth);
    const r = await askStation(tx, undefined, "0");
    check(is(r, 409, "richer") && !node.accepted.length, `an account that holds ${eth} wei more than the wallet priced for is not funded, so its own test ETH never pays a fee it also repays`);
  }
  node.eth.set(alice.address, 0n);
  node.showsPending = true;
  const deposit = { to: alice.address, value: 10n ** 13n };
  node.pool.push({ ...deposit, hash: "0x01", nonce: 0 } as never);
  const pending = await askStation(tx, undefined, "0");
  check(is(pending, 409, "richer") && !node.accepted.length, `and neither is one with other test ETH on its way (${told(pending)})`);
  node.pool = [];
  node.showsPending = false;
  check((await askStation(tx, undefined, "-1")).status === 400 && (await askStation(tx, undefined, 5)).status === 400, "held is a decimal string or nothing");
  node.eth.set(alice.address, 0n);
  check((await askStation(tx, undefined, "0")).body.topUp?.sent === true && node.eth.get(alice.address) === tx.maxFee, "and it is funded when the balance is the one it was priced for");
  // The next payment. The top-up of this one landed, so its booking explains nothing about a new deposit.
  node.nonce.set(alice.address, 2);
  node.eth.set(alice.address, 5n);
  node.showsPending = true;
  node.pool.push({ ...deposit, hash: "0x02", nonce: 0 } as never);
  const next = await askStation(sign(buildV3(params({ nonce: 2n, payment: stationTerms(5n) })).tx), undefined, "5");
  check(is(next, 409, "richer"), `a top-up of an earlier payment does not hide test ETH on its way (${told(next)})`);
  node.pool = [];
  node.showsPending = false;
  node.nonce.set(alice.address, 1);
  node.eth.set(alice.address, tx.maxFee);
  budget.forget();
  const again = await askStation(tx, undefined, "0");
  check(again.status === 200 && again.body.topUp.sent === false, "asked again after a lost answer, another instance knows its own top-up by the exact amount");
}
{
  reset();
  node.auto = false;
  const tx = sign(buildV3(params()).tx);
  const together = await Promise.all([askStation(tx), askStation(tx), askStation(tx)]);
  check(together.every((r) => r.status === 200) && new Set(together.map((r) => r.body.topUp.hash)).size === 1 && node.accepted.length === 1, "N3: three requests at once for one transaction share one top-up and one answer");
  // A pool takes a replacement at the same nonce only with both fee fields up by a tenth.
  const tenth = (n: bigint) => (n * 11n + 9n) / 10n;
  const bumped = { maxFeePerGas: tenth(price), priorityFeePerGas: tenth(TIP_WEI) };
  const dearer = buildV3(params({ fees: bumped })).tx;
  check(dearer.maxFee * 10n >= tx.maxFee * 11n && dearer.priorityFee * 10n >= tx.priorityFee * 11n, "a replacement raises the maximum fee and the tip by a tenth each");
  const more = await askStation(sign(dearer));
  check(more.body.topUp?.amount === (dearer.maxFee - tx.maxFee).toString(), `and while the first top-up is on its way, the station sends the difference (${more.body.topUp?.amount ?? told(more)} wei)`);
  node.mine();
  check(node.eth.get(alice.address) === dearer.maxFee && (await askStation(sign(dearer))).body.topUp.sent === false, "together they are exactly the higher fee, and the replacement needs nothing more");
  const creep = async (i: number) => askStation(sign(buildV3(params({ fees: { ...bumped, maxFeePerGas: bumped.maxFeePerGas + BigInt(i) }, payment: stationTerms(node.eth.get(alice.address)!) })).tx));
  const creeping = [];
  for (let i = 1; i <= 5; i++) creeping.push(await creep(i));
  check(creeping.filter((r) => r.body.topUp?.sent).length === 4 && is(creeping[4], 409, "stale") && booked(alice.address) === 4, "however often the fee creeps up, at most four top-ups are on their way at once");
  node.mine();
  check((await creep(6)).body.topUp?.sent === true && booked(alice.address) === 1, "and the record shrinks once they land");
}
{
  reset();
  node.auto = false;
  const tx = sign(buildV3(params()).tx);
  await askStation(tx);
  const [first] = node.pool.splice(0);
  wait(4_000);
  const again = await askStation(tx);
  check(again.body.topUp.sent === false && node.pool.length === 1 && node.pool[0].hash === first.hash, "a top-up the node dropped is broadcast again, the very same transaction");
  node.pool = [];
  node.nonce.set(SPONSOR, first.nonce + 1);
  budget.lookAgain();
  wait(4_000);
  const doubted = await askStation(tx);
  wait(20_000);
  const still = await askStation(tx);
  check(!doubted.body.topUp.sent && !still.body.topUp.sent && node.accepted.length === 2, "N5: a used nonce without a receipt may be a node that lags, so for half a minute nothing more is sent");
  wait(15_000);
  const retry = await askStation(tx);
  node.mine();
  // The station watches over it as well, and may have replaced it just before this request.
  check(retry.status === 200 && node.accepted.length === 3 && node.eth.get(alice.address) === tx.maxFee && (await spentToday()) < 3n * tx.maxFee, "one whose nonce went to something else is replaced, once");
  // Ends the station's own watch over these transactions, which runs for the rest of its minute.
  wait(60_000);
  await new Promise((r) => setTimeout(r, 2_200));
}
{
  reset();
  const tx = sign(buildV3(params()).tx);
  node.next = { refuse: "insufficient funds for gas" };
  const refusedOnce = await askStation(tx);
  check(refusedOnce.status === 502 && (await spentToday()) === 0n && !booked(alice.address), `a top-up the node refuses is not counted (${told(refusedOnce)})`);
  const at = node.nonce.get(SPONSOR) ?? 0;
  node.next = { refuse: "transaction underpriced" };
  const busy = await askStation(tx, undefined, "0");
  const calm = await askStation(tx, undefined, "0");
  check(busy.status === 502 && calm.body.topUp?.sent === true && node.accepted.length === 1 && node.accepted[0].nonce === at && (await spentToday()) < 2n * tx.maxFee, "a busy node has not used the sponsor's nonce: asking again sends one top-up, and no gap is left");
  reset();
  node.next = { refuse: "nonce too low" };
  const raced = await askStation(tx);
  check(raced.body.topUp?.sent === true && node.eth.get(alice.address) === tx.maxFee, "a sponsor nonce another instance took is retried");
  reset();
  node.next = "take-and-hang-up";
  const lost = await askStation(tx);
  const after = await askStation(tx);
  check(is(lost, 502, "unsure") && (await spentToday()) > 0n && after.body.topUp.sent === false && node.accepted.length === 1, "a top-up whose answer was lost stays counted and is not sent twice");
}
{
  reset();
  const now = Date.now;
  Date.now = () => Date.UTC(2026, 11, 24, 23, 59, 59);
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...a: []) {
      super(...(a.length ? a : ([RealDate.now()] as unknown as [])));
    }
  } as DateConstructor;
  node.auto = false;
  const tx = sign(buildV3(params()).tx);
  await askStation(tx);
  RealDate.now = () => Date.UTC(2026, 11, 25, 0, 0, 1);
  const next = await askStation(tx);
  check(next.body.topUp.sent === false && node.accepted.length === 1 && (await spentToday()) < 2n * tx.maxFee, "a top-up on its way at midnight UTC is not sent again");
  globalThis.Date = RealDate;
  RealDate.now = now;
}
{
  reset();
  const built = buildV3(params()).tx;
  const good = sign(built);
  const f = built.frames;
  const amount = repayUsdc(built.maxFee + BigInt(terms.topUpFeeWei), chain.usdcPerEth);
  const withRepay = (over: Partial<(typeof f)[0]>) => sign({ ...built, frames: [f[0], f[1], { ...f[2], ...over }, ...f.slice(3)] });
  const refuses = async (what: string, tx: HegotaTx, status: number, code?: string) => {
    const r = await askStation(tx);
    check(is(r, status, code) && !node.accepted.length, `station refuses ${what} (${told(r)})`);
  };
  await refuses("a repay one unit short", withRepay({ data: erc20TransferData(chain.sponsor, amount - 1n) }), 409, "stale");
  await refuses("a repay to someone else", withRepay({ data: erc20TransferData(DEAD, amount) }), 422);
  await refuses("a repay without the gas to run", withRepay({ execution: 1n, state: 0n }), 422);
  node.deploy(acct(1), bob.pk);
  await refuses("another account's transaction", { ...good, sender: acct(1) }, 422);
  await refuses("a foreign key", sign(buildV3(params({ publicKey: bob.pk })).tx, bob), 422);
  await refuses("a transaction changed after signing", { ...good, frames: [...good.frames.slice(0, 3), { ...good.frames[3], data: erc20TransferData(DEAD, 5n) }] }, 422);
  await refuses("an unsigned transaction", built, 422);
  await refuses("an extra VERIFY", sign({ ...built, frames: [...f, f[1]] }), 422);
  await refuses("a stale nonce", sign(buildV3(params({ nonce: 3n })).tx), 409, "stale");
  const spends = buildV3(params({ calls: [paymentCall(DEAD, 5n)], payment: stationTerms(5n) })).tx;
  await refuses("more ETH than the account holds, which no top-up of fees could cover", sign(spends), 409, "stale");
  await refuses("the self-paid shape", sign(buildV3(params({ payment: { kind: "self" } })).tx), 422);
  // S1: the largest fee under the cap, priced at four times what this transaction can cost.
  const inflated = buildV3(params({ fees: { maxFeePerGas: 4n * price, priorityFeePerGas: TIP_WEI } })).tx;
  await refuses(`S1: a declared maximum fee of ${inflated.maxFee} wei for a transaction worth ${built.maxFee}`, sign(inflated), 409, "stale");
  await refuses("a maximum fee over the cap", sign(buildV3(params({ fees: { maxFeePerGas: 20n * price } })).tx), 422);
  node.usdc.set(alice.address, amount - 1n);
  await refuses("an account that does not hold the repay", good, 409, "stale");
  node.usdc.set(alice.address, 100_000_000n);
  for (const [what, body] of Object.entries({ "S2: an address alone": { account: alice.address }, "no transaction": {}, null: null, garbage: { tx: "0x1234" } })) {
    const r = await call(station.POST, "POST", body);
    check(r.status === 400 && !node.accepted.length, `station refuses ${what} (${told(r)})`);
  }
  check((await spentToday()) === 0n && !booked(alice.address), "S1: none of those requests is counted");
  node.eth.set(SPONSOR, 1n);
  budget.lookAgain();
  await refuses("when the sponsor has no ETH", good, 503, "sponsor-off");
}
{
  // The caps, on the ETH that leaves.
  reset();
  const tx = sign(buildV3(params()).tx);
  env({ SPONSOR_DAILY_CAP_WEI: tx.maxFee.toString(), SPONSOR_ACCOUNT_DAILY_WEI: (10n ** 18n).toString(), SPONSOR_IP_DAILY_WEI: (10n ** 18n).toString() });
  const cap = await askStation(tx);
  budget.forget();
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: tx.maxFee.toString() });
  const share = await askStation(tx);
  budget.forget();
  env({ SPONSOR_ACCOUNT_DAILY_WEI: undefined, SPONSOR_IP_DAILY_WEI: ((tx.maxFee * 5n) / 2n).toString() });
  check(is(cap, 503, "sponsor-cap") && is(share, 429, "sponsor-account-limit") && !node.accepted.length, `over the day's cap (${told(cap)}) and the account's share (${told(share)}) nothing is sent`);
  const ip = "192.0.2.1";
  const from = async (n: number, network: string) => {
    fresh(acct(n));
    return askStation(sign(buildV3(params({ account: acct(n) })).tx), network);
  };
  const three = [await from(1, ip), await from(2, ip), await from(3, ip), await from(3, "192.0.2.2")];
  check(three[0].body.topUp?.sent && three[1].body.topUp?.sent && is(three[2], 429, "station-ip-limit") && three[3].body.topUp?.sent, `S2, N2: one network stops at its share in wei, SPONSOR_IP_DAILY_WEI (${told(three[2])}), another goes on`);
  env({ SPONSOR_IP_DAILY_WEI: undefined });
  check(budget.sponsorCapWei() === 5n * 10n ** 16n && budget.sponsorShareWei() === 5n * 10n ** 15n && budget.sponsorIpWei() === 5n * 10n ** 15n && limits.onboardLimit() === 5, "defaults: 0.05 ETH a day in all, 0.005 per account and per network, 5 grants per network");
  check(budget.sponsorIpWei() / (tx.maxFee + 3n * 10n ** 12n) >= 160n, `N2: that is ${budget.sponsorIpWei() / (tx.maxFee + 3n * 10n ** 12n)} payments from accounts without ETH`);
  const flood = [];
  for (let i = 0; i < 61; i++) flood.push(await call(station.POST, "POST", {}, { ip: "192.0.2.9" }));
  check(flood[59].status === 400 && is(flood[60], 429, "station-ip-limit"), "the 61st request of one network in a minute is refused before any work");
}

// ---- The co-signing sponsor ---------------------------------------------------------------------------------------------
{
  env({ SPONSOR_MODE: "pay" });
  reset();
  const pay = { ...stationTerms(0n), kind: "sponsor" as const };
  const at = (maxFeePerGas: bigint, account = alice.address) => sign(buildV3(params({ account, payment: pay, fees: { maxFeePerGas, priorityFeePerGas: TIP_WEI } })).tx);
  const good = at(price);
  check((await askSponsor(good)).status === 200 && (await spentToday()) === good.maxFee, "a co-signature counts at its maximum fee");
  const inflated = await askSponsor(at(4n * price));
  check(is(inflated, 409, "stale") && (await spentToday()) === good.maxFee, `S1: a maximum fee far above the cost is refused and not counted (${told(inflated)})`);
  const forty = await costOf(async () => {
    let last = good;
    for (let i = 1; i <= 40; i++) {
      const tx = at(price + BigInt(i));
      if ((await askSponsor(tx)).status === 200) last = tx;
    }
    return last.maxFee;
  });
  check((await spentToday()) === forty.result && forty.advanced === 0 && forty.simple === 0, "S3: 40 more requests at one nonce, each a little dearer, count once, at the highest fee, and cost the store nothing");
  node.nonce.set(alice.address, 2);
  check(is(await askSponsor(good), 409, "stale"), "a used nonce is stale");
  env({ SPONSOR_MODE: undefined });

  // Parallel requests, and another instance writing between this one's read and its write.
  reset();
  const unit = 10n ** 13n;
  env({ SPONSOR_DAILY_CAP_WEI: (5n * unit).toString(), SPONSOR_ACCOUNT_DAILY_WEI: (5n * unit).toString(), SPONSOR_IP_DAILY_WEI: (5n * unit).toString() });
  const book = (n: number, nonce = 1n, maxFee = unit) => budget.bookCosignature({ account: acct(n), nonce, maxFee, ip: String(n) });
  const { serially } = await import("../app/api/_store.ts");
  const twelve = await Promise.all(Array.from({ length: 12 }, (_, i) => serially("sponsor", () => book(i))));
  check(twelve.filter((r) => r === null).length === 5 && twelve.filter((r) => r === "sponsor-cap").length === 7 && (await spentToday()) === 5n * unit, "12 parallel co-signatures against a cap of 5: exactly 5 pass");
  reset();
  await book(1, 2n);
  check((await book(1, 1n)) === "stale", "a nonce the account has moved past is not booked");
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined, SPONSOR_IP_DAILY_WEI: undefined });
}

// ---- The day's budget is the sponsor's own balance and nonce --------------------------------------------------------------
{
  const from = async (n: number) => {
    fresh(acct(n));
    return askStation(sign(buildV3(params({ account: acct(n) })).tx));
  };
  const cost = buildV3(params()).topUp;
  const cap = 10n ** 14n;
  env({ SPONSOR_DAILY_CAP_WEI: cap.toString(), SPONSOR_ACCOUNT_DAILY_WEI: cap.toString(), SPONSOR_IP_DAILY_WEI: cap.toString() });
  const until = async (first: number, between: () => void) => {
    for (let n = first; ; n++) {
      const r = await from(n);
      if (r.status !== 200) return { sent: n - first, r };
      between();
    }
  };
  reset();
  const once = await until(1, () => undefined);
  check(once.sent === 3 && is(once.r, 503, "sponsor-cap") && 3n * cost < cap, `a cap of ${cap} wei pays for ${once.sent} top-ups of ${cost}`);
  budget.forget();
  check(is(await from(9), 503, "sponsor-cap"), "a new instance reads where the day began and stops at the same cap");
  reset();
  const cold = await until(1, () => budget.forget());
  check(cold.sent === once.sent, "so do instances that each send one");
  reset();
  const refilled = await until(1, () => node.eth.set(SPONSOR, 10n ** 19n));
  check(refilled.sent === 3 && is(refilled.r, 503, "sponsor-cap"), `refilling the sponsor during the day does not start its cap over: its nonce still counts (${refilled.sent} top-ups, then ${told(refilled.r)})`);
  reset();
  blob.blocked = true;
  const blocked = await until(1, () => undefined);
  check(blocked.sent === 3 && is(blocked.r, 503, "sponsor-cap"), "with the store blocked, payments go on and this instance keeps the cap");
  blob.blocked = false;
  reset();
  const path = `limits/${chain.chainId}/sponsor/${limits.today()}.json`;
  blob.beforePut = () => void blob.blobs.set(path, { body: JSON.stringify({ balance: (10n ** 18n + cap).toString(), nonce: node.nonce.get(SPONSOR) }), etag: '"other"', uploadedAt: new Date() });
  check(is(await from(1), 503, "sponsor-cap"), "two instances starting the day: the second takes the first one's record");
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined, SPONSOR_IP_DAILY_WEI: undefined });

  reset();
  node.auto = false;
  node.showsPending = true;
  const tx = sign(buildV3(params()).tx);
  await askStation(tx);
  budget.forget();
  check((await askStation(tx)).body.topUp.sent === false && node.accepted.length === 1, "another instance sees a top-up in the pending state and sends nothing");
  node.showsPending = false;
  budget.forget();
  const twice = await askStation(tx);
  node.mine();
  const extra = node.eth.get(alice.address)! - tx.maxFee;
  const next = buildV3(params({ payment: stationTerms(node.eth.get(alice.address)!) }));
  check(twice.body.topUp.sent === true && extra === tx.maxFee && next.topUp === 0n, "on a node without one, two instances can both send: the account keeps the extra maximum fee and needs no top-up next time");
}
{
  reset();
  node.takesFrames = true;
  node.auto = false;
  // An account of its own: the transactions of earlier tests are still being submitted for the rest of their minute.
  const account = acct(77);
  fresh(account);
  const tx = sign(buildV3(params({ account })).tx);
  const r = await askStation(tx);
  await new Promise((x) => setTimeout(x, 2_500));
  check(r.body.topUp.sent === true && !node.frames.includes(r.body.hash), "the station does not submit the transaction before its top-up lands");
  node.mine();
  await new Promise((x) => setTimeout(x, 2_500));
  check(node.frames.filter((h) => h === r.body.hash).length === 1 && node.nonce.get(account) === 2, "then it submits the very transaction itself, so the ETH is not kept by staying silent");
}
{
  // The node drops the top-up, and the user's own test ETH comes in.
  reset();
  node.takesFrames = true;
  node.auto = false;
  const account = acct(78);
  fresh(account);
  const tx = sign(buildV3(params({ account })).tx);
  const r = await askStation(tx);
  node.pool = [];
  node.eth.set(account, tx.maxFee + 5n);
  await new Promise((x) => setTimeout(x, 4_500));
  const early = node.frames.includes(r.body.hash);
  // The station keeps offering the same transfer, so it lands after all.
  wait(4_000);
  await until(() => node.pool.some((t) => t.hash === r.body.topUp.hash));
  node.mine();
  await until(() => node.frames.includes(r.body.hash));
  check(r.body.topUp.sent === true && !early && node.frames.includes(r.body.hash), "other test ETH does not stand in for a top-up that was lost: the station submits once its own has landed");
}

// ---- The recheck of 23 December (N2 to N9) ------------------------------------------------------------------------------
{
  // N2: one request takes at most what the wallet's largest shape needs, and one network a tenth of the day.
  const uni = deployment.uniswap as Parameters<typeof findRoute>[0];
  const NATIVE = "0x0000000000000000000000000000000000000000";
  const route = findRoute(uni, deployment.tokens[0].address as Address, NATIVE)!;
  const raw = swapCalls(uni, route, 10n ** 18n - 1n, 10n ** 17n + 7n, 1_900_000_000n, { in: "tEUR", out: "ETH" });
  const swap = buildV3(params({ atomic: true, calls: raw.map((c, i) => ({ to: c.to, value: 0n, data: c.data ?? "0x", execution: c.gas!.execution, state: STORAGE_SET_GAS * (i === raw.length - 1 ? 4n : 2n) })) }));
  reset();
  const swapped = await askStation(sign(swap.tx));
  check(route.hops.length === 2 && swapped.body.topUp?.sent === true, `N2: the wallet's largest shape, a swap over two pools (${maxGas(swap.tx)} gas), is funded`);
  reset();
  const padded = (account: Address, execution = 3_350_000n) => sign(buildV3(params({ account, calls: [{ to: DEAD, value: 0n, data: "0x", execution, state: 0n }] })).tx);
  const fat = await askStation(padded(alice.address));
  check(fat.status === 422 && !node.accepted.length, `N2: padded gas budgets are not (${told(fat)})`);
  let taken = 0n;
  for (let n = 1; n <= 60; n++) {
    fresh(acct(n));
    const r = await askStation(padded(acct(n), 2_100_000n), "192.0.2.20");
    if (is(r, 429, "station-ip-limit")) break;
    taken += BigInt(r.body.topUp.amount);
  }
  fresh(acct(99));
  const neighbour = await askStation(sign(buildV3(params({ account: acct(99) })).tx), "192.0.2.21");
  check(taken > 0n && taken <= budget.sponsorIpWei() && neighbour.body.topUp?.sent === true, `N2: one network with many accounts and the largest requests gets ${taken} wei, a tenth of the day, and others go on`);
}
{
  // N3: requests over a limit neither queue nor reach the node again.
  reset();
  node.latencyMs = 100;
  const honest = async (n: number) => {
    fresh(acct(n));
    const tx = sign(buildV3(params({ account: acct(n) })).tx);
    const t0 = realNow();
    const r = await askStation(tx);
    return { ms: realNow() - t0, sent: r.body.topUp?.sent };
  };
  await honest(1);
  const idle = await honest(2);
  const replayed = [];
  let answers = 0;
  let codes = new Set<string>();
  const flood = async (tx: HegotaTx, during: () => Promise<{ ms: number; sent: boolean }>) => {
    answers = 0;
    codes = new Set();
    const timer = setInterval(() => void askStation(tx, `198.18.9.${++answers % 200}`).then((r) => codes.add(r.body.code ?? String(r.body.topUp?.sent))), 50);
    await new Promise((r) => setTimeout(r, 3_000));
    const result = await during();
    clearInterval(timer);
    return result;
  };
  env({ SPONSOR_ACCOUNT_DAILY_WEI: "40000000000000" });
  fresh(acct(3));
  const over = sign(buildV3(params({ account: acct(3), calls: swap3() })).tx);
  replayed.push(await flood(over, () => honest(4)));
  check(replayed[0].sent && replayed[0].ms < idle.ms + 1_500 && [...codes].join() === "sponsor-account-limit", `N3: behind 20 replays a second of a refused transaction an honest payment takes ${replayed[0].ms} ms (${idle.ms} ms alone)`);
  env({ SPONSOR_ACCOUNT_DAILY_WEI: undefined });
  node.auto = false;
  fresh(acct(5));
  const waiting = sign(buildV3(params({ account: acct(5) })).tx);
  await askStation(waiting);
  const sentBefore = node.accepted.length;
  replayed.push(await flood(waiting, () => honest(6)));
  check(replayed[1].sent && replayed[1].ms < idle.ms + 1_500 && node.accepted.length === sentBefore + 1, `N3: and behind replays of one whose top-up is on its way, ${replayed[1].ms} ms, with no second top-up`);
  node.latencyMs = 0;
}
{
  // N4: a failed read is not the day's start, and a refill is seen by the instance that is up.
  const cap = 10n ** 15n;
  env({ SPONSOR_DAILY_CAP_WEI: cap.toString(), SPONSOR_ACCOUNT_DAILY_WEI: cap.toString(), SPONSOR_IP_DAILY_WEI: cap.toString() });
  let n = 200;
  const one = () => {
    fresh(acct(++n));
    return askStation(sign(buildV3(params({ account: acct(n) })).tx));
  };
  const quiet = console.warn;
  console.warn = () => undefined;
  reset();
  await one();
  node.eth.set(SPONSOR, node.eth.get(SPONSOR)! - (cap * 97n) / 100n);
  budget.forget();
  blob.blocked = true;
  const during = await one();
  blob.blocked = false;
  wait(16_000);
  const after = await one();
  check(during.body.topUp?.sent === true && is(after, 503, "sponsor-cap"), "N4: an instance whose first read failed takes the day's start as soon as the store answers, and stops");

  const spend = async (limit: number) => {
    let sent = 0;
    while (sent < limit && (await one()).body.topUp?.sent) sent++;
    return sent;
  };
  const refill = (wei: bigint) => {
    node.eth.set(SPONSOR, node.eth.get(SPONSOR)! + wei);
    wait(1_100);
  };
  reset();
  const all = await spend(100);
  reset();
  const first = await spend(5);
  refill(10n ** 18n);
  const rest = await spend(100);
  check(first + rest <= all + 1 && all > 20, `N4: a refill of 1 ETH during the day does not add to the cap (${all} payments without it, ${first} and ${rest} around it)`);
  reset();
  blob.blocked = true;
  const early = await spend(5);
  refill(10n ** 18n);
  blob.blocked = false;
  wait(16_000);
  const late = await spend(100);
  const stored = JSON.parse(blob.blobs.get(`limits/${chain.chainId}/sponsor/${limits.today()}.json`)!.body);
  check(early + late <= all + 1 && stored.balance === (10n ** 18n).toString(), "N4: nor does one while the store is away, which then gets the balance from before it");
  console.warn = quiet;
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined, SPONSOR_IP_DAILY_WEI: undefined });
}
{
  // N5: one account at one nonce.
  reset();
  let total = 0n;
  const answers = [];
  for (let i = 0; i < 4; i++) {
    const held = node.eth.get(alice.address)!;
    const r = await askStation(sign(buildV3(params({ calls: [paymentCall(DEAD, held)], payment: stationTerms(held) })).tx));
    total += BigInt(r.body.topUp?.amount ?? 0);
    answers.push(r);
  }
  const most = buildV3(params({ calls: [paymentCall(DEAD, 1n)], payment: stationTerms(1n) })).tx.maxFee * 2n;
  check(answers[0].body.topUp?.sent === true && is(answers[1], 429, "sponsor-account-limit") && total < most, `N5: sending the last top-up away at the same nonce does not earn another (${told(answers[1])})`);

  reset();
  const tx = sign(buildV3(params()).tx);
  const first = await askStation(tx);
  node.landed.delete(first.body.topUp.hash);
  node.eth.set(alice.address, 0n);
  wait(4_000);
  const lagging = await askStation(tx);
  node.landed.add(first.body.topUp.hash);
  check(lagging.body.topUp?.sent === false && node.accepted.length === 1, "N5: a node that shows the sponsor's nonce but neither the receipt nor the balance does not cause a second transfer");
}
{
  // N6: only the account's nonce ends a co-signature.
  env({ SPONSOR_MODE: "pay" });
  reset();
  const pay = { ...stationTerms(0n), kind: "sponsor" as const };
  const ask = (n: number, nonce = 1n) => {
    if (nonce === 1n) fresh(acct(n));
    return askSponsor(sign(buildV3(params({ account: acct(n), nonce, payment: pay })).tx));
  };
  const one = buildV3(params({ payment: pay })).tx.maxFee;
  env({ SPONSOR_DAILY_CAP_WEI: (3n * one).toString(), SPONSOR_ACCOUNT_DAILY_WEI: (3n * one).toString(), SPONSOR_IP_DAILY_WEI: (3n * one).toString() });
  for (const n of [1, 2, 3]) await ask(n);
  wait(24 * 60 * 60 * 1000);
  check(is(await ask(4), 503, "sponsor-cap") && (await spentToday()) === 3n * one, "N6: a day later three unsubmitted co-signatures still count, because they can still land");
  node.nonce.set(acct(2), 2);
  wait(6_000);
  check((await ask(4)).status === 200 && (await spentToday()) === 3n * one, "N6: one whose account has moved past its nonce makes room for the next");
  env({ SPONSOR_MODE: undefined, SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined, SPONSOR_IP_DAILY_WEI: undefined });
}
{
  // N7: the station looks after a transfer it answered about, with nobody asking again.
  reset();
  node.auto = false;
  const account = acct(78);
  fresh(account);
  await askStation(sign(buildV3(params({ account })).tx));
  const [dropped] = node.pool.splice(0);
  await new Promise((r) => setTimeout(r, 5_000));
  check(node.pool.some((t) => t.hash === dropped.hash), "N7: a transfer the node dropped is broadcast again while the function still runs");
  node.mine();

  // F1: the same on a node that shows the pending state. Asking again there must not forget the transfer.
  node.showsPending = true;
  const patient = acct(80);
  fresh(patient);
  const held = sign(buildV3(params({ account: patient })).tx);
  await askStation(held);
  const shown = await askStation(held);
  const [lost] = node.pool.splice(0);
  await new Promise((r) => setTimeout(r, 3_500));
  await askStation(held);
  check(!shown.body.topUp.sent && node.pool.length === 1 && node.pool[0].hash === lost.hash, "F1: a transfer seen as pending and then lost is broadcast again, the very same one");
  node.mine();
  node.showsPending = false;

  const taken = acct(79);
  fresh(taken);
  const asked = await askStation(sign(buildV3(params({ account: taken })).tx));
  node.nonce.set(SPONSOR, node.pool.splice(0)[0].nonce + 1);
  await new Promise((r) => setTimeout(r, 3_500));
  wait(31_000);
  await new Promise((r) => setTimeout(r, 3_500));
  check(asked.body.topUp.sent === true && node.pool.length === 1 && node.pool[0].to === taken && node.pool[0].hash !== asked.body.topUp.hash, "N7: one whose nonce went to another transaction is sent again, once, after half a minute");
  node.mine();

  // N8: twelve instances write one document at once, a write taking about 120 ms.
  const copies = await Promise.all(Array.from({ length: 12 }, (_, i) => import(`../app/api/_store.ts?copy=${i}`) as Promise<typeof import("../app/api/_store.ts")>));
  blob.writeMs = 120;
  let written = 0;
  for (let run = 0; run < 3; run++) {
    const results = await Promise.allSettled(copies.map((s, i) => s.update<{ n: number[] }, void>(`limits/test/${run}.json`, (doc) => ({ next: { n: [...(doc?.n ?? []), i] }, result: undefined }))));
    written += results.filter((r) => r.status === "fulfilled").length;
    if (JSON.parse(blob.blobs.get(`limits/test/${run}.json`)!.body).n.length !== results.filter((r) => r.status === "fulfilled").length) written = -100;
  }
  blob.writeMs = 0;
  check(written === 36, `N8: of 36 writes by twelve instances at once none is lost and none gives up (${written})`);

  // N9: what leaves the API, and what the store keeps of an address.
  const { networkOf } = limits;
  const folded = ["2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff", "2001:DB8:0001:2:0:0:0:9"].map(networkOf);
  check(new Set(folded).size === 1 && networkOf("2001:db8:1:3::1") !== folded[0] && networkOf("::1") === networkOf("::2") && networkOf("::ffff:192.0.2.1") === "192.0.2.1" && networkOf("192.0.2.1") === "192.0.2.1", `N9: IPv6 addresses count per /64 (${folded[0]})`);
  const wire: string[] = [];
  const loud = console.error;
  console.error = () => undefined;
  for (const tx of ["0x06", "0x06c0", "0x06ff", "0x1234", encodeHegota(sign(buildV3(params()).tx)).slice(0, 400)]) wire.push(JSON.stringify((await call(station.POST, "POST", { tx })).body));
  reset();
  node.next = { refuse: "insufficient funds for gas * price + value: have 1 want 2" };
  wire.push(JSON.stringify((await askStation(sign(buildV3(params()).tx))).body));
  blob.blocked = true;
  wire.push(JSON.stringify((await call(onboard.POST, "POST", { pk: "0x" + "77".repeat(40) }, { ip: "198.18.7.1" })).body));
  blob.blocked = false;
  env({ SPONSOR_KEY: undefined });
  wire.push(JSON.stringify((await askStation(sign(buildV3(params()).tx))).body));
  env({ SPONSOR_KEY: sponsorKey });
  console.error = loud;
  check(wire.every((w) => !/viem|version|vercel|blob|_KEY|TOKEN|insufficient|http/i.test(w)), `N9: errors name no library, variable or node message (${wire[0]}, ${wire[5]})`);
  reset();
  const pk = ("0x" + "78".repeat(40)) as Hex;
  await call(onboard.POST, "POST", { pk }, { ip: "198.18.7.2" });
  const kept = Object.keys(JSON.parse(blob.blobs.get(`limits/${chain.chainId}/onboard.json`)!.body).ips)[0];
  check(kept.length === 32 && kept !== createHash("sha256").update("198.18.7.2").digest("hex").slice(0, 32), "N9: the store keeps a keyed hash of an address, not a plain one");
}

// ---- Onboarding ---------------------------------------------------------------------------------------------------------
const NEW = Array.from({ length: 6 }, () => ("0x" + randomBytes(40).toString("hex")) as Hex);
const join = (pk: Hex, ip: string) => call(onboard.POST, "POST", { pk }, { ip });
const count = () => Object.values(JSON.parse(blob.blobs.get(`limits/${chain.chainId}/onboard.json`)?.body ?? '{"ips":{}}').ips as Record<string, number>).reduce((a, b) => a + b, 0);
{
  reset();
  const ip = "198.18.0.1";
  const [pk] = NEW;
  const { address } = identityV3(pk);
  const first = await join(pk, ip);
  check(first.status === 200 && first.body.created === true && first.body.account === address && node.usdc.get(address) === 100_000_000n, "onboard deploys the account and mints 100 test USDC");
  check((await join(pk, ip)).body.created === false && count() === 1, "onboard is idempotent, and a ready account does not count");
  let grants = 1;
  for (let i = 0; i < 12; i++) {
    node.usdc.set(address, i % 2 ? 0n : 999_999n);
    if ((await join(pk, ip)).status === 200) grants++;
  }
  const over = await join(pk, ip);
  check(grants === 5 && is(over, 429, "onboard-limit") && count() === 5, `S4: emptying the account and asking again counts every time (${grants} grants, then ${told(over)})`);
  node.usdc.set(address, 1_000_000n);
  check((await join(pk, ip)).status === 200 && (await join(NEW[1], "198.18.0.2")).status === 200, "an account with 1 test USDC needs no grant, and another network goes on");
  check((await call(onboard.POST, "POST", { pk: "0x" + "11".repeat(39) })).status === 400 && (await call(onboard.POST, "POST", null)).status === 400, "onboard refuses a key of another size and an empty body");
  const old = await call(onboard.POST, "POST", { pk: "0x" + "11".repeat(36) });
  check(is(old, 409, "network-moved") && /moved to a new network/.test(old.body.error), `a devnet-0 key is told that Qrypt has moved (${told(old)})`);
}
{
  // An installed extension does not update itself. Built for another network, it must not get anything set up on this one.
  reset();
  const here = networkId;
  const routes: [string, () => ReturnType<typeof call>, (network?: string) => ReturnType<typeof call>][] = (
    [
      ["onboard", onboard.POST, "POST", { pk: "0x" + "12".repeat(40) }],
      ["faucet", faucet.POST, "POST", { account: alice.address }],
      ["station", station.POST, "POST", { tx: "0x06" }],
      ["sponsor", sponsor.POST, "POST", { tx: "0x06" }],
      ["push", push.POST, "POST", {}],
      ["recovery", recovery.PUT, "PUT", {}],
      ["recovery", recovery.GET, "GET", undefined],
      ["hegota", relay.POST, "POST", { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }],
    ] as const
  ).map(([name, handler, method, body]) => [name, () => call(handler, method, body), (network) => call(handler, method, body, { network })]);
  const spentBefore = node.accepted.length;
  for (const [name, unnamed, from] of routes) {
    const other = await from("702633017-1234567812345678");
    const own = await from(here);
    const message = name === "hegota" ? other.body.error.message : other.body.error;
    check(other.status === 409 && /moved to a new network/.test(message) && (name === "hegota" || other.body.code === "network-moved"), `/api/${name} tells a client of another network that Qrypt has moved`);
    check(own.status !== 409 && (await unnamed()).status !== 409, "  and serves its own, also one from before clients named their network");
  }
  check(node.accepted.length - spentBefore <= 4, "nothing was sent for the other network");
  const ask = (network?: string) => new Request("http://localhost/api", { headers: network ? { [NETWORK_HEADER]: network } : {} });
  check(fromElsewhere(ask(), "1-next") && fromElsewhere(ask(here), "1-next") && !fromElsewhere(ask("1-next"), "1-next"), "on the next network, a client that names none is one of devnet-1, and is told so");
  check((await call(sponsor.GET, "GET")).body.network === here, "GET /api/sponsor, which Vercel answers for everyone, names the network itself");
}
{
  // QPAY_NODE_RPC was left on another network, or this one was started over under its old chain ID.
  reset();
  const { genesis } = node;
  node.genesis = "0x" + "ab".repeat(32);
  const late = (await import("../app/api/onboard.ts?instance=7" as string)) as typeof onboard;
  Object.assign((await import("../app/api/_chain.ts?instance=7" as string)).chain, { onboard: chain.onboard, sponsor: chain.sponsor });
  const pk = ("0x" + randomBytes(40).toString("hex")) as Hex;
  const sign = () => call(late.POST, "POST", { pk, deploy: false }, { ip: "198.18.40.1" });
  const wrong = await sign();
  check(wrong.status === 502 && !node.accepted.length && count() === 0, `nothing is spent through a node whose first block is another (${told(wrong)})`);
  node.genesis = genesis;
  check((await sign()).status === 200 && node.accepted.length === 1, "and it goes on once the node is the right one");
}
{
  // A refused grant costs two store writes, so the next ones wait.
  reset();
  const [one, two, three] = Array.from({ length: 3 }, () => ("0x" + randomBytes(40).toString("hex")) as Hex);
  node.next = { refuse: "insufficient funds" };
  const refusal = await costOf(() => join(one, "198.18.0.20"));
  const repeats = await costOf(async () => {
    const out = [];
    for (let i = 0; i < 20; i++) out.push(await join(i % 2 ? one : two, `198.18.0.${21 + i}`));
    return out;
  });
  check(is(refusal.result, 503, "onboard-paused") && refusal.advanced === 2 && repeats.advanced === 0 && repeats.simple === 0 && repeats.result.every((r) => is(r, 503, "onboard-paused")), `after a refused grant twenty more requests cost the store nothing (${told(refusal.result)})`);
  wait(60_001);
  check((await join(one, "198.18.0.50")).status === 200, "and a minute later new wallets work again");
  reset();
  node.eth.set(chain.onboard.toLowerCase(), 10n ** 12n);
  const empty = await costOf(() => join(three, "198.18.0.51"));
  check(is(empty.result, 503, "onboard-paused") && empty.advanced === 0 && !node.accepted.length, "an empty onboarding key is noticed before anything is written");
}
{
  reset();
  node.auto = false;
  const pk = NEW[2];
  const both = [join(pk, "198.18.0.3"), join(pk, "198.18.0.4")];
  await new Promise((r) => setTimeout(r, 400));
  check(count() === 1 && node.pool.length === 2, "S6: a grant is counted before the wait for the chain, and a second request joins it");
  const other = join(NEW[3], "198.18.0.5");
  await new Promise((r) => setTimeout(r, 400));
  check(node.pool.length === 4, "S6: another wallet's grant goes out while the first still waits");
  node.mine();
  const done = await Promise.all([...both, other]);
  check(done.every((r) => r.status === 200) && done.filter((r) => r.body.created).length === 2, "all three answer once it lands");

  const now = Date.now;
  const slow = join(NEW[4], "198.18.0.6");
  await new Promise((r) => setTimeout(r, 400));
  Date.now = () => now() + 50_000;
  const late = await slow;
  Date.now = now;
  check(late.status === 502 && count() === 3 && node.pool.length === 2, `S6: past 45 s it answers, and the grant stays counted (${told(late)})`);
  const again = join(NEW[4], "198.18.0.6");
  await new Promise((r) => setTimeout(r, 400));
  node.mine();
  check((await again).status === 200 && count() === 3, "asking again joins the grant on its way");
  node.next = { refuse: "insufficient funds" };
  const refusal = await join(NEW[5], "198.18.0.7");
  onboard.resume();
  check(refusal.status === 503 && count() === 3, `a grant the node refuses is not counted (${told(refusal)})`);
  for (const [name, route, most] of [["onboard", onboard, 60], ["station", station, 60], ["sponsor", sponsor, 30], ["recovery", recovery, 30], ["faucet", faucet, 30], ["push", push, 30], ["hegota", relay, 30]] as const)
    if (route.config.maxDuration !== most) check(false, `S6: /api/${name} sets maxDuration ${most}`);
  check(true, "S6: every route sets its maxDuration, 60 s for onboarding and the station, 30 s for the rest");
}
{
  // Everyone who waits is granted together. `node.latencyMs` keeps the first one busy while the others arrive.
  const wallets = (n: number) => Array.from({ length: n }, () => ("0x" + randomBytes(40).toString("hex")) as Hex);
  const operator = chain.onboard.toLowerCase();
  const start = () => {
    reset();
    node.latencyMs = 5;
    return node.nonce.get(operator) ?? 0;
  };
  const together = (pks: Hex[], ip = (i: number) => `198.18.20.${i + 1}`) => costOf(() => Promise.all(pks.map((pk, i) => join(pk, ip(i)))));
  const mints = (pk: Hex) => node.accepted.filter((t) => t.to === USDC.toLowerCase() && t.data.includes(identityV3(pk).address.slice(2).toLowerCase())).length;
  const funded = (pks: Hex[]) => pks.every((pk) => mints(pk) === 1 && node.code.has(identityV3(pk).address) && node.usdc.get(identityV3(pk).address) === 100_000_000n);
  /** Whether everything the node took has the nonces after `from`, one after another. Behind a gap nothing would ever land. */
  const inOrder = (from: number) => node.accepted.every((t, i) => t.nonce === from + i);
  /** Whether the store knows each wallet by the transaction that did go out. */
  const known = (pks: Hex[]) => {
    const { grants } = JSON.parse(blob.blobs.get(`limits/${chain.chainId}/onboard.json`)!.body) as { grants: Record<string, { hash: string }> };
    return Object.keys(grants).length === pks.length && pks.every((pk) => node.accepted.some((t) => t.hash === grants[identityV3(pk).address.toLowerCase()]?.hash));
  };
  const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).join();

  let from = start();
  const eight = wallets(8);
  const all = await together(eight);
  check(all.result.every((r) => r.status === 200 && r.body.created) && funded(eight) && inOrder(from) && known(eight) && count() === 8 && all.advanced === 2, `eight wallets at once: the first is a group and the other seven are one, for ${all.advanced} store writes`);

  from = start();
  const many = wallets(25);
  const long = await together(many);
  check(long.result.every((r) => r.status === 200) && funded(many) && inOrder(from) && count() === 25 && long.advanced === 3, "of more than twenty who wait, the rest are the next group");

  from = start();
  const office = wallets(9);
  const shared = await together(office, (i) => (i === 4 ? "198.18.21.2" : "198.18.21.1"));
  const [ok, no] = [office.filter((_, i) => shared.result[i].status === 200), office.filter((_, i) => is(shared.result[i], 429, "onboard-limit"))];
  check(ok.length === 6 && no.length === 3 && ok.includes(office[4]) && funded(ok) && !no.some(mints) && inOrder(from) && known(ok) && count() === 6, `five grants for one network inside one group too, and another network in it goes on (${statuses(shared.result)})`);

  from = start();
  const twice = wallets(3);
  const pairs = await together([...twice, ...twice]);
  check(pairs.result.every((r) => r.status === 200) && pairs.result.filter((r) => r.body.created).length === 3 && funded(twice) && inOrder(from) && count() === 3, "the same wallets asking twice at once are granted once each");

  // Sign-ups, first payments and older pages, which ask for both, in one group.
  const step = (pk: Hex, deploy: boolean | undefined, ip: string) => call(onboard.POST, "POST", { pk, deploy }, { ip });
  const tally = () => {
    const { ips, deploys = {} } = JSON.parse(blob.blobs.get(`limits/${chain.chainId}/onboard.json`)!.body) as Record<"ips" | "deploys", Record<string, number>>;
    return [ips, deploys].map((c) => Object.values(c).reduce((x, y) => x + y, 0)).join();
  };
  const has100 = (pk: Hex) => node.usdc.get(identityV3(pk).address) === 100_000_000n;
  const exists = (pk: Hex) => node.code.has(identityV3(pk).address);
  const kinds = [false, true, undefined, false, true, undefined, true];
  from = start();
  const mixed = wallets(7);
  const kindly = await costOf(() => Promise.all(mixed.map((pk, i) => step(pk, kinds[i], `198.18.26.${i}`))));
  check(kindly.advanced === 2 && kindly.result.every((r, i) => r.status === 200 && r.body.created === (kinds[i] !== false) && has100(mixed[i]) === (kinds[i] !== true) && exists(mixed[i]) === (kinds[i] !== false)) && node.accepted.length === 9 && inOrder(from) && known(mixed) && tally() === "4,3", "sign-ups, first payments and requests for both share a group, and each gets what it asked for and no more");

  from = start();
  env({ ONBOARD_IP_LIMIT: "1" });
  const crowd = wallets(12);
  const crowdKinds = crowd.map((_, i) => [false, true, undefined][i % 3]);
  // The first request is a group of its own, from another network.
  const pressed = await costOf(() => Promise.all([step(wallets(1)[0], false, "198.18.27.1"), ...crowd.map((pk, i) => step(pk, i > 9 ? true : crowdKinds[i], "198.18.27.2"))]));
  const got = pressed.result.slice(1).map((r) => (is(r, 429, "onboard-limit") ? 0 : r.status));
  const paying = crowd.filter((pk, i) => got[i] === 200 && !has100(pk)).length;
  check(pressed.advanced === 3 && got.filter((x) => x === 200).length === 4 && got.every((x) => x === 200 || x === 0) && paying === 3 && tally() === "2,3" && inOrder(from), `inside one group too, a network gets its new wallets and three times as many first payments, counted apart (${tally()})`);
  env({ ONBOARD_IP_LIMIT: undefined });

  from = start();
  const four = wallets(4);
  node.before = (t) => void (t.data.includes(four[2].slice(2)) && (node.next = { refuse: "intrinsic gas too low" }));
  const odd = await Promise.all(four.map((pk, i) => step(pk, i > 0, `198.18.28.${i}`)));
  node.before = null;
  check(statuses(odd) === "200,200,503,200" && tally() === "1,2" && inOrder(from), "a first payment the node refuses comes off the first payments, not off the new wallets");

  // The first grant lands after the second request read the balance and before it asks for the receipt.
  from = start();
  node.auto = false;
  const [quick] = wallets(1);
  const before = join(quick, "198.18.24.1");
  await until(() => node.pool.length === 2);
  await new Promise((r) => setTimeout(r, 200));
  const has = node.landed.has.bind(node.landed);
  node.landed.has = (hash) => {
    node.landed.has = has;
    node.mine();
    return has(hash);
  };
  const repeat = await join(quick, "198.18.24.2");
  check((await before).body.created === true && repeat.status === 200 && repeat.body.created === false && !node.pool.length && funded([quick]) && count() === 1, "a grant that lands while the same wallet asks again is not followed by another");

  // One the node refuses, in the middle.
  const about = (pk: Hex) => pk.slice(2).toLowerCase();
  from = start();
  const six = wallets(6);
  node.before = (t) => void (t.data.includes(about(six[3])) && (node.next = { refuse: "intrinsic gas too low" }));
  const middle = await together(six);
  const rest = six.filter((_, i) => i !== 3);
  check(is(middle.result[3], 503, "onboard-paused") && middle.result.filter((r) => r.status === 200).length === 5 && funded(rest) && !mints(six[3]) && inOrder(from) && known(rest) && count() === 5, `one that the node refuses fails alone, is not counted, and leaves no gap in the nonces (${statuses(middle.result)})`);
  node.before = null;
  check((await join(six[3], "198.18.20.4")).status === 200, "and the next request does not find new wallets paused");
  from = start();
  const last = wallets(4);
  const mintTo = identityV3(last[1]).address.slice(2).toLowerCase();
  node.before = (t) => void (t.to === USDC.toLowerCase() && t.data.includes(mintTo) && (node.next = { refuse: "intrinsic gas too low" }));
  const half = await together(last);
  check(statuses(half.result) === "200,503,200,200" && inOrder(from) && count() === 3, "the same when only its second transaction is refused");

  start();
  const none = wallets(8);
  node.before = () => void (node.next = { refuse: "insufficient funds" });
  let tries = 0;
  const poor = await together(none, (i) => (tries++, `198.18.22.${i}`));
  check(poor.result.every((r) => is(r, 503, "onboard-paused")) && !node.accepted.length && count() === 0 && poor.advanced <= 4, `a node that refuses everyone pauses onboarding for ${poor.advanced} store writes, and nobody is counted`);

  for (const refuse of ["transaction underpriced", "nonce too high", "Transaction nonce is too distant from current sender nonce"]) {
    from = start();
    node.before = () => void (node.next = { refuse });
    const [early, later] = wallets(2);
    const busy = await join(early, "198.18.25.1");
    node.before = null;
    onboard.resume();
    check(is(busy, 503, "onboard-paused") && (await join(later, "198.18.25.2")).status === 200 && inOrder(from) && count() === 1, `a node that answers "${refuse}" has not used the nonce, and the next grant leaves no gap`);
  }

  // Another instance takes nonces in the middle.
  from = start();
  const raced = wallets(6);
  const theirs: number[] = [];
  node.before = ({ nonce }) => {
    if (![3, 4, 8].includes(nonce - from) || theirs.includes(nonce)) return;
    theirs.push(nonce);
    node.nonce.set(operator, nonce + 1);
  };
  const race = await together(raced);
  const nonces = [...node.accepted.map((t) => t.nonce), ...theirs].sort((a, b) => a - b);
  check(theirs.length === 3 && race.result.every((r) => r.status === 200) && funded(raced) && nonces.every((n, i) => n === from + i) && known(raced) && count() === 6, "nonces that another instance takes in the middle cost nobody the grant, and the store ends with what went out");

  // The node takes one and its answer is lost: once while it waits, once when it has landed.
  for (const auto of [false, true]) {
    from = start();
    node.auto = auto;
    const five = wallets(5);
    let sent = 0;
    node.before = () => void (++sent === 5 && (node.next = "take-and-hang-up"));
    const asked = together(five);
    if (!auto) {
      await until(() => node.pool.length === 10);
      node.mine();
    }
    const lost = await asked;
    check(sent === 11 && lost.result.every((r) => r.status === 200) && funded(five) && inOrder(from) && count() === 5, `a lost answer in the middle: the same bytes go out again and nobody gets two grants (${auto ? "landed" : "in the pool"})`);
  }

  // A node of another client has its own words for bytes it holds.
  from = start();
  node.auto = false;
  const held = wallets(1);
  let offers = 0;
  node.before = () => void (++offers === 1 ? (node.next = "take-and-hang-up") : offers === 2 && (node.next = { refuse: "Known transaction" }));
  const holding = join(held[0], "198.18.29.1");
  await until(() => node.pool.length === 2);
  node.mine();
  check((await holding).status === 200 && funded(held) && inOrder(from) && count() === 1, "a node that knows the bytes after a lost answer has taken them, whichever client it runs");

  // Two silent tries take longer than a nonce race may. The next grant then loses one nonce to another instance.
  from = start();
  const unlucky = wallets(5);
  let silent = 0;
  let stolen = false;
  node.before = ({ nonce, data }) => {
    if (data.includes(about(unlucky[2])) && silent++ < 2) {
      wait(8_000);
      throw "hang up";
    }
    if (!silent || stolen) return;
    stolen = true;
    node.nonce.set(operator, nonce + 1);
  };
  const around = await together(unlucky);
  check(statuses(around.result) === "200,200,502,200,200" && silent === 2 && stolen, `an account whose answer is lost does not use up the time that the next one has for a nonce race (${statuses(around.result)})`);

  // A node that takes five seconds for each transaction. A function ends after 60 s, and a grant after that is counted for nothing.
  from = start();
  const queue = wallets(12);
  const began = Date.now();
  let latest = 0;
  node.before = () => {
    wait(5_000);
    latest = Date.now() - began;
  };
  const slowly = await together(queue);
  node.before = null;
  const served = queue.filter((_, i) => slowly.result[i].status === 200);
  check(latest < 60_000 && served.length >= 3 && funded(served) && slowly.result.every((r) => r.status === 200 || r.status === 502) && inOrder(from) && node.accepted.length === served.length + count() && count() - served.length <= 1, `behind a slow node, those whose request is over are neither sent nor counted (${served.length} of 12 served, the last after ${Math.round(latest / 1_000)} s)`);
  check((await join(queue[11], "198.18.20.12")).status === 200, "and they can ask again at once");

  // The account goes out, and then the time is over.
  from = start();
  const [parted] = wallets(1);
  node.before = () => wait(38_000);
  const partly = await join(parted, "198.18.34.1");
  node.before = null;
  check(partly.status === 502 && node.accepted.length === 1 && node.code.has(identityV3(parted).address) && !mints(parted) && known([parted]) && count() === 1, "S6: a grant whose time ends after its account went out stops there, and stays counted under that");
  check((await join(parted, "198.18.34.1")).status === 200 && funded([parted]) && inOrder(from), "and asked again, it gets its test USDC");

  // The grant has landed, and the latest state comes from a node that is behind.
  from = start();
  const [seen] = wallets(1);
  await join(seen, "198.18.35.1");
  node.lagging = identityV3(seen).address;
  const oncemore = join(seen, "198.18.35.1");
  await new Promise((r) => setTimeout(r, 300));
  node.lagging = "";
  check((await oncemore).status === 200 && mints(seen) === 1 && node.accepted.length === 2 && count() === 1, "a node that is behind the receipt does not cause a second grant");

  node.usdc.set(identityV3(seen).address, 0n);
  check((await join(seen, "198.18.35.1")).status === 200 && mints(seen) === 2 && count() === 2, "one that has spent it all since can have another");

  // Another instance takes the nonce just before the time is over, and then the chain is slow to read.
  from = start();
  const [tight] = wallets(1);
  let offered = 0;
  const slowRead = (ms: number) => () => {
    node.beforeRead = null;
    wait(ms);
  };
  node.before = ({ nonce }) => {
    if (offered++) return;
    node.nonce.set(operator, nonce + 1);
    node.beforeRead = slowRead(15_000);
  };
  node.beforeRead = slowRead(33_000);
  const squeezed = await join(tight, "198.18.38.1");
  node.before = null;
  check(squeezed.status === 502 && offered === 1 && !node.accepted.length && count() === 0, "S6: a slow read before the second try does not push it past the end of the function");

  // The words of a refusal can contain those of a yes.
  from = start();
  const [strange, after] = wallets(2);
  node.before = () => void (node.next = { refuse: "unknown transaction type" });
  const unknown = await join(strange, "198.18.36.1");
  node.before = null;
  onboard.resume();
  check(is(unknown, 503, "onboard-paused") && !node.accepted.length && (await join(after, "198.18.36.2")).status === 200 && inOrder(from), "an unknown transaction type is a refusal, not a known transaction");

  // A network's last grant of the day is refused by the node, after another request from there was over the limit.
  from = start();
  for (const pk of wallets(4)) await join(pk, "198.18.30.1");
  const [first, fifth, sixth] = wallets(3);
  node.before = (t) => void (t.data.includes(about(fifth)) && (node.next = { refuse: "intrinsic gas too low" }));
  const freed = await Promise.all([join(first, "198.18.30.2"), join(fifth, "198.18.30.1"), join(sixth, "198.18.30.1")]);
  node.before = null;
  onboard.resume();
  check(statuses(freed) === "200,503,429" && (await join(sixth, "198.18.30.1")).status === 200 && count() === 6, "a grant that comes off the count makes room for the one that was over the limit");

  const second = {
    faucet: await import("../app/api/faucet.ts?instance=2" as string),
    limits: (await import("../app/api/_limits.ts?instance=2" as string)) as typeof limits,
    chain: (await import("../app/api/_chain.ts?instance=2" as string)).chain,
  };
  // Midnight UTC while a group is being counted, and while it goes out.
  {
    const now = Date.now;
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...a: []) {
        super(...(a.length ? a : ([RealDate.now()] as unknown as [])));
      }
    } as DateConstructor;
    const evening = () => (RealDate.now = () => RealDate.UTC(2026, 11, 24, 23, 59, 58));
    const morning = () => void (RealDate.now = () => RealDate.UTC(2026, 11, 25, 0, 0, 2));
    evening();
    start();
    for (const pk of wallets(5)) await join(pk, "198.18.31.1");
    const [a, b, c] = wallets(3);
    blob.beforePut = async () => {
      blob.beforePut = async () => morning();
    };
    const split = await Promise.all([join(a, "198.18.31.2"), join(b, "198.18.31.3"), join(c, "198.18.31.1")]);
    check(statuses(split) === "200,200,429" && (await join(c, "198.18.31.1")).status === 200, "a network that was full before midnight is not refused for the whole next day");

    evening();
    start();
    const [old, young] = wallets(2);
    node.before = async (t) => {
      if (!t.data.includes(about(old))) return;
      node.before = null;
      morning();
      // Another instance grants one to the same network on the new day.
      await second.limits.bookGrants([{ ip: "198.18.32.1", account: identityV3(young).address, hash: "0x01", kind: "ips" }]);
      node.next = { refuse: "intrinsic gas too low" };
    };
    const yesterday = await join(old, "198.18.32.1");
    check(yesterday.status === 503 && count() === 1, "yesterday's grant that never went out does not come off today's count");

    evening();
    start();
    const lateGift = acct(981);
    fresh(lateGift);
    node.before = async () => {
      node.before = null;
      morning();
      await second.limits.bookDrip("198.18.37.1", lateGift);
      node.next = { refuse: "intrinsic gas too low" };
    };
    const evenings = await call(faucet.POST, "POST", { account: lateGift }, { ip: "198.18.37.1" });
    const mornings = await second.limits.bookDrip("198.18.37.1", lateGift);
    check(evenings.status === 502 && "limit" in mornings && mornings.limit === "account", "nor does yesterday's gift that never went out open the door to a second one today");
    globalThis.Date = RealDate;
    RealDate.now = now;
  }

  // Test ETH comes from the same key: in this instance, and in another one.
  second.chain.onboard = chain.onboard;
  check(second.chain !== chain && second.faucet.POST !== faucet.POST, "the second instance has a memory of its own");
  for (const [where, route] of [["this instance", faucet], ["another one", second.faucet]] as const) {
    from = start();
    node.auto = false;
    const seven = wallets(7);
    const lucky = Array.from({ length: 3 }, (_, i) => acct(970 + i));
    lucky.forEach((a) => fresh(a));
    const asked = together(seven);
    const drips = Promise.all(
      lucky.map(async (account, i) => {
        await until(() => node.pool.length >= 2 + 3 * i);
        return call(route.POST, "POST", { account }, { ip: `198.18.23.${i}` });
      }),
    );
    const given = await drips;
    await until(() => node.pool.length === 17);
    const lined = node.pool.map((t) => t.nonce).sort((a, b) => a - b);
    node.mine();
    const both = await asked;
    check(given.every((r) => r.status === 200) && lucky.every((a) => node.eth.get(a) === faucet.DRIP_WEI) && both.result.every((r) => r.status === 200) && funded(seven) && lined.every((n, i) => n === from + i) && known(seven) && count() === 7, `test ETH from ${where} while a group goes out: all three gifts and all seven grants land`);
  }

  // A gift that waits too long behind a slow group.
  start();
  const giftee = acct(980);
  fresh(giftee);
  node.before = () => wait(6_000);
  const busyGroup = together(wallets(3));
  await until(() => node.accepted.length > 0);
  const gift = () => call(faucet.POST, "POST", { account: giftee }, { ip: "198.18.33.1" });
  const waited = await gift();
  await busyGroup;
  node.before = null;
  check(waited.status === 502 && !node.eth.get(giftee) && (await gift()).status === 200 && node.eth.get(giftee) === faucet.DRIP_WEI, `test ETH that waited too long is not counted, and can be asked for again (${told(waited)})`);
  reset();
}

// ---- Recovery and push --------------------------------------------------------------------------------------------------
// What follows counts by the UTC day over several minutes of this clock.
const tonight = 86_400_000 - (Date.now() % 86_400_000);
if (tonight < 30 * 60_000) wait(tonight + 1_000);
const recordOf = (account: Address): RecoveryRecord => ({ v: 2, account, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: toHex(randomBytes(32)) });
const authFor = (who: Key, message: string) => ({ pk: who.pk, signature: signDigest(who.signer, authMessage40(message)) });
let writer = 0;
const save = (id: Hex, who: Key, o: { member?: Key; record?: RecoveryRecord; ip?: string } = {}) => {
  const record = o.record ?? recordOf(who.address);
  const ts = Date.now();
  const message = recoveryMessage(id, record, ts);
  return call(recovery.PUT, "PUT", { id, record, ts, auth: authFor(who, message), member: o.member && { account: o.member.address, auth: authFor(o.member, message) } }, { ip: o.ip ?? `198.18.1.${++writer}` });
};
const subscribe = (who: Key, name: string, ip = `198.18.2.${++writer}`) => {
  const record: PushRecord = { v: 1, account: who.address, subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } } };
  const ts = Date.now();
  return call(push.POST, "POST", { record, ts, auth: authFor(who, pushMessage(record, ts)) }, { ip });
};
{
  // Funded at sign-up, created at the first payment.
  reset();
  const dave = key();
  const step = (deploy: boolean, ip = "198.18.0.30") => call(onboard.POST, "POST", { pk: dave.pk, deploy }, { ip });
  const signup = await step(false);
  check(signup.status === 200 && signup.body.created === false && node.usdc.get(dave.address) === 100_000_000n && !node.code.has(dave.address) && count() === 1, "a new wallet gets its test USDC and no code, so the public faucet still takes its address");
  check((await step(false)).status === 200 && count() === 1, "asking again changes nothing");
  check((await save(toHex(randomBytes(32)), dave)).status === 200 && (await subscribe(dave, "early")).status === 200, "it can save its recovery and its notifications before the account exists");
  const drip = (body: object) => call(faucet.POST, "POST", body, { ip: "198.18.0.31" });
  check((await drip({ account: dave.address })).status === 400 && (await drip({ account: dave.address, pk: alice.pk })).status === 400 && (await drip({ account: dave.address, pk: dave.pk })).status === 200, "and gets test ETH with its first key as proof");
  const first = await step(true);
  check(first.status === 200 && first.body.created === true && node.code.has(dave.address) && node.usdc.get(dave.address) === 100_000_000n && count() === 1, "the first payment creates it, without a second grant and without using up one of the network's new wallets");
  // An account funded with test ETH alone is no new wallet, even once the network has used up those.
  for (let i = 0; i < 4; i++) await call(onboard.POST, "POST", { pk: "0x" + randomBytes(40).toString("hex"), deploy: false }, { ip: "198.18.0.30" });
  const spent = await call(onboard.POST, "POST", { pk: "0x" + randomBytes(40).toString("hex"), deploy: false }, { ip: "198.18.0.30" });
  const eth = ("0x" + randomBytes(40).toString("hex")) as Hex;
  node.eth.set(identityV3(eth).address, 7n * 10n ** 18n);
  const own = await call(onboard.POST, "POST", { pk: eth, deploy: true }, { ip: "198.18.0.30" });
  check(is(spent, 429, "onboard-limit") && own.status === 200 && node.code.has(identityV3(eth).address) && !node.usdc.get(identityV3(eth).address), "an account with only test ETH is created without a grant, although the network has had its five");
  let more = 1;
  for (let i = 0; i < 16; i++) {
    const pk = ("0x" + randomBytes(40).toString("hex")) as Hex;
    node.usdc.set(identityV3(pk).address, 100_000_000n);
    if ((await call(onboard.POST, "POST", { pk, deploy: true }, { ip: "198.18.0.30" })).status === 200) more++;
  }
  check(more === 14, `one network can create fifteen funded accounts a day (${more + 1})`);
  const again = await costOf(() => call(onboard.POST, "POST", { pk: "0x" + randomBytes(40).toString("hex"), deploy: true }, { ip: "198.18.0.30" }));
  check(is(again.result, 429, "onboard-limit") && again.advanced + again.simple === 0, "and asking after that costs the store nothing");
}
{
  const { admit, cleanRecord, MAX_RECORDS } = recovery;
  const r = recordOf(alice.address);
  check(cleanRecord(r) !== null && cleanRecord({ ...r, ct: toHex(randomBytes(4096)) }) === null && cleanRecord({ ...r, iv: toHex(randomBytes(16)) }) === null && cleanRecord({ ...r, v: 1 }) === null, "recovery takes a record of the sealed entropy's sizes and no other");
  check(!("extra" in (cleanRecord({ ...r, extra: "x" }) ?? {})), "recovery stores only the record's own fields");
  const full = Array.from({ length: MAX_RECORDS }, (_, i) => acct(300 + i));
  const capped = admit(full, bob.address, full[0]);
  check(!capped.ok && capped.status === 409 && admit(full, full[3], null).ok, `recovery holds at most ${MAX_RECORDS} accounts per passkey, and each may still replace its own`);

  reset();
  node.code.delete(bob.address);
  const id = toHex(randomBytes(32));
  const saved = [await save(id, alice), await save(id, alice)];
  const got = await call(recovery.GET, "GET", undefined, { url: `http://localhost/api/recovery?id=${id}`, ip: "198.18.1.250" });
  check(saved.every((x) => x.status === 200) && got.body.records?.length === 1, "a deployed account saves and replaces its record");
  check((await save(toHex(randomBytes(32)), bob, { record: recordOf(alice.address) })).status === 401, "another key's record is refused");

  const free = await save(toHex(randomBytes(32)), bob);
  check(free.status === 409, `S7: a key without an account cannot write (${told(free)})`);
  const alone = await save(id, bob);
  const forged = await save(id, bob, { member: { ...bob, address: alice.address } });
  check(alone.status === 403 && forged.status === 401, "a new account cannot join a passkey's records on its own key, or with a forged member");
  check((await save(id, bob, { member: alice })).status === 200 && (await save(id, bob)).status === 200, "Replace recovery phrase: a new phrase's account joins before it is deployed when a member co-signs");

  node.auto = false;
  const setup = join(bob.pk, "198.18.0.8");
  await new Promise((x) => setTimeout(x, 400));
  const early = await save(toHex(randomBytes(32)), bob);
  check(early.status === 200, `S7: a first-time user saves recovery while the account is still being deployed (${told(early)})`);
  check((await subscribe(bob, "early")).status === 409, "S7: push waits for the account");
  node.mine();
  await setup;
  node.auto = true;

  limits.forgetCounts();
  for (let i = 0; i < 10; i++) await subscribe(alice, `browser-${i}`);
  const kept = [...blob.blobs].filter(([p]) => p === PUSH_PATH).flatMap(([, b]) => (JSON.parse(b.body) as Subscriptions).records).map((r) => JSON.stringify(r));
  check(kept.length === MAX_SUBSCRIPTIONS && kept.some((b) => b.includes("browser-9")) && !kept.some((b) => b.includes("browser-1\"") || b.includes("browser-0\"")), `S7: an account keeps its ${MAX_SUBSCRIPTIONS} newest subscriptions`);
  const doc = blob.blobs.get(PUSH_PATH)!;
  const { records } = JSON.parse(doc.body) as Subscriptions;
  const unnamed = { ...records[0], network: undefined, subscription: { ...records[0].subscription, endpoint: records[0].subscription.endpoint + "-old" } };
  doc.body = JSON.stringify({ records: [{ ...unnamed, account: bob.address }, { ...unnamed, account: acct(970), network: "1-before" }] });
  await subscribe(bob, "browser-b");
  const after = (JSON.parse(blob.blobs.get(PUSH_PATH)!.body) as Subscriptions).records;
  check(after.length === 2 && !after.some((r) => r.network === "1-before") && after[1].network === networkId, "a subscription names its network, one without a name is from devnet-1, and those of another network are dropped");
  blob.blobs.set(PUSH_PATH, { ...blob.blobs.get(PUSH_PATH)!, body: JSON.stringify({ records }) });
  const eleventh = await subscribe(alice, "browser-10");
  check(eleventh.status === 429, `N1: an account writes ten records a day, from any network (${told(eleventh)})`);
  limits.forgetCounts();
  env({ RECORDS_IP_LIMIT: "2" });
  const ip = "198.18.3.1";
  const writes = [await save(id, alice, { ip }), await subscribe(alice, "a", ip), await save(id, alice, { ip }), await subscribe(alice, "b", ip)];
  check(writes[0].status === 200 && writes[1].status === 200 && writes[2].status === 429 && writes[3].status === 429, `S7: one network's recovery and push writes stop at RECORDS_IP_LIMIT (${told(writes[2])})`);
  env({ RECORDS_IP_LIMIT: undefined });
  check((await call(recovery.PUT, "PUT", { id, pad: "x".repeat(50_000) })).status === 400 && (await call(push.POST, "POST", { pad: "x".repeat(50_000) })).status === 400, "S7: an oversized body is refused");
  limits.forgetCounts();
  const guess = (id: Hex, i: number) => call(recovery.GET, "GET", undefined, { url: `http://localhost/api/recovery?id=${id}`, ip: `198.19.${i >> 8}.${i & 255}` });
  const same = await costOf(async () => {
    const id = toHex(randomBytes(32));
    return [await guess(id, 0), await guess(id, 1), await guess(id, 2), await guess(id, 3)];
  });
  check(same.simple === 2 && same.result.every((r) => r.status === 404), "N1: an unknown recovery id asked for four times is read once, after the list of known ones");
  const swarm = await costOf(async () => {
    const statuses = [];
    for (let i = 0; i < 400; i++) statuses.push((await guess(toHex(randomBytes(32)), i)).status);
    return statuses;
  });
  check(swarm.simple === 19 && swarm.result.filter((x) => x === 429).length === 381, `N1: 400 networks guessing an id each cost the store ${swarm.simple} reads, then lookups stop for the day`);
  const spent = await guess(toHex(randomBytes(32)), 999);
  check(spent.status === 429 && !spent.body.code && (await save(toHex(randomBytes(32)), alice)).status === 200 && (await save(toHex(randomBytes(32)), bob)).status === 200, `N1: saves by deployed accounts go on (lookups: ${told(spent)})`);
  recovery.forgetRecords();
  const mine = await costOf(() => guess(id, 1_000));
  check(mine.result.status === 200 && mine.simple === 2 && (await guess(toHex(randomBytes(32)), 1_001)).status === 429, "F2: once guesses have used up their reads, an id with a record still opens, for one read and the index");
  const own = toHex(randomBytes(32));
  await save(own, alice);
  const alike = await guess((own.slice(0, 58) + "00000000") as Hex, 1_002);
  const again = [];
  for (let i = 0; i < 10; i++) {
    recovery.forgetRecords();
    again.push((await guess(own, 1_010 + i)).status);
  }
  check(alike.status === 429 && again.join() === [...Array(8).fill(200), 429, 429].join() && (await guess(id, 1_030)).status === 200, "F2: a record of their own gives nobody more: ids that look like it are guesses, and it opens eight times a day");
  const carol = key();
  node.auto = false;
  const joining = join(carol.pk, "198.18.0.9");
  await new Promise((x) => setTimeout(x, 400));
  const first = await save(toHex(randomBytes(32)), carol);
  check(first.status === 200, `F2: nor do guesses stop a new wallet's first save while its account is being set up (${told(first)})`);
  node.mine();
  await joining;
  node.auto = true;
  const keyless = key();
  const early9 = [];
  for (let i = 0; i < 9; i++) early9.push((await save(toHex(randomBytes(32)), keyless)).status);
  check(early9.every((s) => s === 409), "N1: a key without an account gets the rest of the day's ten reads for such saves");
  const cheap = await costOf(() => save(toHex(randomBytes(32)), keyless));
  check(cheap.result.status === 429 && cheap.simple === 0, "N1: a key without an account cannot make the store read once the budget is gone");

  // L1: the cache never serves what the store does not hold.
  limits.forgetCounts();
  const lostId = toHex(randomBytes(32));
  const lose = () => {
    blob.beforePut = lose;
    throw Error("the write did not arrive");
  };
  blob.beforePut = lose;
  const lost = await save(lostId, alice);
  blob.beforePut = null;
  check(lost.status === 502 && (await guess(lostId, 2_000)).status === 404, `L1: a save that failed is not served (${told(lost)})`);
  const [held] = [...blob.blobs].filter(([p]) => p.includes(id.slice(2)));
  blob.blobs.set(held[0].replace(id.slice(2), lostId.slice(2)), held[1]);
  wait(5_001);
  check((await guess(lostId, 2_001)).status === 200, "L1: a save by another instance shows here five seconds after an empty answer");

  // The list of known ids: what a failing store does to it, and what it costs.
  limits.forgetCounts();
  const listed = () => (JSON.parse(blob.blobs.get("recovery/index.json")!.body) as { ids: string[] }).ids.length;
  const before = listed();
  const fresher = toHex(randomBytes(32));
  blob.beforePut = () => {
    blob.beforePut = () => {
      throw Error("the write did not arrive");
    };
  };
  const unlisted = await save(fresher, alice);
  const missed = listed();
  await save(fresher, alice);
  check(unlisted.status === 200 && missed === before && listed() === before + 1, "a save whose id missed the list puts it there the next time");
  const junk = await costOf(async () => {
    for (let i = 0; i < 4; i++) await save(toHex(randomBytes(32)), alice);
  });
  check(junk.advanced === 4 && listed() === before + 1, "an account adds two ids to the list a day, so junk saves cost one write each");
  limits.forgetCounts();
  recovery.forgetRecords();
  blob.blocked = true;
  const down = await guess(fresher, 3_000);
  blob.blocked = false;
  for (let i = 1; i < 25; i++) await guess(toHex(randomBytes(32)), 3_000 + i);
  wait(60_001);
  check(down.status === 502 && (await guess(fresher, 3_100)).status === 200, "a list the store did not serve is read again after a minute");
}

// ---- Test ETH for accounts ----------------------------------------------------------------------------------------------
{
  const DRIP = faucet.DRIP_WEI;
  const ask = (account: string, ip: string) => call(faucet.POST, "POST", { account }, { ip });
  reset();
  const a = acct(900);
  fresh(a);
  const first = await costOf(() => ask(a, "198.18.9.1"));
  check(first.result.status === 200 && node.eth.get(a) === DRIP && first.advanced === 1 && first.simple === 1, "a deployed account, which the network's faucet refuses, gets 0.01 test ETH for one store write");
  check(is(await ask(a, "198.18.9.2"), 429, "faucet-limit"), "one that has it gets no more");
  node.eth.set(a, 0n);
  const emptied = await ask(a, "198.18.9.2");
  check(is(emptied, 429, "faucet-limit") && node.eth.get(a) === 0n, `nor one that sent it away the same day (${told(emptied)})`);
  const plain = await costOf(() => ask("0x000000000000000000000000000000000000dEaD", "198.18.9.3"));
  check(plain.result.status === 400 && plain.advanced + plain.simple === 0 && (await ask("junk", "198.18.9.3")).status === 400, "an address that is no Qrypt account gets nothing, and costs the store nothing");
  const many = [];
  for (let i = 1; i <= 6; i++) {
    fresh(acct(900 + i));
    many.push((await ask(acct(900 + i), "198.18.9.4")).status);
  }
  check(many.join() === "200,200,200,200,200,429", `one network gets five a day (${many.join()})`);
  let all = 6;
  for (let i = 10; i < 60; i++) {
    fresh(acct(900 + i));
    if ((await ask(acct(900 + i), `198.18.10.${i}`)).status !== 200) break;
    all++;
  }
  check(all === 30, `and all together thirty (${all})`);
  reset();
  fresh(acct(960));
  node.next = { refuse: "insufficient funds" };
  const refusal = await ask(acct(960), "198.18.9.5");
  check(refusal.status === 502 && (await ask(acct(960), "198.18.9.5")).status === 200, "one the node refused is not counted");
  reset();
  fresh(acct(961));
  node.eth.set(chain.onboard.toLowerCase(), 3n * 10n ** 17n);
  const low = await costOf(() => ask(acct(961), "198.18.9.6"));
  check(is(low.result, 503, "faucet-limit") && low.advanced === 0 && !node.accepted.length, "and the last 0.3 test ETH stays for new wallets");
}

// ---- What it costs the store --------------------------------------------------------------------------------------------
{
  reset();
  node.auto = true;
  const pay = async (n: number) => {
    fresh(acct(n));
    const r = await askStation(sign(buildV3(params({ account: acct(n) })).tx));
    if (!r.body.topUp?.sent) throw Error(told(r));
  };
  const id = toHex(randomBytes(32));
  const pk = ("0x" + randomBytes(40).toString("hex")) as Hex;
  const look = (id: string) => call(recovery.GET, "GET", undefined, { url: `http://localhost/api/recovery?id=${id}`, ip: "198.18.4.1" });
  const jobs: [string, () => Promise<unknown>, number, number][] = [
    ["the day's first payment", () => pay(1), 1, 1],
    ["every payment after it", () => pay(2), 0, 0],
    ["a payment on another instance", async () => (budget.forget(), pay(3)), 0, 1],
    ["onboarding a wallet", () => join(pk, "198.18.4.2"), 1, 2],
    ["asking again for a ready wallet", () => join(pk, "198.18.4.2"), 0, 0],
    ["the first recovery save", () => save(id, alice), 2, 3],
    ["every recovery save after it", () => save(id, alice), 1, 2],
    ["looking up what was just saved", () => look(id), 0, 0],
    ["looking recovery up", async () => (wait(31_000), look(id)), 0, 1],
    ["the first lookup on another instance", async () => (recovery.forgetRecords(), look(id)), 0, 2],
    ["a malformed recovery id", () => look("0x1234"), 0, 0],
    ["subscribing to push", () => subscribe(alice, "cost"), 1, 1],
  ];
  for (const [what, job, advanced, simple] of jobs) {
    const c = await costOf(job);
    check(c.advanced === advanced && c.simple === simple, `store cost of ${what}: ${c.advanced} advanced, ${c.simple} simple`);
  }
}

// ---- Without a store ----------------------------------------------------------------------------------------------------
{
  for (const [what, vars, blocked] of [
    ["production without a store", { BLOB_READ_WRITE_TOKEN: undefined, VERCEL_ENV: "production" }, false],
    ["a blocked store", { BLOB_READ_WRITE_TOKEN: "stub", VERCEL_ENV: "production" }, true],
  ] as const) {
    reset();
    env(vars);
    blob.blocked = blocked;
    const paid = await askStation(sign(buildV3(params()).tx));
    const wallet = await join(NEW[5], `198.18.5.${blocked ? 1 : 2}`);
    const others = [await save(toHex(randomBytes(32)), alice), await subscribe(alice, "x")];
    check(paid.body.topUp?.sent === true && node.accepted.length === 1, `S5: ${what} does not stop payments`);
    check(wallet.status === 503 && /new wallets are paused/.test(wallet.body.error), `S5: ${what} stops onboarding, uncounted grants never go out (${told(wallet)})`);
    check(others.every((r) => r.status >= 500), `S5: and recovery and push say so (${told(others[0])})`);
    blob.blocked = false;
  }
  env({ BLOB_READ_WRITE_TOKEN: undefined, VERCEL_ENV: "preview" });
  reset();
  check((await join(NEW[5], "198.18.5.3")).status === 200 && !blob.blobs.size, "S5: previews and local runs count in memory");
  const lost = [await save(toHex(randomBytes(32)), alice), await subscribe(alice, "x")];
  check(lost.every((r) => r.status === 500), `a preview without a store refuses recovery and push records rather than lose them (${told(lost[0])})`);
  env({ VERCEL_ENV: undefined });
  const kept = [await save(toHex(randomBytes(32)), alice), await subscribe(alice, "x")];
  check(kept.every((r) => r.status === 200) && !blob.blobs.size, "a local server keeps them in memory");
}

node.close();
console.log(failed() ? `FAIL offline: ${failed()} check(s)` : "PASS offline");
process.exit(failed() ? 1 : 0);
