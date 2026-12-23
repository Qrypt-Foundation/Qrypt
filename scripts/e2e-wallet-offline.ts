// The built wallet against an in-memory Hegotá chain and in-memory Qrypt services (scripts/lib/offline-chain.ts): no
// network, no keys, no dev server. Each scenario is a new chain and browser profile, and runs what a live network cannot be
// made to do on demand. `tsx scripts/e2e-wallet-offline.ts late phrase` runs the scenarios whose names match, and `2/3` the second of three shares.
// Needs `pnpm --filter app build` first.
import assert from "node:assert/strict";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import { decodeHegota, sigHash, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { LEANSPHINCS_VERIFIER, identityV3 } from "../packages/protocol/src/hegota-account/index.ts";
import { generatePhrase } from "../app/src/lib/hegota/phrase.ts";
import { FINAL_BLOCKS, LATE_BLOCKS } from "../app/src/lib/hegota/payment.ts";
import { confirmPhrase, readPhrase } from "./lib/hegota-wallet-e2e.ts";
import { pick } from "./lib/pick.ts";
import { Chain, Device, PASSWORD, RECIPIENT, SPONSOR, Services, TEUR, USDC, launch, lower, pkOf, valueOf } from "./lib/offline-chain.ts";

type World = { chain: Chain; services: Services; d: Device };
const scenarios: [string, (w: World) => Promise<void>][] = [];
const scenario = (name: string, run: (w: World) => Promise<void>) => void scenarios.push([name, run]);
const ok = (text: string) => console.log("  ok  " + text);
const wait = async (what: string, done: () => boolean, ms = 60_000) => {
  for (const end = Date.now() + ms; !done(); await new Promise((r) => setTimeout(r, 200))) if (Date.now() > end) assert.fail("timed out waiting for " + what);
};
const UNIT = 1_000_000n;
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
  ok("onboarding's limit is shown as the service wrote it, and the retry deployed");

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
  services.refusal = { error: "the balance moved", code: "stale", status: 409, times: 1 };
  services.before = () => chain.fund(address, 10_000_000_000_000n);
  await d.review("1");
  const reviewed = (await d.feeLine()).match(/fee ([0-9.]+) test/)![1];
  await d.sign();
  const entry = await d.settled(address);
  assert.equal(entry.status, "included");
  assert.equal(services.stationTxs.length, 2, "built and asked again, once");
  assert.notEqual(services.stationTxs[0], services.stationTxs[1]);
  assert(parseFloat(entry.fee!) < parseFloat(reviewed), "it never costs more test USDC than reviewed");
  ok("rebuilt for the new balance: " + entry.fee + " against " + reviewed + " reviewed");

  services.refusal = { error: "stale", code: "stale", status: 409, times: 2 };
  await d.review("1");
  await d.sign();
  await d.alert("Account or fees changed. Review again.");
  assert.equal(services.stationTxs.length, 4);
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
  await d.alert(/The gas station did not answer\. It may still arrive\. If you send it again, only one of the two can go through\./);
  assert.equal((await d.journal(address))[0].status, "delayed");
  const signed = await d.signatures();
  services.refusal = null;
  await d.settled(address, (e) => e.status === "included" && e.nonce === "2");
  assert.equal(await d.signatures(), signed);
  assert.equal(chain.held(USDC, RECIPIENT), 2n * UNIT);
  ok("once the station is back, the wallet finishes what the user signed");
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
  const [low, high] = chain.offered.slice(before).map(decodeHegota);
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
  await d.settled(address, (e) => e.status === "pending");
  assert.equal(chain.pool.length, 1);
  const [second] = chain.pool;
  assert.notEqual(second, first, "the pool took the second in place of the first");
  assert.equal(decodeHegota(second).nonce, decodeHegota(first).nonce, "both use one nonce");
  // Another node kept the first and includes it. The second can no longer land.
  chain.include(first);
  await assert.rejects(async () => chain.include(second), /nonce is not current/);
  await d.page.reload();
  await d.settled(address, (e) => e.status === "pending" || e.status === "delayed");
  chain.head += 1;
  await d.page.reload();
  await d.see("75.00");
  chain.head += FINAL_BLOCKS + 1;
  await d.page.reload();
  await d.settled(address, (e) => e.status === "dropped");
  const entries = await d.journal(address);
  assert.deepEqual(entries.map((e) => e.status), ["dropped", "included"]);
  assert.equal(chain.held(USDC, RECIPIENT), 25n * UNIT, "paid once");
  assert.equal(spent(w, address, 1n).length, 1);
  ok("the recipient was paid once; the other is dropped only after the nonce passed it");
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
  await d.see("Review key change");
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

scenario("a dapp asks for a payment", async (w) => {
  const { chain, services, d } = w;
  const { address } = await funded(w);
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [RECIPIENT, UNIT] });
  const request = async () => {
    const popup = d.page.waitForEvent("popup");
    const answer = d.page.evaluate(
      ([from, to, data]) =>
        new Promise<{ result?: string; error?: { message: string } }>((resolve) => {
          const w = window.open("/connect?transport=popup", "_blank", "width=440,height=720")!;
          window.addEventListener("message", (e) => {
            if (e.source !== w) return;
            if (e.data.type === "qrypt:ready") w.postMessage({ type: "qrypt:request", request: { id: "1", method: "eth_sendTransaction", params: [{ from, to, data }] } }, location.origin);
            if (e.data.type === "qrypt:response") resolve(e.data.response);
          });
        }),
      [address, USDC, data],
    );
    const p = await popup;
    await p.getByRole("button", { name: "Sign and send" }).waitFor();
    return { p, answer };
  };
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
