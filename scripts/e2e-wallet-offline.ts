// The built wallet against an in-memory Hegotá chain and in-memory Qrypt services (scripts/lib/offline-chain.ts): no
// network, no keys, no dev server. Each scenario is a new chain and browser profile, and runs what a live network cannot be
// made to do on demand. `tsx scripts/e2e-wallet-offline.ts late phrase` runs the scenarios whose names match, and `2/3` the second of three shares.
// Needs `pnpm --filter app build` first.
import assert from "node:assert/strict";
import type { Page } from "playwright";
import { encodeFunctionData, erc20Abi, pad, toHex, type Address, type Hex } from "viem";
import { decodeHegota, maxGas, sigHash, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { LEANSPHINCS_VERIFIER, SIGNER_CALLDATA, identityV3 } from "../packages/protocol/src/hegota-account/index.ts";
import { generatePhrase } from "../app/src/lib/hegota/phrase.ts";
import { profile } from "../app/src/lib/hegota/profile.ts";
import { FINAL_BLOCKS, LATE_BLOCKS } from "../app/src/lib/hegota/payment.ts";
import { confirmPhrase, readPhrase } from "./lib/hegota-wallet-e2e.ts";
import { pick } from "./lib/pick.ts";
import { chainIdHex } from "../packages/protocol/src/networks.ts";
import { Chain, Device, PASSWORD, RECIPIENT, SPONSOR, Services, TEUR, USDC, launch, lower, origin, pkOf, valueOf } from "./lib/offline-chain.ts";

type World = { chain: Chain; services: Services; d: Device };
const scenarios: [string, (w: World) => Promise<void>][] = [];
const scenario = (name: string, run: (w: World) => Promise<void>) => void scenarios.push([name, run]);
const ok = (text: string) => console.log("  ok  " + text);
const wait = async (what: string, done: () => boolean | Promise<boolean>, ms = 60_000) => {
  for (const end = Date.now() + ms; !(await done()); await new Promise((r) => setTimeout(r, 200))) if (Date.now() > end) assert.fail("timed out waiting for " + what);
};
const UNIT = 1_000_000n;
/** Waits until the account runs on the second key of its phrase. Derive it before the wallet starts. */
async function freshKey(chain: Chain, address: Address, phrase: string) {
  const key = await pkOf(phrase, 0, 1);
  // A slow machine needs over a minute for a restore and the signatures of its move.
  await wait("the fresh key", () => chain.keys.get(address) === key, 240_000);
}
const spent = (w: World, account: Address, nonce: bigint) => w.chain.mined.filter((m) => lower(m.tx.sender) === account && m.tx.nonce === nonce);
/** What a frame transaction looks like, frame by frame. */
const layout = (tx: HegotaTx) =>
  tx.frames
    .map((f) => {
      if (f.mode === 3) return lower(f.target ?? "0x") === LEANSPHINCS_VERIFIER ? "lean" : "secp";
      if (f.mode === 1) return "verify" + f.flags;
      return lower(f.target ?? tx.sender) === USDC ? "usdc" : "call";
    })
    .join(",");
async function funded(w: World) {
  const { address, phrase } = await w.d.create();
  await w.d.see("100.00");
  return { address, phrase };
}

scenario("create and pay through the station", async (w) => {
  const { chain, services, d } = w;
  // A devnet-0 vault left on this device: the wallet opens as new and leaves it where it was (ADR 0001).
  const OLD = "qrypt.wallet.qrypt-hegota-0-58942c65b3-5646-v1.1.vault";
  await d.visit();
  await d.page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ v: 1, dataKey: {} })), OLD);
  services.onboardRefuses = () => true;
  const { address, phrase } = await d.create(true);
  assert.equal(phrase.split(" ").length, 24);
  await d.see("Too many new wallets from this network today.");
  assert(!chain.code.has(address));
  services.onboardRefuses = null;
  await d.click("Try again");
  await d.see("100.00");
  ok("onboarding's limit is shown as the service wrote it, and the retry brought the test USDC");
  assert(!chain.code.has(address), "the account waits for its first payment");

  // The first payment holds no ETH: one signature, one top-up of exactly the fee, the same bytes submitted.
  await d.review("1");
  const line = await d.feeLine();
  assert.match(line, /^Network fee [0-9.]+ test USDC, repaid to Qrypt's gas sponsor\. It is charged/);
  await d.sign();
  let entry = await d.settled(address);
  assert.deepEqual([entry.status, entry.via], ["included", "station"]);
  const first = chain.mined[0].tx;
  assert.equal(layout(first), "lean,verify3,usdc,usdc");
  assert.deepEqual(services.stationTxs.map((raw) => sigHash(decodeHegota(raw))), [sigHash(first)], "the station saw the transaction that was submitted");
  assert(!services.asked.includes("POST /api/sponsor"), "the pay frame is never tried");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  const repaid = chain.held(USDC, SPONSOR);
  assert.equal(entry.fee, line.match(/fee ([0-9.]+) test/)![1] + " USDC", "Activity names the fee the review did");
  assert.equal(chain.held(USDC, address), 99n * UNIT - repaid);
  ok("paid through the gas station: " + entry.fee);

  // The ETH left from that top-up is the account's, so it is used first and the station covers only the rest.
  const left = chain.ethOf(address);
  assert(left > 0n);
  await d.review("1");
  assert.match(await d.feeLine(), /test USDC, repaid to Qrypt's gas sponsor, and up to [0-9.]+ test ETH from this account/);
  await d.sign();
  entry = await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  const second = chain.held(USDC, SPONSOR) - repaid;
  assert(second > 0n && second < repaid, "the second repay covers only what was missing");
  ok("the account's own test ETH went first: the second repay was " + second + " base units against " + repaid);

  // Enough test ETH: no station and no repay.
  chain.fund(address, 10n ** 16n);
  const calls = services.stationTxs.length;
  await d.review("0.001", "ETH");
  assert.match(await d.feeLine(), /^Maximum network fee [0-9.]+ test ETH\.$/);
  await d.sign();
  entry = await d.settled(address, (e) => e.status === "included" && e.nonce === "3");
  assert.equal(entry.via, "self");
  assert.equal(services.stationTxs.length, calls);
  ok("with enough test ETH the account pays its own fee");

  // Another device rotates the account. This one does not adopt a key it did not move to (lean-sphincs #117).
  chain.keys.set(address, await pkOf(phrase, 0, 1));
  await d.page.reload();
  await d.see("Another device moved this account to a new key");
  ok("a rotation made elsewhere is not adopted");
  assert(await d.page.evaluate((key) => localStorage.getItem(key) !== null, OLD), "the devnet-0 vault is still there");
});

scenario("refusals by the station", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  await d.review("1", "ETH");
  await d.alert("Not enough test ETH for this amount.");
  assert.equal(services.stationTxs.length, 0);
  ok("more ETH than the account holds is refused before anything is signed");
  const cases: [string, number, string, RegExp][] = [
    ["sponsor-cap", 503, "The sponsor is out for today. Try again tomorrow.", /The sponsor is out for today\. Try again tomorrow\. To send now, add test ETH/],
    ["sponsor-account-limit", 429, "This account has used its share.", /This account has used its share\. To send now, add test ETH/],
    ["station-ip-limit", 429, "Too many top-ups from this network.", /Too many top-ups from this network\. To send now, add test ETH/],
    ["sponsor-off", 503, "The gas station is off.", /Qrypt is not covering network fees right now\. To send now, add test ETH/],
    ["", 422, "the account cannot repay", /declined \(the account cannot repay\)\. Nothing was sent/],
  ];
  for (const [code, status, error, shown] of cases) {
    services.refusal = { error, code: code || undefined, status };
    await d.review("1");
    await d.sign();
    await d.alert(shown);
    assert.equal(chain.offered.length, 0, "nothing was sent");
    assert.deepEqual(await d.journal(address), [], "nothing is recorded as sent");
    ok((code || "no code") + ": told why, nothing sent");
  }
  // Every one of them leaves the account able to send: here in its own test ETH.
  chain.fund(address, 10n ** 15n);
  services.mode = "off";
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  await d.sign();
  assert.equal((await d.settled(address)).status, "included");
  ok("test ETH pays the fee while sponsorship is off");
});

scenario("sponsorship off without test ETH", async (w) => {
  const { services, d } = w;
  services.mode = "off";
  await funded(w);
  await d.review("1");
  await d.alert(/Qrypt is not covering network fees right now/);
  // The service comes back; the wallet reads the terms again on a new visit.
  services.mode = "station";
  await d.review("1");
  await d.feeLine();
  ok("told what to do while it is off, and works once it is back");
});

scenario("the sponsor's pay frame, where the server runs it", async (w) => {
  const { services, d, chain } = w;
  services.mode = "pay";
  await funded(w);
  services.refusal = { error: "The sponsor is out for today. Try again tomorrow.", code: "sponsor-cap", status: 503 };
  await d.review("1");
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC, repaid to Qrypt's gas sponsor\. It is/);
  await d.sign();
  await d.alert("The sponsor is out for today. Try again tomorrow.");
  assert(services.asked.includes("POST /api/sponsor") && !services.asked.includes("POST /api/station"));
  assert.equal(chain.mined.length, 0);
  ok("mode pay asks for a co-signature of a pay-frame transaction and never the station");
});

scenario("a stale answer rebuilds once", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { error: "a node was behind", code: "stale", status: 409, times: 1 };
  await d.review("1");
  await d.sign();
  assert.equal((await d.settled(address)).status, "included");
  assert.equal(services.stationTxs.length, 2, "asked again, once");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  ok("asked again on its own, and paid once");

  // Test ETH that has come in changes who pays what, and that is for the user to see.
  chain.eth.set(address, 0n);
  chain.head++;
  services.refusal = { error: "the balance moved", code: "stale", status: 409, times: 1 };
  services.before = () => chain.fund(address, 10_000_000_000_000n);
  await d.review("1");
  const reviewed = (await d.feeLine()).match(/fee ([0-9.]+) test/)![1];
  await d.sign();
  await d.alert("The network fee changed. Review again.");
  services.before = undefined as never;
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  await d.review("1");
  const now = (await d.feeLine()).match(/fee ([0-9.]+) test/)![1];
  assert(parseFloat(now) < parseFloat(reviewed), "less test USDC, since the account pays a part");
  ok("a changed balance asks for a new review: " + now + " against " + reviewed);
  const asked = services.stationTxs.length;

  services.refusal = { error: "stale", code: "stale", status: 409, times: 2 };
  await d.review("1");
  await d.sign();
  await d.alert("Account or fees changed. Review again.");
  assert.equal(services.stationTxs.length, asked + 2);
  assert.equal(chain.mined.length, 1);
  ok("a second stale answer stops and asks for a new review");
});

scenario("the page closes between the top-up and the submit", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.slow = true;
  await d.review("1");
  await d.sign();
  await wait("the station request", () => services.stationTxs.length === 1);
  const signed = await d.signatures();
  await d.visit();
  assert.equal((await d.settled(address, () => true)).status, "pending", "it was handed over, so it is recorded");
  assert.equal(chain.offered.length, 0);
  services.land();
  const done = await d.settled(address, (e) => e.status === "included");
  assert.equal(done.raw, undefined, "the signed bytes are not kept once it settled");
  assert.deepEqual(chain.offered, [services.stationTxs[0]]);
  assert.equal(await d.signatures(), signed);
  ok("the next visit delivers the bytes the user had signed, without a new signature");

  // The service delivers it while no page is open.
  chain.eth.set(address, 0n);
  chain.head++;
  services.submits = true;
  await d.review("1");
  await d.sign();
  await wait("the second station request", () => services.stationTxs.length === 2);
  await d.page.goto("about:blank");
  services.land();
  await d.visit();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  ok("or finds it already included by the service");

  // The top-up never comes. After the wait the user sends again, at the same nonce, and pays in test ETH.
  chain.eth.set(address, 0n);
  chain.head++;
  services.submits = false;
  await d.review("5");
  await d.sign();
  await wait("the third station request", () => services.stationTxs.length === 3);
  await d.page.goto("about:blank");
  services.owed = [];
  services.refusal = { error: "The sponsor is out for today.", code: "sponsor-cap", status: 503, times: 99 };
  chain.head += LATE_BLOCKS + 1;
  await d.visit();
  await d.see("it may still arrive");
  chain.fund(address, 10n ** 15n);
  await d.review("5");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  await d.sign();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "3");
  assert.equal(chain.held(USDC, RECIPIENT), 7n * UNIT, "each payment once");
  ok("and when the top-up never comes, sending again works and pays once");
});

scenario("a top-up that is lost after the station said yes", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.slow = true;
  await d.review("1");
  await d.sign();
  await wait("the station's yes", async () => (await d.journal(address))[0]?.seen === "held");
  const [lost] = services.owed.splice(0);
  chain.fund(address, 10n ** 15n);
  chain.head++;
  await d.visit();
  await d.page.waitForTimeout(8_000);
  assert.equal(chain.offered.length, 0, "the first bytes repay a top-up that never came, so the user's own test ETH must not send them");
  chain.head += LATE_BLOCKS + 1;
  await d.visit();
  await d.see("it may still arrive");
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  assert.deepEqual([chain.held(USDC, RECIPIENT), chain.held(USDC, address)], [UNIT, 99n * UNIT], "one payment, one fee");
  ok("other test ETH does not stand in for it, and a new review pays once");

  // One that does land, with other test ETH beside it.
  chain.eth.set(address, 0n);
  chain.head++;
  await d.review("1");
  await d.sign();
  await wait("the second yes", () => services.owed.length === 1);
  chain.fund(address, 10n ** 15n);
  services.land();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  assert(lost.amount > 0n);
  ok("one that landed is used, whatever else has come in");
});

scenario("Qrypt's service has moved to another network", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  assert.equal(await d.page.getByText("Qrypt has moved to a new network").count(), 0);
  const asked = services.stationTxs.length;
  // An extension reads its own network directly, so its wallet still opens. This page stands in for it.
  services.network = "1-next";
  await d.context.route("**/api/hegota", (route) => route.fallback({ headers: { ...route.request().headers(), "x-qrypt-network": "1-next" } }));
  await d.visit();
  assert.equal(await d.address(), address);
  await d.see("Qrypt has moved to a new network", 30_000);
  await d.review("1").catch(() => undefined);
  await d.page.getByRole("alert").filter({ hasText: /./ }).first().waitFor();
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, asked], "nothing is signed away to a service on another network");
  ok("the wallet says so by itself, and pays nothing through the new service");
});

scenario("a station that does not answer", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { error: "upstream timed out", status: 502 };
  await d.review("1");
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  assert.deepEqual([services.stationTxs.length, new Set(services.stationTxs).size], [2, 1]);
  ok("a lost answer: asked again about the same bytes");

  chain.eth.set(address, 0n);
  chain.head++;
  services.refusal = { error: "upstream timed out", status: 502, times: 99 };
  await d.review("1");
  await d.sign();
  await d.alert(/The gas station is not answering, so this has not gone out\. .* To send now, add test ETH/);
  assert.equal((await d.journal(address))[0].status, "delayed");
  const signed = await d.signatures();
  services.refusal = null;
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  assert.equal(await d.signatures(), signed);
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  await d.page.getByText("so this has not gone out").waitFor({ state: "hidden" });
  ok("once the station is back, the wallet finishes what the user signed, and takes the error down");

  // It went out by itself. The user, who last read that it had not, sends the same again.
  await d.review("1");
  await d.alert(/Your earlier transaction \(1 USDC\) has gone through after all, so nothing more was sent\. To send it a second time, review it again\./);
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  ok("sending it again after it landed stops once, and says so");
});

scenario("sending again after a lost answer", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  await d.context.route("**/api/station", (route) => route.abort());
  await d.review("1");
  await d.sign();
  await d.alert(/The gas station did not answer\. Your transaction may still arrive\. Check Activity before you send it again\./);
  await d.context.unroute("**/api/station");
  const before = await d.signatures();
  await d.visit();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "1");
  assert.equal(await d.signatures(), before, "the same bytes went out");
  await d.review("1");
  await d.alert(/has gone through after all, so nothing more was sent/);
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  await d.click("Review payment");
  await d.sign();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  ok("the first went out later by itself, and a second payment is one the user asked for twice");
});

scenario("a refusal after a lost answer", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { error: "The sponsor is out for today. Try again tomorrow.", code: "sponsor-cap", status: 503, times: 99 };
  await d.context.route("**/api/station", (route) => route.abort(), { times: 1 });
  await d.review("1");
  const start = Date.now();
  await d.sign();
  await d.alert(/The sponsor is out for today\. Try again tomorrow\. .* Your transaction may still arrive\. Check Activity before you send it again\./);
  assert(Date.now() - start < 60_000, "said at once");
  assert.equal((await d.journal(address))[0].status, "delayed");
  ok("the limit is told at once, and that the first try may still arrive");
  // The user's own test ETH. The first bytes also repay the station, so they must not go out with it.
  chain.fund(address, 10n ** 15n);
  chain.head++;
  await d.visit();
  assert.equal((await d.journal(address))[0].status, "delayed");
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  assert.equal(chain.offered.length, 0);
  await d.sign();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "1");
  assert.deepEqual([chain.held(USDC, RECIPIENT), chain.held(USDC, address)], [UNIT, 99n * UNIT], "one payment, one fee");
  ok("with test ETH there, a new review pays with that, in place of the first");
});

scenario("nodes that disagree", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  const signed = await d.signatures();
  // The node that takes the bytes has not seen the top-up, another is cold, and the last has them already.
  chain.refusals = ["validation prefix execution failed", "validation-prefix simulation timed out", "already known"];
  chain.holding = true;
  await d.review("1");
  await d.sign();
  await wait("the third offer", () => chain.offered.length >= 3);
  await d.page.getByRole("button", { name: "Sign and send" }).waitFor({ state: "detached" });
  assert.equal(new Set(chain.offered).size, 1, "always the same bytes");
  assert.equal(await d.signatures(), signed + 1, "one signature");
  assert.equal(await d.page.getByRole("alert").count(), 0);
  chain.refusals = [];
  if (!chain.pool.length) chain.submit(chain.offered[0]);
  chain.holding = false;
  chain.include(chain.pool[0]);
  await d.settled(address, (e) => e.status === "included");
  ok("the same bytes were offered until a node had them, for one signature");

  // A node holds a transaction this wallet never recorded, as nimbus does with one signed by an old key.
  chain.fund(address, 10n ** 16n);
  const before = chain.offered.length;
  chain.refusals = ["replacement transaction underpriced"];
  await d.review("1");
  const line = await d.feeLine();
  await d.sign();
  await d.alert("The network still holds an earlier transaction from this account. Replacing it costs a little more. Review it again.");
  await d.review("1");
  assert.notEqual(await d.feeLine(), line, "the higher fee is reviewed, not assumed");
  await d.sign();
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  const [low, high] = chain.offered.slice(before).map((raw) => decodeHegota(raw));
  assert.equal(low.nonce, high.nonce);
  assert(high.maxFee * 10n > low.maxFee * 11n && high.priorityFee * 10n > low.priorityFee * 11n);
  ok("an underpriced answer is followed by one that offers over a tenth more, at the same nonce");
});

scenario("late inclusion", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.fund(address, 10n ** 16n);
  chain.holding = true;
  await d.review("25");
  await d.sign();
  assert.equal((await d.settled(address, () => true)).status, "pending");
  // Ten minutes of wall clock with no new block change nothing.
  await d.page.clock.setFixedTime(Date.now() + 100_000);
  await d.page.reload();
  await d.see("Do not send it again.");
  assert.equal((await d.journal(address))[0].status, "pending");
  chain.head += LATE_BLOCKS + 1;
  await d.page.reload();
  await d.see("it may still arrive");
  assert.equal((await d.journal(address))[0].status, "delayed");
  ok("after " + LATE_BLOCKS + " blocks it is delayed, and says that it may still arrive");
  chain.include(chain.pool[0]);
  await d.page.reload();
  const entry = await d.settled(address, (e) => e.status === "included");
  assert.equal(entry.label, "25 USDC");
  assert.equal(await d.page.getByText("it may still arrive").count(), 0);
  ok("then it landed, and the wallet says so");
});

scenario("sending again at the same nonce", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.fund(address, 10n ** 16n);
  chain.holding = true;
  const sendLate = async () => {
    await d.review("25");
    await d.sign();
    await wait("the transaction", () => chain.pool.length === 1);
    chain.head += LATE_BLOCKS + 1;
    await d.page.reload();
    await d.see("it may still arrive");
  };
  await sendLate();
  const [first] = chain.pool;
  await d.review("25");
  await d.sign();
  await wait("the pool to take the second in place of the first", () => chain.pool.length === 1 && chain.pool[0] !== first);
  const [second] = chain.pool;
  assert.equal(decodeHegota(second).nonce, decodeHegota(first).nonce, "both use one nonce");
  // Another node kept the first and includes it. The second can no longer land.
  chain.include(first);
  await assert.rejects(async () => chain.include(second), /nonce is not current/);
  await d.page.reload();
  await d.see("75.00");
  await d.settled(address, (e) => e.status === "dropped");
  const entries = await d.journal(address);
  assert.deepEqual(entries.map((e) => e.status), ["dropped", "included"]);
  assert.equal(chain.held(USDC, RECIPIENT), 25n * UNIT, "paid once");
  assert.equal(spent(w, address, 1n).length, 1);
  await d.see("Only one of the two could go through, and the earlier one did:");
  await d.see("Payment, 25 USDC to 0x1111");
  await d.see("This one cost nothing.");
  ok("the recipient was paid once, and the card names the payment that went through (R4)");
});

async function replacePhrase({ d }: World) {
  await d.visit("#phrase");
  await d.click("Replace recovery phrase");
  const phrase = await readPhrase(d.page);
  await confirmPhrase(d.page, phrase);
  await d.see("Everything moves to your new recovery phrase");
  return { phrase, target: lower(identityV3(await pkOf(phrase, 0, 0)).address) };
}

scenario("replace phrase, with onboarding refused and tabs closed", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  chain.give(TEUR, address, 5n * UNIT);
  chain.head++;
  services.onboardRefuses = (a) => a !== address;
  const { target } = await replacePhrase(w);
  await d.sign();
  await d.alert(/Too many new wallets from this network today\. Nothing has moved\. Your new phrase is kept as Account 2/);
  assert.equal(chain.mined.length, 0);
  assert.deepEqual([chain.held(USDC, address), chain.held(TEUR, address)], [100n * UNIT, 5n * UNIT]);
  assert(!services.asked.includes("POST /api/station"), "not even a top-up");
  await d.see("Your move to Account 2 is not finished");
  ok("onboarding refused: nothing moved, told why");

  // The tab closes. Later onboarding accepts, but the tab closes again as soon as the new account exists.
  services.onboardRefuses = null;
  await d.visit("#phrase");
  await d.click("Continue the move");
  await d.see("Everything moves to your new recovery phrase");
  await d.see(new RegExp(target, "i"));
  await d.sign();
  await wait("the new account", () => chain.code.has(target));
  await d.page.goto("about:blank");
  assert.equal(services.stationTxs.length, 0);
  assert.equal(chain.held(USDC, address), 100n * UNIT);
  await d.visit("#phrase");
  await d.see("Your move to Account 2 is not finished");
  ok("closed after the deploy: nothing moved, and the move can be continued");

  // Closed once more, between the top-up and the sweep.
  services.slow = true;
  await d.click("Continue the move");
  await d.see("Everything moves to your new recovery phrase");
  await d.sign();
  await wait("the station request", () => services.stationTxs.length === 1);
  await d.visit("#phrase");
  await d.see("Your assets are on their way.");
  assert.equal(await d.page.getByRole("button", { name: "Continue the move" }).count(), 0, "one sweep at a time");
  services.land();
  await d.settled(address, (e) => e.kind === "sweep" && e.status === "included");
  await d.visit("#phrase");
  await d.page.getByRole("button", { name: "Replace recovery phrase" }).waitFor();
  assert.equal(await d.page.getByText("is not finished").count(), 0);
  assert.deepEqual([chain.held(USDC, address), chain.held(TEUR, address)], [0n, 0n]);
  assert.equal(chain.held(TEUR, target), 5n * UNIT);
  assert.equal(chain.mined.length, 1);
  await d.visit("", 2);
  await d.page.locator("#unlock-password").fill(PASSWORD);
  await d.click("Unlock with password");
  assert.equal(await d.address(), target);
  ok("the sweep landed once, in an account that was already deployed and asks for the password");
});

scenario("replace phrase in one go", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.give(TEUR, address, 5n * UNIT);
  chain.fund(address, 1_000_000_000_000n);
  const { target } = await replacePhrase(w);
  assert(!chain.code.has(target), "nothing is stored or deployed before approval");
  await d.sign();
  await d.see("New phrase saved as Account 2");
  await d.settled(address, (e) => e.status === "included");
  const sweep = chain.mined[0];
  assert.deepEqual(sweep.calls, ["repay", "usdc", "teur", "eth"]);
  assert.equal(chain.ethOf(target), valueOf(sweep.tx));
  assert.equal(chain.ethOf(target), 1_000_000_000_000n, "all of the account's own ETH moved; the station paid the fee");
  ok("deployed, then moved everything through the station");
});

scenario("a sweep with an unreadable balance", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.give(TEUR, address, 5n * UNIT);
  chain.unreadable.add(TEUR);
  chain.head++;
  await d.visit("#phrase");
  await d.click("Replace recovery phrase");
  await confirmPhrase(d.page, await readPhrase(d.page));
  await d.alert("Could not read this account's test tEUR balance, so nothing was moved.");
  ok("a listed token that cannot be read stops the sweep and is named");

  // It reads for the review, then fails when the user signs.
  chain.unreadable.clear();
  const stranger = lower("0x" + "77".repeat(20));
  chain.strangers = [stranger, lower("0x" + "88".repeat(20))];
  chain.give(chain.strangers[1], address, 7n);
  chain.unreadable.add(stranger);
  await replacePhrase(w);
  await d.see("Balance could not be read:");
  await d.see(new RegExp(stranger, "i"));
  chain.unreadable.add(TEUR);
  await d.sign();
  await d.alert("Could not read this account's test tEUR balance");
  assert.equal(chain.mined.length, 0);
  assert.equal(chain.held(TEUR, address), 5n * UNIT);
  ok("an unlisted one is named, and a read that fails at signing stops the sweep too");
});

scenario("restore with dust", async (w) => {
  const { chain, services, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0), 1_000n);
  chain.nonce.set(account, 7n);
  services.onboardRefuses = () => true;
  await d.restore(phrase);
  await d.see("Could not secure your wallet", 240_000);
  await d.see("Too many new wallets from this network today.");
  services.onboardRefuses = null;
  // The securing rotation goes out, and the tab closes before it lands.
  chain.holding = true;
  await d.click("Try again");
  await wait("the rotation", () => chain.pool.length === 1, 120_000);
  await d.settled(account, (e) => e.kind === "rotate");
  await d.page.reload();
  await d.see("Securing your wallet…");
  chain.holding = false;
  chain.include(chain.pool[0]);
  assert.equal(await d.address(), account);
  assert.equal(chain.keys.get(account), await pkOf(phrase, 0, 1));
  assert.equal(chain.mined.length, 1, "one rotation, waited for after the reload");
  ok("0.001 test USDC and no ETH: granted again, secured, and the closed tab resumed the same rotation");
});

scenario("rotate the key through the station", async (w) => {
  const { chain, d } = w;
  const { address, phrase } = await funded(w);
  await d.visit("#rotate");
  await d.page.locator("aside nav").getByRole("button", { name: "Rotate key", exact: true }).click();
  await d.click("Rotate to the next key");
  await d.see("Review key rotation");
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC/);
  await d.sign();
  assert.equal((await d.settled(address)).via, "station");
  assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 1));
  await d.review("1");
  await d.sign();
  await d.settled(address, (e) => e.kind === "send" && e.status === "included");
  ok("rotated, then paid with the new key");
});

scenario("swap through the station", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  await d.page.locator("aside nav").getByRole("button", { name: "Swap", exact: true }).click();
  await d.page.locator("#asset").getByRole("button", { name: "USDC", exact: true }).click();
  await d.page.locator("#receive-asset").getByRole("button", { name: "tEUR", exact: true }).click();
  await d.page.locator("#send-amount").fill("5");
  await d.click("Get swap quote");
  await d.see("Review swap");
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC/);
  await d.sign();
  assert.deepEqual([(await d.settled(address)).status, (await d.settled(address)).via], ["included", "station"]);
  assert.deepEqual(chain.mined[0].calls, ["repay", "approve", "contract", "contract"]);
  ok("the repay runs first, outside the swap's atomic batch");
});

/** Opens the approval popup for a dapp's request. `answers` is all the dapp has been told. */
async function ask(d: Device, method: string, params: unknown[] = []) {
  type Answer = { result?: string | string[]; error?: { message: string } };
  const answers: Answer[] = [];
  const heard = "heard" + Math.random();
  const answer = new Promise<Answer>((resolve) => void d.page.exposeFunction(heard, (a: Answer) => (answers.push(a), resolve(a))));
  const popup = d.page.waitForEvent("popup");
  await d.page.evaluate(
    ([heard, method, params]) => {
      const w = window.open("/connect?transport=popup", "_blank", "width=440,height=720")!;
      window.addEventListener("message", (e) => {
        if (e.source !== w) return;
        if (e.data.type === "qrypt:ready") w.postMessage({ type: "qrypt:request", request: { id: "1", method, params } }, location.origin);
        if (e.data.type === "qrypt:response") (window as unknown as Record<string, (a: unknown) => void>)[heard as string](e.data.response);
      });
    },
    [heard, method, params] as const,
  );
  return { p: await popup, answer, answers };
}
/** Keeps the chain's answers from the popup until the returned function is called, so what it shows and does is without them. */
async function holdPopup(d: Device) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await d.context.route("**/api/**", async (route) => {
    if (route.request().frame().url().includes("/connect")) await held;
    return route.fallback();
  });
  return release;
}

scenario("a dapp asks to connect", async (w) => {
  const { chain, d } = w;
  const { address, phrase } = await funded(w);
  const own = await pkOf(phrase, 0, 0);
  chain.deploy(own, 0n);
  let release = () => {};
  /** The popup, with Connect pressed while nothing has been read from the chain. */
  const early = async () => {
    release = await holdPopup(d);
    const asked = await ask(d, "eth_requestAccounts");
    await asked.p.getByText(new RegExp(address, "i")).waitFor();
    await asked.p.getByText("localhost").waitFor();
    const connect = asked.p.getByRole("button", { name: "Connect" });
    await connect.click();
    await connect.getByRole("status").waitFor();
    assert(await connect.isDisabled());
    await asked.p.waitForTimeout(500);
    assert.deepEqual(asked.answers, [], "nothing leaves before the check");
    return asked;
  };

  chain.keys.set(address, await pkOf(phrase, 0, 1));
  const moved = await early();
  release();
  await moved.p.getByRole("alert").filter({ hasText: "Another device moved this account to a new key. Restore it here to keep using it on this device." }).waitFor();
  await moved.p.getByText("Restore this wallet in Qrypt").waitFor();
  await moved.p.waitForTimeout(500);
  assert.deepEqual(moved.answers, [], "the dapp does not learn the address");
  await moved.p.getByRole("button", { name: "Reject" }).click();
  assert.equal((await moved.answer).error!.message, "User rejected the request.");
  ok("Connect pressed before the check waits for it, and refuses an account another device moved");

  chain.keys.set(address, own);
  const rejected = await early();
  // The popup stays up for a moment after its answer, time enough for the check to finish.
  await rejected.p.getByRole("button", { name: "Reject" }).click();
  release();
  await rejected.p.waitForEvent("close");
  assert.deepEqual(rejected.answers.map((a) => a.error?.message ?? a.result), ["User rejected the request."]);
  ok("rejecting while it waits is the only answer the dapp gets");

  const connected = await early();
  release();
  assert.equal(lower((await connected.answer).result![0]), address);
  ok("on an account this device holds, the early press connects once the check is done");

  const unlock = async (p: Page) => {
    await p.locator("#unlock-password").fill(PASSWORD);
    await p.getByRole("button", { name: "Unlock with password" }).click();
  };
  const locked = await early();
  await d.click("Lock wallet");
  await locked.p.locator("#unlock-password").waitFor();
  release();
  await unlock(locked.p);
  const again = locked.p.getByRole("button", { name: "Connect" });
  await again.and(locked.p.locator(":enabled")).waitFor();
  await locked.p.waitForTimeout(500);
  assert.deepEqual(locked.answers, [], "the press ended with the lock");
  ok("a lock ends a press that waits");

  // Checked before the lock, moved by another device during it.
  await unlock(d.page);
  await d.address();
  await d.click("Lock wallet");
  await locked.p.locator("#unlock-password").waitFor();
  chain.keys.set(address, await pkOf(phrase, 0, 1));
  release = await holdPopup(d);
  await unlock(locked.p);
  await again.click();
  await locked.p.waitForTimeout(500);
  assert.deepEqual(locked.answers, [], "a check from before the lock no longer counts");
  release();
  await locked.p.getByRole("alert").filter({ hasText: "Another device moved this account to a new key." }).waitFor();
  assert.deepEqual(locked.answers, []);
  ok("after a lock the account is checked again before its address leaves");
});

scenario("a dapp asks to connect, and the user changes the account", async (w) => {
  const { d } = w;
  const { address } = await funded(w);
  await d.click(/^Account 1/);
  await d.page.getByRole("menuitem", { name: "Add account" }).click();
  await d.page.waitForURL(/account=2/);
  const second = await d.address();
  assert.notEqual(second, address);
  const release = await holdPopup(d);
  const { p, answers, answer } = await ask(d, "eth_requestAccounts");
  const connect = p.getByRole("button", { name: "Connect" });
  await p.getByRole("button", { name: "Account 2" }).click();
  await p.getByText(new RegExp(second, "i")).waitFor();
  await connect.click();
  await connect.getByRole("status").waitFor();
  await p.getByRole("button", { name: "Account 1" }).click();
  await p.locator("#unlock-password").waitFor();
  release();
  await p.waitForTimeout(1000);
  assert.deepEqual(answers, [], "the press was for the other account");
  await p.getByRole("button", { name: "Account 2" }).click();
  await connect.and(p.locator(":enabled")).waitFor();
  await p.waitForTimeout(500);
  assert.deepEqual(answers, [], "and it does not come back with it");
  await connect.click();
  assert.equal(lower((await answer).result![0]), second);
  ok("a change of account ends a press that waits");
});

scenario("a dapp asks to connect to a restore that is not finished", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  const onboarded = () => services.asked.filter((a) => a === "POST /api/onboard").length;
  const agreed = () => other.page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.includes(".agreed.")));
  /** The popup before the check: nothing in it can be pressed, neither Connect nor a yes to the move. */
  const early = async () => {
    const release = await holdPopup(other);
    const asked = await ask(other, "eth_requestAccounts");
    await asked.p.getByText("Checking account").waitFor();
    await asked.p.waitForTimeout(500);
    assert.equal(await asked.p.getByRole("button").count(), 0);
    release();
    return asked;
  };

  const before = onboarded();
  const connected = await early();
  const connect = connected.p.getByRole("button", { name: "Connect" });
  await connect.waitFor();
  assert.deepEqual(connected.answers, [], "the check alone shares nothing");
  await connect.click();
  assert.equal(lower((await connected.answer).result![0]), address);
  assert.deepEqual([chain.code.has(address), chain.offered.length, onboarded(), await agreed()], [false, 0, before, []]);
  ok("it connects after the check, and connecting neither finishes the restore nor agrees to its fee");

  // The user agreed to a fee in test USDC, and then the move would have cost test ETH.
  await other.visit("#send");
  await other.see(/Network fee 0\.\d+ test USDC/);
  const deploy = chain.deploy.bind(chain);
  chain.deploy = (...a: Parameters<typeof deploy>) => {
    chain.fund(address, 10n ** 18n);
    return deploy(...a);
  };
  await other.click("Finish restoring");
  await other.see("has changed, and nothing was charged");
  const [yes, key] = [await agreed(), chain.keys.get(address)];
  const asking = await early();
  await asking.p.getByRole("button", { name: "Accept this fee" }).waitFor();
  await asking.p.waitForTimeout(500);
  assert.equal(await asking.p.getByRole("button", { name: "Connect" }).count(), 0);
  assert.deepEqual(asking.answers, [], "the dapp does not learn the address");
  await asking.p.getByRole("button", { name: "Reject" }).click();
  assert.equal((await asking.answer).error!.message, "User rejected the request.");
  assert.deepEqual([chain.offered.length, chain.keys.get(address), await agreed()], [0, key, yes]);
  ok("a move that costs more than agreed asks for its own yes, and rejecting the dapp leaves it unpaid");
  await other.context.close();
});

scenario("a dapp asks for a payment", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [RECIPIENT, UNIT] });
  const request = () => ask(d, "eth_sendTransaction", [{ from: address, to: USDC, data }]);
  const paid = await request();
  await paid.p.getByText(/Network fee [0-9.]+ test USDC, repaid to Qrypt's gas sponsor\./).waitFor();
  await paid.p.getByRole("button", { name: "Sign and send" }).click();
  assert.equal((await paid.answer).result, sigHash(decodeHegota(services.stationTxs[0])), "the dapp gets the hash the network uses");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  ok("the approval names the fee, the station funds it, and the dapp gets the transaction's hash");

  chain.eth.set(address, 0n);
  chain.head++;
  services.refusal = { error: "The sponsor is out for today. Try again tomorrow.", code: "sponsor-cap", status: 503 };
  const refused = await request();
  await refused.p.getByRole("button", { name: "Sign and send" }).click();
  assert.match((await refused.answer).error!.message, /The sponsor is out for today\. Try again tomorrow\. To send now, add test ETH/);
  assert.equal(chain.mined.length, 1);
  ok("a refusal reaches the dapp in the same words");
});

/** Removes the open or locked account's wallet from its menu, after reading what the confirmation says. */
async function removeWallet(d: Device, account: number, says?: RegExp) {
  await d.page.goto(origin + "/app?account=" + account);
  await d.page.getByRole("button", { name: new RegExp("Account " + account) }).first().click();
  await d.page.getByRole("menuitem", { name: "Remove this wallet from this device" }).click();
  await d.page.getByText("Remove this wallet from this device?").waitFor();
  if (says) await d.alert(says);
  else assert.equal(await d.page.getByRole("alertdialog").getByRole("alert").count(), 0, "no warning where nothing is unfinished");
  await d.click("I have my phrase, remove it");
  await d.page.waitForURL(origin + "/app");
}
const unlock = async (d: Device) => {
  await d.page.locator("#unlock-password").fill(PASSWORD);
  await d.click("Unlock with password");
  await d.address();
};
const SILENT = { error: "upstream timed out", status: 502, times: 999 };

scenario("remove the new phrase while its sweep never went out (R1)", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  const { target } = await replacePhrase(w);
  services.refusal = { ...SILENT };
  await d.sign();
  await d.alert(/The gas station is not answering, so this has not gone out/);
  await removeWallet(d, 2, /The move from Account 1 into this wallet stops here\. Nothing has moved, and nothing will\./);
  assert.deepEqual(await d.journal(address), [], "its signed bytes are gone");
  services.refusal = null;
  await unlock(d);
  await d.visit("#phrase");
  await d.page.getByRole("button", { name: "Replace recovery phrase" }).waitFor();
  assert.equal(await d.page.getByText("is not finished").count(), 0);
  const asked = services.stationTxs.length;
  await new Promise((r) => setTimeout(r, 14_000));
  assert.equal(services.stationTxs.length, asked);
  assert.equal(chain.held(USDC, target), 100n * UNIT, "only its own grant");
  ok("the station came back and nothing moved to the removed phrase");

  // Another account takes the slot. The old move does not come back with it.
  await d.page.getByRole("button", { name: /Account 1/ }).first().click();
  await d.page.getByRole("menuitem", { name: /Add account/ }).click();
  await d.page.waitForURL(/account=2/);
  assert.notEqual(await d.address(), target);
  await d.visit("", 1);
  await unlock(d);
  await d.visit("#phrase", 1);
  await d.page.getByRole("button", { name: "Replace recovery phrase" }).waitFor();
  assert.equal(await d.page.getByText("is not finished").count(), 0);
  ok("nor does the account that takes its slot inherit the move");
});

scenario("remove a phrase while its sweep may be out (R1)", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  const { target } = await replacePhrase(w);
  chain.holding = true;
  await d.sign();
  await wait("the sweep", () => chain.pool.length === 1);
  const [sweep] = chain.pool;
  await removeWallet(d, 2, /Everything in Account 1 is being moved into this wallet, and that can still arrive after you remove it\. Then only the 24 words of this wallet open it\. Keep them\./);
  const [entry] = await d.journal(address);
  assert.deepEqual([entry.kind, entry.status, entry.raw], ["sweep", "delayed", undefined]);
  ok("the confirmation says it can still arrive and to keep the new words");
  // The nodes lose it. This device must not bring it back.
  chain.pool = [];
  const offered = chain.offered.length;
  await unlock(d);
  await d.see("This may still move everything to a wallet you removed from this device.");
  await new Promise((r) => setTimeout(r, 14_000));
  assert.equal(chain.offered.length, offered, "it is never offered again");
  chain.pool = [sweep];
  await d.review("1");
  await d.sign();
  await wait("the payment to replace the sweep", () => chain.pool.length === 1 && chain.pool[0] !== sweep);
  chain.holding = false;
  chain.include(chain.pool[0]);
  await d.settled(address, (e) => e.kind === "send" && e.status === "included");
  assert.equal(chain.held(USDC, target), 100n * UNIT, "only its own grant");
  ok("the next payment takes its place at the same nonce");
});

scenario("remove the old phrase before the move is finished (R1)", async (w) => {
  const { services, d } = w;
  const { address } = await funded(w);
  services.onboardRefuses = (a) => a !== address;
  await replacePhrase(w);
  await d.sign();
  await d.alert(/Nothing has moved\. Your new phrase is kept as Account 2/);
  await removeWallet(d, 1, /The move to Account 2 is not finished\. What has not moved stays in Account 1, and only the 24 words of this wallet open it\./);
  ok("the confirmation says the assets stay with the words that are going");
});

scenario("many tries while the station is down (R2, R6)", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  const signed = await d.signatures();
  // Once it is back, the station judges the price as the server does (offline-chain.ts): at most one and a half times today's.
  services.refusal = { ...SILENT };
  await d.review("1");
  const line = await d.feeLine();
  for (let i = 0; i < 6; i++) {
    if (i) await d.review("1");
    assert.equal(await d.feeLine(), line, "the fee does not rise");
    await d.sign();
    await d.alert(/The gas station is not answering, so this has not gone out.*To send now, add test ETH/);
  }
  assert.equal(new Set(services.stationTxs).size, 1, "always the same signed bytes");
  assert.equal(await d.signatures(), signed + 1, "one signature");
  assert.equal((await d.journal(address)).length, 1);
  ok("six tries: one signature, one price, and the message says what is wrong and what to do");

  const asked = services.stationTxs.length;
  await new Promise((r) => setTimeout(r, 40_000));
  assert(services.stationTxs.length - asked <= 1, "an idle tab backs off");
  ok("an idle tab asked " + (services.stationTxs.length - asked) + " times in 40 s");
  services.refusal = null;
  await d.visit();
  await d.settled(address, (e) => e.status === "included");
  assert.equal(await d.signatures(), signed + 1);
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  ok("the station is back: the same bytes went through");
});

scenario("replacing until the station would refuse (R2)", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  chain.holding = true;
  let sent = 0;
  for (; sent < 8; sent++) {
    await d.review("1");
    const dear = d.page.getByRole("alert").filter({ hasText: "the gas station does not pay more to replace them again" });
    await d.page.getByRole("button", { name: "Sign and send" }).or(dear).first().waitFor();
    if (await dear.count()) {
      assert.match(await dear.innerText(), /Wait until one goes through\. To send now, add test ETH/);
      break;
    }
    const before = chain.pool[0];
    await d.sign();
    await wait("the replacement", () => chain.pool.length === 1 && chain.pool[0] !== before);
    chain.head += LATE_BLOCKS + 1;
    await d.page.reload();
    await d.see("it may still arrive");
  }
  assert(sent >= 4 && sent < 8, "stopped after " + sent);
  chain.fund(address, 10n ** 15n);
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  assert.equal(services.owed.length, 0);
  ok("after " + sent + " held transactions the wallet says so before signing, and test ETH is a way out");
});

scenario("a receipt that arrives late (R5)", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.fund(address, 10n ** 16n);
  let behind = true;
  const rpc = chain.rpc.bind(chain);
  chain.rpc = (method, params) => (behind && method === "eth_getTransactionReceipt" ? null : rpc(method, params));
  await d.review("25");
  await d.sign();
  await wait("inclusion", () => chain.mined.length === 1);
  await d.page.reload();
  await d.see("75.00");
  chain.head += FINAL_BLOCKS + 1;
  await d.page.reload();
  await d.settled(address, (e) => e.status === "dropped");
  await d.see("no block shows it so far. Check your balance before you send it again.");
  behind = false;
  await d.settled(address, (e) => e.status === "included");
  await d.page.getByText("no block shows it so far").waitFor({ state: "detached" });
  ok("dropped for want of a receipt, and included once a node had it");
});

scenario("a receipt without its frames", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.fund(address, 10n ** 16n);
  let asked = 0;
  let bare = true;
  const rpc = chain.rpc.bind(chain);
  chain.rpc = (method, params) => {
    const r = rpc(method, params);
    if (!bare || !r || method !== "eth_getTransactionReceipt") return r;
    asked++;
    return { ...(r as object), frameReceipts: undefined, status: "0x0" };
  };
  await d.review("25");
  await d.sign();
  await wait("two such answers", () => asked >= 2);
  assert.equal((await d.journal(address))[0].status, "pending");
  ok("the wallet asks again and does not judge");
  chain.head += LATE_BLOCKS + 1;
  await d.page.reload();
  await d.settled(address, (e) => e.status === "unconfirmed");
  await d.see("Not confirmed yet. Check the explorer before trying again.");
  bare = false;
  await d.settled(address, (e) => e.status === "included");
  assert.equal(chain.held(USDC, RECIPIENT), 25n * UNIT);
  ok("after 25 blocks it says so, and still corrects itself once a node has the whole receipt");
});

scenario("services slower than a block", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let slow = 6_500;
  let terms = Promise.resolve();
  await d.context.route("**/api/hegota", async (route) => {
    await pause(slow);
    await route.fallback();
  });
  await d.context.route("**/api/sponsor", async (route) => {
    await terms;
    await route.fallback();
  });
  // One refresh takes two requests after each other, so more than the twelve seconds between two of them.
  await d.visit();
  await d.see("100.00", 40_000);
  ok("a refresh that takes longer than a block still shows the balance");

  slow = 0;
  let answer = () => {};
  terms = new Promise((r) => (answer = r));
  await d.visit();
  await d.see("100.00", 5_000);
  ok("the balance does not wait for the sponsor's terms");
  await d.review("1");
  await pause(2_000);
  assert.equal(await d.page.getByRole("button", { name: "Sign and send" }).count(), 0, "nothing to sign before the terms are known");
  assert.equal(await d.page.getByRole("alert").count(), 0);
  // The review that comes is of what was asked, so nothing may change under it.
  for (const field of ["#send-to", "#send-amount"]) assert(await d.page.locator(field).isDisabled(), field + " can change while its review is on the way");
  answer();
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC, repaid to Qrypt's gas sponsor\. It is charged/);
  await d.sign();
  const entry = await d.settled(address);
  assert.deepEqual([entry.status, entry.via], ["included", "station"]);
  ok("a review that needs them does, and then pays through the station");

  chain.eth.set(address, 0n);
  chain.head++;
  terms = new Promise((r) => (answer = r));
  await d.review("1");
  chain.fund(address, 10n ** 16n);
  answer();
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC/);
  const sent = chain.offered.length;
  await d.sign();
  await d.alert("The network fee changed. Review again.");
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [sent, 1]);
  ok("test ETH that comes in during that wait pays no fee that was reviewed in test USDC");

  terms = new Promise(() => {});
  await d.review("1");
  await d.page.getByText(/^Maximum network fee [0-9.]+ test ETH\.$/).waitFor({ timeout: 5_000 });
  ok("an account that pays its own fee needs no terms");

  chain.eth.set(address, 0n);
  chain.head++;
  terms = new Promise((r) => (answer = r));
  await d.visit();
  await d.click("Get 100 test USDC");
  await d.page.getByRole("button", { name: "Send", exact: true }).last().click();
  assert.equal(await d.page.locator("#send-to").count(), 0, "no other screen opens while a review is on the way");
  answer();
  await d.see("Review test tokens");
  ok("a review that is on the way does not land on another screen");
});

scenario("what an open wallet asks of the site", async (w) => {
  const { chain, services, d } = w;
  // Blocks every twelve seconds, as on the network.
  const rpc = chain.rpc.bind(chain);
  chain.rpc = (method, params) => {
    const r = rpc(method, params);
    return method === "eth_getBlockByNumber" ? { ...(r as object), timestamp: toHex(Math.floor(Date.now() / 12_000) * 12) } : r;
  };
  await funded(w);
  const during = async (ms: number) => {
    const before = chain.requests;
    await new Promise((r) => setTimeout(r, ms));
    return chain.requests - before;
  };
  const used = await during(36_000);
  assert(used >= 4 && used <= 8, used + " requests in three blocks");
  ok(used + " requests in 36 seconds of use, where it was 30");
  const hide = (hidden: boolean) =>
    d.page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await hide(true);
  await during(1_000);
  assert.equal(await during(26_000), 0);
  ok("none in a hidden tab");
  const before = chain.requests;
  await hide(false);
  await wait("a refresh on coming back", () => chain.requests > before, 5_000);
  ok("and at once when the user comes back");
  await d.context.setOffline(true);
  await during(1_000);
  const offline = chain.requests;
  await d.context.setOffline(false);
  await wait("a refresh once the connection is back", () => chain.requests > offline, 2_000);
  ok("and when the connection does");
  // Two minutes without a touch, by the page's clock.
  await d.page.evaluate(() => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + 130_000;
  });
  await during(13_000);
  const idle = await during(30_000);
  assert(idle <= 2, idle + " requests while nobody uses it");
  ok("once a minute while it only lies open");
  assert(services);
});

scenario("an account that begins with its first payment", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const link = d.page.locator('a[href*="faucet"]');
  assert(!chain.code.has(address) && (await link.count()) === 1);
  ok("a new wallet has test USDC, no code, and the way to the public faucet");
  chain.fund(address, 7n * 10n ** 18n);
  chain.head++;
  await d.visit();
  await d.see(/7\.0+/);
  ok("what the faucet sends there shows before the account exists");

  // Restored elsewhere before it ever paid, with a second account that never did either.
  await d.click(/Account 1/);
  await d.page.getByRole("menuitem", { name: /Add account/ }).click();
  await wait("Account 2's test USDC", () => services.asked.filter((a) => a === "POST /api/onboard").length === 2);
  const second = lower(identityV3(await pkOf(phrase, 0 + 1, 0)).address);
  await wait("its balance", () => chain.held(USDC, second) === 100n * UNIT);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  assert.equal(await other.address(), address);
  const slots = await other.page.evaluate(() => Object.keys(localStorage).filter((k) => /\.vault$/.test(k)).length);
  assert.equal(slots, 2);
  assert(!chain.code.has(address) && !chain.code.has(second));
  ok("a restore finds both accounts by what they hold, and still creates neither");

  services.onboardRefuses = () => true;
  await d.visit("", 1);
  await d.page.locator("#unlock-password").fill(PASSWORD);
  await d.click("Unlock with password");
  await d.address();
  await d.review("1");
  await d.see("Qrypt creates the account on the network first");
  await d.sign();
  await d.alert(/Too many new wallets from this network today\. Nothing was sent\./);
  assert.equal(chain.offered.length, 0);
  services.onboardRefuses = null;
  await d.review("1");
  await d.sign();
  const paid = await d.settled(address, (e) => e.status === "included");
  assert.equal(paid.nonce, "1");
  assert(chain.code.has(address));
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  ok("the first payment creates the account and pays, and a refusal before that sends nothing");
  await d.visit("", 1);
  await d.see("99.00");
  assert.equal(await d.page.locator('a[href*="faucet"]').count(), 0);
  ok("from then on nothing points to the faucet, which would refuse the address");
  await other.context.close();
});

scenario("two devices before the first payment", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  // A token that cannot be read says nothing about an account, and must not stop the restore.
  chain.unreadable.add(TEUR);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  assert.equal(await other.address(), address);
  assert(!chain.code.has(address), "a restore alone creates nothing, so the faucet still works");
  chain.unreadable.clear();
  ok("restored although a token could not be read");
  await other.visit("#send");
  await other.see(/The move costs this\. Network fee 0\.\d+ test USDC, repaid to Qrypt's gas sponsor\. It is charged/);
  assert.equal(await other.page.locator("#asset").count(), 0, "no payment before that");
  await pkOf(phrase, 0, 1);
  await other.click("Finish restoring");
  await freshKey(chain, address, phrase);
  assert.equal(chain.held(USDC, RECIPIENT), 0n, "nothing is paid with a key another device may hold");
  await other.visit();
  await other.address();
  const [move] = await other.journal(address);
  assert(Math.abs(parseFloat(move.fee!) - 0.12) < 0.02, "the fee it named: " + move.fee);
  await other.review("1");
  await other.sign();
  await wait("the payment", () => chain.held(USDC, RECIPIENT) === UNIT);
  ok("the restored device moves the account to a fresh key, then pays");
  await d.page.reload();
  await d.see("This account moved to another device");
  ok("and the first device is told");
  await other.context.close();
});

scenario("the fee of a restore changes while it is finished", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await other.visit("#send");
  await other.see(/Network fee 0\.\d+ test USDC/);
  const deploy = chain.deploy.bind(chain);
  chain.deploy = (...a: Parameters<typeof deploy>) => {
    chain.fund(address, 10n ** 18n);
    return deploy(...a);
  };
  await pkOf(phrase, 0, 1);
  await other.click("Finish restoring");
  await other.see(/The fee for the move to a fresh key has changed, and nothing was charged\. Maximum network fee 0\.0000\d+ test ETH\./);
  assert.equal(chain.offered.length, 0);
  // Opening the wallet again is no yes either.
  await other.page.reload();
  await other.see("has changed, and nothing was charged");
  assert.equal(chain.offered.length, 0);
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  assert.equal(chain.held(USDC, address), 100n * UNIT);
  ok("a fee agreed in test USDC is not taken in test ETH without another yes");
  await other.context.close();
});

/** Runs `then` once, when the page hands a transaction to its signing worker. */
async function whileSigning(d: Device, then: () => void) {
  let done = false;
  await d.page.exposeFunction("signingStarted", () => {
    if (!done) then();
    done = true;
  });
  await d.page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...a: [never]) {
      if ((a[0] as { tx?: unknown }).tx) void (window as unknown as { signingStarted(): void }).signingStarted();
      return post.apply(this, a);
    };
  });
}

scenario("test ETH that arrives while a restore signs its move", async (w) => {
  const { chain, services, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0));
  chain.nonce.set(account, 2n);
  await pkOf(phrase, 0, 1);
  let during = 0;
  await whileSigning(d, () => {
    during++;
    chain.fund(account, 10n ** 18n);
  });
  await d.restore(phrase);
  assert.equal(await d.address(), account);
  await freshKey(chain, account, phrase);
  assert.deepEqual([during, chain.offered.length, services.stationTxs.length], [1, 1, 0], "one move, and no top-up beside the new test ETH");
  ok("the move is priced again by itself, and only one goes out");
});

scenario("test ETH that arrives while a restore waits for prices", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  let terms = Promise.resolve();
  let asked = 0;
  await other.context.route("**/api/sponsor", async (route) => {
    asked++;
    await terms;
    await route.fallback();
  });
  await other.restore(phrase);
  await other.address();
  await pkOf(phrase, 0, 1);
  await other.visit("#send");
  await other.see(/Network fee 0\.\d+ test USDC/);
  // The page that finishes the restore was closed after the yes, and the next one waits for the prices.
  chain.deploy(await pkOf(phrase, 0, 0), 0n);
  await other.page.evaluate((key) => localStorage.setItem(key, JSON.stringify(["1", "0", "200000"])), profile + ".agreed." + address);
  let answer = () => {};
  terms = new Promise((r) => (answer = r));
  const before = asked;
  await other.visit();
  await other.see("Securing your wallet");
  await wait("the question for prices", () => asked > before);
  chain.fund(address, 10n ** 18n);
  answer();
  await other.see(/The fee for the move to a fresh key has changed, and nothing was charged\. Maximum network fee 0\.0000\d+ test ETH\./);
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, 0]);
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  assert.equal(chain.held(USDC, address), 100n * UNIT, "one fee, in test ETH");
  ok("a move priced late still keeps to the fee that was agreed");
  await other.context.close();
});

scenario("test ETH that arrives while an agreed move is signed", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await pkOf(phrase, 0, 1);
  await whileSigning(other, () => chain.fund(address, 10n ** 18n));
  await other.visit("#send");
  await other.see(/Network fee 0\.\d+ test USDC/);
  await other.click("Finish restoring");
  await other.see(/The fee for the move to a fresh key has changed, and nothing was charged\. Maximum network fee 0\.0000\d+ test ETH\./);
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, 0]);
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  assert.equal(chain.held(USDC, address), 100n * UNIT);
  ok("pricing it again does not take test ETH for a fee agreed in test USDC");
  await other.context.close();
});

scenario("test ETH that arrives just before the station answers", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await pkOf(phrase, 0, 1);
  // After the wallet's last look at the balance. Some of the fee, so the station would still send the rest.
  services.before = () => chain.fund(address, 10_000_000_000_000n);
  await other.visit("#send");
  await other.click("Finish restoring");
  await other.see(/The fee for the move to a fresh key has changed, and nothing was charged\. .*test ETH/);
  assert.deepEqual([chain.offered.length, services.owed.length, chain.ethOf(address)], [0, 0, 10_000_000_000_000n]);
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  ok("the station leaves it alone, and the wallet asks before that test ETH pays anything");
  await other.context.close();
});

scenario("test ETH that arrives while the station's answer is lost", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await pkOf(phrase, 0, 1);
  // The request never got there, which the wallet cannot know.
  services.refusal = { error: "The gas station could not tell whether its test ETH went out.", code: "unsure", status: 502, times: 1 };
  services.before = () => chain.fund(address, 10n ** 18n);
  await other.visit("#send");
  await other.click("Finish restoring");
  await other.see(/The fee for the move to a fresh key has changed, and nothing was charged\. .*test ETH/);
  assert.equal(chain.offered.length, 0);
  await other.page.reload();
  await other.see("has changed, and nothing was charged");
  assert.equal(chain.offered.length, 0, "opening the wallet again does not send it either");
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  assert.equal(chain.held(USDC, address), 100n * UNIT, "one fee, in test ETH");
  ok("test ETH that is not exactly what the station sends is not taken for a top-up");
  await other.context.close();
});

scenario("a payment an earlier version left signed", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { ...SILENT };
  await d.review("1");
  await d.sign();
  await d.alert(/so this has not gone out/);
  // The version before this one did not note what the account held.
  await d.page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter((k) => k.includes(".activity.")))
      localStorage.setItem(key, JSON.stringify((JSON.parse(localStorage.getItem(key)!) as { topUp?: string }[]).map((a) => ({ ...a, topUp: undefined }))));
  });
  services.refusal = null;
  const asked = services.stationTxs.length;
  chain.fund(address, 10_000_000_000_000n);
  chain.head++;
  await d.visit();
  await d.see("The network fee may be a different one by now, so review it again.");
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, asked], "nothing goes out by itself");
  await d.review("1");
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT, "paid once");
  ok("it waits for a new review, which sends it once");
});

scenario("a nonce that moves while a restore waits for its grant", async (w) => {
  const { chain, services, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0), 0n);
  chain.nonce.set(account, 2n);
  await pkOf(phrase, 0, 1);
  // An earlier move of this account lands and fails meanwhile, and its fee is gone.
  services.onboardRefuses = () => {
    chain.nonce.set(account, 3n);
    chain.head++;
    return false;
  };
  await d.restore(phrase);
  await d.see("Could not secure your wallet", 240_000);
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, 0], "no second fee without the user");
  services.onboardRefuses = null;
  await d.click("Try again");
  await freshKey(chain, account, phrase);
  ok("it stops at the nonce it began with, and goes on when asked");
});

scenario("fees that rise while a restore signs its move", async (w) => {
  const { chain, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0));
  chain.nonce.set(account, 2n);
  chain.baseFee = 1_000_000n;
  await pkOf(phrase, 0, 1);
  await whileSigning(d, () => {
    chain.baseFee = 40_000_000n;
  });
  await d.restore(phrase);
  await freshKey(chain, account, phrase);
  assert.equal(chain.offered.length, 1);
  assert.equal(chain.baseFee, 40_000_000n, "the fee rose while it signed");
  const paid = chain.mined[0].tx.maxFee / maxGas(chain.mined[0].tx);
  assert(paid > 80_000_000n, "at twice the new base fee: " + paid);
  ok("the next try is priced at the new fee");
});

scenario("a restore whose late move fails and has no receipt", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await other.visit("#send");
  await pkOf(phrase, 0, 1);
  chain.holding = true;
  await other.click("Finish restoring");
  await wait("the move", () => chain.pool.length === 1);
  await other.page.goto("about:blank");
  chain.head += LATE_BLOCKS + 1;
  await other.visit();
  await other.settled(address, (e) => e.status === "delayed");
  await other.page.goto("about:blank");
  // It lands and fails, and no node has its receipt. The wallet calls it delayed for some blocks more.
  const rpc = chain.rpc.bind(chain);
  chain.rpc = (method, params) => (method === "eth_getTransactionReceipt" ? null : rpc(method, params));
  chain.failing = true;
  chain.include(chain.pool[0]);
  chain.holding = false;
  const sent = chain.offered.length;
  await other.visit();
  await other.see(/the network has not confirmed it, and its fee may have been charged/, 240_000);
  assert.equal((await other.journal(address))[0].status, "delayed");
  assert.equal(chain.offered.length, sent, "nothing goes out at the next nonce without another yes");
  chain.rpc = rpc;
  chain.failing = false;
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  ok("one yes pays for one nonce, even while the wallet does not know how it ended");
  await other.context.close();
});

scenario("a station that cannot tell whether it paid", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { error: "The gas station could not tell whether its test ETH went out.", code: "unsure", status: 502, times: 3 };
  await d.review("1");
  await d.sign();
  await d.alert(/Your transaction may still arrive\. Check Activity before you send it again\./);
  assert.equal((await d.journal(address))[0].status, "delayed");
  // Its test ETH does arrive: these bytes are the ones it paid for.
  chain.fund(address, decodeHegota(services.stationTxs[0]).maxFee);
  chain.head++;
  await d.visit();
  await d.settled(address, (e) => e.status === "included");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  assert.equal(new Set(chain.offered).size, 1);
  ok("the signed payment is kept, and goes out once the test ETH is there");
});

scenario("a restore whose move fails on chain", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  await other.visit("#send");
  chain.failing = true;
  await pkOf(phrase, 0, 1);
  // The tab closes before the receipt is seen, so another view is the first to learn that it failed.
  const rpc = chain.rpc.bind(chain);
  let hidden = true;
  chain.rpc = (method, params) => (hidden && method === "eth_getTransactionReceipt" ? null : rpc(method, params));
  await other.click("Finish restoring");
  await wait("the move", () => chain.mined.length === 1);
  await other.page.goto("about:blank");
  hidden = chain.failing = false;
  const sent = chain.offered.length;
  await other.visit();
  await other.see(/did not go through, or the network has not confirmed it, and its fee may have been charged\. To try again costs this\. /);
  assert.equal(chain.offered.length, sent, "a reload charges nothing");
  await other.click("Accept this fee");
  await freshKey(chain, address, phrase);
  ok("a failed move is tried again only after another yes");
  await other.context.close();
});

scenario("own test ETH after a silent station", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  services.refusal = { ...SILENT };
  await d.review("1");
  await d.sign();
  await d.alert(/so this has not gone out.*To send now, add test ETH/);
  chain.fund(address, 10n ** 16n);
  chain.head++;
  await d.visit();
  await d.see("The account has test ETH for the network fee now, so review it again to pay with that.");
  assert.equal(chain.offered.length, 0, "its bytes also repay the sponsor, which has paid nothing");
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  assert.deepEqual([chain.held(USDC, RECIPIENT), chain.held(USDC, SPONSOR)], [UNIT, 0n]);
  ok("the payment that repays the sponsor stays here, and the new one is paid in test ETH alone");
});

scenario("a dapp request to a wallet restored before its first payment", async (w) => {
  const { chain, services, d } = w;
  const { address, phrase } = await funded(w);
  const other = await Device.open(d.context.browser()!, chain, services);
  await other.restore(phrase);
  await other.address();
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [RECIPIENT, UNIT] });
  const { p, answer } = await ask(other, "eth_sendTransaction", [{ from: address, to: USDC, data }]);
  await p.getByText(/The move costs this\. Network fee 0\.\d+ test USDC, repaid to Qrypt's gas sponsor\. It is charged/).waitFor();
  assert.equal(await p.getByRole("button", { name: "Sign and send" }).count(), 0);
  await pkOf(phrase, 0, 1);
  await p.getByRole("button", { name: "Finish restoring" }).click();
  await p.getByRole("button", { name: "Sign and send" }).waitFor({ timeout: 120_000 });
  assert.equal(chain.keys.get(address), await pkOf(phrase, 0, 1));
  assert.equal(chain.held(USDC, RECIPIENT), 0n);
  await p.getByRole("button", { name: "Sign and send" }).click();
  assert((await answer).result, "the dapp gets its answer from the same request");
  assert.equal(chain.held(USDC, RECIPIENT), UNIT);
  ok("one popup: finish the restore, named with its fee, then the request itself");
  await other.context.close();
});

scenario("test ETH that arrives while the account is created", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  await d.review("1");
  assert.match(await d.feeLine(), /^Network fee [0-9.]+ test USDC/);
  const deploy = chain.deploy.bind(chain);
  chain.deploy = (...a: Parameters<typeof deploy>) => {
    chain.fund(address, 10n ** 18n);
    return deploy(...a);
  };
  await d.sign();
  await d.alert(/The network fee changed\. Review again\./);
  assert.deepEqual([chain.offered.length, services.stationTxs.length], [0, 0]);
  await d.review("1");
  assert.match(await d.feeLine(), /^Maximum network fee/);
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  ok("a fee reviewed in test USDC is not taken in test ETH without asking");
});

scenario("test ETH from inside the wallet", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  assert.equal(chain.ethOf(address), 0n);
  const button = d.page.getByRole("button", { name: "Get test ETH", exact: true }).first();
  await button.click();
  await d.see("Test ETH is on its way");
  assert.equal(chain.ethOf(address), 10n ** 16n);
  await d.page.getByText(/^0\.010*( test)?( ETH)?$/).first().waitFor();
  ok("one click, and the account holds 0.01 test ETH");
  await button.click();
  await d.see("This account already got its test ETH for today.");
  ok("a second one the same day is refused in words");
  await d.review("1", "ETH").catch(() => undefined);
  assert.equal(await d.page.getByText("Not enough test ETH").count(), 1, "one whole ETH is more than it has");
});

scenario("a payment that fails on chain", async (w) => {
  const { chain, d } = w;
  const { address } = await funded(w);
  chain.failing = true;
  await d.review("25");
  await d.sign();
  await d.settled(address, (e) => e.status === "failed");
  await d.see("It did not go through. The network fee may still have been");
  ok("the wallet says that it failed, and that the fee may be gone");
  chain.failing = false;
  await d.review("1");
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  ok("and the next payment goes through");
});

scenario("payment links and the network they are for", async (w) => {
  const { d } = w;
  await funded(w);
  const open = (query: string) => d.page.goto(origin + "/pay?to=" + RECIPIENT + "&amount=5" + query);
  await open("&chain=705632405");
  await d.alert(/This payment link is for another network\. Ask for a new one\./);
  assert.equal(await d.page.getByText("Review payment").isEnabled(), false);
  ok("a devnet-0 link is refused");
  await open("");
  await d.see("This payment link does not say which network it is for, so it may be an old one.");
  ok("a link without a network comes with a warning");
  await open("&chain=" + BigInt(chainIdHex));
  await d.see("USDC");
  assert.equal(await d.page.getByText("does not say which network").count(), 0);
  ok("and one for this network does not");
});

scenario("a full browser storage (R7)", async (w) => {
  const { chain, d } = w;
  await funded(w);
  const other = await d.context.newPage();
  await other.goto(origin + "/app");
  await other.locator("#unlock-password").fill(PASSWORD);
  await other.getByRole("button", { name: "Unlock with password", exact: true }).click();
  await other.getByRole("button", { name: "Copy wallet address" }).waitFor();
  const signed = await d.signatures();
  await d.review("1");
  await d.feeLine();
  await d.page.evaluate(() => {
    for (let size = 1 << 20, n = 0; size >= 1; )
      try {
        localStorage.setItem("filler" + n++, "x".repeat(size));
      } catch {
        size >>= 1;
      }
  });
  await d.sign();
  await d.alert("This browser has no room left to save Qrypt's data, so nothing was signed or sent.");
  assert.equal(await d.signatures(), signed);
  assert.equal(chain.offered.length, 0);
  ok("a plain message, and nothing was signed or sent");
  await d.click("Lock wallet");
  await d.page.locator("#unlock-password").waitFor();
  await other.locator("#unlock-password").waitFor();
  const left = (p: typeof other) => p.evaluate(() => Object.keys(sessionStorage).filter((k) => k.endsWith(".session")));
  assert.deepEqual([...(await left(d.page)), ...(await left(other))], []);
  ok("Lock still ends the sessions of both tabs");
});

scenario("notifications of a removed wallet (R8)", async (w) => {
  const { d } = w;
  // tsx names the functions of the next script through a helper the page does not have.
  await d.context.addInitScript("globalThis.__name = (f) => f");
  await d.context.addInitScript(() => {
    const at = "stub.push";
    const subscription = () => {
      const endpoint = localStorage.getItem(at);
      return endpoint && { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }), unsubscribe: async () => (localStorage.removeItem(at), true) };
    };
    const registration = {
      pushManager: {
        getSubscription: async () => subscription(),
        subscribe: async () => (localStorage.setItem(at, "https://fcm.googleapis.com/" + crypto.randomUUID()), subscription()),
      },
      showNotification: async () => undefined,
    };
    Object.defineProperty(navigator, "serviceWorker", { value: { ready: Promise.resolve(registration), getRegistration: async () => registration, register: async () => registration } });
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = async () => "granted";
  });
  const records: { account: string; endpoint: string }[] = [];
  await d.context.route("**/api/push", (route) => {
    const { record } = route.request().postDataJSON();
    records.push({ account: lower(record.account), endpoint: record.subscription.endpoint });
    return route.fulfill({ json: { ok: true } });
  });
  const { address } = await funded(w);
  const { target } = await replacePhrase(w);
  await d.sign();
  await d.settled(address, (e) => e.status === "included");
  const turnOn = async (account: number) => {
    await d.visit("#settings", account);
    const toggle = d.page.getByRole("switch", { name: "Payment received" });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false", "off until this account turns it on");
    await toggle.click();
    await d.page.locator('[role=switch][aria-checked="true"]').waitFor();
  };
  await turnOn(1);
  await d.visit("", 2);
  await unlock(d);
  await turnOn(2);
  assert.deepEqual(records.map((r) => r.account), [address, target]);
  assert.equal(records[0].endpoint, records[1].endpoint, "one subscription for the site");
  await removeWallet(d, 1);
  assert.equal(await d.page.evaluate(() => localStorage.getItem("stub.push")), null, "the removed account's subscription ended");
  await d.page.goto(origin + "/app?account=2");
  await unlock(d);
  await wait("Account 2 to register again", () => records.length === 3);
  assert.equal(records[2].account, target);
  assert.notEqual(records[2].endpoint, records[0].endpoint);
  await d.visit("#settings", 2);
  await d.page.locator('[role=switch][aria-checked="true"]').waitFor();
  assert.equal(records.length, 3);
  ok("removing one account ends its notifications, and the other's start again when it opens");
});

scenario("restore at key index 200 (W7)", async (w) => {
  const { chain, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0));
  chain.keys.set(account, await pkOf(phrase, 0, 200));
  chain.nonce.set(account, 210n);
  let workers = 0;
  let live = 0;
  let most = 0;
  d.page.on("worker", (worker) => {
    workers++;
    most = Math.max(most, ++live);
    worker.on("close", () => live--);
  });
  const start = Date.now();
  await d.restore(phrase);
  assert.equal(await d.address(), account);
  assert.equal(chain.keys.get(account), await pkOf(phrase, 0, 201));
  assert(workers <= 9, workers + " signer workers");
  assert(most <= 4, most + " at once");
  ok(`${workers} signer workers, at most ${most} at once, ${Math.round((Date.now() - start) / 1000)} s with the securing rotation`);
  workers = 0;
  await d.page.reload();
  await d.address();
  assert.equal(workers, 0);
  ok("and a page load derives nothing (R9)");
});

scenario("restore several accounts, some at keys no restore can reach", async (w) => {
  const { chain, d } = w;
  const phrase = generatePhrase();
  const accounts: Address[] = [];
  for (const path of [0, 1, 2, 3]) {
    const pk = await pkOf(phrase, path, 0);
    // Account 2 has not paid yet, so it holds its test USDC at an address without code.
    if (path === 1) chain.give(USDC, identityV3(pk).address, 100n * UNIT);
    else chain.deploy(pk);
    accounts.push(lower(identityV3(pk).address));
  }
  const vaults = () => d.page.evaluate(() => Object.keys(localStorage).filter((k) => k.endsWith(".vault")).length);
  const lost = pad("0x05", { size: 40 });
  chain.keys.set(accounts[2], lost);
  chain.keys.set(accounts[3], lost);
  await d.restore(phrase);
  await d.see("Account 3 of this phrase uses a key that is not among its first 256");
  assert.equal(await vaults(), 0);
  ok("the first account with a problem is the one named, and nothing is stored");
  chain.keys.set(accounts[2], await pkOf(phrase, 2, 1));
  chain.keys.set(accounts[3], await pkOf(phrase, 3, 0));
  const signerOf = chain.signerOf;
  chain.signerOf = (account) => (lower(account) === accounts[3] ? "0x" : signerOf.call(chain, account));
  await d.restore(phrase);
  await d.see("Could not read the account's signing key.");
  assert.equal(await vaults(), 0);
  ok("one key that cannot be read stops the restore, and says so");
  chain.signerOf = signerOf;
  const read: number[] = [];
  d.page.on("request", (r) => void read.push((r.postData() ?? "").split(SIGNER_CALLDATA).length - 1));
  await d.restore(phrase);
  await d.page.waitForFunction(() => Object.keys(localStorage).filter((k) => k.endsWith(".vault")).length === 4);
  assert.equal(read.find(Boolean), 3, "the keys of the accounts that exist are read in one request");
  assert.deepEqual(await d.page.evaluate((prefix) => [1, 2, 3, 4].map((n) => JSON.parse(localStorage.getItem(prefix + n + ".meta")!).address.toLowerCase()), `qrypt.wallet.${profile}.`), accounts);
  ok("then each account has its own place, in order");
});

scenario("securing while the station is down (R10)", async (w) => {
  const { chain, services, d } = w;
  const phrase = generatePhrase();
  const account = chain.deploy(await pkOf(phrase, 0, 0));
  chain.nonce.set(account, 2n);
  services.refusal = { ...SILENT };
  await d.restore(phrase);
  await d.see("Could not secure your wallet", 240_000);
  await d.see("The gas station is not answering, so this has not gone out.");
  await d.see("A little test ETH at this address pays the network fee.");
  assert(!services.asked.includes("POST /api/onboard"), "a silent station is not a missing grant");
  services.refusal = null;
  await d.click("Try again");
  assert.equal(await d.address(), account);
  assert.equal(new Set(services.stationTxs).size, 1, "the same rotation, signed once");
  assert.equal(chain.mined.length, 1);
  ok("the screen names the reason, and trying again sends the rotation it had signed");
});

const chosen = pick(scenarios.map(([name]) => name), process.argv.slice(2));
const browser = await launch();
let failed = 0;
try {
  for (const [name, run] of scenarios.filter(([n]) => chosen.includes(n))) {
    console.log(name);
    const start = Date.now();
    const chain = new Chain();
    const services = new Services(chain);
    const d = await Device.open(browser, chain, services);
    try {
      await run({ chain, services, d });
      assert.deepEqual(d.errors, []);
      console.log(`  done in ${Math.round((Date.now() - start) / 1000)} s`);
    } catch (e) {
      failed++;
      console.error("  FAIL", (e as Error).message.split("\n").slice(0, 12).join("\n       "));
      console.error("  shown:", (await d.page.getByRole("alert").allInnerTexts().catch(() => [])).join(" / "));
      console.error("  requests:", services.asked.slice(-6).join(" | "), "mined:", chain.mined.length, "page errors:", d.errors);
      if (process.env.QRYPT_SHOTS) await d.page.screenshot({ path: `${process.env.QRYPT_SHOTS}/${name.replace(/\W+/g, "-")}.png`, fullPage: true }).catch(() => undefined);
    } finally {
      await d.context.close();
    }
  }
} finally {
  await browser.close();
}
if (failed) {
  console.error(`FAIL ${failed} offline scenarios`);
  process.exit(1);
}
console.log("PASS offline wallet on account v3");
