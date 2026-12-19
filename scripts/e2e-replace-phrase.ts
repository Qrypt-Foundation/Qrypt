// Replace recovery phrase, live on the Hegotá network in networks.json through the real UI: a wallet holding test USDC, tEUR, test ETH and a
// token Qrypt does not list. It gets a new 24-word phrase, which becomes a new account in the same wallet, and one
// sponsored atomic transaction moves test ETH, test USDC and tEUR to it. The unknown token is listed as left behind and
// stays in the old account, which still opens from the old phrase (restored in a fresh browser, funded for its fee).
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5181, and `forge build --root contracts`.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { encodeDeployData, encodeFunctionData, getAddress, parseAbi, parseEther, toHex } from "viem";
import { call, forgeBytecode, place } from "./lib/hegota-deploy.ts";
import { read } from "./lib/hegota-live.ts";
import {
  SHOTS,
  SPONSOR,
  STATION,
  feePayer,
  TEUR,
  USDC,
  WALLET,
  addressOfPhrase,
  balanceOf,
  button,
  click,
  confirmPhrase,
  create,
  deployed,
  ethOf,
  evidence,
  fundEth,
  go,
  openedWallet,
  readPhrase,
  restoreWithPhrase,
  shot,
  signAndSettle,
  step,
  summary,
  until,
  watch,
} from "./lib/hegota-wallet-e2e.ts";

const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);
const browser = await chromium.launch({ channel: "chromium", headless: true });
let page: Page | undefined;
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const errors = watch(context);
  page = await context.newPage();
  const p = page;
  const { address: old, phrase: oldPhrase } = await create(p);
  await deployed(old);
  await until("100 test USDC", async () => (await balanceOf(USDC, old)) === 100_000_000n);

  // A token Qrypt does not list, some tEUR and some test ETH, all held by the old account.
  const contracts = resolve(import.meta.dirname, "..", "contracts");
  const unknown = await place(
    encodeDeployData({
      abi: [{ type: "constructor", inputs: [{ type: "string" }, { type: "string" }, { type: "uint8" }] }],
      bytecode: forgeBytecode(contracts, "MockToken.sol"),
      args: ["Throwaway", "THROW", 6],
    }),
    toHex(crypto.getRandomValues(new Uint8Array(32))),
    "throwaway token"
  );
  await call(unknown, encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [old, 7_000_000n] }), "mint THROW");
  await call(TEUR, encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [old, 25_000_000n] }), "mint tEUR");
  await fundEth(old, parseEther("0.004"));
  step("old account holds USDC, tEUR, test ETH and a token Qrypt does not list", { old, unknown });

  // Replace recovery phrase.
  await p.reload();
  await button(p, "Copy wallet address").waitFor();
  await go(p, "Recovery phrase");
  await click(p, "Replace recovery phrase");
  const next = await readPhrase(p);
  assert.notEqual(next, oldPhrase);
  await confirmPhrase(p, next, true);
  await p.getByText("Review recovery phrase change").waitFor({ timeout: 120_000 });
  const target = await addressOfPhrase(next);
  await p.getByText(target, { exact: true }).waitFor();
  await p.getByText("These tokens stay in this account").waitFor();
  await p.getByText(/7 THROW/).waitFor();
  await p.getByText(unknown, { exact: false }).first().waitFor();
  step("the review lists the new account and the unlisted token left behind", { target, shot: await shot(p, "r1-review") });

  // Nothing is stored or onboarded before approval: the new account does not exist yet.
  assert.equal(await read("eth_getCode", target, "latest"), "0x", "no onboarding before approval");
  const before = { eur: await balanceOf(TEUR, old), usdc: await balanceOf(USDC, old), eth: await ethOf(old) };
  const sponsorBefore = await balanceOf(USDC, SPONSOR);
  const { attempt, receipt } = await signAndSettle(p, old);
  // After the sweep the wallet onboards the new account: a deploy and 100 test USDC on top of what moved.
  await deployed(target);
  const GRANT = 100_000_000n;
  await until("the new account's test USDC grant", async () => (await balanceOf(USDC, target)) >= GRANT);
  const newBefore = { usdc: GRANT };
  assert(receipt.frameReceipts?.every((f) => (f.outcome ? f.outcome === "succeeded" : Number(f.status) === 1)), "every frame succeeded");
  assert.equal(receipt.payer?.toLowerCase(), feePayer(old), "sponsored");
  assert.equal(await balanceOf(TEUR, target), before.eur, "all tEUR moved");
  assert.equal(await balanceOf(TEUR, old), 0n);
  assert.equal(await balanceOf(USDC, old), 0n, "all USDC moved or repaid");
  const repaid = (await balanceOf(USDC, SPONSOR)) - sponsorBefore;
  assert.equal(before.usdc - repaid, (await balanceOf(USDC, target)) - newBefore.usdc, "USDC moved minus the sponsor repay");
  if (STATION) {
    // Through the gas station the account pays its own fee in test ETH, so the sweep keeps the maximum fee back.
    const moved = await ethOf(target);
    assert(moved > 0n && moved <= before.eth, "the new account holds the old account's ETH less the fee");
  } else {
    assert.equal(await ethOf(old), 0n, "all test ETH moved");
    assert.equal(await ethOf(target), before.eth, "the new account holds the old account's ETH");
  }
  assert.equal(await balanceOf(unknown, old), 7_000_000n, "the unlisted token stayed");
  step("one sponsored atomic transaction moved test ETH, USDC and tEUR; the unlisted token stayed", {
    ...summary(receipt),
    frames: receipt.frameReceipts?.length,
    fee: attempt.fee,
    shot: await shot(p, "r2-swept"),
  });

  // The new phrase is Account 2 in the same wallet, unlocked with the same password.
  await p.getByText("New phrase saved as Account 2").waitFor();
  await p.getByRole("link", { name: "Open Account 2" }).click();
  assert.equal(getAddress((await button(p, "Copy wallet address").getAttribute("title", { timeout: 180_000 }))!), target);
  step("Account 2 is the new phrase's account, opened without another password", { shot: await shot(p, "r3-account-2") });

  // The old account still opens from the old phrase. It is empty, so it asks for a little ETH for its securing rotation.
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const q = await fresh.newPage();
  await q.goto(WALLET + "/app");
  void restoreWithPhrase(q, oldPhrase).catch(() => undefined);
  await q.getByText("Could not secure your wallet").waitFor({ timeout: 600_000 });
  await q.getByText(old, { exact: true }).waitFor();
  step("the old phrase restores the old account; it is empty, so it asks for a fee", { shot: await shot(q, "r4-old-needs-fee") });
  const funded = await fundEth(old, parseEther("0.002"));
  await click(q, "Try again");
  assert.equal(await openedWallet(q), old);
  assert.equal(await balanceOf(unknown, old), 7_000_000n);
  step("funded the old account; it moved to a fresh key and opens, still holding the unlisted token", {
    funding: funded.transactionHash,
    unknownBalance: (await balanceOf(unknown, old)).toString(),
    shot: await shot(q, "r5-old-opened"),
  });
  await fresh.close();

  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-replace-phrase.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS live Replace recovery phrase; evidence in " + SHOTS);
} catch (e) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(SHOTS, "failure-replace.png"), fullPage: true }).catch(() => undefined);
    console.error((await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  }
  writeFileSync(join(SHOTS, "evidence-replace-phrase.json"), JSON.stringify(evidence, null, 1));
  throw e;
} finally {
  await browser.close();
}
