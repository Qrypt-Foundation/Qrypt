// Qrypt's API routes in this process, against a stub node and a stub Blob store: no network, no keys, no real store.
// `pnpm check:api` runs it first. On its own:
//
//   npx tsx --import ./scripts/lib/api-stub/register.mjs scripts/check-api-offline.ts
//
// Covers the relay's allowlist, the gas station's and the co-signing sponsor's refusals, the abuse limits under the attacks
// of the devnet-1 review (findings S1 to S7), onboarding, who may write recovery and push records, and what each of these
// costs of the Blob plan's monthly operations.
import { randomBytes } from "node:crypto";
import { encodeFunctionResult, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { encodeHegota, txHash, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { signHegota } from "../packages/protocol/src/hegota-sign.ts";
import {
  ACCOUNT_V3_ABI,
  LEANSPHINCS_VERIFIER,
  RUNTIME_V3,
  SPONSOR_MAX_FEE_WEI,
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
import { network } from "../packages/protocol/src/networks.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { pushMessage, type PushRecord } from "../app/src/lib/push-format.ts";
import type { Subscriptions } from "../app/api/_push.ts";
import { stub as blob } from "./lib/api-stub/blob.mjs";
import { startNode } from "./lib/api-stub/rpc.ts";
import { call, checks } from "./lib/check.ts";

const { check, failed } = checks();
const env = (vars: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
};
const node = await startNode(network.chainId, deployment.usdc as Address);
const sponsorKey = generatePrivateKey();
const onboardKey = generatePrivateKey();
for (const name of Object.keys(process.env)) if (/^(SPONSOR|STATION|ONBOARD|RECORDS|BLOB|VERCEL|LIMITS)_/.test(name)) delete process.env[name];
env({ QPAY_NODE_RPC: node.url, BLOB_READ_WRITE_TOKEN: "stub", SPONSOR_KEY: sponsorKey, ONBOARD_KEY: onboardKey });

const sponsor = await import("../app/api/sponsor.ts");
const station = await import("../app/api/station.ts");
const onboard = await import("../app/api/onboard.ts");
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
  Object.assign(node, { auto: true, pool: [], accepted: [], next: null, showsPending: false, frames: [], takesFrames: false });
  node.eth.set(SPONSOR, 10n ** 18n);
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
const sign = (tx: HegotaTx, ...signers: Key[]) => (signers.length ? signers : [alice]).reduce((t, k) => signHegota(t, k.signer), tx);
let turn = 0;
/** A network of its own per request unless a test names one, so that only the limit under test applies. */
const askStation = (tx: HegotaTx, ip = `203.0.113.${++turn % 250}`) => call(station.POST, "POST", { tx: encodeHegota(tx) }, { ip });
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
  node.auto = false;
  const tx = sign(buildV3(params()).tx);
  const together = await Promise.all([askStation(tx), askStation(tx), askStation(tx)]);
  check(together.every((r) => r.status === 200) && together.filter((r) => r.body.topUp.sent).length === 1 && node.accepted.length === 1, "three requests at once for one transaction: one top-up");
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
  const again = await askStation(tx);
  check(again.body.topUp.sent === false && node.pool.length === 1 && node.pool[0].hash === first.hash, "a top-up the node dropped is broadcast again, the very same transaction");
  node.pool = [];
  node.nonce.set(SPONSOR, first.nonce + 1);
  const retry = await askStation(tx);
  node.mine();
  check(retry.body.topUp.sent === true && node.eth.get(alice.address) === tx.maxFee && (await spentToday()) < 3n * tx.maxFee, "one whose nonce went to something else is replaced");
}
{
  reset();
  const tx = sign(buildV3(params()).tx);
  node.next = { refuse: "insufficient funds for gas" };
  const refusedOnce = await askStation(tx);
  check(refusedOnce.status === 502 && (await spentToday()) === 0n && !booked(alice.address), `a top-up the node refuses is not counted (${told(refusedOnce)})`);
  node.next = { refuse: "nonce too low" };
  const raced = await askStation(tx);
  check(raced.body.topUp?.sent === true && node.eth.get(alice.address) === tx.maxFee, "a sponsor nonce another instance took is retried");
  reset();
  node.next = "take-and-hang-up";
  const lost = await askStation(tx);
  const after = await askStation(tx);
  check(lost.status === 502 && (await spentToday()) > 0n && after.body.topUp.sent === false && node.accepted.length === 1, "a top-up whose answer was lost stays counted and is not sent twice");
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
  await refuses("when the sponsor has no ETH", good, 503, "sponsor-off");
}
{
  // The caps, on the ETH that leaves.
  reset();
  const tx = sign(buildV3(params()).tx);
  env({ SPONSOR_DAILY_CAP_WEI: tx.maxFee.toString(), SPONSOR_ACCOUNT_DAILY_WEI: (10n ** 18n).toString() });
  const cap = await askStation(tx);
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: tx.maxFee.toString() });
  const share = await askStation(tx);
  env({ SPONSOR_ACCOUNT_DAILY_WEI: undefined, STATION_IP_LIMIT: "2" });
  check(is(cap, 503, "sponsor-cap") && is(share, 429, "sponsor-account-limit") && !node.accepted.length, `over the day's cap (${told(cap)}) and the account's share (${told(share)}) nothing is sent`);
  const ip = "192.0.2.1";
  const from = async (n: number, network: string) => {
    fresh(acct(n));
    return askStation(sign(buildV3(params({ account: acct(n) })).tx), network);
  };
  const three = [await from(1, ip), await from(2, ip), await from(3, ip), await from(3, "192.0.2.2")];
  check(three[0].body.topUp?.sent && three[1].body.topUp?.sent && is(three[2], 429, "station-ip-limit") && three[3].body.topUp?.sent, `S2: one network stops at STATION_IP_LIMIT (${told(three[2])}), another goes on`);
  env({ STATION_IP_LIMIT: undefined });
  check(limits.stationIpLimit() === 200 && budget.sponsorCapWei() === 5n * 10n ** 16n && budget.sponsorShareWei() === 5n * 10n ** 15n && limits.onboardLimit() === 5, "defaults: 200 sponsored transactions per network, 0.05 ETH in all and 0.005 per account, 5 grants per network a day");
  check(200n * tx.maxFee < budget.sponsorCapWei() / 7n, "a network at its limit has used under a seventh of the day's cap");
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
  env({ SPONSOR_DAILY_CAP_WEI: (5n * unit).toString(), SPONSOR_ACCOUNT_DAILY_WEI: (5n * unit).toString() });
  const book = (n: number, nonce = 1n, maxFee = unit) => budget.bookCosignature({ account: acct(n), nonce, maxFee, ip: String(n) });
  const { serially } = await import("../app/api/_store.ts");
  const twelve = await Promise.all(Array.from({ length: 12 }, (_, i) => serially("sponsor", () => book(i))));
  check(twelve.filter((r) => r === null).length === 5 && twelve.filter((r) => r === "sponsor-cap").length === 7 && (await spentToday()) === 5n * unit, "12 parallel co-signatures against a cap of 5: exactly 5 pass");
  reset();
  await book(1, 2n);
  check((await book(1, 1n)) === "stale", "a nonce the account has moved past is not booked");
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined });
}

// ---- The day's budget is the sponsor's own balance and nonce --------------------------------------------------------------
{
  const from = async (n: number) => {
    fresh(acct(n));
    return askStation(sign(buildV3(params({ account: acct(n) })).tx));
  };
  const cost = buildV3(params()).topUp;
  const cap = 10n ** 14n;
  env({ SPONSOR_DAILY_CAP_WEI: cap.toString(), SPONSOR_ACCOUNT_DAILY_WEI: cap.toString() });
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
  check(refilled.sent === 3 && is(refilled.r, 503, "sponsor-cap"), "refilling the sponsor during the day does not start its cap over: its nonce still counts");
  reset();
  blob.blocked = true;
  const blocked = await until(1, () => undefined);
  check(blocked.sent === 3 && is(blocked.r, 503, "sponsor-cap"), "with the store blocked, payments go on and this instance keeps the cap");
  blob.blocked = false;
  reset();
  const path = `limits/${chain.chainId}/sponsor/${limits.today()}.json`;
  blob.beforePut = () => void blob.blobs.set(path, { body: JSON.stringify({ balance: (10n ** 18n + cap).toString(), nonce: node.nonce.get(SPONSOR) }), etag: '"other"', uploadedAt: new Date() });
  check(is(await from(1), 503, "sponsor-cap"), "two instances starting the day: the second takes the first one's record");
  env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined });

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
  check((await call(onboard.POST, "POST", { pk: "0x" + "11".repeat(36) })).status === 400 && (await call(onboard.POST, "POST", null)).status === 400, "onboard refuses a 36-byte key and an empty body");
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
  check(refusal.status === 502 && count() === 3, `a grant the node refuses is not counted (${told(refusal)})`);
  for (const [name, route, most] of [["onboard", onboard, 60], ["station", station, 60], ["sponsor", sponsor, 30], ["recovery", recovery, 30], ["push", push, 30], ["hegota", relay, 30]] as const)
    if (route.config.maxDuration !== most) check(false, `S6: /api/${name} sets maxDuration ${most}`);
  check(true, "S6: every route sets its maxDuration, 60 s for onboarding and the station, 30 s for the rest");
}

// ---- Recovery and push --------------------------------------------------------------------------------------------------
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

  for (let i = 0; i < 10; i++) await subscribe(alice, `browser-${i}`);
  const kept = [...blob.blobs].filter(([p]) => p === PUSH_PATH).flatMap(([, b]) => (JSON.parse(b.body) as Subscriptions).records).map((r) => JSON.stringify(r));
  check(kept.length === MAX_SUBSCRIPTIONS && kept.some((b) => b.includes("browser-9")) && !kept.some((b) => b.includes("browser-1\"") || b.includes("browser-0\"")), `S7: an account keeps its ${MAX_SUBSCRIPTIONS} newest subscriptions`);
  env({ RECORDS_IP_LIMIT: "2" });
  const ip = "198.18.3.1";
  const writes = [await save(id, alice, { ip }), await subscribe(alice, "a", ip), await save(id, alice, { ip }), await subscribe(alice, "b", ip)];
  check(writes[0].status === 200 && writes[1].status === 200 && writes[2].status === 429 && writes[3].status === 429, `S7: one network's recovery and push writes stop at RECORDS_IP_LIMIT (${told(writes[2])})`);
  env({ RECORDS_IP_LIMIT: undefined });
  check((await call(recovery.PUT, "PUT", { id, pad: "x".repeat(50_000) })).status === 400 && (await call(push.POST, "POST", { pad: "x".repeat(50_000) })).status === 400, "S7: an oversized body is refused");
  const probes = [];
  for (let i = 0; i < 61; i++) probes.push((await call(recovery.GET, "GET", undefined, { url: `http://localhost/api/recovery?id=${toHex(i, { size: 32 })}`, ip: "198.18.3.2" })).status);
  check(probes[59] === 404 && probes[60] === 429, "S7: guessing recovery ids stops at 60 a minute per network");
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
    ["saving recovery", () => save(id, alice), 1, 2],
    ["looking recovery up", () => look(id), 0, 1],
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
